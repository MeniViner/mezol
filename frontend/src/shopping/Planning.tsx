import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useApp } from '../app';
import { excludedStores, readPolicy, reviewRequiredPreferences, scopedComparison, type Policy } from './preferences';
import { Button, ButtonLink, Card, Icon, Money, Notice, Page, ProductThumb, Sheet, TopBar } from '../ui';
import { aggregateEstimate, chooseRoute, commercialLines, groupNeeds, guestPlan, moneyInput, planBasket } from './model';
import type { Basket, Comparison, Need, Review, Route, RouteKey, Session, Store } from './model';

export type Confirm = (id: string, revision: number, basket: Basket, quote: Review, start: boolean) => Promise<void>;
type Grouped = { groups: Need[][]; result: Comparison };
type Directory = { release: string; stores: Store[]; unresolved: number; cursor: string | null };
type DirectoryReply = { release_id: string; stores: { id: string | null; name?: string; city?: string; address?: string; region: string }[]; next_cursor: string | null };
type Region = { id: string; name?: string; label?: string };
type State = { max: number; charges: string; verifiedTerms: boolean };
export function storeLabel(value: string, fixture: boolean) {
  const labels: Record<string, string> = { 'demo-a': 'סניף א׳', 'demo-b': 'סניף ב׳', 'demo-c': 'סניף ג׳' };
  return fixture ? labels[value] ?? value : value;
}

const defaults: State = { max: 2, charges: '0', verifiedTerms: false };

function fromDraft(row: NonNullable<ReturnType<typeof useApp>['draft']>['items'][number]): Need {
  const unit = row.unit === 'kg' ? 'g' : row.unit === 'l' ? 'ml' : row.unit;
  const quantity = row.unit === 'kg' || row.unit === 'l' ? Math.round(row.quantity * 1000) : row.quantity;
  const rawProduct = row.productId ?? null;
  const proposed = row.condition as Need['condition'] | undefined;
  const condition = proposed?.type === 'maximum_unit_price' || proposed?.type === 'verified_promotion' ? proposed
    : row.condition === 'promotion' ? { type: 'verified_promotion' as const } : undefined;
  const isHeld = row.kind === 'conditional' || Boolean(row.condition) || !['package','g'].includes(unit)
    || Boolean(row.requirements && !row.approval)
    || Boolean((row.intent as { status?: string } | undefined)?.status === 'deferred');
  return {
    id: row.id, name: row.name, unit, quantity,
    productId: isHeld ? null : rawProduct,
    ...(row.requirements && { requirements: row.requirements }),
    ...(!isHeld && row.approval && { approval: row.approval }),
    ...(condition && { condition }),
    ...(!isHeld && row.packageTarget && { packageTarget: row.packageTarget }),
  };
}

function asChange(row: Need): Need {
  const { id, name, productId, quantity, unit, lockedStoreId, requirements, approval, condition, packageTarget } = row;
  return { id, name, productId, quantity, unit, lockedStoreId, requirements, approval, condition, packageTarget };
}

function estimateValue(route?: Route) {
  return route?.product_estimate_cents ?? route?.known_estimate_cents ?? null;
}

export function formatQuantity(row: { quantity: number; unit: Need['unit'] }) {
  switch (row.unit) {
    case 'g': return row.quantity >= 1000 ? <><bdi>{row.quantity / 1000}</bdi> ק״ג</> : <><bdi>{row.quantity}</bdi> גרם</>;
    case 'ml': return row.quantity >= 1000 ? <><bdi>{row.quantity / 1000}</bdi> ל׳</> : <><bdi>{row.quantity}</bdi> מ״ל</>;
    case 'package': return <><bdi>{row.quantity}</bdi> אריזות</>;
    default: return <><bdi>{row.quantity}</bdi> יח׳</>;
  }
}

export function localDate(at?: string | null) {
  if (!at || !Number.isFinite(Date.parse(at))) return 'מועד לא ידוע';
  return new Intl.DateTimeFormat('he-IL', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(at));
}

export function friendlyError(error: unknown) {
  const status = (error as { status?: number })?.status;
  if (status === 409) return 'הנתונים השתנו מאז הסקירה. יש לבדוק אותם שוב לפני אישור.';
  if (status === 401 || status === 403 || status === 410) return 'הפעולה דורשת גישה תקפה לחשבון הזה.';
  if (status === 0 || status === 503) return 'השירות אינו זמין כרגע. אפשר לנסות שוב.';
  if (status === 429) return 'השירות עמוס כרגע. אפשר לנסות שוב בעוד רגע.';
  if (error instanceof Error && /[\u05d0-\u05ea]/.test(error.message)) return error.message;
  return 'לא ניתן היה להשלים את הפעולה. הנתונים הקודמים נשמרו ככל שהיו זמינים.';
}

