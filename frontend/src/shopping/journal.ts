import { aggregateEstimate, unpriced } from './model';
import type { Estimate, History, HistoryRow, Line, Need, Pick, Plan, Receipt, Session, SessionCommand, Shelf, Visit } from './model';

type Payload = Record<string, unknown>;
type QueueItem = { operationId: string; action: string; payload: Payload; status: string };
type Snapshot = {
  state: unknown; localRevision: number; queue: QueueItem[]; blocked: boolean;
  lastAck?: { operationId: string; revision: number };
  recent?: { operationId: string }[];
};
export type Device = {
  scope: string;
  read: (context: string) => Promise<Snapshot>;
  commit: (context: string, data: { localRevision: number; operationId: string; action: string; payload: Payload; state: unknown; localOnly?: boolean }) => Promise<unknown>;
  flush: (context: string, send: (op: QueueItem) => Promise<{ scope: string; context: string; operationId: string; revision: number }>) => Promise<{ status: string }>;
  revoke: (context: string) => Promise<void>;
  resolve: (context: string, data: { localRevision: number; operationId: string; state: unknown }) => Promise<unknown>;
};
type Api = {
  read: (domain: 'purchases', action: 'session' | 'history' | 'plan', query: Record<string, string>) => Promise<unknown>;
  mutate: (domain: 'purchases', action: SessionCommand['action'], body: Payload) => Promise<unknown>;
};
type Undo = { cart: Pick[]; shelfObservations: Shelf[] };
type GuestData = { sessions: Record<string, Session>; undo: Record<string, Undo | undefined> };
const guestKey = 'guest-trips-v1';
const date = () => new Date().toISOString();
const tripKey = (id: string) => 'purchase:' + id;
const initial = (): GuestData => ({ sessions: {}, undo: {} });

export function openStores(session: Session): (string | null)[] {
  const suggested = session.remaining.storeOrder?.length
    ? session.remaining.storeOrder
    : session.remaining.plannedStoreIds ?? session.remaining.settings.stores.map(store => store.id);
  return suggested.length ? suggested : session.receipts.length ? [] : [null];
}

export function scopedLines(session: Session, storeId: string | null) {
  return session.remaining.lines.filter(row => {
    if (row.storeId === storeId) return !session.cart?.some(pick => pick.id === row.id && pick.storeId !== storeId);
    if (row.storeId !== null) return false;
    if (row.lockedStoreId && row.lockedStoreId !== storeId) return false;
    const picked = session.cart?.find(pick => pick.id === row.id);
    return picked?.storeId === storeId;
  });
}

// A partial pick can reuse the original shelf rate only for an individually
// priced line with a verified basis. Never prorate a group or promotion.
function estimatedPick(row: Line, pick: Pick, observations?: Shelf[]): Line {
  const observation = observations?.find(value => pick.id === value.id && pick.storeId === value.storeId);
  const basis = row.unit === 'g' || row.unit === 'ml' ? 1000 : 1;
  const quotedRate = row.unitCents;
  const amount = (rate: number, quantity: number) =>
    Number((2n * BigInt(rate) * BigInt(quantity) + BigInt(basis)) / (2n * BigInt(basis)));
  const safeRate = row.storeId !== null && row.storeId === pick.storeId && row.sourceTimestamp &&
    (row.unit === 'package' || row.unit === 'g') && quotedRate != null && Number.isSafeInteger(quotedRate) &&
    quotedRate > 0 && amount(quotedRate, row.quantity) === row.estimateCents ? quotedRate : null;
  const estimateCents = observation?.unitCents != null
    ? amount(observation.unitCents, pick.quantity)
    : row.quantity === pick.quantity && row.storeId === pick.storeId ? row.estimateCents
    : safeRate != null ? amount(safeRate, pick.quantity) : null;
  return { ...row, storeId: pick.storeId, quantity: pick.quantity, estimateCents };
}

// Keep the quoted lines immutable. A shelf observation belongs to one
// allocation at one branch, even when its remainder moves elsewhere.
export function shelfLine(row: Line, observations?: Shelf[]): Line {
  return estimatedPick(row, { id: row.id, quantity: row.quantity, storeId: row.storeId }, observations);
}

