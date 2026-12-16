import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useApp, type Trip } from '../app';
import {
  OpenShoppingContexts, readShoppingContexts, shoppingPath, shoppingSessionId, updateShoppingContexts,
  writeLocalShoppingValue, type PendingPurchase, type ShoppingContext, type ShoppingContexts,
} from './contexts';
import { Button, ButtonLink, Icon, Money, Notice, Page, Sheet, TopBar } from '../ui';
import Planning, { formatQuantity, friendlyError, localDate, storeLabel } from './Planning';
import { PaymentDifference, Receipts, VisitScreens } from './Visit';
import {
  asMigratablePurchase, discardRemoteConflict, guestHistory, isPurchaseAcknowledged, openStores, queueRemote,
  readGuest, readRemote, refreshRemote, retainGuestCart, retryRemote, scopedLines, unpaidLines, writeGuest, type Device,
} from './journal';
import { aggregateEstimate, commercialLines, groupNeeds, guestPlan, planBasket, unpriced } from './model';
import type { Basket, Comparison, History, Line, Need, Review, Session, SessionCommand } from './model';
import { checkPriorMemberships, excludedStores, readPolicy, reviewRequiredPreferences } from './preferences';
import './shopping.css';

type Amendment = { review: Review; basket: Basket; revision: number; id: string; policyRevision?: number };
const errors: Record<string, string> = {
  pending: 'הפעולה נשמרה במכשיר וממתינה לסנכרון.',
  retryable: 'הפעולה עדיין ממתינה לאישור מהשרת. אפשר לנסות שוב.',
  conflict: 'הקנייה או המחירון השתנו. יש לבדוק את הגרסה האחרונה לפני שינוי נוסף.',
  rejected: 'השרת דחה את הפעולה. אפשר לקבל את גרסת השרת ולתקן.',
  authentication_required: 'נדרשת התחברות מחדש לסנכרון הפעולה.',
  permission_denied: 'אין עוד הרשאה לעבודה על קנייה זו.',
};

function splitPath(path: string) {
  return path.split('/').filter(Boolean);
}