function ModeControl({ value, set, split }: { value: 'convenience' | 'split'; set: (value: 'convenience' | 'split') => void; split: number }) {
  return <div className="shopping-segments" role="group" aria-label="אופן הקנייה">
    <button type="button" aria-pressed={value === 'convenience'} onClick={() => set('convenience')}>נוחות<span className="shopping-segment-detail"> · סניף אחד</span></button>
    <button type="button" aria-pressed={value === 'split'} onClick={() => set('split')}>פיצול<span className="shopping-segment-detail"> · עד {split} סניפים</span></button>
  </div>;
}

function Coverage({ count, total }: { count: number; total: number }) {
  return <span className={'shopping-tag ' + (count === total ? 'shopping-positive' : 'shopping-warning')}>
    <bdi>{count}/{total}</bdi> מכוסים
  </span>;
}

function valuesFor(route: Route, groups: Need[][]) {
  return route.assignments.flatMap(value => groups[value.line_index]?.map(need => ({ need, amount: groups[value.line_index].length === 1 ? value.estimate_cents ?? value.shelf_cents : null, store: value.store_id })) ?? []);
}

function coverageOf(route: Route, groups: Need[][]) {
  return {
    count: route.assignments.reduce((count, row) => count + (groups[row.line_index]?.length ?? 0), 0),
    total: groups.reduce((count, group) => count + group.length, 0),
  };
}

function LineRows({ route, groups }: { route: Route; groups: Need[][] }) {
  return <div className="shopping-detail-lines">
    {valuesFor(route, groups).map(({ need, amount }) => <div className="shopping-between" key={need.id}><span>{need.name} · {formatQuantity(need)}</span><Money cents={amount}/></div>)}
    {route.missing.flatMap(value => groups[value.line_index] ?? []).map(need => <div className="shopping-between" key={need.id}><span>{need.name}</span><span className="shopping-warning-text">אין מחיר</span></div>)}
  </div>;
}

function storeTitle(ids: string[], name: (id: string | null) => string) {
  return ids.map(name).join(' + ');
}

function OfferRow({ route, groups, name, onReview, first }: { route: Route; groups: Need[][]; name: (id: string | null) => string; onReview: () => void; first?: boolean }) {
  return <details className="shopping-offer" open={first || undefined}>
    <summary className="shopping-between">
      <div><strong>{storeTitle(route.store_ids, name)}</strong>{first && <span className="shopping-tag shopping-positive">הנמוך בכיסוי זה</span>}</div>
      <div className="shopping-amount-end"><strong><Money cents={estimateValue(route)}/></strong><Coverage {...coverageOf(route, groups)}/></div>
    </summary>
    <LineRows route={route} groups={groups}/>
    <Button tone="quiet" onClick={onReview}>לבחירה וסקירה <Icon name="arrow_back"/></Button>
  </details>;
}