export function unpaidLines(session: Session) {
  const picked = new Map((session.cart ?? []).map(row => [row.id, row.quantity]));
  return session.remaining.lines.flatMap(row => {
    const quantity = row.quantity - (picked.get(row.id) ?? 0);
    return quantity > 0 ? [{ ...row, quantity }] : [];
  });
}

export function retainGuestCart(session: Session, plan: Plan): Plan {
  if (!session.cart?.length) return plan;
  const heldLines: Line[] = [];
  const heldCart: NonNullable<Plan['heldCart']> = [];
  for (const pick of session.cart) {
    const prior = session.remaining.lines.find(row => row.id === pick.id);
    if (!prior) throw new Error('לא נמצאה הקצאת הפריט שנאסף.');
    const id = plan.lines.some(row => row.id === pick.id) ? crypto.randomUUID() : pick.id;
    heldLines.push({ ...estimatedPick(prior, pick, session.shelfObservations), id,
      needId: prior.needId ?? prior.id, retainedInCart: true });
    heldCart.push({ ...pick, id, ...(id !== pick.id && { fromAllocationId: pick.id }) });
  }
  const stops = [...new Set([...plan.storeOrder, ...heldCart.flatMap(row => row.storeId === null ? [] : [row.storeId])])];
  if (stops.length > plan.settings.maxStops || heldCart.some(pick => pick.storeId === null
    ? Boolean(stops.length) : !plan.settings.stores.some(store => store.id === pick.storeId))) {
    throw new Error('התוכנית צריכה להשאיר את הסניפים שבהם כבר נאספו פריטים.');
  }
  const storeOrder = [...session.remaining.storeOrder.filter(id => stops.includes(id)),
    ...stops.filter(id => !session.remaining.storeOrder.includes(id))];
  return { ...plan, storeOrder, plannedStoreIds: storeOrder, heldCart, lines: [...heldLines, ...plan.lines] };
}

function guestView(session: Session) {
  const cart = session.cart ?? [];
  const completed = session.receipts.filter(receipt => receipt.items.length);
  const reported = completed.filter(receipt => receipt.paidCents !== null);
  const knownPaidCents = reported.length ? reported.reduce((sum, receipt) => sum + (receipt.paidCents ?? 0), 0) : null;
  const visits: Visit[] = openStores(session).map(storeId => {
    const allocated = scopedLines(session, storeId);
    const quantities = new Map(cart.filter(pick => pick.storeId === storeId).map(pick => [pick.id, pick]));
    const fully = new Map<string, boolean>();
    for (const row of allocated) {
      const id = row.needId ?? row.id;
      fully.set(id, (fully.get(id) ?? true) && (quantities.get(row.id)?.quantity ?? 0) >= row.quantity);
    }
    return {
      storeId,
      allocatedNeeds: fully.size,
      fullyCollectedNeeds: [...fully.values()].filter(Boolean).length,
      cart: aggregateEstimate(allocated.flatMap(row => {
        const pick = quantities.get(row.id);
        return pick ? [estimatedPick(row, pick, session.shelfObservations)] : [];
      })),
    };
  });
  const originallyNeeded = new Map(session.original.lines.map(row => [row.needId ?? row.id, row]));
  const purchasedQuantity = new Map<string, number>();
  for (const receipt of completed) {
    for (const row of receipt.items) {
      const id = row.needId ?? row.id;
      const needed = originallyNeeded.get(id);
      if (needed?.unit === row.unit && needed?.productId === row.productId) {
        purchasedQuantity.set(id, (purchasedQuantity.get(id) ?? 0) + row.quantity);
      }
    }
  }
  const fullyPurchased = [...originallyNeeded].filter(([id, row]) => (purchasedQuantity.get(id) ?? 0) >= row.quantity).length;
  const partiallyPurchased = [...originallyNeeded].filter(([id, row]) => {
    const quantity = purchasedQuantity.get(id) ?? 0;
    return quantity > 0 && quantity < row.quantity;
  }).length;
  const remaining = aggregateEstimate(session.remaining.lines.map(row => shelfLine(row, session.shelfObservations)));
  const actualPaidCents = reported.length === completed.length ? knownPaidCents : null;
  return {
    ...session,
    visits,
    totals: {
      ...session.totals,
      remaining,
      actualPaidCents,
      knownPaidCents,
      receiptsWithoutAmount: completed.length - reported.length,
      projectedTotalCents: !session.finished && remaining.totalCents != null && completed.length === reported.length
        ? (actualPaidCents ?? 0) + remaining.totalCents : null,
      needs: { requested: originallyNeeded.size, fullyPurchased, partiallyPurchased },
    },
  };
}

