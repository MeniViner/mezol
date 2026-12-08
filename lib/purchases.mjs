import { sourceListsKey } from './source-lists.mjs';
import { linePrice } from './checkout-prices.mjs';
import { count, coverage, digest, fields, id, lostPromotions, noQuote,
  quoteRemaining, requireValue } from './purchase-plan.mjs';

const base = '/api/purchases/v1';
export const purchaseKey = user => 'purchases:v1:' + user.id + ':' + user.created;

// Call from a trusted account-deletion event with the original verified identity.
// The minimal marker also defeats a concurrent confirm that read an empty ledger.
export async function eraseFirebasePurchaseAccount(store, owner) {
  requireValue(owner?.provider === 'firebase', 'Expected Firebase identity');
  await store.erasePrivateDocuments([purchaseKey(owner), sourceListsKey(owner)]);
}

function totals(session) {
  const completed = session.receipts.filter(receipt => receipt.items.length);
  const paid = completed.filter(receipt => receipt.paidCents !== null);
  const knownPaidCents = paid.length ? count(paid.reduce((sum, receipt) => sum + receipt.paidCents, 0)) : null;
  const collected = coverage(completed.flatMap(receipt => receipt.items));
  const remaining = coverage(session.remaining.lines);
  const revisedEstimateCents = collected.totalCents === null || remaining.totalCents === null
    ? null : count(collected.totalCents + remaining.totalCents);
  return { original: coverage(session.original.lines), remaining, collected, revisedEstimateCents,
    knownPaidCents, actualPaidCents: paid.length === completed.length ? knownPaidCents : null,
    receiptsWithoutAmount: completed.length - paid.length };
}

function view(session) {
  const { operations, ...data } = session;
  return { ...data, totals: totals(session) };
}

function closeStop(session, input, now) {
  fields(input, ['storeId', 'picked', 'paidCents']);
  const storeId = id(input.storeId);
  const remaining = session.remaining;
  requireValue(remaining.settings.stores.some(store => store.id === storeId), 'This stop is closed or unselected', 409);
  requireValue(!remaining.plannedStoreIds || remaining.plannedStoreIds.includes(storeId),
    'This store is outside the approved route', 409);
  requireValue(Array.isArray(input.picked) && input.picked.length <= 50, 'Invalid collected items');
  const picked = new Map();
  for (const pick of input.picked) {
    fields(pick, ['id', 'quantity']);
    const row = remaining.lines.find(row => row.id === id(pick.id));
    requireValue(row && (!row.storeId || row.storeId === storeId) &&
      (!row.lockedStoreId || row.lockedStoreId === storeId) && !picked.has(row.id), 'Item is unavailable at this stop');
    picked.set(row.id, count(pick.quantity, 1, row.unit === 'g' ? 999_999 : row.quantity));
  }
  const paidCents = input.paidCents == null ? null : count(input.paidCents, 0, 1_000_000_000);
  requireValue(picked.size || paidCents === null || paidCents === 0, 'An empty stop cannot carry a payment');
  const changedGroups = new Set(remaining.lines.filter(row => row.storeId === storeId &&
    picked.get(row.id) !== row.quantity).map(row => row.productId));
  const items = [], lines = [], invalidated = [];
  for (const row of remaining.lines) {
    const quantity = picked.get(row.id) || 0;
    if (quantity) {
      const validQuote = quantity === row.quantity && !changedGroups.has(row.productId) &&
        (!row.promotion || Date.parse(row.promotion.endsAt) > now);
      const estimateCents = validQuote ? row.estimateCents
        : linePrice(row.unitCents, quantity, row.unit === 'g' ? 1000 : 1);
      items.push({ ...row, storeId, quantity, estimateCents, promotion: validQuote ? row.promotion : null });
      if (row.promotion && !validQuote) invalidated.push(row);
    }
    if (quantity >= row.quantity) continue;
    const left = { ...row, quantity: row.quantity - quantity };
    if (left.lockedStoreId === storeId) delete left.lockedStoreId;
    // Uncollected units at a closed stop cannot keep that store's price.
    lines.push(row.storeId === storeId ? noQuote(left, 'closed_stop') : left);
    if (row.storeId === storeId && row.promotion && !invalidated.includes(row)) invalidated.push(row);
  }
  const {selection, ...carriedPlan} = remaining;
  const comparedPlanId = selection?.approvalId ?? remaining.comparedPlanId;
  const receipt = { storeId, closedAt: new Date(now).toISOString(), releaseId: remaining.releaseId,
    paidCents, items, estimate: coverage(items),
    ...(comparedPlanId && {comparedPlanId}) };
  return { ...session, receipts: [...session.receipts, receipt],
    lostPromotions: lostPromotions(invalidated, []), remaining: { ...carriedPlan, lines,
      ...(comparedPlanId && {comparedPlanId}),
      ...(remaining.plannedStoreIds && {plannedStoreIds:remaining.plannedStoreIds.filter(s => s !== storeId)}),
      settings: { ...remaining.settings, stores: remaining.settings.stores.filter(store => store.id !== storeId) } } };
}

