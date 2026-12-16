import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { chooseNeed, promotionCondition } from '../../../sdk/client.mjs';
import { reportedCount, reportedManufacturer, reportedSize } from '../../../sdk/catalog-requirements.mjs';
import { useApp, type Need } from '../app';
import type { components } from '../contract';
import type { IScannerControls } from '@zxing/browser';
import { Button, ButtonLink, Card, Icon, Money, Notice, Page, ProductThumb, Sheet, TopBar, errorMessage } from '../ui';
import { makeNeed, Section, targetPath, useListTarget, useWrite, type Announce } from './lists';
import { categoryFor } from './model';
import { readPolicy } from '../shopping/preferences';
import { retailerForStore } from '../shopping/planning-quote';

type S = components['schemas'];

function PriceObservations({ history }: { history: S['HistoryReply'] }) {
  const [from, setFrom] = useState('');
  const [until, setUntil] = useState('');
  const [branch, setBranch] = useState('');
  const events = history.events.filter(event => {
    const time = Date.parse(event.observed_at);
    return Number.isFinite(time) && (!branch || event.store_id === branch) &&
      (!from || time >= new Date(from + 'T00:00:00').getTime()) &&
      (!until || time <= new Date(until + 'T23:59:59.999').getTime());
  });
  const stores = [...new Set(history.events.map(event => event.store_id))];
  return <>
    <label>סניף להשוואת מחירים<select value={branch} onChange={event => setBranch(event.target.value)}>
      <option value="">כל הסניפים שנבחרו</option>
      {stores.map(id => <option key={id} value={id}>{history.stores[id]?.name || id}</option>)}
    </select></label>
    <label>מתאריך<input type="date" value={from} max={until} onChange={event => setFrom(event.target.value)}/></label>
    <label>עד תאריך<input type="date" value={until} min={from} onChange={event => setUntil(event.target.value)}/></label>
    {!events.length && <p role="status">אין תצפיות בטווח שנבחר.</p>}
    {Object.values(history.history_coverage ?? {}).includes('not_loaded') &&
      <Notice tone="info">היסטוריה זמינה רק לחלק מהסניפים שנבחרו.</Notice>}
    {stores.map(id => {
      const points = events.filter(e => e.store_id === id && e.identity_transition !== 'left' && e.after_cents != null);
      if (!points.length) return null;
      const times = points.map(e => Date.parse(e.observed_at));
      const low = Math.min(...times), span = Math.max(...times) - low;
      const max = Math.max(1,...points.map(e => e.after_cents!));
      const label = history.stores[id]?.name || 'סניף';
      return <figure key={id}>
        <figcaption>{label} · מחיר מדף מתועד בלבד · {toDate(new Date(low).toISOString())} עד {toDate(new Date(low+span).toISOString())}</figcaption>
        <svg role="img" aria-label={'תצפיות מחיר לפי זמן · ' + label} viewBox="0 0 240 64" width="100%">
          {points.map((point,i) => <circle key={i} fill="currentColor" r="3"
            cx={span ? 4 + 232 * (times[i] - low) / span : 120} cy={60 - 56 * point.after_cents! / max}>
            <title>{toDate(point.observed_at)} · ₪{(point.after_cents! / 100).toFixed(2)}</title>
          </circle>)}
        </svg>
      </figure>;
    })}
    <div className="mz-hairline">{events.map((event, i) => <div className="mz-list-link" key={event.store_id + event.observed_at + i}>
              <div className="grow mz-list-stack-4"><strong>{history.stores[event.store_id]?.name || 'סניף'}</strong>
                <small className="subtle">{toDate(event.observed_at)}</small>
                <HistoricalChange event={event} /></div>
              {event.identity_transition === 'left' || event.after_cents == null
                ? <span className="subtle">אין מחיר להשוואה</span> : <Money cents={event.after_cents} />}
            </div>)}</div>
  </>;
}

function HistoricalChange({ event }: { event: S['HistoryReply']['events'][number] }) {
  const { before_cents: before, after_cents: after } = event;
  if (event.identity_transition || event.same_basis !== true || before == null || after == null)
    return <small className="subtle">אין בסיס להשוואה לתצפית הקודמת</small>;
  if (before === after) return <small className="subtle">ללא שינוי במחיר</small>;
  return <small className="subtle">מחיר קודם <Money cents={before} /> · {after > before ? 'עלייה' : 'ירידה'} של <Money cents={Math.abs(after - before)} /></small>;
}
type Product = S['Product'];
type Requirements = S['Requirement'];
type ProductReply = { product: Product | null; state: 'found' | 'not_listed_in_regions'; listed_regions: string[] };
type RegionsReply = { regions: { id: string; resolved_stores: number; unresolved_stores: number }[]; has_more: boolean; next_cursor: string | null };
type Delivery = { release_id: string; delivery?: { mode: 'cached' | 'server'; saved_at?: string } };
type Result<T> = T & Delivery;
type StoresReply = S['RegionalStores'];
type SourceList = { target?: string; needId?: string; announce: Announce };
const maxStores = 12;
type Filters = Pick<Requirements, 'brand' | 'family_id' | 'pack_content' | 'tuna_medium'>;
const packUnits = { g: 'גרם', ml: 'מ״ל', piece: 'יח׳' } as const;

function packFilter(value: string | null): Filters['pack_content'] {
  const [unit, rawQuantity] = (value ?? '').split(':');
  const quantity = Number(rawQuantity);
  if ((unit === 'g' || unit === 'ml' || unit === 'piece') && Number.isSafeInteger(quantity) && quantity > 0 && quantity <= 999_999_999)
    return { unit, quantity };
}
const encodePack = (value: NonNullable<Filters['pack_content']>) => [value.unit, value.quantity].join(':');

function readFilters(params: URLSearchParams): Filters {
  const brand = params.get('brand')?.trim();
  const family = params.get('family')?.trim();
  const medium = params.get('medium');
  const pack = packFilter(params.get('pack'));
  return {
    ...(brand && brand.length <= 120 && { brand }),
    ...(family && /^[-a-zA-Z0-9_.:]+$/.test(family) && family.length <= 80 && { family_id: family }),
    ...((medium === 'water' || medium === 'oil') && { tuna_medium: medium }),
    ...(pack && { pack_content: pack }),
  };
}

function filterParams(filters: Filters): Record<string, string> {
  return {
    ...(filters.brand && { brand: filters.brand }),
    ...(filters.family_id && { family: filters.family_id }),
    ...(filters.tuna_medium && { medium: filters.tuna_medium }),
    ...(filters.pack_content && { pack: encodePack(filters.pack_content) }),
  };
}

function filterValues(filters: Filters, inherited?: Requirements) {
  return Object.fromEntries(Object.entries(filters).filter(([key, value]) => value && inherited?.[key as keyof Filters] === undefined)) as Filters;
}