function emptySession(sessionId: string, plan: Plan, estimate: Estimate): Session {
  return {
    sessionId, revision: 0, original: plan, remaining: plan, cart: [],
    receipts: [], finished: false, totals: {
      original: estimate, remaining: estimate, actualPaidCents: null, knownPaidCents: null,
      receiptsWithoutAmount: 0, projectedTotalCents: null,
      needs: { requested: plan.lines.length, fullyPurchased: 0, partiallyPurchased: 0 },
    },
  };
}

function unpricedCopy(rows: Need[]): Plan {
  return {
    settings: { stores: [], maxStops: 1, extraStopCents: 0 },
    releaseId: null,
    storeOrder: [],
    lines: rows.map(row => unpriced({
      id: crypto.randomUUID(), name: row.name, productId: row.productId,
      quantity: row.quantity, unit: row.unit, requirements: row.requirements,
      approval: row.approval, condition: row.condition, packageTarget: row.packageTarget,
    })),
  };
}

export async function readGuest(device: Device): Promise<GuestData> {
  const record = await device.read(guestKey);
  return record.state as GuestData ?? initial();
}

export async function writeGuest(
  device: Device,
  id: string,
  revision: number,
  command: SessionCommand,
  quote?: { plan: Plan; estimate: Estimate },
  operationId: string = crypto.randomUUID(),
) {
  const record = await device.read(guestKey);
  const data = (record.state as GuestData | null) ?? initial();
  const prior = data.sessions[id];
  if (prior && record.recent?.some(entry => entry.operationId === operationId)) return prior;
  if ((prior?.revision ?? 0) !== revision || prior?.finished) throw new Error('הקנייה השתנתה. יש לטעון אותה שוב.');
  let session: Session;
  if (command.action === 'confirm') {
    if (!quote) throw new Error('יש לסקור את התוכנית לפני האישור.');
    const held = quote.plan.heldCart;
    if (held && (!prior || held.length !== prior.cart?.length || new Set(held.map(pick => pick.id)).size !== held.length)) {
      throw new Error('העגלה השתנתה. יש לסקור את השינוי שוב.');
    }
    if (prior?.cart?.some(pick => {
      const previous = prior.remaining.lines.find(row => row.id === pick.id);
      const transfer = held?.find(value => (value.fromAllocationId ?? value.id) === pick.id);
      if (!previous || (held && !transfer)) return true;
      if (transfer && (transfer.quantity !== pick.quantity || transfer.storeId !== pick.storeId)) return true;
      const next = quote.plan.lines.find(row => row.id === (transfer?.id ?? pick.id));
      return !next || next.productId !== previous.productId || next.unit !== previous.unit ||
        next.quantity !== (transfer ? pick.quantity : previous.quantity) || next.storeId !== (transfer ? pick.storeId : previous.storeId);
    })) throw new Error('יש לסגור את הסניף או להחזיר את הפריטים לפני שינוי הקצאת מוצרים שבעגלה.');
    const observations = prior?.shelfObservations?.flatMap(observation => {
      const before = prior.remaining.lines.find(row => row.id === observation.id);
      if (!before) return [];
      return quote.plan.lines.filter(line => line.productId === before.productId && line.unit === before.unit &&
        line.storeId === observation.storeId
        && (line.id === observation.id || held?.some(pick => pick.id === line.id && pick.fromAllocationId === observation.id)))
        .map(line => ({ ...observation, id: line.id }));
    });
    // The preview includes shelf overrides. Persist the underlying quote
    // separately so clearing the observation after a split restores its rate.
    const remaining = held && prior ? { ...quote.plan, lines: quote.plan.lines.map(line => {
      const transfer = held.find(pick => pick.id === line.id);
      if (!transfer) return line;
      const previous = prior.remaining.lines.find(row => row.id === (transfer.fromAllocationId ?? transfer.id))!;
      return { ...line, estimateCents: estimatedPick(previous, transfer).estimateCents };
    }) } : quote.plan;
    session = prior ? { ...prior, remaining, shelfObservations: observations,
      cart: held?.map(({ id, storeId, quantity }) => ({ id, storeId, quantity })) ?? prior.cart }
      : emptySession(id, quote.plan, quote.estimate);
  } else if (command.action === 'restore') {
    const source = data.sessions[command.sourceSessionId];
    if (!source?.finished || prior) throw new Error('אפשר לשחזר קנייה סגורה לקנייה חדשה בלבד.');
    const rows = command.basis === 'original' ? source.original.lines
      : command.basis === 'remaining' ? source.remaining.lines : source.receipts.flatMap(receipt => receipt.items);
    const plan = unpricedCopy(rows);
    session = emptySession(id, plan, aggregateEstimate(plan.lines));
  } else {
    if (!prior) throw new Error('הקנייה אינה זמינה במכשיר.');
    session = { ...prior };
    if (command.action === 'collect' || command.action === 'observe-shelf') {
      const input = command.action === 'collect' ? command.pick : command.observation;
      const line = prior.remaining.lines.find(row => row.id === input.id);
      if (!line || !openStores(prior).includes(input.storeId) ||
          (line.storeId != null && line.storeId !== input.storeId) ||
          (line.lockedStoreId && line.lockedStoreId !== input.storeId) ||
          prior.cart?.some(pick => pick.id === input.id && pick.storeId !== input.storeId)) {
        throw new Error('הפריט אינו משויך לסניף זה.');
      }
      data.undo[id] = { cart: session.cart ?? [], shelfObservations: session.shelfObservations ?? [] };
      if (command.action === 'collect') {
        const { pick } = command;
        const max = line.unit === 'g' ? 999_999 : line.quantity;
        if (!Number.isInteger(pick.quantity) || pick.quantity < 0 || pick.quantity > max) throw new Error('יש לבדוק את הכמות.');
        session.cart = [...(session.cart ?? []).filter(value => value.id !== pick.id), ...(pick.quantity ? [pick] : [])];
      } else {
        const { observation } = command;
        session.shelfObservations = [
          ...(session.shelfObservations ?? []).filter(value => value.id !== observation.id || value.storeId !== observation.storeId),
          ...(observation.unitCents == null ? [] : [observation]),
        ];
      }
      session.undoableOperationId = operationId;
    } else if (command.action === 'undo') {
      const previous = data.undo[id];
      if (!previous || command.undoOf !== session.undoableOperationId) throw new Error('אפשר לבטל רק את השינוי האחרון.');
      session = { ...session, ...previous, undoableOperationId: null };
    } else if (command.action === 'close-stop') {
      const { storeId, paidCents } = command.stop;
      if (!openStores(prior).includes(storeId)) throw new Error('סניף זה כבר סגור.');
      const picks = new Map(session.cart?.filter(pick => pick.storeId === storeId).map(pick => [pick.id, pick]));
      const items = session.remaining.lines.flatMap(row => {
        const pick = picks.get(row.id);
        return pick ? [estimatedPick(row, pick, session.shelfObservations)] : [];
      });
      if (!items.length && paidCents) throw new Error('אין פריטים בעגלה לרישום הסכום.');
      const receipt: Receipt = { storeId, paidCents, paymentScope: paidCents === null ? 'unknown' : command.stop.paymentScope ?? 'unknown', items, closedAt: date(), estimate: aggregateEstimate(items) };
      const lines = session.remaining.lines.flatMap(row => {
        const quantity = row.quantity - (picks.get(row.id)?.quantity ?? 0);
        if (quantity <= 0) return [];
        if (row.storeId !== storeId && !picks.has(row.id)) return [row];
        const { lockedStoreId, ...rest } = row;
        return [unpriced({ ...rest, ...(lockedStoreId !== storeId && { lockedStoreId }), quantity })];
      });
      const plannedStoreIds = (session.remaining.plannedStoreIds ?? []).filter(value => value !== storeId);
      const storeOrder = session.remaining.storeOrder.filter(value => value !== storeId);
      session.remaining = {
        ...session.remaining, lines, plannedStoreIds, storeOrder,
        settings: { ...session.remaining.settings, stores: session.remaining.settings.stores.filter(store => store.id !== storeId) },
      };
      session.cart = session.cart?.filter(pick => pick.storeId !== storeId);
      session.shelfObservations = session.shelfObservations?.filter(price => price.storeId !== storeId);
      session.receipts = [...session.receipts, receipt];
    } else if (command.action === 'finish') {
      if (session.cart?.length) throw new Error('יש לסגור או לרוקן את העגלה לפני הסיום.');
      const decisions = new Map(command.decisions.map(decision => [decision.id, decision.action]));
      if (session.remaining.lines.some(row => !decisions.has(row.id))) throw new Error('יש לבחור פעולה לכל הכמויות שנותרו.');
      if (command.nextSessionId) {
        if (data.sessions[command.nextSessionId]) throw new Error('קנייה זו כבר קיימת.');
        const plan = unpricedCopy(session.remaining.lines.filter(row => decisions.get(row.id) === 'next_trip'));
        data.sessions[command.nextSessionId] = guestView({ ...emptySession(command.nextSessionId, plan, aggregateEstimate(plan.lines)), revision: 1 });
      }
      session = {
        ...session, finished: true, finishedAt: date(), remainderDecisions: command.decisions,
        remainderSessionId: command.nextSessionId, undoableOperationId: null,
      };
    }
  }
  if (command.action !== 'collect' && command.action !== 'observe-shelf') {
    delete data.undo[id];
    session.undoableOperationId = null;
  }
  const next = guestView({ ...session, revision: revision + 1 });
  data.sessions[id] = next;
  await device.commit(guestKey, {
    localRevision: record.localRevision, operationId, action: command.action, payload: { id, revision, command },
    state: data, localOnly: true,
  });
  return next;
}

