import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { chooseNeed } from '../../../sdk/client.mjs';
import { useApp, type Need } from '../app';
import type { components } from '../contract';
import type { IScannerControls } from '@zxing/browser';
import { Button, ButtonLink, Card, Icon, Money, Notice, Page, ProductThumb, Sheet, TopBar, errorMessage } from '../ui';
import { makeNeed, Section, targetPath, useListTarget, useWrite, type Announce } from './lists';
import { categoryFor } from './model';

type S = components['schemas'];
type Product = S['Product'];
type Requirements = S['Requirement'];
type ProductReply = { product: Product | null; state: 'found' | 'not_listed_in_regions'; listed_regions: string[] };
type RegionsReply = { regions: { id: string; resolved_stores: number; unresolved_stores: number }[]; has_more: boolean; next_cursor: string | null };
type Delivery = { release_id: string; delivery?: { mode: 'cached' | 'server'; saved_at?: string } };
type Result<T> = T & Delivery;
type StoresReply = S['RegionalStores'];
type SourceList = { target?: string; needId?: string; announce: Announce };
const maxStores = 12;
const storeName = (store: S['ScopedStore']) => store.name?.trim() || store.address?.trim() || 'סניף ללא שם מדווח';
const toDate = (value?: string | null) => value && Number.isFinite(Date.parse(value))
  ? new Intl.DateTimeFormat('he-IL', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : null;

function packLabel(product: Product) {
  const unit = product.quantity_unit;
  const amount = product.quantity;
  return [product.manufacturer, amount && unit ? `${amount} ${unit}` : null].filter(Boolean).join(' · ');
}

function useArea(initialScope = '', initialSelected?: string[]) {
  const { api, regions, dataMode, setRegions } = useApp();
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
    : stores.slice(0, dataMode === 'fixture' ? 3 : 0).map(store => store.id as string);
  return {
    scope, options, stores, selected, error, loading,
    refresh: () => setRetry(i => i + 1),
    setScope: (value: string) => setRegion(value),
    apply: (area: string, ids: string[]) => {
      if (area) setRegions([area]);
      setRegion(area);
      setChosen({ area, ids });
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

function lookupLink(product: Product, props: { target?: string; needId?: string; scope?: string; q?: string; medium?: string; stores?: string[] }) {
  const extra: Record<string, string> = {};
  if (props.needId) extra.need = props.needId;
  if (props.scope) extra.region = props.scope;
  if (props.q) extra.q = props.q;
  if (props.medium) extra.medium = props.medium;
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
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const requestedMedium = params.get('medium');
  const initialMedium = requestedMedium === 'water' || requestedMedium === 'oil' ? requestedMedium : '';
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
  const queryVersion = useRef(0);
  const knownRelease = useRef<string | undefined>(undefined);
  const [picker, setPicker] = useState(false);
  const [filters, setFilters] = useState(false);
  const [medium, setMedium] = useState<'' | 'water' | 'oil'>(inherited?.tuna_medium ?? initialMedium);
  const [filterDraft, setFilterDraft] = useState(medium);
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
    api.catalog({ operation: 'discover', text: submitted, limit: 12,
      ...(area.scope && { regions: [area.scope] }), ...(page && { cursor: page }),
      ...(inherited || medium ? { requirements: { ...inherited, ...(medium && { tuna_medium: medium }) } } : {}),
    }, { signal: controller.signal, fallbackRelease: knownRelease.current }).then(value => {
      if (controller.signal.aborted || version !== queryVersion.current) return;
      const next = value as unknown as Result<S['RankedDiscovery']>;
      knownRelease.current = next.release_id;
      setResult(prior => page && prior?.release_id === next.release_id ? {
        ...next, candidates: [...prior.candidates, ...next.candidates.filter(candidate => !prior.candidates.some(row => row.product.id === candidate.product.id))],
      } : next);
    }).catch(reason => {
      if (!controller.signal.aborted) setError(errorMessage(reason));
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [api, submitted, text, area.scope, medium, inherited, refresh, page]);

  function submitSearch(event: FormEvent) {
    event.preventDefault();
    setPage('');
    setResult(undefined);
    setSubmitted(text.trim());
    setRefresh(i => i + 1);
  }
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
            setText(''); setSubmitted(''); setResult(undefined); setError('');
          }}><Icon name="close" /></Button>}
        </div>
        <ButtonLink to={targetPath('/scan', target, needId ? { need: needId } : {})} tone="secondary" aria-label="סריקת ברקוד"><Icon name="barcode_scanner" /></ButtonLink>
      </form>
      <div className="mz-choice-row">
        <Button tone="secondary" onClick={() => { setFilterDraft(medium); setFilters(true); }}><Icon name="tune" /> מסננים{medium ? ' (1)' : ''}</Button>
        <Button tone="secondary" onClick={() => setPicker(true)}><Icon name="storefront" />{area.selected.length ? area.selected.length + ' סניפים' : 'בחירת סניפים'}</Button>
      </div>
      {loading && <p role="status" className="subtle">מחפשים מוצרים…</p>}
      {error && <Notice tone="error">{error}<Button tone="quiet" onClick={() => setRefresh(i => i + 1)}>ניסיון חוזר</Button></Notice>}
      {result?.delivery?.mode === 'cached' && <Notice tone="warning">מוצגות תוצאות שמורות {toDate(result.delivery.saved_at)}. אי אפשר לאשר בחירה בלי אימות עדכני.</Notice>}
      {open && !needId && <Section title="הוספה כצורך כללי">
        <Card className="mz-neutral-result">
          <span className="mz-result-icon"><Icon name="edit_note" /></span>
          <div className="mz-list-stack-4 grow"><strong>להוסיף ״{open}״</strong><small className="subtle">צורך כללי · בחירת מותג גמישה</small></div>
          <Button tone="secondary" aria-label={'הוספת ' + open + ' כצורך כללי'} onClick={() => setAdd({ label: open, requirements: medium ? { tuna_medium: medium } : undefined })}><Icon name="add" /></Button>
        </Card>
      </Section>}
      {submitted === text.trim() && Boolean(result?.families.length) && !needId && <Section title="משפחות מוצרים">
        <div className="mz-hairline">{result?.families.map(family => <div key={family.family_id} className="mz-list-link">
          <span className="grow"><strong>{family.family}</strong><small className="subtle">{family.department}</small></span>
          <Button tone="secondary" aria-label={'הוספת ' + family.family} onClick={() => setAdd({ label: family.family,
            requirements: { family_id: family.family_id, ...(medium && { tuna_medium: medium }) },
          })}><Icon name="add" /></Button>
        </div>)}</div>
      </Section>}
      {resultRows.length > 0 && <Section title="תוצאות בקטלוג">
        <div className="mz-item-list">{resultRows.map(({ product, eligible_for_selection }) => {
          const link = lookupLink(product, { target, needId, scope: area.scope, q: submitted, medium, stores: area.selected });
          return <ResultProduct key={product.id} product={product} link={link} eligible={eligible_for_selection}
            action={eligible_for_selection && <ButtonLink tone="secondary" to={link} aria-label={'בחירת ' + product.name}><Icon name="add" /></ButtonLink>} />;
        })}</div>
        {result?.has_more && result.next_cursor && <Button disabled={loading} tone="quiet" onClick={() => setPage(result.next_cursor ?? '')}>עוד תוצאות</Button>}
      </Section>}
      {submitted === text.trim() && !loading && result && !resultRows.length && <Notice tone="info">לא נמצאו מוצרים מתאימים. אפשר לשנות את החיפוש או לשמור צורך פתוח.</Notice>}
      {!submitted && !text && <p className="subtle">חפשו מוצר לפי שם, או סרקו את הברקוד שעל האריזה.</p>}
    </Page>
    {picker && <StorePicker area={area} close={() => setPicker(false)} />}
    {filters && <Sheet title="מסנני חיפוש" onClose={() => setFilters(false)}>
      <label className="mz-list-stack-4">סוג שימור טונה
        <select className="mz-input" value={filterDraft} disabled={Boolean(inherited?.tuna_medium)}
          onChange={event => setFilterDraft(event.target.value as typeof medium)}>
          <option value="">ללא סינון</option><option value="water">במים</option><option value="oil">בשמן</option>
        </select>
      </label>
      <Button onClick={() => {
        setMedium(filterDraft); setPage(''); setResult(undefined); setRefresh(i => i + 1); setFilters(false);
      }}>החלת המסננים</Button>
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
  const [code, setCode] = useState('');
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
  const source = regions[0];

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
    setError('');
    setLoading(true);
    try {
      const response = await api.catalog({ operation: 'barcode', code: value,
        ...(source && { regions: [source] }), limit: 12 }, { signal: controller.signal, fallbackRelease: lastRelease.current });
      if (!controller.signal.aborted) {
        const next = response as unknown as Result<S['BarcodePage']>;
        lastRelease.current = next.release_id;
        setResult(next);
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
  const back = target ? targetPath('/list', target) : '/search';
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
        {result?.products.length ? <div className="mz-item-list">
          {result.products.map(product => <ResultProduct key={product.id} product={product}
            link={lookupLink(product, { target, needId, scope: source })}
            action={<ButtonLink tone={result.lookup_state === 'exact' ? 'primary' : 'secondary'}
              to={lookupLink(product, { target, needId, scope: source })}>פרטים</ButtonLink>} />)}
        </div> : null}
        {result && result.lookup_state !== 'exact' && result.lookup_state !== 'invalid' && !needId &&
          <Button tone="secondary" onClick={() => setSaveOpen(true)}>שמירת הקוד לבירור</Button>}
        <form className="row mz-code-input" onSubmit={event => {
          event.preventDefault(); stopCamera(); void lookup(code.trim());
        }}>
          <input aria-label="הזנת מספר ברקוד" ref={input} dir="ltr" inputMode="numeric" autoComplete="off"
            onChange={event => {
              scanRequest.current?.abort(); scanRequest.current = undefined; setLoading(false);
              setCode(event.target.value); setResult(undefined); setError('');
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
    {saveOpen && <AddNeed label={'ברקוד ' + code} note={'ברקוד לאימות: ' + code} target={target}
      announce={announce} action="שמירת הקוד לבירור" close={() => setSaveOpen(false)} />}
  </>;
}

type QuoteCell = { store: S['ScopedStore']; offer?: S['Offer'] };
const freshLabels = { fresh: 'מחיר עדכני', aging: 'מחיר דורש רענון', stale: 'מחיר ישן', future: 'זמן המקור דורש בדיקה', unknown: 'מועד מקור לא ידוע' };

function OfferRow({ row }: { row: QuoteCell }) {
  const { store, offer } = row;
  const listed = offer?.price_status === 'listed' && offer.line_total_cents != null;
  const freshness = offer?.freshness.status || 'unknown';
  const stamp = toDate(offer?.freshness.source_timestamp);
  const promo = offer?.promotions.find(entry => entry.eligibility === 'eligible' || entry.eligibility === 'club_quote' ||
    entry.eligibility === 'membership_required' || entry.eligibility === 'basket_requirement');
  return <article className="mz-offer-row">
    <div className="mz-list-stack-4 grow">
      <div className="mz-inline-wrap"><strong>{storeName(store)}</strong>
        {listed && <span className={'mz-tag ' + (freshness === 'fresh' ? 'mz-tag-green' : 'mz-tag-amber')}>{freshLabels[freshness]}</span>}
      </div>
      {stamp && <small className="subtle">מקור {stamp}</small>}
      {promo && <details><summary className="mz-promo-label">{promo.eligibility === 'eligible' ? 'יש הצעת מבצע' : 'יש מבצע מותנה'}</summary>
        <div className="mz-list-stack-4">
          {promo.description && <span>{promo.description}</span>}
          {promo.eligibility === 'eligible' && promo.offer_total_cents !== null && freshness === 'fresh' &&
            <span>אומדן מבצע לכמות שנבחרה <Money cents={promo.offer_total_cents} /></span>}
          {promo.eligibility !== 'eligible' && <small className="subtle">ההטבה אינה כלולה במחיר המדף. נדרשת בדיקת תנאים או זכאות.</small>}
        </div>
      </details>}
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
  const { api, lists } = useApp();
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const searchText = params.get('q') || '';
  const initialScope = params.get('region') || '';
  const filter = params.get('medium');
  const area = useArea(initialScope, params.has('stores') ? (params.get('stores') || '').split(',').filter(Boolean) : undefined);
  const navigate = useNavigate();
  const [productResult, setProductResult] = useState<Result<ProductReply>>();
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
  const historyUrl = targetPath('/search', target, {
    ...(needId && { need: needId }),
    ...(searchText && { q: searchText }),
    ...(filter && { medium: filter }),
    ...(area.scope && { region: area.scope, stores: area.selected.join(',') }),
  });
  const differentQuantityBasis = Boolean(current && current.unit !== unit && !(unit === 'kg' && current.unit === 'g'));
  const alternativeTarget = product && validAmount ? packTarget(product, numericAmount) : undefined;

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
  async function readSupplement(kind: 'history' | 'alternatives') {
    if (!product || !productResult || !area.scope || !area.selected.length || pending) return;
    lookupSelect.current?.abort();
    const controller = new AbortController();
    lookupSelect.current = controller;
    setInspection('');
    setPending(true);
    try {
      if (kind === 'history') {
        const reply = await api.catalog({ operation: 'history', ident: product.id, regions: [area.scope], store_ids: area.selected, limit: 40 }, { signal: controller.signal });
        if (!controller.signal.aborted) setHistory(reply as unknown as S['HistoryReply']);
      } else {
        if (!alternativeTarget) return;
        const reply = await api.catalog({ operation: 'alternatives', release_id: productResult.release_id,
          source_product_id: product.id, regions: [area.scope], store_ids: area.selected, target: alternativeTarget,
        }, { signal: controller.signal });
        if (!controller.signal.aborted) setAlternatives(reply as unknown as S['AlternativesReply']);
      }
    } catch (reason) { if (!controller.signal.aborted) setInspection(errorMessage(reason)); }
    finally { if (!controller.signal.aborted) setPending(false); }
  }

  async function addProduct() {
    if (!product || !productResult || !area.scope || !validAmount || missing || (needId && !current)) return;
    const accepted = await write.run(async () => {
      const lookup = { product_id: product.id, regions: [area.scope] };
      const requirements: Requirements = { ...oldIntent?.requirements, ...(filter === 'water' || filter === 'oil' ? { tuna_medium: filter } : {}) };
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
        <div className="mz-item-list">{rows.map(row => <OfferRow key={row.store.id} row={row} />)}</div>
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
            <div className="mz-hairline">{history.events.map((event, i) => <div className="mz-list-link" key={event.store_id + event.observed_at + i}>
              <div className="grow mz-list-stack-4"><strong>{history.stores[event.store_id]?.name || 'סניף'}</strong>
                <small className="subtle">{toDate(event.observed_at)}</small></div><Money cents={event.after_cents} />
            </div>)}</div>}
        {history.has_more && <small className="subtle">מוצגות עד 40 התצפיות בעמוד הראשון.</small>}
      </Section>}
      {alternatives && <Section title="חלופות מאותה משפחה">
        {!alternatives.candidates.length && <Notice tone="info">לא נמצאו חלופות עם בסיס מאומת להשוואה בהקשר הזה.</Notice>}
        <div className="mz-item-list">{alternatives.candidates.map(({ product: option }) => <ResultProduct key={option.id} product={option}
          link={lookupLink(option, { target, needId, scope: area.scope, q: searchText, medium: filter ?? '' })} />)}</div>
      </Section>}
      {product && <div className="action-bar mz-list-actions">
        <Button disabled={!validAmount || Boolean(oldIntent?.condition)} onClick={() => { setReplace(false); setAdding(true); }}>
          {needId ? 'בחירת המוצר וכמות' : 'הוספה לרשימה'} ({validAmount ? numericAmount : '…'} {unit === 'kg' ? 'ק״ג' : 'אריזות'})
        </Button>
      </div>}
      {oldIntent?.condition && <Notice tone="warning">לפני בחירת מוצר לצורך מותנה, צריך לבדוק את התנאי ברשימה.</Notice>}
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