export function purchaseService(store, execute, now = Date.now) {
  async function load(user, sessionId) {
    const previous = await store.get(purchaseKey(user));
    requireValue(!previous?.deleted, 'Purchase account was deleted', 410);
    const session = previous?.['trip:' + id(sessionId)] || null;
    return { previous, session };
  }

  function atRevision(session, revision) {
    requireValue(count(revision) === (session?.revision || 0), 'The session was updated', 409);
    requireValue(!session?.finished, 'The session is finished', 409);
  }

  async function preview(user, input) {
    fields(input, ['sessionId', 'revision', 'basket']);
    const { session } = await load(user, input.sessionId);
    atRevision(session, input.revision);
    const plan = await quoteRemaining(session, input.basket, execute);
    const token = digest([purchaseKey(user), input.sessionId, input.revision, plan]);
    return { token, plan, estimate: coverage(plan.lines),
      lostPromotions: lostPromotions(session?.remaining.lines || [], plan.lines) };
  }

  async function mutate(user, input, action) {
    const extra = { confirm: ['basket', 'token'], 'close-stop': ['stop'], finish: [] }[action];
    fields(input, ['sessionId', 'revision', 'operationId', ...extra]);
    const operationId = id(input.operationId);
    const sessionId = id(input.sessionId);
    const request = digest([action, input]);
    let updated;
    for (let attempt = 0; attempt < 6; attempt++) {
      const { previous, session } = await load(user, sessionId);
      const applied = session?.operations.find(op => op.id === operationId);
      if (applied) {
        requireValue(applied.request === request, 'The operation ID already identifies another command', 409);
        return { appliedRevision: applied.revision, replayed: true, session: view(session) };
      }
      requireValue(session || action === 'confirm', 'Unknown session', 404);
      atRevision(session, input.revision);
      if (!updated) {
        if (action === 'confirm') {
          const plan = await quoteRemaining(session, input.basket, execute);
          requireValue(input.token === digest([purchaseKey(user), sessionId, input.revision, plan]), 'Preview the updated quote before confirming', 409);
          const initial = { sessionId, original: plan, receipts: [], finished: false, operations: [] };
          updated = { ...(session || initial), remaining: plan, lostPromotions: lostPromotions(session?.remaining.lines || [], plan.lines) };
        } else if (action === 'close-stop') {
          updated = closeStop(session, input.stop, now());
        } else {
          updated = { ...session, finished: true, lostPromotions: [] };
        }
        updated.revision = input.revision + 1;
        updated.updatedAt = new Date(now()).toISOString();
        updated.operations = [...updated.operations, { id: operationId, request, revision: updated.revision }];
        totals(updated); // Validate aggregate amounts before acknowledging a commit.
      }
      const next = { ...previous, ['trip:' + sessionId]: updated };
      if (await store.setIfCurrent(purchaseKey(user), previous, next, user)) {
        return { appliedRevision: updated.revision, replayed: false, session: view(updated) };
      }
    }
    throw Object.assign(new Error('Please retry the session update'), {status: 409});
  }

  async function get(user, sessionId) {
    const { session } = await load(user, sessionId);
    requireValue(session, 'Unknown session', 404);
    return view(session);
  }
  return { preview, mutate, get };
}

export function purchaseRoutes(store, execute, readJson) {
  const service = purchaseService(store, execute);
  const routes = {
    ['GET ' + base + '/session']: (url, req, res, me) => service.get(me, url.searchParams.get('sessionId')),
    ['POST ' + base + '/preview']: async (url, req, res, me) => service.preview(me, await readJson(req, 48_000)),
  };
  for (const action of ['confirm', 'close-stop', 'finish']) {
    routes['POST ' + base + '/' + action] = async (url, req, res, me) =>
      service.mutate(me, await readJson(req, 48_000), action);
  }
  return routes;
}