export async function guestHistory(device: Device): Promise<History> {
  const { sessions } = await readGuest(device);
  const items = Object.values(sessions).flatMap((session): HistoryRow[] => session.finishedAt ? [{
    sessionId: session.sessionId, finishedAt: session.finishedAt,
    completedVisits: session.receipts.length, remainingAllocations: session.remaining.lines.length,
  }] : []).sort((a, b) => b.finishedAt.localeCompare(a.finishedAt));
  return { items, nextCursor: null };
}

export function asMigratablePurchase(session: Session) {
  if (!session.finished || !session.receipts.length) return null;
  return {
    id: session.sessionId,
    receipts: session.receipts.map((receipt, index) => ({
      visitId: 'visit-' + index, storeId: receipt.storeId ?? 'manual-store', paidCents: receipt.paidCents,
      closedAt: receipt.closedAt,
      items: receipt.items.map(({ id, name, quantity, unit }) => ({ id, name, quantity, unit, productId: null })),
    })),
  };
}

const localCartActions = new Set<string>(['collect', 'observe-shelf']);

// Only private cart input is projected. Estimated prices and receipt closure
// remain on the last acknowledged server snapshot while the outbox is pending.
function projectedCart(session: Session, queue: QueueItem[]) {
  const cart = new Map((session.cart ?? []).map(pick => [pick.id, pick]));
  const observations = new Map((session.shelfObservations ?? []).map(value => [value.id, value]));
  const affected = new Set<string | null>();
  let revision = session.revision;
  let undoableOperationId = session.undoableOperationId;
  for (const operation of queue) {
    const at = Number(operation.payload.revision);
    if (at < revision) continue;
    if (operation.status !== 'pending' || at !== revision || !localCartActions.has(operation.action)) break;
    if (operation.action === 'collect') {
      const pick = operation.payload.pick as Pick;
      if (pick.quantity > 0) cart.set(pick.id, pick);
      else cart.delete(pick.id);
      affected.add(pick.storeId);
    } else {
      const observation = operation.payload.observation as Shelf;
      if (observation.unitCents === null) observations.delete(observation.id);
      else observations.set(observation.id, observation);
      affected.add(observation.storeId);
    }
    undoableOperationId = null;
    revision++;
  }
  if (!affected.size) return session;
  const projected = { ...session, revision, undoableOperationId, cart: [...cart.values()], shelfObservations: [...observations.values()] };
  return {
    ...projected,
    visits: projected.visits?.map(visit => {
      if (!affected.has(visit.storeId)) return visit;
      const lines = scopedLines(projected, visit.storeId);
      const needs = new Map<string, boolean>();
      for (const row of lines) {
        const id = row.needId ?? row.id;
        needs.set(id, (needs.get(id) ?? true) && (cart.get(row.id)?.quantity ?? 0) >= row.quantity);
      }
      return { ...visit, allocatedNeeds: needs.size, fullyCollectedNeeds: [...needs.values()].filter(Boolean).length,
        cart: { totalCents: null, knownSubtotalCents: null, lines: lines.filter(row => cart.has(row.id)).length, priced: 0 },
      };
    }),
  };
}

