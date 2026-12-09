import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useApp, type Trip } from '../app';
import { Button, ButtonLink, Icon, Money, Notice, Page, Sheet, TopBar } from '../ui';
import Planning, { formatQuantity, friendlyError, localDate, storeLabel } from './Planning';
import { Receipts, VisitScreens } from './Visit';
import {
  asMigratablePurchase, discardRemoteConflict, guestHistory, openStores, queueRemote,
  readGuest, readRemote, refreshRemote, retryRemote, scopedLines, writeGuest, type Device,
} from './journal';
import { aggregateEstimate, commercialLines, groupNeeds, guestPlan, planBasket, unpriced } from './model';
import type { Basket, Comparison, History, Line, Need, Review, Session, SessionCommand } from './model';
import { excludedStores, readPolicy, reviewRequiredPreferences } from './preferences';
import './shopping.css';

type Pending = { id: string; title: string; action?: string };
type Amendment = { review: Review; basket: Basket; revision: number; id: string; policyRevision?: number };
const activeKey = 'purchase-active';
const pendingKey = 'purchase-pending';
const errors: Record<string, string> = {
  pending: 'הפעולה נשמרה במכשיר וממתינה לסנכרון.',
  retryable: 'הפעולה עדיין ממתינה לאישור מהשרת. אפשר לנסות שוב.',
  conflict: 'הקנייה או המחירון השתנו. יש לבדוק את הגרסה האחרונה לפני שינוי נוסף.',
  rejected: 'השרת דחה את הפעולה. אפשר לקבל את גרסת השרת ולתקן.',
  authentication_required: 'נדרשת התחברות מחדש לסנכרון הפעולה.',
  permission_denied: 'אין עוד הרשאה לעבודה על קנייה זו.',
};

async function writePointer(device: Device, key: string, state: unknown) {
  const snapshot = await device.read(key);
  await device.commit(key, { localRevision: snapshot.localRevision, operationId: crypto.randomUUID(),
    action: 'purchase-pointer', payload: { state }, state, localOnly: true });
}

function splitPath(path: string) {
  return path.split('/').filter(Boolean);
}