function ReviewPanel({ quote, name, title, onOrder, onConfirm, partial, waiting, date, id, back }: {
  quote: Review; name: (id: string | null) => string; title: string; onOrder: (ids: string[]) => void;
  onConfirm: (start: boolean) => void; partial: boolean; waiting: boolean; date?: string; id: string; back: string;
}) {
  const [accepted, setAccepted] = useState(false);
  const { plan, estimate } = quote;
  const order = plan.storeOrder.length ? plan.storeOrder : [null];
  const missing = plan.lines.filter(row => row.estimateCents === null);
  return <Page className="shopping-page shopping-task-page">
    <TopBar title="סקירת התוכנית" back={back}/>
    <div className="shopping-stack">
      <Card className="shopping-review-price">
        <div className="shopping-between">
          <div><span className="shopping-hero-money"><Money cents={estimate.totalCents ?? estimate.knownSubtotalCents}/></span> <span className="subtle">{partial ? 'אומדן חלקי' : 'אומדן מוצרים'}</span></div>
          <Coverage count={estimate.priced} total={estimate.lines}/>
        </div>
        <div className="subtle">{title} · {date ? localDate(date) : 'קנייה ללא מחירון מאומת'}</div>
        <p>האישור שומר עותק מתוארך של התוכנית.</p>
      </Card>
      <div className="shopping-between"><h2>סדר העצירות</h2>{order.length > 1 && <span className="shopping-green-text">בחירת סניף ראשון</span>}</div>
      {order.map((store, index) => {
        const lines = plan.lines.filter(row => row.storeId === store || !row.storeId && !store);
        const subtotal = aggregateEstimate(lines);
        return <Card key={store ?? 'manual'} className="shopping-stop-review">
          <div className="shopping-between"><div><span className="shopping-tag shopping-positive">{index === 0 ? 'מתחילים כאן' : 'בהמשך'}</span> <strong>{name(store)}</strong></div><strong><Money cents={subtotal.totalCents ?? subtotal.knownSubtotalCents}/></strong></div>
          <p className="subtle">{lines.length} צרכים{lines.length > 0 && ' · '}{lines.map(row => row.name).join(', ')}</p>
          {index > 0 && store && <Button tone="quiet" disabled={waiting} onClick={() => onOrder([store, ...plan.storeOrder.filter(id => id !== store)])}>להתחיל בסניף זה</Button>}
        </Card>;
      })}
      {partial && <Notice tone="warning">
        <strong>הכיסוי חלקי</strong>
        {missing.length > 0 && <p>{missing.map(row => row.name).join(', ')} יישארו ללא מחיר.</p>}
        <label className="shopping-check-label"><input type="checkbox" checked={accepted} onChange={event => setAccepted(event.target.checked)}/> להמשיך עם הצרכים הפתוחים</label>
      </Notice>}
      <details className="shopping-rule"><summary>על מה מבוסס האומדן?</summary><p>המחירים והכמויות שנבדקו בסניפים שנבחרו. זמינות במחירון אינה מעידה על מלאי.</p>{estimate.promotionExplanation && <p>{estimate.promotionExplanation.text}</p>}{Boolean(quote.lostPromotions?.length) && <p>חלק מתנאי המבצע אינם תקפים בתוכנית הזו.</p>}</details>
      <span hidden data-reviewed-session={id}/>
    </div>
    <div className="action-bar shopping-actions">
      <Button disabled={waiting || partial && !accepted} onClick={() => onConfirm(true)}>אישור ותחילת קנייה</Button>
      <Button tone="secondary" disabled={waiting || partial && !accepted} onClick={() => onConfirm(false)}>אישור להמשך מאוחר יותר</Button>
    </div>
  </Page>;
}