export async function readRemote(device: Device, id: string): Promise<{ session: Session | null; pending: string | null }> {
  const snapshot = await device.read(tripKey(id));
  if (snapshot.blocked) return { session: null, pending: 'permission_denied' };
  const session = snapshot.state as Session | null;
  return { session: session ? projectedCart(session, snapshot.queue) : null, pending: snapshot.queue[0]?.status ?? null };
}

export async function refreshRemote(device: Device, api: Api, id: string) {
  const context = tripKey(id);
  const record = await device.read(context);
  if (record.queue.length) return readRemote(device, id);
  let session: Session;
  try { session = await api.read('purchases', 'session', { sessionId: id }) as Session; }
  catch (error) {
    if ([403, 410].includes(Number((error as { status?: number }).status))) await device.revoke(context);
    throw error;
  }
  if (session.sessionId !== id) throw new Error('התקבל מזהה קנייה שגוי.');
  await device.commit(context, {
    localRevision: record.localRevision, operationId: crypto.randomUUID(), action: 'refresh', payload: { revision: session.revision },
    state: session, localOnly: true,
  });
  return { session, pending: null };
}

export async function retryRemote(device: Device, api: Api, id: string) {
  const context = tripKey(id);
  const result = await device.flush(context, async op => {
    const reply = await api.mutate('purchases', op.action as SessionCommand['action'], op.payload) as { appliedRevision: number; session: Session };
    if (reply.session.sessionId !== id || reply.appliedRevision !== Number(op.payload.revision) + 1 ||
        reply.session.revision < reply.appliedRevision) throw new Error('אישור השרת לא תאם לפעולה.');
    const record = await device.read(context);
    await device.commit(context, {
      localRevision: record.localRevision, operationId: crypto.randomUUID(), action: 'cache-ack',
      payload: { revision: reply.session.revision, acknowledged: op.operationId }, state: reply.session, localOnly: true,
    });
    return { scope: device.scope, context, operationId: op.operationId, revision: reply.appliedRevision };
  });
  const current = await readRemote(device, id);
  return { ...current, pending: result.status === 'synced' ? null : result.status };
}