function ReadOnlyHistory({ device, storeName, readSession, restore }: {
  device: Device | null; storeName: (id: string | null) => string;
  readSession: (id: string) => Promise<Session | null>;
  restore: (session: Session, basis: 'original' | 'purchased' | 'remaining') => Promise<void>;
}) {
  const { api, identity, online } = useApp();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const id = splitPath(pathname)[1];
  const [history, setHistory] = useState<History>({ items: [], nextCursor: null });
  const [view, setView] = useState<Session | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [basis, setBasis] = useState<'original' | 'purchased' | 'remaining'>('original');
  async function load(cursor?: string) {
    if (!device) return;
    setBusy(true);
    setError('');
    try {
      const updated = identity
        ? await api.read<History>('purchases', 'history', { limit: '20', ...(cursor && { cursor }) })
        : await guestHistory(device);
      setHistory(prior => cursor ? { items: [...prior.items, ...updated.items], nextCursor: updated.nextCursor } : updated);
    } catch (error) { setError(friendlyError(error)); } finally { setBusy(false); }
  }
  useEffect(() => { void load(); }, [device, online]);
  useEffect(() => {
    let valid = true;
    const selected = id || history.items[0]?.sessionId;
    setView(null);
    if (selected && device) void readSession(selected).then(value => {
      if (!valid) return;
      if (value?.finished) setView(value);
      else if (id) setError('קנייה סגורה אינה זמינה בתצוגה הזו.');
    }).catch(error => { if (valid) setError(friendlyError(error)); });
    return () => { valid = false; };
  }, [device, id, history.items[0]?.sessionId, online]);

  return <Page className="shopping-page"><TopBar title="היסטוריית קניות" back={id ? '/history' : '/account'}/>
    <div className="shopping-stack">
      {error && <Notice tone="error">{error}</Notice>}
      {busy && <p role="status">טוענים את הקניות…</p>}
      {view && <>
        <section className="shopping-editorial"><div className="shopping-between"><span>{localDate(view.finishedAt)}</span><span className="subtle">{view.totals.needs.fullyPurchased}/{view.totals.needs.requested} צרכים · {view.receipts.length} סניפים</span></div>
          <h1>קנייה {view.totals.needs.fullyPurchased === view.totals.needs.requested ? 'שהושלמה' : 'חלקית'}</h1>
          <div className="shopping-amount-label"><span className="shopping-hero-money">{view.totals.actualPaidCents == null ? 'לא הוזן סכום מלא' : <Money cents={view.totals.actualPaidCents}/>}</span>
            {view.totals.actualPaidCents !== null && <span className="subtle">שולם לפי דיווח</span>}</div>
          <p className="subtle">תכנון מקורי <Money cents={view.totals.original.totalCents}/></p>
          {view.totals.receiptsWithoutAmount > 0 && view.totals.knownPaidCents != null && <p>סכום שדווח בחלק מהביקורים <Money cents={view.totals.knownPaidCents}/></p>}
        </section>
        {view.receipts.length > 0 && <Receipts receipts={view.receipts} storeName={storeName}/>}
        <Button tone="secondary" onClick={() => setRestoreOpen(true)}>ליצור רשימה חדשה מהקנייה</Button>
        <p className="subtle">מעתיק צרכים וכמויות בלי המחירים או סימוני האיסוף הקודמים.</p>
      </>}
      {!id && history.items.length > 0 && <section><h2>קניות קודמות</h2><div className="shopping-paper">
        {history.items.filter(item => item.sessionId !== view?.sessionId).map(item => <button type="button" className="shopping-history-line shopping-line shopping-between" key={item.sessionId}
          onClick={() => navigate('/history/' + encodeURIComponent(item.sessionId))}>
          <div><strong>קנייה מ־{localDate(item.finishedAt)}</strong><div className="subtle">{item.completedVisits} סניפים · {item.remainingAllocations} צרכים נותרו</div></div><span aria-hidden="true">‹</span>
        </button>)}
      </div></section>}
      {history.nextCursor && <Button tone="secondary" disabled={busy} onClick={() => void load(history.nextCursor!)}>טעינת קניות קודמות</Button>}
      {!busy && !history.items.length && !view && !error && <Notice>קניות שסיימת יופיעו כאן.</Notice>}
    </div>
    {restoreOpen && view && <Sheet title="מה להעביר לרשימה החדשה?" onClose={() => setRestoreOpen(false)}>
      <div className="shopping-stack">
        <label>בחירת צרכים<select value={basis} onChange={event => setBasis(event.target.value as typeof basis)}>
          <option value="original">כל הצרכים מהתכנון המקורי</option>
          {!!view.receipts.some(receipt => receipt.items.length) && <option value="purchased">צרכים שנקנו</option>}
          {!!view.remaining.lines.length && <option value="remaining">צרכים שנותרו</option>}
        </select></label>
        <Button disabled={busy} onClick={async () => {
          setBusy(true); setError('');
          try { await restore(view, basis); setRestoreOpen(false); }
          catch (error) { setError(friendlyError(error)); } finally { setBusy(false); }
        }}>יצירת רשימה חדשה</Button>
      </div>
    </Sheet>}
  </Page>;
}