function ReadOnlyHistory({ device, contexts, storeName, readSession, restore }: {
  device: Device | null; contexts: ShoppingContexts | null; storeName: (id: string | null) => string;
  readSession: (id: string) => Promise<Session | null>;
  restore: (session: Session, basis: 'original' | 'purchased' | 'remaining') => Promise<void>;
}) {
  const { api, identity, online } = useApp();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const id = splitPath(pathname)[1];
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<Session[] | null>(null);
  const [searching, setSearching] = useState(false);
  const search = query.trim().normalize('NFKC').toLowerCase();
  const [history, setHistory] = useState<History>({ items: [], nextCursor: null });
  const [view, setView] = useState<Session | null>(null);
  function receiptStoreName(storeId: string | null) {
    const purchase = view && contexts?.byId[view.sessionId];
    return storeId && purchase?.storeNames?.[storeId] || storeName(storeId);
  }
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
        ? online ? await api.read<History>('purchases', 'history', { limit: '20', ...(cursor && { cursor }) })
          : { items: Object.values(contexts?.byId ?? {}).flatMap(entry => entry.finishedAt ? [{
            sessionId: entry.id, finishedAt: entry.finishedAt, completedVisits: 0, remainingAllocations: 0,
          }] : []).sort((a, b) => b.finishedAt.localeCompare(a.finishedAt)), nextCursor: null }
        : await guestHistory(device);
      setHistory(prior => cursor ? { items: [...prior.items, ...updated.items], nextCursor: updated.nextCursor } : updated);
    } catch (error) { setError(friendlyError(error)); } finally { setBusy(false); }
  }
  useEffect(() => { void load(); }, [device, online, contexts]);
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

  useEffect(() => {
    setMatches(null);
    setSearching(false);
    setRestoreOpen(false);
    if (!search || id || !device) return;
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const found: Session[] = [];
        const local = !identity ? (await readGuest(device)).sessions : null;
        for (const {sessionId} of history.items) {
          if (cancelled) return;
          const record = local ? local[sessionId] : !online ? (await readRemote(device, sessionId)).session
            : await api.read<Session>('purchases', 'session', { sessionId });
          if (record && record.sessionId !== sessionId) throw new Error('התקבל מזהה קנייה שגוי.');
          if (!record?.finished) continue;
          const values = [localDate(record.finishedAt), ...record.receipts.flatMap(receipt => [
            (receipt.storeId && contexts?.byId[sessionId]?.storeNames?.[receipt.storeId]) || storeName(receipt.storeId),
            ...receipt.items.map(item => item.name),
          ])];
          if (values.some(value => value.normalize('NFKC').toLowerCase().includes(search))) found.push(record);
        }
        if (!cancelled) setMatches(found);
      } catch (reason) {
        if (!cancelled) setError(friendlyError(reason));
      } finally { if (!cancelled) setSearching(false); }
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [search, id, device, history.items, online]);
  const completedStops = view?.receipts.filter(receipt => receipt.items.length) ?? [];
  const reportedStops = completedStops.filter(receipt => receipt.paidCents != null);
  return <Page className="shopping-page"><TopBar title="היסטוריית קניות" back={id ? '/history' : '/account'}/>
    <div className="shopping-stack">
      {error && <Notice tone="error">{error}</Notice>}
      {busy && <p role="status">טוענים את הקניות…</p>}
      {!id && history.items.length > 0 && <label>חיפוש בקניות שנטענו
        <input type="search" value={query} placeholder="מוצר, סניף או תאריך" onChange={event => setQuery(event.target.value)}/>
      </label>}
      {searching && <p role="status">חיפוש בקניות…</p>}
      {matches && !matches.length && <p role="status">לא נמצאה התאמה בקניות שנטענו.</p>}
      {matches?.map(record => <ButtonLink key={record.sessionId} to={'/history/' + encodeURIComponent(record.sessionId)}>
        קנייה מ־{localDate(record.finishedAt)} · {record.receipts.flatMap(receipt => receipt.items.map(item => item.name)).join(', ')}
      </ButtonLink>)}
      {view && (!search || id) && <>
        <section className="shopping-editorial"><div className="shopping-between"><span>{localDate(view.finishedAt)}</span><span className="subtle">{view.totals.needs.fullyPurchased}/{view.totals.needs.requested} צרכים · {view.receipts.length} סניפים</span></div>
          <h1>קנייה {view.totals.needs.fullyPurchased === view.totals.needs.requested ? 'שהושלמה' : 'חלקית'}</h1>
          <div className="shopping-amount-label"><span className="shopping-hero-money">{view.totals.actualPaidCents == null ? 'לא הוזן סכום מלא' : <Money cents={view.totals.actualPaidCents}/>}</span>
            {view.totals.actualPaidCents !== null && <span className="subtle">שולם לפי דיווח</span>}</div>
          <p className="subtle">תכנון מקורי <Money cents={view.totals.original.totalCents}/></p>
          <PaymentDifference session={view}/>
          {view.totals.receiptsWithoutAmount > 0 && view.totals.knownPaidCents != null && <p>סכום שדווח בחלק מהביקורים <Money cents={view.totals.knownPaidCents}/> · {reportedStops.length}/{completedStops.length} ביקורים</p>}
        </section>
        {view.receipts.length > 0 && <Receipts receipts={view.receipts} storeName={receiptStoreName}/>}
        {view.receipts.map((receipt,i) => receipt.items.length > 0 && <details key={i}>
          <summary>פריטים שנקנו · {receiptStoreName(receipt.storeId)}</summary>
          {receipt.items.map(item => <p key={item.id}>{item.name} · {formatQuantity(item)}</p>)}
        </details>)}
        {view.remainderSessionId && <ButtonLink to={shoppingPath('/shop', view.remainderSessionId)}>פתיחת הקנייה הבאה</ButtonLink>}
        <Button tone="secondary" onClick={() => setRestoreOpen(true)}>ליצור רשימה חדשה מהקנייה</Button>
        <p className="subtle">מעתיק צרכים וכמויות בלי המחירים או סימוני האיסוף הקודמים.</p>
      </>}
      {!id && !search && history.items.length > 0 && <section><h2>קניות קודמות</h2><div className="shopping-paper">
        {history.items.filter(item => item.sessionId !== view?.sessionId).map(item => <button type="button" className="shopping-history-line shopping-line shopping-between" key={item.sessionId}
          onClick={() => navigate('/history/' + encodeURIComponent(item.sessionId))}>
          <div><strong>קנייה מ־{localDate(item.finishedAt)}</strong><div className="subtle">{identity && !online ? 'שמור במכשיר' : `${item.completedVisits} סניפים · ${item.remainingAllocations} צרכים נותרו`}</div></div><span aria-hidden="true">‹</span>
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
  const { pathname: page, search } = useLocation();
  const navigate = useNavigate();
  const route = useRef('');
  route.current = page + search;
  const query = new URLSearchParams(search);
  const requestedId = shoppingSessionId(query.get('session'));
  const invalidContext = query.has('session') && !requestedId;
  const replan = query.get('replan') === '1';
  const explicitNew = !requestedId && !replan && query.get('new') === '1';
  const isPlanning = page === '/compare' || page === '/plan' || page === '/review';
  const isHistory = page.startsWith('/history');
  const unboundSummary = page === '/summary' && !query.has('session');
  const [device, setDevice] = useState<Device | null>(null);
  const [knownContexts, setKnownContexts] = useState<ShoppingContexts | null>(null);
  const [loaded, setLoaded] = useState<Session | null>(null);
  const session = requestedId && loaded?.sessionId !== requestedId ? null : loaded;
  const [status, setStatus] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingPurchase | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [storeLabels, setStoreLabels] = useState<Record<string, string>>({});
  const [amendment, setAmendment] = useState<Amendment | null>(null);
  const inProgress = useRef(false);
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);

  useEffect(() => {
    let valid = true;
    if (!offline || identity && !scope || actorKey === 'guest:unavailable') { setLoading(false); return; }
    void offline.activate(actorKey).then(value => {
      if (valid) setDevice(value as unknown as Device);
    }).catch(reason => { if (valid) { setError(friendlyError(reason)); setLoading(false); } });
    return () => { valid = false; };
  }, [offline, actorKey, identity, scope]);

  const entry = session ? knownContexts?.byId[session.sessionId] : undefined;
  const currentStore = entry?.storeId ?? (session && openStores(session)[0]) ?? null;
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

  function storeName(id: string | null) {
    if (id === null) return 'קנייה מהרשימה';
    return storeLabels[id] ?? entry?.storeNames?.[id] ?? (entry?.storeId === id ? entry?.store : undefined) ?? 'סניף שנבחר';
  }

  function visitPathAfterClose(next: Session) {
    return shoppingPath(openStores(next).length && next.remaining.lines.length ? '/transition' : '/summary', next.sessionId);
  }

  async function publishProjection(contexts: ShoppingContexts) {
    if (!device) return;
    const current = contexts.activeId ? contexts.byId[contexts.activeId] : null;
    const pointer: Trip | null = current && !current.finished ? {
      id: current.id, title: current.title, store: current.store, collected: current.collected, total: current.total,
    } : null;
    if (active.current) {
      setKnownContexts(contexts);
      setTrip(pointer);
    }
    // Earlier app releases read this compatibility pointer. The directory is the durable source.
    await writeLocalShoppingValue(device, 'purchase-active', pointer).catch(() => {});
  }

  async function rememberSession(next: Session, {
    name, selecting = false, selectedStore, acknowledgement,
  }: { name?: string; selecting?: boolean; selectedStore?: string | null; acknowledgement?: PendingPurchase } = {}) {
    if (!device) return;
    const contexts = await updateShoppingContexts(device, current => {
      const old = current.byId[next.sessionId];
      if (old && old.revision > next.revision) return current;
      const storeIds = openStores(next);
      const candidate = selectedStore === undefined ? old?.storeId : selectedStore;
      const storeId = candidate !== undefined && storeIds.includes(candidate) ? candidate : storeIds[0] ?? null;
      const visit = next.visits?.find(row => row.storeId === storeId);
      const names = { ...old?.storeNames };
      for (const id of [...storeIds, ...next.receipts.map(receipt => receipt.storeId)]) {
        if (id !== null && storeLabels[id]) names[id] = storeLabels[id];
      }
      const label = storeId === null ? 'קנייה מהרשימה'
        : names[storeId] ?? (storeId === old?.storeId ? old.store : undefined) ?? 'סניף שנבחר';
      const pending = acknowledgement && old?.pending?.operationId === acknowledgement.operationId ? undefined : old?.pending;
      const row: ShoppingContext = {
        ...old, id: next.sessionId, title: name ?? old?.title ?? draft?.name ?? 'קנייה',
        revision: selectedStore !== undefined && old?.pending ? old.revision : next.revision, finished: next.finished,
        finishedAt: next.finishedAt, storeId, store: label, storeNames: names,
        collected: visit?.fullyCollectedNeeds, total: visit?.allocatedNeeds, pending,
      };
      const byId = { ...current.byId, [row.id]: row };
      if (next.remainderSessionId && !byId[next.remainderSessionId]) {
        byId[next.remainderSessionId] = {
          id: next.remainderSessionId, title: 'מהקנייה הקודמת', revision: 0, sourceSessionId: next.sessionId,
        };
      }
      const activeId = next.finished && current.activeId === row.id ? null
        : !next.finished && selecting ? row.id : current.activeId;
      return { activeId, summaryId: next.finished ? row.id : current.summaryId, byId };
    });
    await publishProjection(contexts);
  }

  async function forgetPending(staged: PendingPurchase, unavailable = false) {
    if (!device) return;
    const contexts = await updateShoppingContexts(device, current => {
      const old = current.byId[staged.id];
      if (!old?.pending || old.pending.operationId !== staged.operationId) return current;
      const byId = { ...current.byId };
      if (unavailable || !old.revision && staged.action === 'confirm') delete byId[staged.id];
      else byId[staged.id] = { ...old, pending: undefined };
      return { ...current, byId, activeId: current.activeId === staged.id && !byId[staged.id] ? null : current.activeId };
    });
    await publishProjection(contexts);
  }

  async function readSession(id: string) {
    if (!device) return null;
    if (!identity) return (await readGuest(device)).sessions[id] ?? null;
    if (!online) return (await readRemote(device, id)).session;
    return (await refreshRemote(device, api, id)).session;
  }

  async function matchesAcknowledgement(next: Session, staged: PendingPurchase) {
    if (!device) return false;
    if (staged.operationId) return isPurchaseAcknowledged(device, next.sessionId, staged.operationId, Boolean(identity));
    // Old pointers did not retain the operation ID. Recover a positively
    // identifiable result without guessing whether a checkout was applied.
    if (staged.action === 'finish') return next.finished;
    return staged.action === 'confirm' && next.revision > 0;
  }

  async function reconcile(next: Session, staged: PendingPurchase, originalRoute: string) {
    if (!device) return;
    const selected = staged.action === 'confirm' && staged.start !== false;
    await rememberSession(next, { name: staged.title, selecting: selected, acknowledgement: staged });
    if (identity && online && next.remainderSessionId) {
      // The done response names a separate immutable follow-up id. Cache its first
      // server snapshot when possible so the remainder can also be opened offline.
      await refreshRemote(device, api, next.remainderSessionId).catch(() => {});
    }
    if (!active.current || route.current !== originalRoute) return;
    setLoaded(next);
    setPending(null);
    setStatus(null);
    if (staged.action === 'close-stop') navigate(visitPathAfterClose(next), { replace: true });
    else if (staged.action === 'finish') navigate(shoppingPath('/summary', next.sessionId), { replace: true });
    else if (staged.action === 'confirm') navigate(staged.start === false ? '/' : shoppingPath('/shop', next.sessionId), { replace: true });
  }

  useEffect(() => {
    if (!device || inProgress.current) return;
    let valid = true;
    const originalRoute = route.current;
    const load = async () => {
      const contexts = await readShoppingContexts(device);
      if (!valid) return;
      setKnownContexts(contexts);
      const pendingInScope = Object.values(contexts.byId).find(row => row.pending)?.id;
      const id = invalidContext || isHistory || explicitNew ? null : requestedId
        ?? (unboundSummary ? contexts.summaryId ?? contexts.activeId : contexts.activeId)
        ?? pendingInScope;
      if (!id) { setLoaded(null); setPending(null); setStatus(null); setLoading(false); return; }
      setLoaded(previous => previous?.sessionId === id ? previous : null);
      const staged = contexts.byId[id]?.pending;
      setPending(staged ?? null);
      setStatus(null);
      let next: Session | null;
      if (!identity) {
        next = (await readGuest(device)).sessions[id] ?? null;
      } else {
        let state = await readRemote(device, id);
        if (!valid) return;
        if (state.pending && online && !inProgress.current) state = await retryRemote(device, api, id);
        else if (!state.pending && online) {
          try { state = await refreshRemote(device, api, id); }
          catch (reason) {
            const code = (reason as {status?: number}).status;
            if (code === 404 && staged?.action === 'confirm') state = { session: null, pending: null };
            else if (!state.session || [401, 403, 410].includes(Number(code))) throw reason;
          }
        }
        if (!valid) return;
        setStatus(state.pending);
        if (state.pending) {
          if (state.pending === 'permission_denied' && staged) await forgetPending(staged, true);
          if (valid) { setLoaded(state.session); setLoading(false); }
          return;
        }
        next = state.session;
      }
      if (!valid || inProgress.current) return;
      const acknowledged = staged && next && await matchesAcknowledgement(next, staged);
      if (!valid || inProgress.current) return;
      if (staged && next && acknowledged) await reconcile(next, staged, originalRoute);
      else {
        if (staged) await forgetPending(staged);
        if (next) {
          const selection = originalRoute.startsWith('/shop?') && requestedId === id && contexts.activeId !== id;
          await rememberSession(next, { selecting: selection });
        }
        if (valid) { setLoaded(next); setPending(null); }
      }
      if (valid) setLoading(false);
    };
    void load().catch(reason => {
      if (!valid) return;
      if ([401, 403, 410].includes(Number((reason as {status?: number}).status))) setLoaded(null);
      setError(friendlyError(reason));
      setLoading(false);
    });
    return () => { valid = false; };
  }, [device, online, identity, api, requestedId, explicitNew, invalidContext, unboundSummary, isHistory]);

  async function withWrite<T>(action: () => Promise<T>): Promise<T | null> {
    if (inProgress.current) return null;
    if (!device) { setError('האחסון המקומי אינו זמין לשמירה.'); return null; }
    inProgress.current = true;
    setBusy(true);
    setError('');
    try { return await action(); }
    catch (reason) { if (active.current) setError(friendlyError(reason)); return null; }
    finally { inProgress.current = false; if (active.current) setBusy(false); }
  }

  async function chooseStore(id: string | null) {
    return Boolean(await withWrite(async () => {
      if (!session || !openStores(session).includes(id)) throw new Error('הביקור בסניף אינו פתוח.');
      await rememberSession(session, { selectedStore: id });
      return true;
    }));
  }

  async function commit(id: string, revision: number, command: SessionCommand, quote?: Review, start?: boolean) {
    if (!device) return null;
    const originalRoute = route.current;
    const staged: PendingPurchase = {
      id, title: knownContexts?.byId[id]?.title ?? draft?.name ?? 'קנייה',
      operationId: crypto.randomUUID(), action: command.action, start,
      ...(command.action === 'close-stop' && { storeId: command.stop.storeId }),
    };
    const contexts = await updateShoppingContexts(device, current => {
      const before = current.byId[id];
      if (command.action === 'confirm' && revision === 0 && !explicitNew &&
          (current.activeId && current.activeId !== id ||
            Object.values(current.byId).some(row => row.id !== id && row.pending?.action === 'confirm'))) {
        throw new Error('כבר יש קנייה פעילה או בהכנה. יש לבחור במפורש פתיחת קנייה נפרדת.');
      }
      const mayAppend = !online && status === 'pending' && (before?.pending?.action === 'collect' || before?.pending?.action === 'observe-shelf')
        && (command.action === 'collect' || command.action === 'observe-shelf' || command.action === 'close-stop');
      if (before?.pending && !mayAppend) throw new Error('יש לסנכרן את הפעולה הממתינה לפני שינוי נוסף.');
      return { ...current, byId: { ...current.byId, [id]: {
        ...before, id, title: staged.title, revision: before?.revision ?? revision, pending: staged,
      } } };
    });
    if (active.current) { setKnownContexts(contexts); setPending(staged); }
    let next: Session | null;
    try {
      if (identity) {
        const reply = await queueRemote(device, api, id, revision, command, online, staged.operationId);
        next = reply.session;
        if (active.current && route.current === originalRoute) {
          setStatus(reply.pending);
          if (next) setLoaded(next);
        }
        if (reply.pending === 'permission_denied') await forgetPending(staged, true);
        if (reply.pending) return !online && (command.action === 'collect' || command.action === 'observe-shelf') ? next : null;
      } else {
        next = await writeGuest(device, id, revision, command, quote, staged.operationId);
      }
    } catch (reason) {
      // Queue a write only once. If the journal rejected it before it became
      // durable, allow another submission instead of leaving a phantom pending entry.
      const queued = identity ? (await readRemote(device, id)).pending : null;
      if (!queued) {
        await forgetPending(staged);
        if (active.current) setPending(null);
      }
      throw reason;
    }
    if (!next) return null;
    await reconcile(next, staged, originalRoute);
    if (!identity && library && next.finished) {
      const item = asMigratablePurchase(next);
      if (item) {
        try {
          const snapshot = await library.read();
          await library.savePrivateRecord('purchases', item, { localRevision: snapshot.localRevision, operationId: 'archive-' + next.sessionId });
          await refreshLibrary();
        } catch {
          if (active.current) setError('הקנייה נשמרה במכשיר. הכנת העותק להעברה לחשבון נכשלה.');
        }
      }
    }
    return next;
  }

  async function confirm(id: string, revision: number, basket: Basket, quote: Review, start: boolean) {
    if (replan && (!session || session.finished || session.sessionId !== id || session.revision !== revision)) {
      setError('יש לפתוח ולבדוק מחדש את היתרה בקנייה המקורית.');
      return;
    }
    await withWrite(() => commit(id, revision, { action: 'confirm', basket, token: quote.token }, quote, start));
  }

  const mayContinueOffline = Boolean(identity && !online && status === 'pending' &&
    (pending?.action === 'collect' || pending?.action === 'observe-shelf'));
  async function execute(command: SessionCommand) {
    if (!session || session.finished || status && !mayContinueOffline) return null;
    return withWrite(() => commit(session.sessionId, session.revision, command));
  }

  async function sync(discard = false) {
    if (!device || !pending) return;
    const originalRoute = route.current;
    await withWrite(async () => {
      const next = discard ? await discardRemoteConflict(device, api, pending.id) : await retryRemote(device, api, pending.id);
      if (next.pending === 'permission_denied') await forgetPending(pending, true);
      if (!next.pending) {
        if (next.session && !discard && await matchesAcknowledgement(next.session, pending)) {
          await reconcile(next.session, pending, originalRoute);
        } else await forgetPending(pending);
      }
      if (!active.current || route.current !== originalRoute) return;
      setStatus(next.pending);
      setLoaded(next.session);
      if (!next.pending) setPending(null);
    });
  }

  async function restore(source: Session, basis: 'original' | 'purchased' | 'remaining') {
    if (!device) throw new Error('האחסון אינו זמין.');
    const key = 'restore:' + source.sessionId + ':' + basis;
    const saving = await device.read(key);
    const previous = (saving.state as { id: string } | null)?.id;
    const id = previous ?? crypto.randomUUID();
    if (!previous) await writeLocalShoppingValue(device, key, { id });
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
    await writeLocalShoppingValue(device, key, null);
    navigate('/list');
  }

  async function reallocation(row: Line, store: string, quantity: number, product?: { productId: string; name: string; approval: Line['approval']; packageTarget: NonNullable<Line['packageTarget']> }) {
    if (!session || !device || status || quantity <= 0) return false;
    const reviewed = await withWrite(async () => {
      if (!online) throw new Error('בדיקת מחיר והקצאה חדשה דורשות חיבור. הצורך נשאר פתוח.');
      const { remaining } = session;
      if (!openStores(session).includes(store) || !remaining.settings.stores.some(value => value.id === store)) {
        throw new Error('יש לבחור סניף פתוח.');
      }
      const open = unpaidLines(session);
      if (!open.some(value => value.id === row.id)) throw new Error('לפריט הזה אין יתרה פתוחה.');
      const change = { id: row.id, lockedStoreId: store, ...(product && { ...product, quantity }) };
      if (identity) {
        if (!scope) throw new Error('יש לאמת את החשבון לפני סקירת היתרה.');
        const policy = await readPolicy(api, scope, draft?.id);
        checkPriorMemberships(policy, remaining.settings.clubMemberships);
        if (remaining.settings.stores.some(value => excludedStores(policy).includes(value.id)))
          throw new Error('סניף בתוכנית מוחרג כעת. יש לסקור סניפים מחדש בתכנון היתרה.');
        const needs = open.map(need => need.id === row.id ? { ...need, ...change } : need);
        const rateRegions = [...new Set(remaining.settings.stores.map(value => value.region))];
        const reviewed = await reviewRequiredPreferences(api, policy, needs, remaining.releaseId, rateRegions);
        const selectionChanged = reviewed.rows.some((need, index) => JSON.stringify(need.requirements) !== JSON.stringify(needs[index].requirements));
        if (reviewed.held.length || selectionChanged)
          throw new Error('יש לברר את הדרישות המחייבות בתכנון היתרה לפני שינוי ההקצאה.');
        const basket = { settings: remaining.settings, changes: [change] } as Basket;
        const review = await api.mutate<Review>('purchases', 'preview', { sessionId: session.sessionId, revision: session.revision, basket });
        return { review, basket, revision: session.revision, id: session.sessionId, policyRevision: policy.revision };
      }
      if (!remaining.releaseId) throw new Error('אין מחירון מאומת. אפשר להשאיר את הצורך פתוח או לחשב את יתרת הקנייה.');
      const needs: Need[] = open.map(({ id, name, unit, productId, quantity, lockedStoreId, condition, requirements, approval, packageTarget }) =>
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
      const quoted = guestPlan(basket, reply, reply.recommended);
      if (quoted.lines.find(line => line.id === row.id)?.storeId !== store) {
        throw new Error('לא נמצאה הקצאה מאומתת ליתרה בסניף שבחרת.');
      }
      const plan = retainGuestCart(session, quoted);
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
        checkPriorMemberships(policy, session.remaining.settings.clubMemberships);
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

  if (page.startsWith('/history')) return <ReadOnlyHistory key={actorKey + page} device={device} contexts={knownContexts} storeName={storeName} readSession={readSession} restore={restore}/>;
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
          <div className="shopping-between"><h1>{entry?.title ?? trip?.title ?? 'קנייה'} · {storeName(selected)}</h1><span className="shopping-tag shopping-warning">מחירון שמור</span></div>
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
        <ButtonLink to={session && !session.finished ? shoppingPath('/shop', session.sessionId) : '/compare'}>{session && !session.finished ? 'להמשיך בקנייה שנשמרה' : 'לחזור לרשימה ולהשוואה'}</ButtonLink>
      </div>
    </Page>;
  }
  if (loading || requestedId && loaded && loaded.sessionId !== requestedId) return <Page role="status">טוענים את הקנייה השמורה…</Page>;
  if (isPlanning && !invalidContext) {
    if (replan && session && !session.finished) return <Planning page={page} session={session} onConfirm={confirm} waiting={busy || Boolean(status)} remoteNotice={statusRow}/>;
    if (replan || requestedId) return <Page className="shopping-page">
      <TopBar title="תכנון יתרת הקנייה" back="/"/>{statusRow}
      <Notice tone="warning">לא נמצאה יתרה בקנייה המבוקשת. אפשר לחזור לקנייה פתוחה.</Notice>
      <OpenShoppingContexts/><ButtonLink to="/">חזרה לבית</ButtonLink>
    </Page>;
    if (explicitNew || !knownContexts?.activeId && !trip && !pending && !session) {
      return <Planning page={page} session={null} onConfirm={confirm} waiting={busy || Boolean(status)} remoteNotice={statusRow}/>;
    }
    const existingId = session?.sessionId ?? knownContexts?.activeId ?? trip?.id ?? pending?.id;
    return <Page className="shopping-page"><TopBar title="תכנון הקנייה" back="/"/><div className="shopping-stack">
      {statusRow}<Notice>כבר יש קנייה פעילה. אפשר לתכנן את היתרה שלה או לפתוח קנייה נפרדת.</Notice>
      {existingId && <><ButtonLink to={shoppingPath('/plan', existingId, {replan:true})}>מעבר לתכנון היתרה</ButtonLink>
        <ButtonLink to={shoppingPath('/shop', existingId)} tone="secondary">המשך קנייה</ButtonLink></>}
      <ButtonLink to="/compare?new=1" tone="secondary">פתיחת קנייה נפרדת</ButtonLink>
      <OpenShoppingContexts/>
    </div></Page>;
  }
  if (!session || invalidContext) return <Page className="shopping-page"><TopBar title="מצב קנייה" back="/"/><div className="shopping-stack">{statusRow}
    {query.has('session') && <Notice tone="warning">הקנייה המבוקשת אינה זמינה בהקשר הנוכחי.</Notice>}
    <OpenShoppingContexts/>
    <Notice>אפשר לפתוח קנייה מהרשימה גם בלי מחירים ובלי גישה למיקום.</Notice><ButtonLink to="/compare">לפתיחת קנייה</ButtonLink>
  </div></Page>;

  return <>
    <VisitScreens key={session.sessionId} page={page} device={device} session={session} busy={busy || Boolean(status) && !mayContinueOffline} execute={execute} storeName={storeName} chooseStore={chooseStore} currentStore={currentStore} reallocation={reallocation} addNeed={addNeed} pending={statusRow}/>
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
        const saved = await withWrite(() => commit(amendment.id, amendment.revision,
          { action: 'confirm', basket: amendment.basket, token: amendment.review.token }, amendment.review, true));
        if (saved) setAmendment(null);
      }}>אישור יתרת הקנייה</Button>
      <Button tone="quiet" onClick={() => setAmendment(null)}>שמירת התוכנית הקודמת</Button>
    </div></Sheet>}
  </>;
}