const storeName = (store: S['ScopedStore']) => store.name?.trim() || store.address?.trim() || 'סניף ללא שם מדווח';
const toDate = (value?: string | null) => value && Number.isFinite(Date.parse(value))
  ? new Intl.DateTimeFormat('he-IL', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : null;

function packLabel(product: Product) {
  const size = reportedSize(product);
  const count = reportedCount(product);
  const store = product.identity_confidence === 'store_scoped' &&
    product.store_id?.match(/^mezol:store:v1:(\d{13}):\d{1,6}:(\d{1,6})$/);
  return [reportedManufacturer(product.manufacturer), size && `${size.quantity} ${size.unit}`,
    count && count > 1 ? count + ' פריטים במארז' : null,
    store && store[1] === product.retailer_gln ? 'סניף ' + store[2] : null].filter(Boolean).join(' · ');
}

function useArea(initialScope = '', initialSelected?: string[]) {
  const { api, regions, preferredStores, setPreferredStores, dataMode, setRegions } = useApp();
  const [region, setRegion] = useState(initialScope);
  const [options, setOptions] = useState<RegionsReply['regions']>([]);
  const [storeData, setStoreData] = useState<StoresReply['stores']>([]);
  const [resolvedScope, setResolvedScope] = useState('');
  const [chosen, setChosen] = useState<{ area: string; ids: string[] }>(() => ({ area: initialSelected ? initialScope : '', ids: initialSelected ?? [] }));
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [retry, setRetry] = useState(0);
  const scope = region || regions[0] || '';
  useEffect(() => {
    const controller = new AbortController();
    api.catalog({ operation: 'regions', limit: 100 }, { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setOptions((value as unknown as RegionsReply).regions ?? []);
    }).catch(() => {});
    return () => controller.abort();
  }, [api, retry]);
  useEffect(() => {
    const controller = new AbortController();
    if (!scope) return;
    setLoading(true);
    setError('');
    api.catalog({ operation: 'stores', regions: [scope], limit: 64 }, { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) {
        setStoreData((value as unknown as StoresReply).stores.filter(store => Boolean(store.id)));
        setResolvedScope(scope);
      }
    }).catch(reason => {
      if (!controller.signal.aborted) {
        setStoreData([]);
        setError(errorMessage(reason));
      }
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [api, scope, retry]);
  const stores = scope === resolvedScope ? storeData : [];
  const selected = chosen.area === scope ? chosen.ids.filter(id => stores.some(store => store.id === id))
    : preferredStores.region === scope && preferredStores.ids.length ? preferredStores.ids.filter(id => stores.some(store => store.id === id))
      : stores.slice(0, dataMode === 'fixture' ? 3 : 0).map(store => store.id as string);
  return {
    scope, options, stores, selected, error, loading,
    refresh: () => setRetry(i => i + 1),
    setScope: (value: string) => setRegion(value),
    apply: (area: string, ids: string[]) => {
      if (area) setRegions([area]);
      setRegion(area);
      setChosen({ area, ids });
      setPreferredStores({ region: area, ids });
    },
  };
}

function StorePicker({ area, close }: { area: ReturnType<typeof useArea>; close: () => void }) {
  const draft = useArea(area.scope);
  const [selection, setSelection] = useState(area.selected);
  function update(id: string, checked: boolean) {
    setSelection(prior => checked ? [...prior, id] : prior.filter(item => item !== id));
  }
  return <Sheet title="בחירת סניפים" onClose={close}>
    <div className="stack">
      <label className="mz-list-stack-4">אזור
        <select className="mz-input" value={draft.scope} onChange={event => {
          draft.setScope(event.target.value);
          setSelection([]);
        }}>
          {!draft.scope && <option value="">בחירת אזור</option>}
          {draft.scope && !draft.options.some(option => option.id === draft.scope) && <option value={draft.scope}>{draft.scope}</option>}
          {draft.options.map(option => <option key={option.id} value={option.id}>{option.id === 'demo-region' ? 'אזור לדוגמה' : option.id}</option>)}
        </select>
      </label>
      {draft.loading && <p role="status" className="subtle">רשימת הסניפים בטעינה…</p>}
      {draft.error && <Notice tone="error">{draft.error}<Button tone="quiet" onClick={draft.refresh}>ניסיון חוזר</Button></Notice>}
      {!draft.loading && !draft.error && draft.scope && !draft.stores.length && <Notice tone="info">לא נמצאו סניפים מזוהים באזור.</Notice>}
      <div className="mz-hairline">
        {draft.stores.map(store => <label key={store.id} className="mz-choice-check">
          <input type="checkbox" checked={selection.includes(store.id!)}
            disabled={selection.length >= maxStores && !selection.includes(store.id!)}
            onChange={event => update(store.id!, event.target.checked)} />
          <span>{storeName(store)}{store.city && <small className="subtle">{store.city}</small>}</span>
        </label>)}
      </div>
      <Button onClick={() => {
        area.apply(draft.scope, selection.filter(id => draft.stores.some(store => store.id === id)));
        close();
      }}>החלת בחירת הסניפים</Button>
    </div>
  </Sheet>;
}

function useCatalogImage(product: Product | undefined, release: string | undefined) {
  const { api } = useApp();
  const [reply, setReply] = useState<{ key: string; url: string; attribution: string }>();
  const category = product ? categoryFor(product.name).id : 'other';
  const id = product?.id;
  const gtin = product?.gtin || undefined;
  useEffect(() => {
    if (!id || !gtin || !release) return;
    const controller = new AbortController();
    api.image({ product_id: id, gtin, ...(category !== 'other' && { category: category === 'drinks' ? 'beverages' : category }) },
      { signal: controller.signal }).then(value => {
      const image = (value as unknown as S['ImageReply']).image;
      if (!controller.signal.aborted && image.kind === 'product' && image.catalog_release_id === release)
        setReply({ key: id + release, url: image.url, attribution: image.attribution });
    }).catch(() => {});
    return () => controller.abort();
  }, [api, id, gtin, release, category]);
  return reply?.key === id! + release ? reply : undefined;
}

function ResultProduct({ product, link, action, eligible = true }: {
  product: Product; link: string; action?: React.ReactNode; eligible?: boolean;
}) {
  return <div className="mz-result-product">
    <Link to={link} className="mz-result-product-main">
      <ProductThumb name={product.name} category={categoryFor(product.name).id} />
      <div className="mz-list-stack-4 grow">
        <strong>{product.name}</strong>
        {packLabel(product) && <small className="subtle">{packLabel(product)}</small>}
        {!eligible && <small className="subtle">נדרש אימות כדי לבחור במוצר הזה</small>}
      </div>
    </Link>
    {action}
  </div>;
}

function lookupLink(product: Product, props: { target?: string; needId?: string; scope?: string; q?: string; filters?: Filters; stores?: string[]; barcode?: string }) {
  const extra: Record<string, string> = props.filters ? filterParams(props.filters) : {};
  if (props.needId) extra.need = props.needId;
  if (props.scope) extra.region = props.scope;
  if (props.q) extra.q = props.q;
  if (props.barcode) extra.barcode = props.barcode;
  if (props.stores) extra.stores = props.stores.join(',');
  return targetPath('/product/' + product.id, props.target, extra);
}

function AddNeed({ label, close, target, announce, action = 'הוספת הצורך', requirements, note }: {
  label: string; close: () => void; target?: string; announce: Announce; action?: string; requirements?: Requirements; note?: string;
}) {
  const [choice, setChoice] = useState(target ?? '');
  const [addAnother, setAddAnother] = useState(false);
  const { lists } = useApp();
  const { target: destination, save, missing } = useListTarget(choice || undefined);
  const write = useWrite(announce);
  const duplicate = destination?.items.some(row => !row.productId && row.name === label && (row.note ?? '') === (note ?? ''));
  const body = <>
    <div className="stack">
      <strong>{label}</strong>
      <label className="mz-list-stack-4">הוספה אל
        <select className="mz-input" value={choice} disabled={Boolean(target)} onChange={event => {
          setChoice(event.target.value);
          setAddAnother(false);
        }}>
          <option value="">קנייה נוכחית</option>
          {target && !lists.some(row => row.id === target) && <option value={target}>{destination?.name ?? 'הקנייה שנבחרה'}</option>}
          {lists.filter(row => !row.archived).map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select>
      </label>
      {duplicate && <label className="mz-choice-check"><input type="checkbox" checked={addAnother}
        onChange={event => setAddAnother(event.target.checked)} />הוספת שורה נפרדת</label>}
      {write.error && <Notice tone="error">{write.error}</Notice>}
      <Button disabled={write.busy || missing || (duplicate && !addAnother)} onClick={async () => {
        const result = await write.run(async () => {
          await save([...(destination?.items ?? []), makeNeed({ name: label, quantity: 1, unit: 'piece', productId: null, note,
            intent: {
              raw: label, action: 'add', status: note ? 'requires_review' : 'flexible',
              ...(requirements && { requirements }),
            },
          })]);
        }, 'המוצר נוסף לרשימה');
        if (result) close();
      }}>{action}</Button>
    </div>
  </>;
  return <Sheet title="הוספה לרשימה" onClose={close}>{body}</Sheet>;
}

export function Discovery({ target, needId, initial, announce }: SourceList & { initial: string }) {
  const { api } = useApp();
  const location = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const [requested] = useState(() => readFilters(params));
  const { target: destination } = useListTarget(target);
  const oldNeed = destination?.items.find(row => row.id === needId);
  const inherited = (oldNeed?.intent as { requirements?: Requirements } | undefined)?.requirements;
  const [text, setText] = useState(initial);
  const [submitted, setSubmitted] = useState(initial.trim());
  const [result, setResult] = useState<Result<S['RankedDiscovery']>>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [page, setPage] = useState('');
  const [visibleCount, setVisibleCount] = useState(12);
  const queryVersion = useRef(0);
  const knownRelease = useRef<string | undefined>(undefined);
  const [picker, setPicker] = useState(false);
  const [filters, setFilters] = useState(false);
  const [filterDraft, setFilterDraft] = useState<Filters>(requested);
  const selected = filterValues(requested, inherited);
  const selectedCount = Object.keys(selected).length;
  const [facets, setFacets] = useState<{ families: S['Family'][]; brands: string[]; packs: NonNullable<Filters['pack_content']>[] }>({
    families: [], brands: [], packs: [],
  });
  const [add, setAdd] = useState<{ label: string; requirements?: Requirements }>();
  const area = useArea(params.get('region') || '', params.has('stores') ? (params.get('stores') || '').split(',').filter(Boolean) : undefined);
  const open = submitted || text.trim();
  useEffect(() => {
    if (!submitted || submitted !== text.trim()) return;
    const controller = new AbortController();
    // The SDK caches only byte-identical public discovery requests. Scope and
    // response guards are handled here so the query version does not churn on retry.
    const version = ++queryVersion.current;
    setLoading(true);
    setError('');
    api.catalog({ operation: 'discover', text: submitted, limit: 60,
      ...(area.scope && { regions: [area.scope] }), ...(page && { cursor: page }),
      ...(inherited || selectedCount ? { requirements: { ...selected, ...inherited } } : {}),
    }, { signal: controller.signal, fallbackRelease: knownRelease.current }).then(value => {
      if (controller.signal.aborted || version !== queryVersion.current) return;
      const next = value as unknown as Result<S['RankedDiscovery']>;
      knownRelease.current = next.release_id;
      setFacets(prior => {
        const families = new Map((selectedCount || page ? prior.families : []).map(family => [family.family_id, family]));
        const brands = new Set(selectedCount || page ? prior.brands : []);
        const packs = new Map((selectedCount || page ? prior.packs : []).map(pack => [encodePack(pack), pack]));
        for (const family of next.families) families.set(family.family_id, family);
        for (const candidate of next.candidates) {
          const profile = candidate.catalog_profile;
          if (profile?.brand && profile.brand.length <= 120) brands.add(profile.brand);
          const pack = profile?.verified_net_content;
          if (pack) packs.set(encodePack(pack), pack);
        }
        return {
          families: [...families.values()].slice(0, 30),
          brands: [...brands].sort((a, b) => a.localeCompare(b, 'he')).slice(0, 30),
          packs: [...packs.values()].sort((a, b) => a.unit.localeCompare(b.unit) || a.quantity - b.quantity).slice(0, 30),
        };
      });
      setResult(prior => page && prior?.release_id === next.release_id ? {
        ...next, candidates: [...prior.candidates, ...next.candidates.filter(candidate => !prior.candidates.some(row => row.product.id === candidate.product.id))],
      } : next);
    }).catch(reason => {
      if (!controller.signal.aborted) setError(errorMessage(reason));
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [api, submitted, text, area.scope, requested, inherited, refresh, page]);

  function applyQuery(query: string, filters: Filters) {
    const url = targetPath('/search', target, {
      ...filterParams(filterValues(filters, inherited)),
      ...(query && { q: query }),
      ...(needId && { need: needId }),
      ...(area.scope && { region: area.scope }),
      ...(area.selected.length && { stores: area.selected.join(',') }),
    });
    if (url !== location.pathname + location.search) {
      navigate(url, { replace: true });
      return;
    }
    setPage('');
    setVisibleCount(12);
    setResult(undefined);
    setSubmitted(query);
    setRefresh(i => i + 1);
  }

  function submitSearch(event: FormEvent) {
    event.preventDefault();
    applyQuery(text.trim(), selected);
  }

  const activeFilters = [
    { key: 'family_id', label: selected.family_id ? facets.families.find(row => row.family_id === selected.family_id)?.family ?? 'משפחה שנבחרה' : null },
    { key: 'brand', label: selected.brand },
    { key: 'pack_content', label: selected.pack_content ? selected.pack_content.quantity + ' ' + packUnits[selected.pack_content.unit] : null },
    { key: 'tuna_medium', label: selected.tuna_medium ? (selected.tuna_medium === 'water' ? 'טונה במים' : 'טונה בשמן') : null },
  ] as const;
  const resultRows = submitted === text.trim() ? result?.candidates ?? [] : [];
  return <>
    <TopBar title="חיפוש מוצרים" back={needId ? targetPath('/clarify', target) : undefined} />
    <Page className="mz-lists-page mz-discovery-page">
      <form className="mz-search-form" onSubmit={submitSearch}>
        <div className="mz-search-box">
          <Button tone="quiet" type="submit" aria-label="חיפוש"><Icon name="search" /></Button>
          <input type="search" value={text} maxLength={100} onChange={event => {
            queryVersion.current += 1;
            setText(event.target.value);
            setLoading(false);
            setError('');
          }} aria-label="חיפוש לפי שם המוצר" placeholder="חיפוש לפי שם המוצר" />
          {text && <Button tone="quiet" aria-label="ניקוי החיפוש" onClick={() => {
            applyQuery('', selected); setText(''); setError('');
          }}><Icon name="close" /></Button>}
        </div>
        <ButtonLink to={targetPath('/scan', target, needId ? { need: needId } : {})} tone="secondary" aria-label="סריקת ברקוד"><Icon name="barcode_scanner" /></ButtonLink>
      </form>
      <div className="mz-choice-row">
        <Button tone="secondary" onClick={() => { setFilterDraft(selected); setFilters(true); }}><Icon name="tune" /> מסננים{selectedCount ? ' (' + selectedCount + ')' : ''}</Button>
        <Button tone="secondary" onClick={() => setPicker(true)}><Icon name="storefront" />{area.selected.length ? area.selected.length === 1 ? 'סניף אחד' : area.selected.length + ' סניפים' : 'בחירת סניפים'}</Button>
      </div>
      {selectedCount > 0 && <div className="mz-choice-row" aria-label="מסננים פעילים">
        {activeFilters.flatMap(({ key, label }) => !label ? [] : [<Button key={key} type="button" tone="quiet"
          aria-label={'הסרת המסנן ' + label} onClick={() => applyQuery(text.trim(), { ...selected, [key]: undefined })}>
          {label} <Icon name="close" />
        </Button>])}
      </div>}
      {loading && <p role="status" className="subtle">מחפשים מוצרים…</p>}
      {error && <Notice tone="error">{error}<Button tone="quiet" onClick={() => setRefresh(i => i + 1)}>ניסיון חוזר</Button></Notice>}
      {result?.delivery?.mode === 'cached' && <Notice tone="warning">מוצגות תוצאות שמורות {toDate(result.delivery.saved_at)}. אי אפשר לאשר בחירה בלי אימות עדכני.</Notice>}
      {open && !needId && <Section title="הוספה כצורך כללי">
        <Card className="mz-neutral-result">
          <span className="mz-result-icon"><Icon name="edit_note" /></span>
          <div className="mz-list-stack-4 grow"><strong>להוסיף ״{open}״</strong><small className="subtle">{selectedCount ? 'צורך כללי עם המסננים שנבחרו' : 'צורך כללי · בחירת מותג גמישה'}</small></div>
          <Button tone="secondary" aria-label={'הוספת ' + open + ' כצורך כללי'} onClick={() => setAdd({ label: open, requirements: selectedCount ? selected : undefined })}><Icon name="add" /></Button>
        </Card>
      </Section>}
      {submitted === text.trim() && Boolean(result?.families.length) && !needId && <Section title="משפחות מוצרים">
        <div className="mz-hairline">{result?.families.map(family => <div key={family.family_id} className="mz-list-link">
          <div className="grow mz-list-stack-4">
            <Button type="button" tone="quiet" onClick={() => applyQuery(text.trim(), { ...selected, family_id: family.family_id })}>{family.family}</Button>
            <small className="subtle">{family.department}</small>
          </div>
          <Button tone="secondary" aria-label={'הוספת ' + family.family} onClick={() => setAdd({ label: family.family,
            requirements: { ...selected, family_id: family.family_id },
          })}><Icon name="add" /></Button>
        </div>)}</div>
      </Section>}
      {resultRows.length > 0 && <Section title="תוצאות בקטלוג">
        <div className="mz-item-list">{resultRows.slice(0, visibleCount).map(({ product, eligible_for_selection }) => {
          const link = lookupLink(product, { target, needId, scope: area.scope, q: submitted, filters: selected, stores: area.selected });
          return <ResultProduct key={product.id} product={product} link={link} eligible={eligible_for_selection}
            action={eligible_for_selection && <ButtonLink tone="secondary" to={link} aria-label={'בחירת ' + product.name}><Icon name="add" /></ButtonLink>} />;
        })}</div>
        {(visibleCount < resultRows.length || (result?.has_more && result.next_cursor)) &&
          <Button disabled={loading} tone="quiet" onClick={() => {
            if (visibleCount >= resultRows.length && result?.next_cursor) setPage(result.next_cursor);
            setVisibleCount(count => count + 12);
          }}>עוד תוצאות</Button>}
      </Section>}
      {submitted === text.trim() && !loading && result && !resultRows.length && <Notice tone="info">לא נמצאו מוצרים מתאימים. אפשר לשנות את החיפוש או לשמור צורך פתוח.</Notice>}
      {!submitted && !text && <p className="subtle">חפשו מוצר לפי שם, או סרקו את הברקוד שעל האריזה.</p>}
    </Page>
    {picker && <StorePicker area={area} close={() => setPicker(false)} />}
    {filters && <Sheet title="מסנני חיפוש" onClose={() => setFilters(false)}>
      <div className="stack">
        <label className="mz-list-stack-4">משפחת מוצרים
          <select className="mz-input" disabled={Boolean(inherited?.family_id)} value={inherited?.family_id ?? filterDraft.family_id ?? ''}
            onChange={event => setFilterDraft({ ...filterDraft, family_id: event.target.value || undefined })}>
            <option value="">כל המשפחות</option>
            {(inherited?.family_id ?? filterDraft.family_id) && !facets.families.some(row => row.family_id === (inherited?.family_id ?? filterDraft.family_id)) &&
              <option value={inherited?.family_id ?? filterDraft.family_id}>משפחה שנבחרה</option>}
            {facets.families.map(row => <option value={row.family_id} key={row.family_id}>{row.family}</option>)}
          </select>
        </label>
        <label className="mz-list-stack-4">מותג
          <select className="mz-input" disabled={Boolean(inherited?.brand)} value={inherited?.brand ?? filterDraft.brand ?? ''}
            onChange={event => setFilterDraft({ ...filterDraft, brand: event.target.value || undefined })}>
            <option value="">כל המותגים</option>
            {[...new Set([...facets.brands, inherited?.brand ?? filterDraft.brand].filter(Boolean))].map(brand =>
              <option key={brand} value={brand}>{brand}</option>)}
          </select>
        </label>
        <label className="mz-list-stack-4">תכולה מאומתת לאריזה
          <select className="mz-input" disabled={Boolean(inherited?.pack_content)}
            value={inherited?.pack_content ? encodePack(inherited.pack_content) : filterDraft.pack_content ? encodePack(filterDraft.pack_content) : ''}
            onChange={event => setFilterDraft({ ...filterDraft, pack_content: packFilter(event.target.value) })}>
            <option value="">כל הגדלים</option>
            {[...new Map([...facets.packs, inherited?.pack_content ?? filterDraft.pack_content].flatMap(pack => pack ? [[encodePack(pack), pack] as const] : [])).values()].map(pack =>
              <option key={encodePack(pack)} value={encodePack(pack)}>{pack.quantity} {packUnits[pack.unit]}</option>)}
          </select>
        </label>
        <label className="mz-list-stack-4">סוג שימור טונה
          <select className="mz-input" value={inherited?.tuna_medium ?? filterDraft.tuna_medium ?? ''} disabled={Boolean(inherited?.tuna_medium)}
            onChange={event => setFilterDraft({ ...filterDraft, tuna_medium: (event.target.value || undefined) as Filters['tuna_medium'] })}>
            <option value="">ללא סינון</option><option value="water">במים</option><option value="oil">בשמן</option>
          </select>
        </label>
        <div className="mz-choice-row">
          <Button tone="quiet" onClick={() => setFilterDraft({})}>איפוס מסנני חיפוש</Button>
          <Button onClick={() => { applyQuery(text.trim(), filterDraft); setFilters(false); }}>החלת המסננים</Button>
        </div>
      </div>
    </Sheet>}
    {add && <AddNeed {...add} target={target} announce={announce} close={() => setAdd(undefined)} />}
  </>;
}

const lookupLabels = {
  invalid: 'הקוד לא תקין. בדקו את הספרות ונסו שוב.',
  unknown: 'הקוד לא נמצא בקטלוג.',
  ambiguous: 'נמצאו כמה אריזות. בחרו את האריזה שמתאימה.',
  needs_verification: 'נדרש מידע נוסף לאימות האריזה.',
  exact: 'זוהה מוצר מדויק.',
};

export function Barcode({ target, needId, announce }: SourceList) {
  const { api, regions } = useApp();
  const { search } = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(search);
  const [code, setCode] = useState(() => params.get('code')?.match(/^\d{8}$|^\d{12,14}$/u)?.[0] ?? '');
  const [variantsOpen, setVariantsOpen] = useState(false);
  const [variant, setVariant] = useState('');
  const [result, setResult] = useState<Result<S['BarcodePage']>>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [camera, setCamera] = useState<'off' | 'starting' | 'active'>('off');
  const [saveOpen, setSaveOpen] = useState(false);
  const [flash, setFlash] = useState(false);
  const lastRelease = useRef<string | undefined>(undefined);
  const video = useRef<HTMLVideoElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const scanRequest = useRef<AbortController | undefined>(undefined);
  const media = useRef<MediaStream | null>(null);
  const generation = useRef(0);
  const lastRead = useRef('');
  const decoder = useRef<IScannerControls | undefined>(undefined);
  const source = params.get('region') || regions[0];

  function stopCamera(update = true) {
    generation.current += 1;
    decoder.current?.stop();
    decoder.current = undefined;
    media.current?.getTracks().forEach(track => track.stop());
    media.current = null;
    if (video.current) video.current.srcObject = null;
    if (update) {
      setCamera('off');
      setFlash(false);
    }
  }

  useEffect(() => {
    function onVisibility() {
      if (document.hidden) stopCamera();
    }
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      scanRequest.current?.abort();
      stopCamera(false);
    };
  }, []);

  async function lookup(value: string) {
    if (!value) { input.current?.focus(); return; }
    if (lastRead.current === value && scanRequest.current && !scanRequest.current.signal.aborted) return;
    scanRequest.current?.abort();
    const controller = new AbortController();
    scanRequest.current = controller;
    lastRead.current = value;
    setCode(value);
    setResult(undefined);
    setVariantsOpen(false);
    setVariant('');
    setError('');
    setLoading(true);
    try {
      const response = await api.catalog({ operation: 'barcode', code: value,
        ...(source && { regions: [source] }), limit: 12 }, { signal: controller.signal, fallbackRelease: lastRelease.current });
      if (!controller.signal.aborted) {
        const next = response as unknown as Result<S['BarcodePage']>;
        lastRelease.current = next.release_id;
        setResult(next);
        if (next.lookup_state === 'ambiguous' && next.products.length) setVariantsOpen(true);
      }
    } catch (reason) {
      if (!controller.signal.aborted) setError(/^(?:[0-9]{8}|[0-9]{12,14})$/u.test(value) ? errorMessage(reason) : lookupLabels.invalid);
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
        scanRequest.current = undefined;
      }
    }
  }

  async function startCamera() {
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('סריקת מצלמה אינה זמינה בדפדפן הזה. אפשר להקליד את המספר שעל האריזה.');
      input.current?.focus();
      return;
    }
    setError('');
    setResult(undefined);
    setVariant('');
    setVariantsOpen(false);
    setCamera('starting');
    const activeGeneration = ++generation.current;
    try {
      const { BrowserMultiFormatOneDReader } = await import('@zxing/browser');
      if (activeGeneration !== generation.current || document.hidden) return;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' } } });
      if (activeGeneration !== generation.current || document.hidden || !video.current) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      media.current = stream;
      const reader = new BrowserMultiFormatOneDReader(undefined, { delayBetweenScanAttempts: 200 });
      const controls = await reader.decodeFromStream(stream, video.current, (result, _error, activeControls) => {
        const value = result?.getText();
        if (activeGeneration !== generation.current || !value || !/^\d{8}$|^\d{12,14}$/u.test(value)) return;
        decoder.current = activeControls;
        stopCamera();
        void lookup(value);
      });
      if (activeGeneration !== generation.current) return controls.stop();
      decoder.current = controls;
      setCamera('active');
    } catch {
      if (activeGeneration !== generation.current) return;
      stopCamera();
      setError('לא הצלחנו לפתוח את המצלמה. בדקו הרשאה או הזינו את הקוד.');
      input.current?.focus();
    }
  }
  async function toggleFlash() {
    const track = media.current?.getVideoTracks()[0];
    const caps = track?.getCapabilities() as (MediaTrackCapabilities & { torch?: boolean }) | undefined;
    if (!track || !caps?.torch) {
      setError('אין שליטה בפנס במצלמה הזאת.');
      return;
    }
    try {
      await track.applyConstraints({ advanced: [{ torch: !flash } as MediaTrackConstraintSet] });
      setFlash(!flash);
    } catch { setError('הפנס אינו זמין כרגע.'); }
  }
  const back = needId ? targetPath('/clarify', target) : target ? targetPath('/list', target) : '/search';
  const chosen = result?.products.find(product => product.id === variant);
  const productPath = (product: Product) => lookupLink(product, { target, needId, scope: source, barcode: code });
  return <>
    <TopBar title="סריקת ברקוד" back={back}>
      {camera === 'active' && <Button tone="quiet" aria-label={flash ? 'כיבוי הפנס' : 'הדלקת הפנס'} aria-pressed={flash} onClick={toggleFlash}>
        <Icon name={flash ? 'flashlight_on' : 'flashlight_off'} />
      </Button>}
    </TopBar>
    <Page className="mz-scan-page">
      <section className="mz-viewfinder" aria-label="מצלמה וקוד שזוהה">
        <video ref={video} playsInline muted hidden={camera !== 'active'} aria-label="תמונה מהמצלמה" />
        <div className="mz-scan-frame">
          <Icon name="barcode_scanner" />
          {code && <strong><bdi dir="ltr">{code}</bdi></strong>}
        </div>
        <p role="status">{loading ? 'בודקים את הקוד…' : result ? lookupLabels[result.lookup_state] : 'יש למקם ברקוד בתוך המסגרת.'}</p>
      </section>
      <section className="mz-scan-sheet">
        {error && <Notice tone="error">{error}</Notice>}
        {result?.delivery?.mode === 'cached' && <Notice tone="warning">זיהוי שמור · {toDate(result.delivery.saved_at)}. נדרש אימות עדכני לפני בחירה.</Notice>}
        {result?.lookup_state === 'ambiguous' && result.products.length > 0 &&
          <Button type="button" tone="secondary" onClick={() => setVariantsOpen(true)}>בחירת אריזה</Button>}
        {result?.lookup_state !== 'ambiguous' && result?.products.length ? <div className="mz-item-list">
          {result.products.map(product => <ResultProduct key={product.id} product={product}
            link={productPath(product)}
            action={<ButtonLink tone={result.lookup_state === 'exact' ? 'primary' : 'secondary'}
              to={productPath(product)}>פרטים</ButtonLink>} />)}
        </div> : null}
        {result && result.lookup_state !== 'exact' && result.lookup_state !== 'invalid' && !needId &&
          <Button tone="secondary" onClick={() => setSaveOpen(true)}>שמירת הקוד לבירור</Button>}
        <form className="row mz-code-input" onSubmit={event => {
          event.preventDefault(); stopCamera(); void lookup(code.trim());
        }}>
          <input aria-label="הזנת מספר ברקוד" ref={input} dir="ltr" inputMode="numeric" autoComplete="off"
            onChange={event => {
              scanRequest.current?.abort(); scanRequest.current = undefined; setLoading(false);
              setCode(event.target.value); setResult(undefined); setVariant(''); setVariantsOpen(false); setError('');
            }} value={code} maxLength={14} placeholder="מספר ברקוד" />
          <Button disabled={loading || !code.trim()} type="submit">בדיקת הקוד</Button>
        </form>
        <div className="mz-fields-pair">
          <Button tone="secondary" onClick={() => camera !== 'off' ? stopCamera() : void startCamera()}>
            <Icon name="barcode_scanner" /> {camera === 'off' ? 'הפעלת מצלמה' : 'עצירת המצלמה'}
          </Button>
          <ButtonLink tone="quiet" to={targetPath('/search', target, needId ? { need: needId } : {})}>
            <Icon name="search" /> חיפוש לפי שם
          </ButtonLink>
        </div>
      </section>
    </Page>
    {variantsOpen && result?.lookup_state === 'ambiguous' && <Sheet title="בחירת אריזה" onClose={() => setVariantsOpen(false)}>
      <div className="stack">
        <p>נמצאו כמה התאמות לברקוד <bdi dir="ltr">{code}</bdi>. בדקו את האריזה והסניף לפני הבחירה.</p>
        <fieldset className="stack">
          <legend>האריזות שנמצאו</legend>
          {result.products.map(product => <label className="mz-choice-check" key={product.id}>
            <input type="radio" name="barcode-variant" checked={variant === product.id} onChange={() => setVariant(product.id)} />
            <span className="mz-list-stack-4">
              <strong>{product.name}</strong>
              <small className="subtle">{[packLabel(product), reportedCount(product) === null ? 'מספר הפריטים במארז לא ידוע' : null,
                product.identity_confidence === 'retailer_scoped' || product.identity_confidence === 'store_scoped'
                  ? product.retailer ?? 'זיהוי מקומי' : null].filter(Boolean).join(' · ') || 'תכולת האריזה לא דווחה'}</small>
            </span>
          </label>)}
        </fieldset>
        <Button disabled={!chosen} onClick={() => { if (chosen) navigate(productPath(chosen)); }}>בדיקת האריזה שנבחרה</Button>
        <Button tone="quiet" onClick={() => { setVariantsOpen(false); input.current?.focus(); }}>חזרה לברקוד</Button>
      </div>
    </Sheet>}
    {saveOpen && <AddNeed label={'ברקוד ' + code} note={'ברקוד לאימות: ' + code} target={target}
      announce={announce} action="שמירת הקוד לבירור" close={() => setSaveOpen(false)} />}
  </>;
}

type QuoteCell = { store: S['ScopedStore']; offer?: S['Offer'] };
const freshLabels = { fresh: 'מחיר עדכני', aging: 'מחיר דורש רענון', stale: 'מחיר ישן', future: 'זמן המקור דורש בדיקה', unknown: 'מועד מקור לא ידוע' };

function OfferRow({ row, memberships, quote, conditional }: {
  row: QuoteCell; memberships: S['Membership'][]; quote: Result<S['BasketReply']>; conditional: boolean;
}) {
  const { online } = useApp();
  const [, tick] = useState(0);
  const { store, offer } = row;
  const listed = offer?.price_status === 'listed' && offer.line_total_cents != null;
  const freshness = offer?.freshness.status || 'unknown';
  const stamp = toDate(offer?.freshness.source_timestamp);
  const now = Date.now();
  const deadline = Date.parse(quote.at) + 300001;
  const boundary = Math.min(deadline, ...(offer?.promotions ?? []).flatMap(p =>
    [Date.parse(p.starts_at ?? ''), Date.parse(p.ends_at ?? '')].filter(t => t > now)));
  useEffect(() => {
    if (!Number.isFinite(boundary) || boundary <= Date.now()) return;
    const timer = setTimeout(() => tick(n => n + 1), boundary - Date.now() + 1);
    return () => clearTimeout(timer);
  }, [boundary]);
  const retailer = retailerForStore(store.id, store.gln);
  const clubs = memberships.filter(m => m.retailerId === retailer && m.membershipState === 'declared').map(m => m.clubId);
  const evaluated = online ? promotionCondition(quote, quote.lines[0]?.product_id, store.id, {clubIds:clubs, now}) : null;
  const unknownClub = offer?.promotions.some(p => p.eligibility === 'club_quote' &&
    !memberships.some(m => m.retailerId === retailer && m.clubId === p.club_id && m.membershipState !== 'unknown'));
  const condition = evaluated?.state === 'true' ? 'true' : unknownClub ? 'unknown' : evaluated?.state ?? 'unknown';
  const promo = offer?.promotions.find(entry => entry.id === evaluated?.promotion_id) ??
    offer?.promotions.find(entry => entry.eligibility === 'eligible' || entry.eligibility === 'club_quote' ||
    entry.eligibility === 'membership_required' || entry.eligibility === 'basket_requirement');
  const matching = promo?.club_id && promo.club_id !== '0' && retailer
    ? memberships.find(member => member.clubId === promo.club_id && member.retailerId === retailer)
    : undefined;
  return <article className="mz-offer-row">
    <div className="mz-list-stack-4 grow">
      <div className="mz-inline-wrap"><strong>{storeName(store)}</strong>
        {listed && <span className={'mz-tag ' + (freshness === 'fresh' ? 'mz-tag-green' : 'mz-tag-amber')}>{freshLabels[freshness]}</span>}
      </div>
      {stamp && <small className="subtle">מקור {stamp}</small>}
      {conditional && <small>{condition === 'true' ? 'התנאי מתקיים לכמות שנבחרה' :
        condition === 'false' ? 'אין מבצע מתאים לכמות שנבחרה' : 'אין אימות לתנאי המבצע'}</small>}
      {promo && <details><summary className="mz-promo-label">{condition === 'true' && promo.eligibility === 'eligible' ? 'יש הצעת מבצע' : 'יש מבצע מותנה'}</summary>
        <div className="mz-list-stack-4">
          {promo.description && <span>{promo.description}</span>}
          {condition === 'true' && promo.eligibility === 'eligible' && promo.offer_total_cents !== null && freshness === 'fresh' &&
            <span>אומדן מבצע לכמות שנבחרה <Money cents={promo.offer_total_cents} /></span>}
          {promo.eligibility !== 'eligible' && <>
            {condition === 'true' && promo.eligibility === 'club_quote' && promo.offer_total_cents !== null && freshness === 'fresh' &&
              <span>אומדן מותנה לזכאים <Money cents={promo.offer_total_cents} /></span>}
            <small className="subtle">{matching?.membershipState === 'declared'
              ? 'הצהרתם על חברות במועדון. עדיין צריך לבדוק את תנאי הזכאות בקנייה.'
              : 'ההטבה אינה כלולה במחיר המדף. נדרשת בדיקת תנאים או זכאות.'}</small>
          </>}
        </div>
      </details>}
      {promo && !conditional && condition === 'unknown' && <small className="subtle">תנאי המבצע לא אומתו. מוצג מחיר המחירון.</small>}
      {!listed && <small className="subtle">לא נמצא מחיר לכמות ולאריזה שנבחרו בסניף.</small>}
    </div>
    <div className="mz-list-stack-4 mz-price-cell">
      <Money cents={listed ? offer.line_total_cents : null} />
      {listed && offer.comparable_unit_price && <small className="subtle"><Money cents={offer.comparable_unit_price.price_cents} /> ל{({ kg: 'ק״ג', l: 'ליטר', piece: 'יחידה', '100g': '־100 גרם', '100ml': '־100 מ״ל' } as Record<string, string>)[offer.comparable_unit_price.per] ?? offer.comparable_unit_price.per}</small>}
    </div>
  </article>;
}

function packTarget(product: Product, quantity: number): { unit: 'g' | 'ml' | 'piece'; quantity: number } | undefined {
  if (product.weighted) return { unit: 'g', quantity: Math.round(quantity * 1000) };
  const coefficient = Number(product.quantity);
  const text = product.quantity_unit?.toLowerCase();
  if (!Number.isFinite(coefficient) || coefficient <= 0) return;
  const unit = text && /^(?:kg|g|gr|קילו|ק״ג|גרם)$/u.test(text) ? 'g' : text && /^(?:l|lt|ml|ליטר|מ״ל)$/u.test(text) ? 'ml'
    : text && /^(?:piece|pieces|יחידה|יחידות)$/u.test(text) ? 'piece' : null;
  if (!unit) return;
  const factor = text && /^(?:kg|l|lt|קילו|ק״ג|ליטר)$/u.test(text) ? 1000 : 1;
  const total = coefficient * factor * quantity;
  if (Number.isSafeInteger(total) && total > 0) return { unit, quantity: total };
}

export function ProductDetails({ id, target, needId, announce }: SourceList & { id: string }) {
  const { api, lists, scope, identity: signedIn, online, draft } = useApp();
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const searchText = params.get('q') || '';
  const initialScope = params.get('region') || '';
  const filters = readFilters(params);
  const scannedCode = params.get('barcode')?.match(/^\d{8}$|^\d{12,14}$/u)?.[0];
  const area = useArea(initialScope, params.has('stores') ? (params.get('stores') || '').split(',').filter(Boolean) : undefined);
  const navigate = useNavigate();
  const [productResult, setProductResult] = useState<Result<ProductReply>>();
  const [loyalty, setLoyalty] = useState<{ scope: string; quote: Result<S['BasketReply']>; memberships: S['Membership'][] }>();
  const product = productResult?.product ?? undefined;
  const [quote, setQuote] = useState<Result<S['BasketReply']>>();
  const [amount, setAmount] = useState<string | null>(null);
  const [productError, setProductError] = useState('');
  const [quoteError, setQuoteError] = useState('');
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [retry, setRetry] = useState(0);
  const [picker, setPicker] = useState(false);
  const [identity, setIdentity] = useState(false);
  const [adding, setAdding] = useState(false);
  const [choice, setChoice] = useState(target ?? '');
  const [replace, setReplace] = useState(false);
  const [history, setHistory] = useState<S['HistoryReply']>();
  const [alternatives, setAlternatives] = useState<S['AlternativesReply']>();
  const [inspection, setInspection] = useState('');
  const [pending, setPending] = useState(false);
  const lookupSelect = useRef<AbortController | undefined>(undefined);
  const { target: destination, save, returnTo, missing } = useListTarget(choice || undefined);
  const current = destination?.items.find(row => row.id === needId);
  const oldIntent = current?.intent as S['StoredIntent'] | undefined;
  const unit = product?.weighted ? 'kg' : 'package';
  const originalWeight = current && (current.unit === 'g' ? current.quantity / 1000 : current.unit === 'kg' ? current.quantity : null);
  const defaultAmount = unit === 'kg' ? originalWeight || 1 : current?.unit === 'package' ? current.quantity : 1;
  const numericAmount = Number(amount ?? defaultAmount);
  const validAmount = Number.isFinite(numericAmount) && numericAmount > 0 && numericAmount <= 999
    && (unit === 'kg' ? /^\d+(?:\.\d{1,3})?$/u.test(String(amount ?? defaultAmount)) : /^\d+$/u.test(String(amount ?? defaultAmount)));
  const key = area.selected.join(',');
  const thumb = useCatalogImage(product, productResult?.release_id);
  const write = useWrite(announce);
  const historyUrl = targetPath(scannedCode ? '/scan' : '/search', target, {
    ...(needId && { need: needId }),
    ...(searchText && { q: searchText }),
    ...filterParams(filters),
    ...(scannedCode && { code: scannedCode }),
    ...(area.scope && { region: area.scope, stores: area.selected.join(',') }),
  });
  const differentQuantityBasis = Boolean(current && current.unit !== unit && !(unit === 'kg' && current.unit === 'g'));
  const alternativeTarget = product && validAmount ? packTarget(product, numericAmount) : undefined;

  useEffect(() => {
    if (!signedIn || !scope || !online || !quote?.lines.some(line =>
      Object.values(line.stores).some(offer => offer.promotions.some(promo => promo.club_id && promo.club_id !== '0')))) return;
    const controller = new AbortController();
    let request = 0;
    const refresh = () => {
      const current = ++request;
      setLoyalty(undefined);
      void readPolicy(api, scope, draft?.id, controller.signal).then(policy => {
        if (!controller.signal.aborted && current === request) {
          setLoyalty({ scope, quote, memberships: policy.memberships });
        }
      }).catch(() => { /* Unknown membership does not qualify. */ });
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      controller.abort();
      window.removeEventListener('focus', refresh);
    };
  }, [api, draft?.id, online, quote, scope, signedIn]);

  useEffect(() => {
    if (!area.scope) return;
    const controller = new AbortController();
    setProductResult(undefined);
    setProductError('');
    api.catalog({ operation: 'product', ident: id, regions: [area.scope] }, { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setProductResult(value as unknown as Result<ProductReply>);
    }).catch(reason => { if (!controller.signal.aborted) setProductError(errorMessage(reason)); });
    return () => controller.abort();
  }, [api, id, area.scope, retry]);

  useEffect(() => {
    setQuote(undefined);
    setQuoteError('');
    setHistory(undefined);
    setAlternatives(undefined);
    setInspection('');
    setPending(false);
    lookupSelect.current?.abort();
    if (!product || !area.scope || !key || !validAmount) {
      setQuoteLoading(false);
      return;
    }
    const controller = new AbortController();
    setQuoteLoading(true);
    api.catalog({ operation: 'basket', regions: [area.scope], store_ids: key.split(','),
      lines: [{ product_id: product.id, unit, quantity: unit === 'kg' ? String(numericAmount) : numericAmount }],
    }, { signal: controller.signal }).then(value => {
      if (controller.signal.aborted) return;
      const result = value as unknown as Result<S['BasketReply']>;
      if (result.release_id !== productResult?.release_id) {
        setQuoteError('המחירון השתנה. רעננו את הפרטים לפני ההשוואה.');
        return;
      }
      setQuote(result);
    }).catch(reason => { if (!controller.signal.aborted) setQuoteError(errorMessage(reason)); })
      .finally(() => { if (!controller.signal.aborted) setQuoteLoading(false); });
    return () => {
      controller.abort();
      lookupSelect.current?.abort();
    };
  }, [api, product, area.scope, key, validAmount, unit, numericAmount, productResult?.release_id]);

  const rows = area.selected.flatMap<QuoteCell>(storeId => {
    const store = area.stores.find(row => row.id === storeId);
    return store ? [{ store, offer: quote?.lines[0]?.stores[storeId] }] : [];
  });
  const currentOffers = rows.filter(row => row.offer?.price_status === 'listed' && row.offer.freshness.status === 'fresh' &&
    row.offer.source.retained !== true && Number.isSafeInteger(row.offer.line_total_cents));
  const lowest = currentOffers.length ? Math.min(...currentOffers.map(row => row.offer!.line_total_cents!)) : null;
  const winners = lowest === null ? [] : currentOffers.filter(row => row.offer?.line_total_cents === lowest);
  async function readSupplement(kind: 'history' | 'alternatives', cursor?: string) {
    if (!product || !productResult || !area.scope || !area.selected.length || pending) return;
    lookupSelect.current?.abort();
    const controller = new AbortController();
    lookupSelect.current = controller;
    setInspection('');
    setPending(true);
    try {
      if (kind === 'history') {
        const reply = await api.catalog<Result<S['HistoryReply']>>({ operation: 'history', ident: product.id,
          regions: [area.scope], store_ids: area.selected, limit: 40, ...(cursor && { cursor }) }, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (reply.release_id !== productResult.release_id || reply.product_id !== product.id ||
            reply.events.some(event => !area.selected.includes(event.store_id))) {
          setHistory(undefined);
          setInspection('המחירון או הסניפים השתנו. רעננו את פרטי המוצר.');
          return;
        }
        if (!reply.history_input_loaded || reply.events.some(event => reply.history_coverage?.[event.store_id] === 'not_loaded') ||
            area.selected.every(id => reply.history_coverage?.[id] === 'not_loaded')) {
          setHistory({ ...reply, history_input_loaded: false, events: [], has_more: false, next_cursor: null });
          return;
        }
        setHistory(cursor && history ? { ...reply, stores: { ...history.stores, ...reply.stores },
          events: [...history.events, ...reply.events] } : reply);
      } else {
        if (!alternativeTarget) return;
        const reply = await api.catalog({ operation: 'alternatives', release_id: productResult.release_id,
          source_product_id: product.id, regions: [area.scope], store_ids: area.selected, target: alternativeTarget,
        }, { signal: controller.signal });
        if (!controller.signal.aborted) setAlternatives(reply as unknown as S['AlternativesReply']);
      }
    } catch (reason) {
      if (!controller.signal.aborted) {
        if (kind === 'history') setHistory(undefined);
        setInspection(errorMessage(reason));
      }
    }
    finally { if (!controller.signal.aborted) setPending(false); }
  }

  async function addProduct() {
    if (!product || !productResult || !area.scope || !validAmount || missing || (needId && !current)) return;
    const accepted = await write.run(async () => {
      const lookup = { product_id: product.id, regions: [area.scope] };
      const requirements: Requirements = { ...filters, ...oldIntent?.requirements };
      const response = await api.catalog({ operation: 'resolve_intent', lookup, requirements,
        approval: { product_id: product.id, release_id: productResult.release_id },
      }) as unknown as Result<S['IntentReply']>;
      const intent: S['StoredIntent'] = { raw: oldIntent?.raw ?? product.name, status: 'open', action: 'add',
        quantityExplicit: true, reference: oldIntent?.reference ?? null };
      const need = chooseNeed({
        ...(current ?? makeNeed({ name: product.name, quantity: numericAmount, unit })),
        name: product.name, productId: null, unit, quantity: numericAmount, intent,
      }, 'select', response) as Need;
      const approved = need.intent as S['StoredIntent'];
      if (approved.approvalLookup && approved.approvedReleaseId)
        need.approval = { lookup: approved.approvalLookup, releaseId: approved.approvedReleaseId };
      need.requirements = approved.requirements;
      const items = destination?.items ?? [];
      await save(current ? items.map(row => row.id === current.id ? need : row) : [...items, need]);
    }, current ? 'בחירת המוצר נשמרה' : 'המוצר נוסף לרשימה');
    if (accepted) {
      setAdding(false);
      navigate(returnTo);
    }
  }
  return <>
    <TopBar title="פרטי מוצר" back={historyUrl} />
    <Page className="mz-lists-page mz-product-page">
      {!product && !productError && area.scope && !productResult && <p role="status" className="subtle">פרטי המוצר בטעינה…</p>}
      {productError && <Notice tone="error">{productError}<Button tone="quiet" onClick={() => setRetry(i => i + 1)}>ניסיון חוזר</Button></Notice>}
      {productResult?.state === 'not_listed_in_regions' && <Notice tone="warning">האריזה לא מופיעה במחירון באזור שנבחר.</Notice>}
      {product && <>
        <div className="mz-product-hero">
          <ProductThumb name={product.name} category={categoryFor(product.name).id} image={thumb?.url} className="mz-product-hero-thumb" />
          <div className="grow mz-list-stack-4">
            <h1>{product.name}</h1>
            {packLabel(product) && <p className="subtle">{packLabel(product)}</p>}
            <Button tone="quiet" className="mz-identity-button" onClick={() => setIdentity(true)}>פרטי זיהוי</Button>
          </div>
        </div>
        <div className="mz-quantity-row">
          <strong className="grow">כמות להשוואה</strong>
          <Button tone="secondary" onClick={() => setAmount(String(Math.max(unit === 'kg' ? 0.25 : 1, numericAmount - (unit === 'kg' ? 0.25 : 1))))}
            aria-label="הפחתת כמות" disabled={!validAmount || numericAmount <= (unit === 'kg' ? 0.25 : 1)}><Icon name="remove" /></Button>
          <label className="mz-quantity-edit">
            <input inputMode={unit === 'kg' ? 'decimal' : 'numeric'} aria-label="כמות להשוואה" dir="ltr" value={amount ?? String(defaultAmount)}
              onChange={event => setAmount(event.target.value)} />
            <small>{unit === 'kg' ? 'ק״ג' : 'אריזות'}</small>
          </label>
          <Button tone="secondary" onClick={() => setAmount(String(numericAmount + (unit === 'kg' ? 0.25 : 1)))}
            aria-label="הגדלת כמות" disabled={!validAmount || numericAmount >= 999}><Icon name="add" /></Button>
        </div>
        {!validAmount && <Notice tone="warning">הזינו כמות חיובית בין {unit === 'kg' ? '0.001' : '1'} ל־999.</Notice>}
      </>}
      {quoteError && <Notice tone="error">{quoteError}<Button tone="quiet" onClick={() => setRetry(i => i + 1)}>רענון</Button></Notice>}
      {quoteLoading && <p role="status" className="subtle">מחירים לכמות שנבחרה בטעינה…</p>}
      {quote && <Card className="mz-price-summary">
        <div className="mz-section-head"><Money cents={lowest} className="mz-price-display" />
          <span className="mz-tag mz-tag-green">כיסוי {currentOffers.length} מתוך {rows.length}</span>
        </div>
        <p className="subtle">{winners.length > 1 ? winners.map(row => storeName(row.store)).join(' · ') + ' במחיר שווה'
          : winners.length === 1 ? storeName(winners[0].store) + (currentOffers.length > 1 ? ' · המחיר הנמוך מבין המחירים העדכניים' : ' · הסניף היחיד עם מחיר עדכני')
          : 'לא נמצאו מחירים עדכניים בכמות המבוקשת.'}</p>
      </Card>}
      <Button tone="secondary" className="mz-store-button" onClick={() => setPicker(true)}>
        <Icon name="storefront" /><span className="grow">בחירת סניפים{area.selected.length ? ' · ' + area.selected.length + ' סניפים' : ''}</span><Icon name="expand_more" />
      </Button>
      {quote && <Section title="הצעות בסניפים">
        <div className="mz-item-list">{rows.map(row => <OfferRow key={row.store.id} row={row} quote={quote} conditional={oldIntent?.condition === 'promotion'} memberships={online && signedIn && loyalty?.quote === quote && loyalty.scope === scope ? loyalty.memberships : []} />)}</div>
        <small className="subtle">המחירים מבוססים על מחירוני הסניפים. מלאי פיזי בסניף לא ידוע.</small>
      </Section>}
      {product && area.selected.length > 0 && <div className="mz-choice-row">
        <Button tone="quiet" disabled={pending} onClick={() => readSupplement('history')}><Icon name="show_chart" /> היסטוריית מחיר</Button>
        {alternativeTarget && <Button tone="quiet" disabled={pending} onClick={() => readSupplement('alternatives')}><Icon name="swap_horiz" /> בדיקת חלופות</Button>}
      </div>}
      {pending && <p role="status" className="subtle">המידע בטעינה…</p>}
      {inspection && <Notice tone="error">{inspection}</Notice>}
      {history && <Section title="היסטוריית מחיר">
        {!history.history_input_loaded ? <Notice tone="info">היסטוריית המחירים אינה זמינה בתחום הזה.</Notice>
          : !history.events.length ? <p className="subtle">לא נמצאו תצפיות מחיר בתחום.</p> :
            <PriceObservations history={history}/>}
        {history.has_more && history.next_cursor && <Button tone="quiet" disabled={pending}
          onClick={() => readSupplement('history', history.next_cursor!)}>טעינת מחירים נוספים</Button>}
      </Section>}
      {alternatives && <Section title="חלופות מאותה משפחה">
        {!alternatives.candidates.length && <Notice tone="info">לא נמצאו חלופות עם בסיס מאומת להשוואה בהקשר הזה.</Notice>}
        <div className="mz-item-list">{alternatives.candidates.map(({ product: option }) => <ResultProduct key={option.id} product={option}
          link={lookupLink(option, { target, needId, scope: area.scope, q: searchText, filters })} />)}</div>
      </Section>}
      {product && <div className="action-bar mz-list-actions">
        <Button disabled={!validAmount || Boolean(oldIntent?.condition)} onClick={() => { setReplace(false); setAdding(true); }}>
          {needId ? 'בחירת המוצר וכמות' : 'הוספה לרשימה'} ({validAmount ? numericAmount : '…'} {unit === 'kg' ? 'ק״ג' : 'אריזות'})
        </Button>
      </div>}
      {oldIntent?.condition && <Notice tone="warning">לפני בחירת מוצר לצורך מותנה, צריך לבדוק את התנאי ברשימה.
        <ButtonLink tone="secondary" to={targetPath('/clarify', target)}>חזרה לבדיקת התנאי</ButtonLink></Notice>}
    </Page>
    {picker && <StorePicker area={area} close={() => setPicker(false)} />}
    {identity && product && <Sheet title="פרטי זיהוי" onClose={() => setIdentity(false)}>
      <div className="stack">
        <strong>{product.name}</strong>
        {product.gtin ? <p>ברקוד <bdi dir="ltr">{product.gtin}</bdi></p>
          : <p>קוד מקומי {product.local_code ? <bdi dir="ltr">{product.local_code}</bdi> : 'לא דווח'} {product.retailer}</p>}
        {packLabel(product) && <p>{packLabel(product)}</p>}
        {thumb?.attribution && <small className="subtle">{thumb.attribution}</small>}
      </div>
    </Sheet>}
    {adding && product && <Sheet title={needId ? 'אישור הבחירה' : 'הוספה לרשימה'} onClose={() => setAdding(false)}>
      <div className="stack">
        <strong>{product.name} · {numericAmount} {unit === 'kg' ? 'ק״ג' : 'אריזות'}</strong>
        <label className="mz-list-stack-4">הוספה אל<select className="mz-input" value={choice} disabled={Boolean(target)}
          onChange={event => setChoice(event.target.value)}>
          <option value="">קנייה נוכחית</option>
          {target && !lists.some(row => row.id === target) && <option value={target}>{destination?.name ?? 'הקנייה שנבחרה'}</option>}
          {lists.filter(row => !row.archived).map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select></label>
        {differentQuantityBasis && <label className="mz-choice-check"><input type="checkbox" checked={replace} onChange={event => setReplace(event.target.checked)} />
          <span>אישור מעבר מהכמות המקורית ({current?.quantity}) לכמות המסחרית המוצגת</span></label>}
        {write.error && <Notice tone="error">{write.error} אם המחירון השתנה, חזרו ורעננו את פרטי המוצר.</Notice>}
        {needId && !current && <Notice tone="warning">הצורך המקורי אינו זמין לאישור.</Notice>}
        <Button disabled={write.busy || missing || (differentQuantityBasis && !replace) || Boolean(needId && !current)} onClick={addProduct}>
          {needId ? 'אישור הבחירה' : 'הוספה לרשימה'}
        </Button>
      </div>
    </Sheet>}
  </>;
}