export default function ShoppingFeature() {
  const { api, draft, regions, identity, scope, actorKey, offline, trip, setTrip, library, refreshLibrary, saveDraft, online, dataMode } = useApp();
  const { pathname: page } = useLocation();
  const navigate = useNavigate();
  const [device, setDevice] = useState<Device | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [storeLabels, setStoreLabels] = useState<Record<string, string>>({});
  const [currentStore, chooseStore] = useState<string | null>(null);
  const [amendment, setAmendment] = useState<Amendment | null>(null);
  const inProgress = useRef(false);
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);

  useEffect(() => {
    let valid = true;
    if (!offline || identity && !scope || actorKey === 'guest:unavailable') { setLoading(false); return; }
    void offline.activate(actorKey).then(value => {
      if (valid) setDevice(value as unknown as Device);
    }).catch(error => { if (valid) { setError(friendlyError(error)); setLoading(false); } });
    return () => { valid = false; };
  }, [offline, actorKey, identity, scope]);

  const scopeRegions = session?.remaining.settings.stores.map(store => store.region) ?? [];
  const lookupRegions = [...new Set([...regions, ...scopeRegions])].slice(0, 8);
  useEffect(() => {
    if (!lookupRegions.length || !online) return;
    const controller = new AbortController();
    void api.catalog<{ stores: { id: string | null; name?: string }[] }>({ operation: 'stores', regions: lookupRegions, limit: 100 }, { signal: controller.signal })
      .then(data => {
        if (!controller.signal.aborted) setStoreLabels(labels => ({ ...labels, ...Object.fromEntries(data.stores.flatMap(row => row.id && row.name ? [[row.id, storeLabel(row.name, dataMode === 'fixture')]] : [])) }));
      }).catch(() => {});
    return () => controller.abort();
  }, [lookupRegions.join('|'), api, online]);

  const storeName = (id: string | null) => id === null ? 'קנייה מהרשימה' : storeLabels[id] ?? 'סניף שנבחר';
  const title = trip?.title ?? pending?.title ?? draft?.name ?? 'קנייה';

  async function markTrip(next: Session, name = title) {
    if (!device || !active.current) return;
    const selected = openStores(next).includes(currentStore) ? currentStore : openStores(next)[0] ?? null;
    const visit = next.visits?.find(row => row.storeId === selected);
    const pointer: Trip | null = next.finished ? null : {
      id: next.sessionId, title: name, store: storeName(selected),
      collected: visit?.fullyCollectedNeeds, total: visit?.allocatedNeeds,
    };
    await writePointer(device, activeKey, pointer);
    if (active.current) setTrip(pointer);
  }

  async function readSession(id: string) {
    if (!device) return null;
    if (!identity) return (await readGuest(device)).sessions[id] ?? null;
    if (!online) return (await readRemote(device, id)).session;
    return api.read<Session>('purchases', 'session', { sessionId: id });
  }

  useEffect(() => {
    if (!device) return;
    let valid = true;
    const load = async () => {
      const [index, queued] = await Promise.all([device.read(activeKey), device.read(pendingKey)]);
      if (!valid) return;
      const staged = queued.state as Pending | null;
      const saved = index.state as Trip | null;
      const id = staged?.id ?? saved?.id ?? trip?.id;
      if (staged) setPending(staged);
      if (!id) { setLoading(false); return; }
      if (!identity) {
        const restored = (await readGuest(device)).sessions[id];
        if (valid && restored) setSession(restored);
        if (valid && staged) {
          if (restored) await markTrip(restored, staged.title);
          await writePointer(device, pendingKey, null);
          if (valid) setPending(null);
        }
      } else {
        let state = await readRemote(device, id);
        if (!valid) return;
        if (state.pending && online) state = await retryRemote(device, api, id);
        else if (!state.pending && online) {
          try { state = await refreshRemote(device, api, id); }
          catch (error) { if (!state.session || [401, 403, 410].includes(Number((error as {status?:number}).status))) throw error; }
        }
        if (!valid) return;
        setSession(state.session);
        setStatus(state.pending);
        if (state.session && !state.pending && staged) {
          await markTrip(state.session, staged.title);
          await writePointer(device, pendingKey, null);
          if (valid) setPending(null);
        }
      }
      if (valid) setLoading(false);
    };
    void load().catch(error => {
      if (!valid) return;
      if ([401, 403, 410].includes(Number((error as { status?: number }).status))) setSession(null);
      setError(friendlyError(error));
      setLoading(false);
    });
    return () => { valid = false; };
  }, [device, online, identity, api]);

  async function withWrite<T>(action: () => Promise<T>): Promise<T | null> {
    if (inProgress.current) return null;
    if (!device) throw new Error('לא ניתן לפתוח את האחסון המקומי לשמירה.');
    inProgress.current = true;
    setBusy(true);
    setError('');
    try { return await action(); }
    catch (error) { if (active.current) setError(friendlyError(error)); return null; }
    finally { inProgress.current = false; if (active.current) setBusy(false); }
  }

  async function commit(id: string, revision: number, command: SessionCommand, quote?: Review) {
    if (!device) throw new Error('האחסון אינו זמין.');
    let next: Session | null;
    const entry = { id, title, action: command.action };
    await writePointer(device, pendingKey, entry);
    if (active.current) setPending(entry);
    if (identity) {
      const reply = await queueRemote(device, api, id, revision, command, online);
      if (!active.current) return null;
      setStatus(reply.pending);
      next = reply.session;
      if (next) setSession(next);
      if (reply.pending) return next && !online && (command.action === 'collect' || command.action === 'observe-shelf') ? next : null;
    } else {
      next = await writeGuest(device, id, revision, command, quote);
    }
    if (!next || !active.current) return null;
    setSession(next);
    await markTrip(next);
    await writePointer(device, pendingKey, null);
    if (active.current) setPending(null);
    if (!identity && library && next.finished) {
      const item = asMigratablePurchase(next);
      if (item) {
        try {
          const index = await library.read();
          await library.savePrivateRecord('purchases', item, { localRevision: index.localRevision, operationId: 'archive-' + next.sessionId });
          await refreshLibrary();
        } catch {
          setError('הקנייה נשמרה במכשיר. הכנת העותק להעברה לחשבון נכשלה.');
        }
      }
    }
    return next;
  }

  async function confirm(id: string, revision: number, basket: Basket, quote: Review, start: boolean) {
    const next = await withWrite(() => commit(id, revision, { action: 'confirm', basket, token: quote.token }, quote));
    if (next) {
      chooseStore(openStores(next)[0] ?? null);
      navigate(start ? '/shop' : '/');
    }
  }

  const mayContinueOffline = Boolean(identity && !online && status === 'pending' &&
    (pending?.action === 'collect' || pending?.action === 'observe-shelf'));
  async function execute(command: SessionCommand) {
    if (!session || session.finished || status && !mayContinueOffline) return null;
    return withWrite(() => commit(session.sessionId, session.revision, command));
  }

  async function sync(discard = false) {
    if (!device || !pending) return;
    await withWrite(async () => {
      const next = discard ? await discardRemoteConflict(device, api, pending.id) : await retryRemote(device, api, pending.id);
      if (!active.current) return;
      setStatus(next.pending);
      if (next.session) setSession(next.session);
      if (!next.pending) {
        if (next.session) await markTrip(next.session, pending.title);
        await writePointer(device, pendingKey, null);
        setPending(null);
        if (next.session?.finished) navigate('/summary');
        else if (pending.action === 'confirm' && next.session) navigate('/shop');
        else if (pending.action === 'close-stop' && next.session) navigate(openStores(next.session).length ? '/transition' : '/summary');
      }
    });
  }

  async function restore(source: Session, basis: 'original' | 'purchased' | 'remaining') {
    if (!device) throw new Error('האחסון אינו זמין.');
    const key = 'restore:' + source.sessionId + ':' + basis;
    const saving = await device.read(key);
    const previous = (saving.state as { id: string } | null)?.id;
    const id = previous ?? crypto.randomUUID();
    if (!previous) await writePointer(device, key, { id });
    const command: SessionCommand = { action: 'restore', sourceSessionId: source.sessionId, basis };
    let copied: Session | null;
    if (identity) {
      const state = await readRemote(device, id);
      copied = state.pending ? (await retryRemote(device, api, id)).session
        : state.session ?? (await queueRemote(device, api, id, 0, command, online)).session;
    } else {
      copied = (await readGuest(device)).sessions[id] ?? await writeGuest(device, id, 0, command);
    }
    if (!copied) throw new Error('השחזור טרם קיבל אישור. יש לבדוק את החיבור.');
    const items = copied.remaining.lines.map(({ id, name, productId, quantity, unit, condition, requirements, approval, packageTarget }) =>
      ({ id, name, productId, quantity, unit, condition, requirements, approval, packageTarget }));
    await saveDraft({ id, name: 'קנייה חוזרת', items }, true);
    await writePointer(device, key, null);
    navigate('/list');
  }

  async function followRemainder() {
    if (!session?.remainderSessionId) return;
    const result = await withWrite(async () => {
      const next = await readSession(session.remainderSessionId!);
      if (!next || next.finished) throw new Error('טיוטת היתרה אינה זמינה.');
      await markTrip(next, 'יתרה מהקנייה הקודמת');
      setSession(next);
      return next;
    });
    if (result) { chooseStore(openStores(result)[0] ?? null); navigate('/shop'); }
  }

  async function reallocation(row: Line, store: string, quantity: number, product?: { productId: string; name: string; approval: Line['approval'] }) {
    if (!session || !device || status || quantity <= 0) return false;
    const reviewed = await withWrite(async () => {
      if (!online) throw new Error('בדיקת מחיר והקצאה חדשה דורשות חיבור. הצורך נשאר פתוח.');
      const { remaining } = session;
      if (!remaining.settings.stores.some(value => value.id === store)) throw new Error('יש לבחור סניף פתוח אחר.');
      const change = { id: row.id, lockedStoreId: store, ...(product && { ...product, quantity }) };
      if (identity) {
        if (!scope) throw new Error('יש לאמת את החשבון לפני סקירת היתרה.');
        const policy = await readPolicy(api, scope, draft?.id);
        if (remaining.settings.stores.some(value => excludedStores(policy).includes(value.id)))
          throw new Error('סניף בתוכנית מוחרג כעת. יש לסקור סניפים מחדש בתכנון היתרה.');
        const needs = remaining.lines.map(need => need.id === row.id ? { ...need, ...change } : need);
        const rateRegions = [...new Set(remaining.settings.stores.map(value => value.region))];
        const reviewed = await reviewRequiredPreferences(api, policy, needs, remaining.releaseId, rateRegions);
        const selectionChanged = reviewed.rows.some((need, index) => JSON.stringify(need.requirements) !== JSON.stringify(needs[index].requirements));
        if (reviewed.held.length || selectionChanged)
          throw new Error('יש לברר את הדרישות המחייבות בתכנון היתרה לפני שינוי ההקצאה.');
        const basket = { settings: remaining.settings, changes: [change] } as Basket;
        const review = await api.mutate<Review>('purchases', 'preview', { sessionId: session.sessionId, revision: session.revision, basket });
        return { review, basket, revision: session.revision, id: session.sessionId, policyRevision: policy.revision };
      }
      if (session.cart?.length) throw new Error('הפריטים שבעגלה נשארים בביקור זה. לאחר סגירת הסניף אפשר להעביר את היתרה.');
      if (!remaining.releaseId) throw new Error('אין מחירון מאומת. אפשר להשאיר את הצורך פתוח או לחשב את יתרת הקנייה.');
      const needs: Need[] = remaining.lines.map(({ id, name, unit, productId, quantity, lockedStoreId, condition, requirements, approval, packageTarget }) =>
        ({ id, name, unit, productId, quantity, lockedStoreId, condition, requirements, approval, packageTarget }));
      const groups = groupNeeds(needs.map(need => need.id === row.id ? { ...need, ...change } : need));
      const searchRegions = [...new Set(remaining.settings.stores.map(store => store.region))];
      const reply = await api.catalog<Comparison>({
        operation: 'plan_basket', release_id: remaining.releaseId, store_ids: remaining.settings.stores.map(store => store.id),
        regions: searchRegions, lines: commercialLines(groups), extra_stop_cost_cents: remaining.settings.extraStopCents,
        max_stops: remaining.settings.maxStops,
      });
      if (!reply.recommended || !reply.inputs || !reply.approval_id) throw new Error('מחירון הקנייה השתנה. יש לבצע השוואה חדשה.');
      const basket = planBasket(remaining.settings.stores.map(value => ({ ...value, name: storeName(value.id) })), remaining.settings.maxStops, remaining.settings.extraStopCents, groups.flat());
      basket.selection = { approvalId: reply.approval_id, inputs: reply.inputs, route: 'recommended' };
      const plan = guestPlan(basket, reply, reply.recommended);
      return { review: { plan, estimate: aggregateEstimate(plan.lines) }, basket, revision: session.revision, id: session.sessionId };
    });
    if (reviewed) setAmendment(reviewed);
    return Boolean(reviewed);
  }

  async function addNeed(name: string, quantity: number, unit: Need['unit']) {
    if (!session || !device || status) return false;
    const reviewed = await withWrite(async () => {
      if (session.remaining.lines.length >= 50) throw new Error('קנייה אחת תומכת בעד 50 צרכים.');
      const row: Need = { id: crypto.randomUUID(), name, quantity, unit, productId: null };
      const basket: Basket = { settings: session.remaining.settings, changes: [row] };
      let review: Review;
      let policyRevision: number | undefined;
      if (identity) {
        if (!online || !scope) throw new Error('אפשר להוסיף לקנייה בחשבון אחרי חיבור מחדש.');
        const policy = await readPolicy(api, scope, draft?.id);
        policyRevision = policy.revision;
        if (session.remaining.settings.stores.some(value => excludedStores(policy).includes(value.id)))
          throw new Error('סניף בתוכנית מוחרג כעת. יש לסקור סניפים מחדש בתכנון היתרה.');
        const shoppingRegions = [...new Set(session.remaining.settings.stores.map(value => value.region))];
        const reviewed = await reviewRequiredPreferences(api, policy, session.remaining.lines, session.remaining.releaseId, shoppingRegions);
        if (reviewed.held.length || reviewed.rows.some((need, index) => JSON.stringify(need.requirements) !== JSON.stringify(session.remaining.lines[index].requirements)))
          throw new Error('יש לבדוק דרישות מחייבות בטרם שינוי תוכנית זו.');
        review = await api.mutate<Review>('purchases', 'preview', { sessionId: session.sessionId, revision: session.revision,
          basket: { ...basket, ...(session.remaining.releaseId === null && { priceMode: 'list_only' }) } });
        if (session.remaining.releaseId === null) basket.priceMode = 'list_only';
      } else {
        const plan = { ...session.remaining, lines: [...session.remaining.lines, unpriced(row)] };
        review = { plan, estimate: aggregateEstimate(plan.lines) };
      }
      return { review, basket, revision: session.revision, id: session.sessionId, policyRevision };
    });
    if (reviewed) setAmendment(reviewed);
    return Boolean(reviewed);
  }

  const statusRow = <>
    {!online && <Notice tone="warning">אין חיבור לרשת. {identity ? 'פעולות ממתינות לאישור החשבון.' : 'שינויים בקנייה המקומית נשמרים במכשיר.'}</Notice>}
    {error && <Notice tone="error">{error}</Notice>}
    {status && <Notice tone={status === 'conflict' || status === 'rejected' ? 'warning' : 'info'}>
      {errors[status] ?? errors.pending}
      {status === 'conflict' || status === 'rejected'
        ? <Button tone="quiet" disabled={busy || !online} onClick={() => void sync(true)}>לעיין בגרסת השרת ולבטל את הפעולה</Button>
        : status !== 'permission_denied' && <Button tone="quiet" disabled={busy || !online} onClick={() => void sync()}>ניסיון סנכרון חוזר</Button>}
    </Notice>}
  </>;

  if (page.startsWith('/history')) return <ReadOnlyHistory device={device} storeName={storeName} readSession={readSession} restore={restore}/>;
  if (page === '/offline') {
    const selected = session ? (openStores(session).includes(currentStore) ? currentStore : openStores(session)[0] ?? null) : null;
    const visit = session?.visits?.find(row => row.storeId === selected);
    const lines = session ? scopedLines(session, selected) : [];
    const estimate = aggregateEstimate(lines);
    const date = lines.find(row => row.sourceTimestamp)?.sourceTimestamp;
    return <Page className="shopping-page">
      <TopBar brand><ButtonLink to="/compare" tone="quiet"><Icon name="refresh"/> ניסיון חישוב</ButtonLink></TopBar>
      <div className="shopping-stack">
        {statusRow}
        <Notice tone="warning">
          <strong>{session ? 'מציגים תוכנית שמורה מהמכשיר' : 'אין תוכנית שמורה זמינה'}</strong>
          <p>{date ? 'מחירון שמור מ־' + localDate(date) + '. המחירים עשויים להשתנות.' : 'אפשר להמשיך מהרשימה גם כשלא ניתן לאמת מחירים.'}</p>
        </Notice>
        {session && <section className="shopping-editorial">
          <div className="shopping-between"><h1>{title} · {storeName(selected)}</h1><span className="shopping-tag shopping-warning">מחירון שמור</span></div>
          <div className="shopping-amount-label"><span className="shopping-hero-money"><Money cents={estimate.totalCents ?? estimate.knownSubtotalCents}/></span>
            <span className="subtle">מחיר שמור ל־{estimate.priced} מתוך {estimate.lines} צרכים בסניף</span></div>
          {visit && <p>נאספו {visit.fullyCollectedNeeds} מתוך {visit.allocatedNeeds} צרכים בסניף זה.</p>}
        </section>}
        {lines.length > 0 && <section><h2>מצב הפריטים שנשמר</h2><div className="shopping-paper">
          {lines.map(row => {
            const pick = session?.cart?.find(entry => entry.id === row.id && entry.storeId === selected);
            return <div className="shopping-line shopping-between" key={row.id}><div><strong>{row.name}</strong>
              <p className="subtle">{pick ? <>נאספו {formatQuantity({ ...row, quantity: pick.quantity })}</> : 'ממתין לאיסוף'}</p></div>
              <Money cents={row.estimateCents}/>
            </div>;
          })}
        </div></section>}
        <ButtonLink to={session && !session.finished ? '/shop' : '/compare'}>{session && !session.finished ? 'להמשיך בקנייה שנשמרה' : 'לחזור לרשימה ולהשוואה'}</ButtonLink>
      </div>
    </Page>;
  }
  if (page === '/compare' || page === '/plan' || page === '/review') return <Planning page={page} session={session} onConfirm={confirm} waiting={busy || Boolean(status)} remoteNotice={statusRow}/>;
  if (loading) return <Page role="status">טוענים את הקנייה השמורה…</Page>;
  if (!session) return <Page className="shopping-page"><TopBar title="מצב קנייה" back="/"/><div className="shopping-stack">{statusRow}
    <Notice>אפשר לפתוח קנייה מהרשימה גם בלי מחירים ובלי גישה למיקום.</Notice><ButtonLink to="/compare">לפתיחת קנייה</ButtonLink>
  </div></Page>;

  return <>
    <VisitScreens page={page} session={session} busy={busy || Boolean(status) && !mayContinueOffline} execute={execute} storeName={storeName} chooseStore={chooseStore} currentStore={currentStore} reallocation={reallocation} addNeed={addNeed} followRemainder={followRemainder} pending={statusRow}/>
    {amendment && <Sheet title="סקירת שינוי ביתרת הקנייה" onClose={() => setAmendment(null)}><div className="shopping-stack">
      <p>רכישות שכבר נסגרו נשמרות. ההצעה מתייחסת ליתרה.</p>
      <p><strong><Money cents={amendment.review.estimate.totalCents ?? amendment.review.estimate.knownSubtotalCents}/></strong> · {amendment.review.estimate.priced}/{amendment.review.estimate.lines} שורות תומחרו</p>
      <div className="shopping-paper">{amendment.review.plan.lines.map(row => <p className="shopping-line shopping-between" key={row.id}><span>{row.name} · {row.storeId ? storeName(row.storeId) : 'ללא שיוך'}</span><Money cents={row.estimateCents}/></p>)}</div>
      {amendment.review.estimate.totalCents == null && <Notice tone="warning">לא כל הצרכים תומחרו. המחיר החסר יישאר פתוח.</Notice>}
      <Button disabled={busy || Boolean(status)} onClick={async () => {
        if (identity && scope) {
          try {
            if ((await readPolicy(api, scope, draft?.id)).revision !== amendment.policyRevision) {
              setAmendment(null);
              setError('ההעדפות השתנו. יש לסקור את יתרת הקנייה מחדש.');
              return;
            }
          } catch (error) { setError(friendlyError(error)); return; }
        } else if (amendment.basket.selection) {
          try {
            const current = await api.catalog<Comparison>({ operation: 'plan_basket', ...amendment.basket.selection.inputs });
            if (current.approval_id !== amendment.basket.selection.approvalId) {
              setAmendment(null);
              setError('המחירון השתנה. יש לסקור את יתרת הקנייה מחדש.');
              return;
            }
          } catch (error) { setError(friendlyError(error)); return; }
        }
        await confirm(amendment.id, amendment.revision, amendment.basket, amendment.review, true);
        setAmendment(null);
      }}>אישור יתרת הקנייה</Button>
      <Button tone="quiet" onClick={() => setAmendment(null)}>שמירת התוכנית הקודמת</Button>
    </div></Sheet>}
  </>;
}
