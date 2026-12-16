import { RouteCosts } from './RouteCosts';
import { regionLabel } from '../lists/nearby-region';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useApp } from '../app';
import { excludedStores, readPolicy, reviewRequiredPreferences } from './preferences';
import { asChange, declaredStoreMemberships, friendlyError, fromDraft, pendingCondition, usePlanningQuote } from './planning-quote';
export { friendlyError, storeLabel } from './planning-quote';
import { Button, ButtonLink, Card, Icon, Money, Notice, Page, ProductThumb, Sheet, TopBar } from '../ui';
import { aggregateEstimate, chooseRoute, guestPlan, moneyInput, planBasket } from './model';
import type { Basket, Comparison, Need, Review, Route, RouteKey, Session } from './model';

export type Confirm = (id: string, revision: number, basket: Basket, quote: Review, start: boolean) => Promise<void>;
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

function ReviewPanel({ quote, name, title, onOrder, onConfirm, partial, waiting, date, id, back, comparison }: {
  quote: Review; name: (id: string | null) => string; title: string; onOrder: (ids: string[]) => void;
  onConfirm: (start: boolean) => void; partial: boolean; waiting: boolean; date?: string; id: string; back: string;
  comparison?: Comparison;
}) {
  const [accepted, setAccepted] = useState(false);
  const { plan, estimate } = quote;
  const order = plan.storeOrder.length ? plan.storeOrder : [null];
  const missing = plan.lines.filter(row => row.estimateCents === null);
  const baseline = comparison?.best_complete_single?.shelf_total_cents;
  const savings = comparison?.savings;
  const showSavings = !partial && baseline != null && savings && savings.shelf_cents !== 0 &&
    comparison?.release_id === plan.releaseId && comparison?.recommended?.product_estimate_cents === estimate.totalCents;
  return <Page className="shopping-page shopping-task-page">
    <TopBar title="סקירת התוכנית" back={back}/>
    <div className="shopping-stack">
      <Card className="shopping-review-price">
        <div className="shopping-between">
          <div><span className="shopping-hero-money"><Money cents={estimate.totalCents ?? estimate.knownSubtotalCents}/></span> <span className="subtle">{partial ? 'אומדן חלקי' : 'אומדן מוצרים'}</span></div>
          <Coverage count={estimate.priced} total={estimate.lines}/>
        </div>
        <div className="subtle">{title} · {date ? localDate(date) : 'קנייה ללא מחירון מאומת'}</div>
        {showSavings && <p className={savings.shelf_cents > 0 ? 'shopping-green-text' : 'subtle'}>
          {savings.shelf_cents > 0 ? 'חיסכון משוער במחיר המדף' : 'תוספת משוערת למחיר המדף'} <Money cents={Math.abs(savings.shelf_cents)}/> מול סניף אחד (<Money cents={baseline}/>) · {order.length} עצירות
        </p>}
        {Boolean(comparison?.recommended?.additional_stop_cost_cents) && <p className="subtle">טרחה בנפרד ממחיר המוצרים <Money cents={comparison?.recommended?.additional_stop_cost_cents}/></p>}
        {estimate.promotionExplanation?.text && <p>{estimate.promotionExplanation.text}</p>}
        <p>האישור שומר עותק מתוארך של התוכנית.</p>
      </Card>
      <div className="shopping-between"><h2>סדר העצירות</h2>{order.length > 1 && <span className="shopping-green-text">בחירת סניף ראשון</span>}</div>
      {order.map((store, index) => {
        const lines = plan.lines.filter(row => row.storeId === store || !row.storeId && !store);
        const subtotal = aggregateEstimate(lines);
        return <Card key={store ?? 'manual'} className="shopping-stop-review">
          <div className="shopping-between"><div><span className="shopping-tag shopping-positive">{index === 0 ? 'מתחילים כאן' : 'בהמשך'}</span> <strong>{name(store)}</strong></div><strong><Money cents={subtotal.totalCents ?? subtotal.knownSubtotalCents}/></strong></div>
          {!!lines.length && <p className="subtle">{lines.length} צרכים · {lines.map((row, i) => <span key={row.id}>
            {i > 0 && ', '}{row.name} ({formatQuantity(row)})
          </span>)}</p>}
          {!!lines.length && <details className="shopping-rule">
            <summary>פירוט מוצרים וכמויות</summary>
            <div className="shopping-detail-lines">{lines.map(row => <div className="shopping-between" key={row.id}>
              <span>{row.name} · {formatQuantity(row)}</span><Money cents={row.estimateCents}/>
            </div>)}</div>
          </details>}
          {index > 0 && store && <Button tone="quiet" disabled={waiting} onClick={() => onOrder([store, ...plan.storeOrder.filter(id => id !== store)])}>להתחיל בסניף זה</Button>}
        </Card>;
      })}
      {partial && <Notice tone="warning">
        <strong>הכיסוי חלקי</strong>
        {missing.length > 0 && <p>{missing.map(row => row.name).join(', ')} יישארו ללא מחיר.</p>}
        <label className="shopping-check-label"><input type="checkbox" checked={accepted} onChange={event => setAccepted(event.target.checked)}/> להמשיך עם הצרכים הפתוחים</label>
      </Notice>}
      <details className="shopping-rule"><summary>על מה מבוסס האומדן?</summary><p>המחירים והכמויות שנבדקו בסניפים שנבחרו. זמינות במחירון אינה מעידה על מלאי.</p>{Boolean(quote.lostPromotions?.length) && <p>חלק מתנאי המבצע אינם תקפים בתוכנית הזו.</p>}</details>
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
  const { api, actorKey, draft, regions, identity, scope, online, mode, setMode } = useApp();
  const navigate = useNavigate();
  const [branchSearch, setBranchSearch] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  type ScopeChange = { stores: string[] } | { regions: string[] };
  const [pendingScope, setPendingScope] = useState<ScopeChange | null>(null);
  const [locks, setLocks] = useState<Record<string, string>>({});
  const [undoLock, setUndoLock] = useState<Record<string, string> | null>(null);
  const [changing, setChanging] = useState<Need | null>(null);
  const [choice, setChoice] = useState<RouteKey>('recommended');
  const [review, setReview] = useState<{ quote: Review; basket: Basket; revision: number; id: string; approvalId?: string } | null>(null);
  const [reviewStale, setReviewStale] = useState(false);
  const [error, setError] = useState('');
  const [budgetEntry, setBudgetEntry] = useState<{ key: string; value: string }>();
  const [previewBusy, setPreviewBusy] = useState(false);
  const inFlight = useRef(false);
  const location = useLocation();
  const replan = new URLSearchParams(location.search).has('replan');
  const active = replan ? session : null;
  const activeId = active?.sessionId;
  const activeRevision = active?.revision;
  const title = draft?.name || 'קנייה';
  const pending = active || replan ? [] : draft?.items.filter(pendingCondition) ?? [];
  const needs = active ? active.remaining.lines : replan ? [] : draft?.items.filter(row => !pendingCondition(row)) ?? [];
  const privateCartReview = Boolean(identity && active?.cart?.length && active.remaining.settings.stores.length);
  const quote = usePlanningQuote({ active, enabled: !replan || Boolean(active), directoryOnly: privateCartReview, locks });
  const { policy, grouped, settings, max, directory, selectedStores, availableRegions, planningRegions, selected, holds } = quote;
  function conflictingNeeds(change: ScopeChange) {
    return needs.filter(row => {
      const store = locks[row.id] ?? active?.remaining.lines.find(line => line.id === row.id)?.lockedStoreId;
      return store && ('regions' in change || !change.stores.includes(store));
    });
  }
  function changeScope(change: ScopeChange, release = false) {
    const affected = conflictingNeeds(change);
    if (affected.length && !release) {
      setPendingScope(change);
      return;
    }
    if (affected.length) {
      const next = { ...locks };
      for (const row of affected) next[row.id] = '';
      setLocks(next);
    }
    setUndoLock(null);
    setPendingScope(null);
    if ('regions' in change) { setBranchSearch(''); quote.setRegions(change.regions); }
    else quote.setStores(change.stores);
  }
  function closeSettings() {
    setBranchSearch('');
    setPendingScope(null);
    setSettingsOpen(false);
  }
  const loading = quote.loading || previewBusy;
  const showStale = quote.stale || reviewStale;
  const excluded = excludedStores(policy);
  const filter = excluded.length && settingsOpen ? branchSearch.trim().toLowerCase() : '';
  const branches = (directory?.stores ?? []).filter(store =>
    !filter || [store.name, store.address].some(field => field?.toLowerCase().includes(filter)));
  const chosen = grouped ? chooseRoute(grouped.result, choice) : undefined;
  const declaredMemberships = declaredStoreMemberships(policy, selectedStores);
  const pricingPath = (path: string) => path + location.search;
  const storeName = (id: string | null) => id == null ? 'קנייה מהרשימה' : directory?.stores.find(store => store.id === id)?.name ?? id;

  useEffect(() => {
    setReview(null);
    setReviewStale(false);
  }, [draft?.id, draft?.revision, activeId, activeRevision]);

  useEffect(() => {
    setChoice('recommended');
  }, [grouped]);

  async function preview(key: RouteKey, listOnly = false, order?: string[]) {
    if (loading || waiting || inFlight.current || replan && !active) return;
    inFlight.current = true;
    setError('');
    setPreviewBusy(true);
    try {
      const result = grouped?.result;
      const route = result && chooseRoute(result, key);
      if (!listOnly && !privateCartReview && (showStale || !online || !result?.inputs || !result.approval_id || !route || !grouped)) throw new Error('יש לרענן את ההשוואה ולבדוק את התוצאה החדשה.');
      if (active?.cart?.length && (!privateCartReview || listOnly)) throw new Error('יש לסגור את הביקור או להחזיר את הפריטים בעגלה לפני שינוי ההקצאה.');
      if (privateCartReview) {
        if (!online || !directory?.release) throw new Error('יש להתחבר ולרענן את המחירים לפני חישוב היתרה.');
        if (selectedStores.length > max || active?.cart?.some(pick => !selectedStores.some(store => store.id === pick.storeId))) {
          throw new Error('בחרו עד מגבלת העצירות וודאו שהסניפים שבהם נאספו פריטים עדיין נבחרו.');
        }
      }
      if (identity && !policy) throw new Error('יש לטעון את הדרישות המחייבות מהחשבון לפני אישור.');
      const queryRegions = [...new Set(selectedStores.map(row => row.region))];
      const list = active?.remaining.lines.map(asChange) ?? draft?.items.filter(row => !pendingCondition(row)).map(fromDraft) ?? [];
      const open = privateCartReview ? list.filter(row => (active?.cart?.find(pick => pick.id === row.id)?.quantity ?? 0) < row.quantity) : list;
      const validation = listOnly || privateCartReview
        ? await reviewRequiredPreferences(api, policy, open, privateCartReview ? directory?.release ?? null : null, queryRegions) : null;
      if (active && validation?.held.length) throw new Error('יש לבדוק את הדרישות לקנייה הזו לפני תכנון היתרה.');
      const rows = validation?.rows ?? grouped?.groups.flat() ?? [];
      if (!rows.length) throw new Error('יש להוסיף צורך לרשימה לפני תחילת קנייה.');
      if (rows.length > 50) throw new Error('קנייה אחת תומכת בעד 50 צרכים.');
      const id = active?.sessionId ?? (review?.revision === 0 ? review.id : crypto.randomUUID());
      const revision = active?.revision ?? 0;
      const basket = planBasket(listOnly ? [] : selectedStores, listOnly ? max : result?.inputs?.max_stops ?? max, moneyInput(settings.charges) ?? 0, rows);
      if (identity && !listOnly && settings.applyLoyalty && declaredMemberships.length > 0) {
        basket.settings = { ...basket.settings!, clubMemberships: declaredMemberships } as NonNullable<Basket['settings']>;
      }
      if (listOnly) {
        basket.priceMode = 'list_only';
        basket.changes = rows.map(({ lockedStoreId: _locked, ...row }) => row);
      } else if (!privateCartReview && result?.inputs && result.approval_id) {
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
      if (page !== '/review') navigate(pricingPath('/review'));
    } catch (err) {
      setError(friendlyError(err));
      if ((err as { status?: number }).status === 409) setReviewStale(true);
    } finally { inFlight.current = false; setPreviewBusy(false); }
  }

  async function confirm(start: boolean) {
    if (!review || loading || waiting || inFlight.current || replan && !active) return;
    inFlight.current = true;
    setPreviewBusy(true);
    setError('');
    try {
      if (!identity && review.basket.selection) {
        if (!online) throw new Error('יש חיבור מחדש לפני אישור הבחירה, או אפשר לפתוח קנייה ללא מחיר.');
        const actual = await api.catalog({ operation: 'plan_basket', ...review.basket.selection.inputs }) as unknown as Comparison;
        if (actual.approval_id !== review.approvalId) {
          setReviewStale(true);
          throw new Error('המחירון השתנה. יש לאשר מחדש את ההשוואה המעודכנת.');
        }
      }
      if (identity && scope) {
        const currentPolicy = await readPolicy(api, scope, draft?.id);
        if (currentPolicy.revision !== policy?.revision) {
          setReviewStale(true);
          throw new Error('העדפות החשבון השתנו. יש לסקור מחדש את הקנייה.');
        }
      }
      await onConfirm(review.id, review.revision, review.basket, review.quote, start);
    } catch (err) { setError(friendlyError(err)); } finally { inFlight.current = false; setPreviewBusy(false); }
  }

  const refreshButton = <Button tone="quiet" disabled={loading || waiting || quote.retryAfterSeconds > 0} onClick={() => {
    setError('');
    setReviewStale(false);
    setReview(null);
    quote.retry();
  }}>רענון מחירים</Button>;
  const notice = <>
    {remoteNotice}
    {!!pending.length && <Notice>צרכים מותנים מחוץ לתוכנית · {pending.map(row => row.name).join(', ')}
      <ButtonLink tone="secondary" to="/clarify">בדיקת התנאים</ButtonLink>
    </Notice>}
    {(error || quote.error) && <Notice tone="error">{error || quote.error}</Notice>}
    {!!holds.length && <Notice tone="warning">הדרישות המחייבות טרם אומתו עבור {holds.join(', ')}. הצרכים נשארים פתוחים ללא מחיר.</Notice>}
    {!online && <Notice tone="warning">אין חיבור לרשת. אפשר להמשיך מהרשימה.</Notice>}
    {online && showStale && grouped && <Notice tone="warning">ההשוואה שמורה מהבדיקה הקודמת. יש לרענן לפני אישור.</Notice>}
    {online && (error || quote.error || showStale) && <>
      {quote.retryAfterSeconds > 0 && <p className="subtle" role="status">אפשר לנסות שוב בעוד {quote.retryAfterSeconds} שניות.</p>}
      {refreshButton}
    </>}
    {replan && !active && <Notice tone="warning">הקנייה הפעילה טרם זמינה. אפשר לחזור למסך הקנייה ולפתוח אותה מחדש.</Notice>}
  </>;
  if (page === '/review') {
    if (!review) return <Page><TopBar title="סקירת התוכנית" back={pricingPath('/compare')}/>{notice}<Notice>פתחו השוואה כדי לסקור תוכנית עדכנית.</Notice><ButtonLink to={pricingPath('/compare')}>להשוואה</ButtonLink></Page>;
    return <div className="shopping-review-wrap">{notice}
      <ReviewPanel key={review.id + (review.quote.token ?? review.approvalId ?? '') + review.quote.plan.storeOrder.join('|')}
        comparison={review.basket.selection?.route === 'recommended' && review.approvalId === grouped?.result.approval_id ? grouped?.result : undefined}
        back={pricingPath('/plan')} quote={review.quote} name={storeName} title={title} id={review.id} onOrder={ids => void preview(choice, review.basket.priceMode === 'list_only', ids)} onConfirm={value => void confirm(value)}
        partial={review.quote.estimate.totalCents === null} waiting={loading || waiting || Boolean(online && showStale && review.basket.selection)} date={grouped?.result.as_of}/>
    </div>;
  }

  const full = grouped?.result.single_store_options?.filter(route => route.complete).sort((a, b) => (a.product_estimate_cents ?? Infinity) - (b.product_estimate_cents ?? Infinity)) ?? [];
  const partial = grouped?.result.single_store_options?.filter(route => !route.complete) ?? [];
  const display = page === '/plan' ? chosen : grouped?.result.recommended;
  const budgetKey = JSON.stringify([actorKey, activeId, draft?.id]);
  const budget = budgetEntry?.key === budgetKey ? budgetEntry.value : '';
  const limit = moneyInput(budget);
  const estimate = estimateValue(display);
  const routeContent = display && grouped ? <>
    <div className={page === '/plan' ? 'shopping-review-price shopping-bordered' : 'shopping-editorial'}>
      <div className="shopping-between">
        <div><span className="shopping-hero-money"><Money cents={estimateValue(display)}/></span> <strong>{page === '/plan' ? 'למוצרים' : storeTitle(display.store_ids, storeName)}</strong></div>
        <Coverage {...coverageOf(display, grouped.groups)}/>
      </div>
      {limit !== null && Number.isSafeInteger(limit) && estimate !== null && (
        estimate > limit ? <Notice tone="warning">חריגה מתקציב המוצרים <Money cents={estimate - limit}/></Notice>
          : display.complete ? <p className="subtle">יתרה בתקציב המוצרים <Money cents={limit - estimate}/></p>
          : <Notice>הכיסוי חלקי. אי אפשר לקבוע אם הסל עומד בתקציב.</Notice>
      )}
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
        <RouteCosts plan={grouped.result} key={budgetKey + grouped.result.approval_id} routes={Object.values(grouped.result.best_by_stop_count ?? {}).filter((route): route is Route => !!route?.complete)}
          name={storeName} disabled={loading || waiting || !online || showStale} select={(stopCount,order) => void preview({ stopCount }, false, order)}/>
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
      <ButtonLink to={pricingPath('/plan')} tone="secondary">לעריכת התוכנית</ButtonLink>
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
    <TopBar title={page === '/compare' ? undefined : 'תכנון הקנייה'} back={page === '/plan' ? pricingPath('/compare') : undefined} brand={page === '/compare'}>
      {page === '/compare' && <button className="shopping-text-btn" type="button" onClick={() => setSettingsOpen(true)}><Icon name="storefront"/> בחירת סניפים</button>}
    </TopBar>
    <div className="shopping-stack">
      {page === '/compare' && <div><h1>השוואת הקנייה</h1><p className="subtle">{title} · {needs.length} צרכים · {selectedStores.length === 1 ? 'סניף אחד נבחר' : `${selectedStores.length} סניפים שנבחרו`}</p></div>}
      {notice}
      {directory?.coverageNotice && <Notice tone="warning">{directory.coverageNotice}</Notice>}
      <div className={page === '/plan' ? 'shopping-plan-controls' : undefined}>
        <ModeControl value={mode} set={setMode} split={settings.max}/>
        {page === '/plan' && <Button tone="secondary" onClick={() => setSettingsOpen(true)}><Icon name="tune"/> עד {max} עצירות</Button>}
      </div>
      {loading && <p role="status">בודקים את המחירונים…</p>}
      {routeContent}
      {!routeContent && !loading && online && !privateCartReview && <Notice>{needs.length ? 'בחרו סניפים כדי לבדוק מחירים וכיסוי.' : 'הוסיפו מוצרים לרשימה כדי להשוות את הקנייה.'}</Notice>}
      {privateCartReview ? <>
        <Notice>הפריטים שכבר אספתם נשארים בעגלה ובאותו סניף. בחשבון נחשב מחדש את הפריטים שטרם נאספו.</Notice>
        <Button disabled={loading || waiting || !online} onClick={() => void preview('recommended')}>סקירת היתרה עם העגלה הקיימת</Button>
      </> : needs.length > 0 ? <Button tone="secondary" disabled={loading || waiting} onClick={() => void preview('recommended', true)}>קנייה מהרשימה ללא מחירון</Button>
        : <ButtonLink to="/lists">לרשימות</ButtonLink>}
    </div>
    {page === '/plan' && display && <div className="action-bar shopping-actions"><Button disabled={loading || waiting || !online || showStale} onClick={() => void preview(choice)}>לסקירת התוכנית</Button></div>}
    {settingsOpen && <Sheet title="סניפים והעדפות לקנייה" onClose={closeSettings}>
      <div className="shopping-stack">
        {!!availableRegions.length && <label>אזור<select value={planningRegions[0] ?? regions[0] ?? ''} onChange={e => { changeScope({regions: e.target.value ? [e.target.value] : []}); }}>
          <option value="">בחירת אזור קנייה</option>
          {availableRegions.map(region => <option key={region.id} value={region.id}>{regionLabel(region)}</option>)}
        </select></label>}
        <fieldset className="shopping-fieldset"><legend>מחירונים לסניפים</legend>
          {selected === null && selectedStores.length > 12 && <Notice>יש לבחור עד 12 סניפים.</Notice>}
          {selectedStores.length > 1 && <Button tone="quiet" onClick={() => { changeScope({stores: []}); }}>ניקוי הבחירה</Button>}
          {excluded.length > 0 && <label>חיפוש בסניפים שנטענו<input type="search" value={branchSearch}
            onChange={event => setBranchSearch(event.target.value)}/></label>}
          {filter && !branches.length && <p role="status">לא נמצא סניף מתאים ברשימה שנטענה.</p>}
          {branches.map(store => <label className="shopping-check-label" key={store.id}>
            <input type="checkbox" checked={selectedStores.some(row => row.id === store.id)} disabled={active?.receipts.some(receipt => receipt.storeId === store.id)}
              onChange={event => { changeScope({ stores: event.target.checked ? [...selectedStores.map(row => row.id), store.id] : selectedStores.filter(row => row.id !== store.id).map(row => row.id) }); }}/>
            <span>{store.name}{store.address && <small className="subtle"> · {store.address}</small>}{excluded.includes(store.id) && <small className="subtle"> · סניף מוחרג · סימון מאשר הכללה בקנייה הזו בלבד</small>}</span>
          </label>)}
          {Boolean(directory?.unresolved) && <p className="subtle">כמה סניפים עדיין ממתינים לאימות זהות ולכן אינם זמינים לבחירה.</p>}
          {directory?.cursor && <Button tone="quiet" disabled={loading || quote.retryAfterSeconds > 0} onClick={() => void quote.moreStores()}>הצגת סניפים נוספים</Button>}
        </fieldset>
        <label>מספר עצירות מרבי בפיצול<select value={settings.max} onChange={event => { quote.setSettings({ ...settings, max: Number(event.target.value) }); }}>
          {[1,2,3].map(number => <option key={number} value={number}>{number}</option>)}
        </select></label>
        <label>תקציב למוצרים בלבד (₪)<input dir="ltr" inputMode="decimal" value={budget}
          onChange={event => setBudgetEntry({ key: budgetKey, value: event.target.value })} /></label>
        {limit !== null && !Number.isSafeInteger(limit) && <Notice tone="error">יש להזין תקציב תקין.</Notice>}
        <label>שקלול טרחה לעצירה נוספת (₪)<input dir="ltr" inputMode="decimal" value={settings.charges} onChange={event => { quote.setSettings({ ...settings, charges: event.target.value }); }}/></label>
        {identity && <>
          <label className="shopping-check-label"><input type="checkbox" checked={settings.verifiedTerms}
            onChange={event => quote.setSettings({ ...settings, verifiedTerms: event.target.checked })}/> לכלול מבצעים ציבוריים מאומתים</label>
          <label className="shopping-check-label"><input type="checkbox" checked={settings.applyLoyalty && declaredMemberships.length > 0}
            disabled={!declaredMemberships.length} onChange={event => quote.setSettings({ ...settings, applyLoyalty: event.target.checked, loyaltyRevision: policy?.revision })}/>
            לבדוק מבצעים לפי החברות שהצהרתי עליה</label>
          <p className="subtle">{declaredMemberships.length ? 'התנאים נבדקים בסקירה לחשבון, לפי הסניף והכמות. התשלום הסופי נקבע בקופה.'
            : 'לא נמצאה חברות מוצהרת שמתאימה לסניפים שנבחרו.'}</p>
        </>}
        {pendingScope ? <>
          <Notice tone="warning">שינוי הסניפים מתנגש עם השיוך של {conflictingNeeds(pendingScope).map(row => row.name).join(', ')}. בחירת המוצרים תישמר.</Notice>
          <Button onClick={() => changeScope(pendingScope, true)}>שחרור השיוך ושינוי הסניפים</Button>
          <Button tone="secondary" onClick={() => setPendingScope(null)}>ביטול שינוי הסניפים</Button>
        </> : <Button onClick={closeSettings}>לבדיקת הסניפים</Button>}
      </div>
    </Sheet>}
    {changing && <Sheet title={'שיוך ' + changing.name} onClose={() => setChanging(null)}>
      <div className="shopping-stack">
        <Button tone="secondary" onClick={() => { setUndoLock(locks); setLocks({ ...locks, [changing.id]: '' }); setChanging(null); }}>בחירה לפי ההשוואה</Button>
        {selectedStores.map(store => <Button key={store.id} tone="secondary" onClick={() => { setUndoLock(locks); setLocks({ ...locks, [changing.id]: store.id }); setChanging(null); }}>{store.name}</Button>)}
      </div>
    </Sheet>}
  </Page>;
}