export async function isPurchaseAcknowledged(device: Device, id: string, operationId: string, remote: boolean) {
  const record = await device.read(remote ? tripKey(id) : guestKey);
  return remote ? record.lastAck?.operationId === operationId
    : Boolean(record.recent?.some(entry => entry.operationId === operationId));
}

export async function queueRemote(device: Device, api: Api, id: string, revision: number, command: SessionCommand, online: boolean,
  operationId: string = crypto.randomUUID(),
) {
  const context = tripKey(id);
  const record = await device.read(context);
  const { action, ...details } = command;
  const canAppend = record.queue.every(entry => entry.status === 'pending' && localCartActions.has(entry.action));
  if (record.queue.length && (!canAppend || !(localCartActions.has(action) || action === 'close-stop')))
    throw new Error('יש לסנכרן את הפעולה הממתינה לפני שינוי נוסף.');
  const baseRevision = record.queue.length ? Number(record.queue.at(-1)!.payload.revision) + 1 : revision;
  await device.commit(context, {
    localRevision: record.localRevision, operationId, action,
    payload: { ...details, operationId, sessionId: id, revision: baseRevision }, state: record.state,
  });
  return online ? retryRemote(device, api, id) : readRemote(device, id);
}

export async function discardRemoteConflict(device: Device, api: Api, id: string) {
  const context = tripKey(id);
  const record = await device.read(context);
  const op = record.queue[0];
  if (!op) return refreshRemote(device, api, id);
  let session: Session | null = null;
  try {
    session = await api.read('purchases', 'session', { sessionId: id }) as Session;
    if (session.sessionId !== id) throw new Error('התקבל מזהה קנייה שגוי.');
  } catch (error) {
    if (op.action !== 'confirm' || (error as { status?: number }).status !== 404) throw error;
  }
  await device.resolve(context, { localRevision: record.localRevision, operationId: op.operationId, state: session });
  return readRemote(device, id);
}