export default function Planning({ page, session, onConfirm, waiting, remoteNotice }: {
  page: string; session: Session | null; onConfirm: Confirm; waiting: boolean; remoteNotice?: ReactNode;
}) {
  const { api, draft, regions, identity, scope, online, mode, setMode, dataMode } = useApp();
  const navigate = useNavigate();
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [holds, setHolds] = useState<string[]>([]);
  const [directory, setDirectory] = useState<Directory | null>(null);
  const [settings, setSettings] = useState(defaults);
  const [availableRegions, setAvailableRegions] = useState<Region[]>([]);
  const [planningRegions, setPlanningRegions] = useState<string[]>([]);
  const [selected, select] = useState<string[] | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [locks, setLocks] = useState<Record<string, string>>({});
  const [undoLock, setUndoLock] = useState<Record<string, string> | null>(null);
  const [changing, setChanging] = useState<Need | null>(null);
  const [grouped, setGrouped] = useState<Grouped | null>(null);
  const [choice, setChoice] = useState<RouteKey>('recommended');
  const [review, setReview] = useState<{ quote: Review; basket: Basket; revision: number; id: string; approvalId?: string } | null>(null);
  const [showStale, setShowStale] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const location = useLocation();
  const replan = new URLSearchParams(location.search).has('replan');
  const active = replan ? session : null;
  const activeId = active?.sessionId;
  const activeRevision = active?.revision;
  const title = draft?.name || 'קנייה';
  const needs = active ? active.remaining.lines : draft?.items ?? [];
  const max = mode === 'convenience' ? 1 : settings.max;
  const excluded = excludedStores(policy);
  const selectedStores = (directory?.stores ?? []).filter(store => (selected == null || selected.includes(store.id)) &&
    !excluded.includes(store.id) && !active?.receipts.some(receipt => receipt.storeId === store.id));
  const chosen = grouped ? chooseRoute(grouped.result, choice) : undefined;
  const storeName = (id: string | null) => id == null ? 'קנייה מהרשימה' : directory?.stores.find(store => store.id === id)?.name ?? id;

  useEffect(() => {
    if (!identity || !scope || !online) return;
    const controller = new AbortController();
    void readPolicy(api, scope, draft?.id, controller.signal).then(value => {
      if (!controller.signal.aborted) setPolicy(value);
    }).catch(error => {
      if (!controller.signal.aborted) {
        setPolicy(null);
        setError(friendlyError(error));
      }
    });
    return () => controller.abort();
  }, [api, scope, identity, draft?.id, draft?.revision, online, refresh]);

  useEffect(() => {
    if (!online) return;
    const abort = new AbortController();
    const fetchDirectory = async () => {
      const region = await api.catalog({ operation: 'regions', limit: 100 }, { signal: abort.signal }) as unknown as { regions: Region[] };
      setAvailableRegions(region.regions);
      const target = (planningRegions.length ? planningRegions : regions.length ? regions : region.regions.slice(0, 1).map(row => row.id)).slice(0, 8);
      if (!target.length) return;
      const reply = await api.catalog({ operation: 'stores', regions: target, limit: 100 }, { signal: abort.signal }) as unknown as DirectoryReply;
      if (abort.signal.aborted) return;
      setDirectory({
        release: reply.release_id, cursor: reply.next_cursor,
        stores: reply.stores.flatMap(row => row.id ? [{ id: row.id, name: storeLabel(row.name ?? row.id, dataMode === 'fixture'), address: row.address, region: row.region }] : []),
        unresolved: reply.stores.filter(row => !row.id).length,
      });
    };
    void fetchDirectory().catch(() => { if (!abort.signal.aborted) setError('לא ניתן לטעון את הסניפים כרגע. אפשר לקנות מהרשימה.'); });
    return () => abort.abort();
  }, [api, regions.join('|'), planningRegions.join('|'), online, refresh]);

  useEffect(() => {
    setReview(null);
  }, [draft?.id, draft?.revision, activeId, activeRevision]);

  useEffect(() => {
    if (!directory || !selectedStores.length || !needs.length || !online || identity && !policy) return;
    const abort = new AbortController();
    const calculate = async () => {
      setLoading(true);
      setError('');
      const chosenIds = selectedStores.map(row => row.id);
      if (chosenIds.length > 12) throw new Error('יש לבחור עד 12 סניפים להשוואה.');
      const amount = moneyInput(settings.charges) ?? 0;
      if (!Number.isFinite(amount) || amount > 100_000_000) throw new Error('יש להזין סכום תקין לטרחה.');
      const items = active ? active.remaining.lines.map(asChange) : (draft?.items ?? []).map(fromDraft);
      const proposed = items.map(row => ({ ...row, lockedStoreId: locks[row.id] === '' ? undefined : locks[row.id] ?? row.lockedStoreId }));
      if (proposed.some(row => !Number.isInteger(row.quantity) || row.quantity <= 0)) throw new Error('יש להכריע בכמויות שברשימה לפני השוואה.');
      if (proposed.length > 50) throw new Error('השוואה מאפשרת עד 50 צרכים. אפשר לפצל את הרשימה.');
      const queryRegions = [...new Set(selectedStores.map(row => row.region))];
      const checked = await reviewRequiredPreferences(api, policy, proposed, directory.release, queryRegions, abort.signal);
      if (abort.signal.aborted) return;
      setHolds(checked.held);
      if (active && checked.held.length) throw new Error('יש לברר את הדרישות המחייבות לצרכים שנותרו לפני חישוב תוכנית חדשה.');
      const groups = groupNeeds(checked.rows);
      const request = scopedComparison({
        operation: 'plan_basket', release_id: directory.release,
        regions: queryRegions, store_ids: chosenIds,
        lines: commercialLines(groups), max_stops: max, extra_stop_cost_cents: amount,
        ...(settings.verifiedTerms && { price_basis: 'verified_promotions' as const }),
      }, excluded);
      if (!request) throw new Error('אחד הצרכים משויך לסניף מוחרג או לא זמין. יש לבדוק את בחירת הסניפים.');
      const reply = await api.catalog<Comparison>(request, { signal: abort.signal });
      if (abort.signal.aborted) return;
      if (reply.state === 'review_release') {
        setShowStale(true);
        return;
      }
      setShowStale(false);
      setGrouped({ groups, result: reply });
      setChoice('recommended');
    };
    void calculate().catch(err => { if (!abort.signal.aborted) { setError(friendlyError(err)); setShowStale(Boolean(grouped)); } }).finally(() => {
      if (!abort.signal.aborted) setLoading(false);
    });
    return () => abort.abort();
  }, [api, directory, selected, draft?.id, draft?.revision, draft?.items, activeId, activeRevision, locks, max, settings.charges, settings.verifiedTerms, online, identity, policy]);

  async function preview(key: RouteKey, listOnly = false, order?: string[]) {
    if (loading || waiting) return;
    setError('');
    setLoading(true);
    try {
      const result = grouped?.result;
      const route = result && chooseRoute(result, key);
      if (!listOnly && (showStale || !online || !result?.inputs || !result.approval_id || !route || !grouped)) throw new Error('יש לרענן את ההשוואה ולבדוק את התוצאה החדשה.');
      if (active?.cart?.length) throw new Error('יש לסגור את הביקור או להחזיר את הפריטים בעגלה לפני שינוי ההקצאה.');
      if (identity && !policy) throw new Error('יש לטעון את הדרישות המחייבות מהחשבון לפני אישור.');
      const queryRegions = [...new Set(selectedStores.map(row => row.region))];
      const list = active?.remaining.lines.map(asChange) ?? draft?.items.map(fromDraft) ?? [];
      const validation = listOnly ? await reviewRequiredPreferences(api, policy, list, null, queryRegions) : null;
      if (validation?.held.length) setHolds(validation.held);
      if (active && validation?.held.length) throw new Error('יש לבדוק את הדרישות לקנייה הזו לפני תכנון היתרה.');
      const rows = listOnly ? validation?.rows ?? list : grouped?.groups.flat() ?? [];
      if (!rows.length) throw new Error('יש להוסיף צורך לרשימה לפני תחילת קנייה.');
      if (rows.length > 50) throw new Error('קנייה אחת תומכת בעד 50 צרכים.');
      const id = active?.sessionId ?? (review?.revision === 0 ? review.id : crypto.randomUUID());
      const revision = active?.revision ?? 0;
      const basket = planBasket(listOnly ? [] : selectedStores, listOnly ? max : result?.inputs?.max_stops ?? max, moneyInput(settings.charges) ?? 0, rows);
      if (listOnly) {
        basket.priceMode = 'list_only';
        basket.changes = rows.map(({ lockedStoreId: _locked, ...row }) => row);
      } else if (result?.inputs && result.approval_id) {
        basket.selection = { approvalId: result.approval_id, inputs: result.inputs, route: key };
      }
      if (order) basket.storeOrder = order;
      let quote: Review;
      if (identity && online) {
        // For an already active session, only send explicit changes. The
        // server reconstructs private prices and held allocations at its revision.
        const wire = active ? { ...basket, changes: (basket.changes ?? []).flatMap(row => {
          const previous = active.remaining.lines.find(old => old.id === row.id);
          if (!previous) return [];
          const lockChanged = previous.lockedStoreId !== row.lockedStoreId;
          const requirementsChanged = JSON.stringify(previous.requirements) !== JSON.stringify(row.requirements);
          return lockChanged || requirementsChanged ? [{ id: row.id,
            ...(lockChanged && { lockedStoreId: row.lockedStoreId ?? null }),
            ...(requirementsChanged && { requirements: row.requirements, approval: row.approval }),
          }] : [];
        }) } : basket;
        quote = await api.mutate('purchases', 'preview', { sessionId: id, revision, basket: wire }) as unknown as Review;
        setReview({ quote, basket: wire as Basket, revision, id, approvalId: basket.selection?.approvalId });
      } else if (!identity) {
        const plan = guestPlan(basket, listOnly ? undefined : result, listOnly ? undefined : route);
        quote = { plan, estimate: aggregateEstimate(plan.lines) };
        setReview({ quote, basket, revision, id, approvalId: basket.selection?.approvalId });
      } else {
        throw new Error('אישור תוכנית בחשבון ממתין לחיבור. אפשר להמשיך קנייה שאושרה קודם.');
      }
      setChoice(key);
      if (page !== '/review') navigate('/review' + (replan ? '?replan=1' : ''));
    } catch (err) {
      setError(friendlyError(err));
      if ((err as { status?: number }).status === 409) setShowStale(true);
    } finally { setLoading(false); }
  }

  async function confirm(start: boolean) {
    if (!review || loading || waiting) return;
    setLoading(true);
    setError('');
    try {
      if (!identity && review.basket.selection) {
        if (!online) throw new Error('יש חיבור מחדש לפני אישור הבחירה, או אפשר לפתוח קנייה ללא מחיר.');
        const actual = await api.catalog({ operation: 'plan_basket', ...review.basket.selection.inputs }) as unknown as Comparison;
        if (actual.approval_id !== review.approvalId) {
          setShowStale(true);
          throw new Error('המחירון השתנה. יש לאשר מחדש את ההשוואה המעודכנת.');
        }
      }
      if (identity && scope) {
        const currentPolicy = await readPolicy(api, scope, draft?.id);
        if (currentPolicy.revision !== policy?.revision) {
          setPolicy(currentPolicy);
          setShowStale(true);
          throw new Error('העדפות החשבון השתנו. יש לסקור מחדש את הקנייה.');
        }
      }
      await onConfirm(review.id, review.revision, review.basket, review.quote, start);
    } catch (err) { setError(friendlyError(err)); } finally { setLoading(false); }
  }

  const refreshButton = <Button tone="quiet" onClick={() => { setRefresh(value => value + 1); setShowStale(true); setReview(null); }}>רענון מחירים</Button>;
  const notice = <>
    {remoteNotice}
    {error && <Notice tone="error">{error}</Notice>}
    {!!holds.length && <Notice tone="warning">הדרישות המחייבות טרם אומתו עבור {holds.join(', ')}. הצרכים נשארים פתוחים ללא מחיר.</Notice>}
    {(!online || showStale) && <Notice tone="warning">{!online ? 'אין חיבור לרשת. אפשר להמשיך מהרשימה.' : 'ההשוואה שמורה מהבדיקה הקודמת. יש לרענן לפני אישור.'}{online && refreshButton}</Notice>}
  </>;
  if (page === '/review') {
    if (!review) return <Page><TopBar title="סקירת התוכנית" back="/compare"/>{notice}<Notice>פתחו השוואה כדי לסקור תוכנית עדכנית.</Notice><ButtonLink to="/compare">להשוואה</ButtonLink></Page>;
    return <div className="shopping-review-wrap">{notice}
      <ReviewPanel back={replan ? '/plan?replan=1' : '/plan'} quote={review.quote} name={storeName} title={title} id={review.id} onOrder={ids => void preview(choice, !review.basket.selection, ids)} onConfirm={value => void confirm(value)}
        partial={review.quote.estimate.totalCents === null} waiting={loading || waiting || Boolean(online && showStale && review.basket.selection)} date={grouped?.result.as_of}/>
    </div>;
  }

  const full = grouped?.result.single_store_options?.filter(route => route.complete).sort((a, b) => (a.product_estimate_cents ?? Infinity) - (b.product_estimate_cents ?? Infinity)) ?? [];
  const partial = grouped?.result.single_store_options?.filter(route => !route.complete) ?? [];
  const display = page === '/plan' ? chosen : grouped?.result.recommended;
  const routeContent = display && grouped ? <>
    <div className={page === '/plan' ? 'shopping-review-price shopping-bordered' : 'shopping-editorial'}>
      <div className="shopping-between">
        <div><span className="shopping-hero-money"><Money cents={estimateValue(display)}/></span> <strong>{page === '/plan' ? 'למוצרים' : storeTitle(display.store_ids, storeName)}</strong></div>
        <Coverage {...coverageOf(display, grouped.groups)}/>
      </div>
      {(!display.complete || showStale || !online) && <p className="subtle">{display.complete ? 'אומדן שמור' : 'אומדן חלקי · מחירים חסרים לא נכללים בסכום'}</p>}
      {page === '/compare' && mode === 'convenience' && display.complete && !showStale && online && grouped.result.best_complete_split && <p className="shopping-green-text">אפשר לבדוק את אותו סל בפיצול.</p>}
      {mode === 'split' && display.additional_stop_cost_cents > 0 && <div className="subtle shopping-between"><span>שקלול טרחה על עצירות נוספות</span><Money cents={display.additional_stop_cost_cents}/></div>}
      {mode === 'split' && choice === 'recommended' && grouped.result.savings && display.complete && !showStale && online && <p className="shopping-green-text">
        {grouped.result.savings.shelf_cents < 0 ? 'תוספת מחיר מדף מול סניף אחד ' : 'הפרש מחיר מדף מול סניף אחד '}<strong><Money cents={Math.abs(grouped.result.savings.shelf_cents)}/></strong></p>}
      {grouped.result.optimization?.optimality === 'best_found' && <p className="subtle">האפשרות הטובה ביותר שנמצאה בחיפוש שבוצע.</p>}
      <details className="shopping-route-basis"><summary>לפי מה הושווה?</summary><p>אומדן לפי מחירון שפורסם ב־{localDate(grouped.result.generated_at)}. הכיסוי מתייחס למחירונים, וזמינות המדף עשויה להשתנות.</p></details>
    </div>
    {page === '/compare' && <>
      {mode === 'split' ? <div className="shopping-section">
        <h2>השוואה לפי מספר הסניפים</h2>
        <div className="shopping-paper">{Object.entries(grouped.result.best_by_stop_count ?? {}).map(([stops, route]) => route && (
          <OfferRow key={stops} route={route} name={storeName} groups={grouped.groups} onReview={() => void preview({ stopCount: Number(stops) })}/>
        ))}</div>
      </div> : <>
        {full.length > 0 && <div className="shopping-section"><h2>מחיר לכל הצרכים</h2><div className="shopping-paper">
          {full.map((route, index) => <OfferRow key={route.store_ids[0]} route={route} name={storeName} groups={grouped.groups} first={index === 0}
            onReview={() => void preview({ storeId: route.store_ids[0] })}/>)}
        </div></div>}
        {partial.length > 0 && <div className="shopping-section"><h2>מחירים לחלק מהצרכים</h2><div className="shopping-paper">
          {partial.map(route => <OfferRow key={route.store_ids[0]} route={route} name={storeName} groups={grouped.groups}
            onReview={() => void preview({ storeId: route.store_ids[0] })}/>)}
        </div></div>}
      </>}
      <ButtonLink to="/plan" tone="secondary">לעריכת התוכנית</ButtonLink>
    </>}
    {page === '/plan' && <>
      {mode === 'split' && Object.values(grouped.result.best_by_stop_count ?? {}).filter(Boolean).length > 1 && <details className="shopping-options"><summary>בחירת מספר עצירות להשוואה</summary><div className="shopping-pills" aria-label="אפשרויות לפי מספר עצירות">
        <button aria-pressed={choice === 'recommended'} onClick={() => setChoice('recommended')}>מומלץ</button>
        {Object.entries(grouped.result.best_by_stop_count ?? {}).map(([stops, route]) => route && <button key={stops} aria-pressed={typeof choice === 'object' && 'stopCount' in choice && choice.stopCount === Number(stops)}
          onClick={() => setChoice({ stopCount: Number(stops) })}>{stops} עצירות · <Money cents={estimateValue(route)}/></button>)}
      </div></details>}
      {display.store_ids.map(store => {
        const values = valuesFor(display, grouped.groups).filter(value => value.store === store);
        return <section className="shopping-allocation" key={store}>
          <header className="shopping-between"><div><h2>{storeName(store)}</h2><span className="subtle">{values.length} צרכים מוקצים</span></div>
            <strong><Money cents={values.length && values.every(row => row.amount != null) ? values.reduce((sum, row) => sum + (row.amount ?? 0), 0) : null}/></strong></header>
          {values.map(({ need, amount }) => <div className="shopping-line shopping-between" key={need.id}><div className="shopping-identity"><ProductThumb name={need.name}/><div><strong>{need.name}</strong><div className="subtle">{formatQuantity(need)}{locks[need.id] && ' · משויך ידנית'}</div></div></div>
            <div className="shopping-row-actions"><strong><Money cents={amount}/></strong><button className="shopping-icon" type="button" aria-label={'שינוי שיוך של ' + need.name} onClick={() => setChanging(need)}><Icon name="swap_horiz"/></button></div></div>)}
        </section>;
      })}
      {Boolean(display.missing.length) && <Notice tone="warning">
        <strong>צרכים שנשארו פתוחים</strong>
        <ul>{display.missing.flatMap(value => grouped.groups[value.line_index] ?? []).map(need => <li key={need.id}>{need.name} · אין מחיר</li>)}</ul>
      </Notice>}
      {undoLock && <Button tone="quiet" onClick={() => { setLocks(undoLock); setUndoLock(null); }}>ביטול השיוך האחרון</Button>}
    </>}
  </> : null;

  return <Page className={'shopping-page' + (page === '/plan' ? ' shopping-task-page' : '')}>
    <TopBar title={page === '/compare' ? undefined : 'תכנון הקנייה'} back={page === '/plan' ? '/compare' : undefined} brand={page === '/compare'}>
      {page === '/compare' && <button className="shopping-text-btn" type="button" onClick={() => setSettingsOpen(true)}><Icon name="storefront"/> בחירת סניפים</button>}
    </TopBar>
    <div className="shopping-stack">
      {page === '/compare' && <div><h1>השוואת הקנייה</h1><p className="subtle">{title} · {needs.length} צרכים · {selectedStores.length} סניפים שנבחרו</p></div>}
      {notice}
      <div className={page === '/plan' ? 'shopping-plan-controls' : undefined}>
        <ModeControl value={mode} set={setMode} split={settings.max}/>
        {page === '/plan' && <Button tone="secondary" onClick={() => setSettingsOpen(true)}><Icon name="tune"/> עד {max} עצירות</Button>}
      </div>
      {loading && <p role="status">בודקים את המחירונים…</p>}
      {routeContent}
      {!routeContent && !loading && online && <Notice>{needs.length ? 'בחרו סניפים כדי לבדוק מחירים וכיסוי.' : 'הוסיפו מוצרים לרשימה כדי להשוות את הקנייה.'}</Notice>}
      {needs.length > 0 ? <Button tone="secondary" disabled={loading || waiting} onClick={() => void preview('recommended', true)}>קנייה מהרשימה ללא מחירון</Button>
        : <ButtonLink to="/lists">לרשימות</ButtonLink>}
    </div>
    {page === '/plan' && display && <div className="action-bar shopping-actions"><Button disabled={loading || waiting || !online || showStale} onClick={() => void preview(choice)}>לסקירת התוכנית</Button></div>}
    {settingsOpen && <Sheet title="סניפים והעדפות לקנייה" onClose={() => setSettingsOpen(false)}>
      <div className="shopping-stack">
        {!!availableRegions.length && <label>אזור<select value={planningRegions[0] ?? regions[0] ?? availableRegions[0].id} onChange={e => { setPlanningRegions([e.target.value]); select(null); setDirectory(null); setGrouped(null); setLocks({}); }}>
          {availableRegions.map(region => <option key={region.id} value={region.id}>{region.label ?? region.name ?? region.id}</option>)}
        </select></label>}
        <fieldset className="shopping-fieldset"><legend>מחירונים לסניפים</legend>
          {selected === null && selectedStores.length > 12 && <Notice>יש לבחור עד 12 סניפים.</Notice>}
          {selectedStores.length > 1 && <Button tone="quiet" onClick={() => { select([]); setGrouped(null); }}>ניקוי הבחירה</Button>}
          {(directory?.stores ?? []).map(store => <label className="shopping-check-label" key={store.id}>
            <input type="checkbox" checked={selectedStores.some(row => row.id === store.id)} disabled={excluded.includes(store.id) || active?.receipts.some(receipt => receipt.storeId === store.id)}
              onChange={event => { select(event.target.checked ? [...selectedStores.map(row => row.id), store.id] : selectedStores.filter(row => row.id !== store.id).map(row => row.id)); setGrouped(null); }}/>
            <span>{store.name}{store.address && <small className="subtle"> · {store.address}</small>}{excluded.includes(store.id) && <small className="subtle"> · סניף מוחרג</small>}</span>
          </label>)}
          {Boolean(directory?.unresolved) && <p className="subtle">כמה סניפים עדיין ממתינים לאימות זהות ולכן אינם זמינים לבחירה.</p>}
          {directory?.cursor && <Button tone="quiet" onClick={async () => {
            try {
              const reply = await api.catalog({ operation: 'stores', regions: planningRegions.length ? planningRegions : regions.length ? regions : availableRegions.slice(0,1).map(row=>row.id), limit: 100, cursor: directory.cursor! }) as unknown as DirectoryReply;
              if (reply.release_id !== directory.release) { setRefresh(value => value + 1); return; }
              setDirectory({ ...directory, cursor: reply.next_cursor, stores: [...directory.stores, ...reply.stores.flatMap(row => row.id ? [{ id: row.id, name: storeLabel(row.name ?? row.id, dataMode === 'fixture'), address: row.address, region: row.region }] : [])], unresolved: directory.unresolved + reply.stores.filter(row => !row.id).length });
            } catch (err) { setError(friendlyError(err)); }
          }}>הצגת סניפים נוספים</Button>}
        </fieldset>
        <label>מספר עצירות מרבי בפיצול<select value={settings.max} onChange={event => { setSettings({ ...settings, max: Number(event.target.value) }); setGrouped(null); }}>
          {[1,2,3].map(number => <option key={number} value={number}>{number}</option>)}
        </select></label>
        <label>שקלול טרחה לעצירה נוספת (₪)<input dir="ltr" inputMode="decimal" value={settings.charges} onChange={event => { setSettings({ ...settings, charges: event.target.value }); setGrouped(null); }}/></label>
        {identity && <label className="shopping-check-label"><input type="checkbox" checked={settings.verifiedTerms} onChange={event => { setSettings({ ...settings, verifiedTerms: event.target.checked }); setGrouped(null); }}/> לכלול מבצעים ציבוריים מאומתים</label>}
        <Button onClick={() => setSettingsOpen(false)}>לבדיקת הסניפים</Button>
      </div>
    </Sheet>}
    {changing && <Sheet title={'שיוך ' + changing.name} onClose={() => setChanging(null)}>
      <div className="shopping-stack">
        <Button tone="secondary" onClick={() => { setUndoLock(locks); setLocks({ ...locks, [changing.id]: '' }); setChanging(null); setGrouped(null); }}>בחירה לפי ההשוואה</Button>
        {selectedStores.map(store => <Button key={store.id} tone="secondary" onClick={() => { setUndoLock(locks); setLocks({ ...locks, [changing.id]: store.id }); setChanging(null); setGrouped(null); }}>{store.name}</Button>)}
      </div>
    </Sheet>}
  </Page>;
}
