import { loadBasketTerms } from './basket-promotions.mjs';
import { sourceListsKey } from './source-lists.mjs';
import { atAllocation, atStore, checkoutEstimate, collect, completedDifference, estimatedItems, finishSession,
  historyPage, observeShelf, purchaseCoverage, unpricedCopy, visitProgress } from './shopping-visit.mjs';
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

function totals(session, now) {
  const completed = session.receipts.filter(receipt => receipt.items.length);
  const paid = completed.filter(receipt => receipt.paidCents !== null);
  const knownPaidCents = paid.length ? count(paid.reduce((sum, receipt) => sum + receipt.paidCents, 0)) : null;
  const collected = coverage(completed.flatMap(receipt => receipt.items));
  for (const receipt of completed) {
    const discount = (receipt.estimate.basketAdjustments ?? []).reduce((sum,rule) => sum + rule.additionalDiscountCents,0);
    if (collected.knownSubtotalCents !== null) collected.knownSubtotalCents -= discount;
    if (collected.totalCents !== null) collected.totalCents -= discount;
  }
  const remaining = checkoutEstimate(estimatedItems(session, now),session.remaining.basketTerms,now);
  const revisedEstimateCents = collected.totalCents === null || remaining.totalCents === null
    ? null : count(collected.totalCents + remaining.totalCents);
  const original = {...(session.originalEstimate ?? coverage(session.original.lines))};
  if (!original.lines) {original.totalCents = null; original.knownSubtotalCents = null;}
  if (!remaining.lines && !completed.length) {remaining.totalCents = null; remaining.knownSubtotalCents = null;}
  return { original, remaining, collected, needs:purchaseCoverage(session), revisedEstimateCents:
    !remaining.lines && !completed.length ? null : revisedEstimateCents,
    knownPaidCents, actualPaidCents: paid.length === completed.length ? knownPaidCents : null,
    receiptsWithoutAmount: completed.length - paid.length,
    projectedTotalCents: !session.finished && remaining.totalCents !== null && paid.length === completed.length &&
      (session.original.lines.length || paid.length) ? count((knownPaidCents ?? 0) + remaining.totalCents) : null,
    completedTripPaidCents: session.finished && paid.length === completed.length ? knownPaidCents : null,
    reportedComparison: completedDifference(session, paid.length === completed.length ? knownPaidCents : null) };
}

// The immutable approval retains its history. Recheck mounted operator evidence
// for open estimates and at the payment boundary, including after an undo.
async function activeSession(session) {
  const terms = session.remaining.basketTerms;
  if (terms?.kind !== 'operator_verified' || !terms.rules.length) return session;
  const current = await loadBasketTerms(terms.releaseId);
  if (current.kind === 'operator_verified') {
    const available = new Set(current.rules.map(rule => digest(rule)));
    if (terms.rules.every(rule => available.has(digest(rule)))) return session;
  }
  const basketTerms = {...terms,state:'invalid_terms',rules:[]};
  return {...session,remaining:{...session.remaining,basketTerms}};
}

async function view(session, now) {
  session = await activeSession(session);
  const { operations, undo, planObjects, ...data } = session;
  return { ...data, undoableOperationId:undo?.operationId ?? null, totals: totals(session, now), visits: visitProgress(session, now) };
}

function closeStop(session, input, now) {
  fields(input, ['storeId', 'picked', 'paidCents', 'paymentScope']);
  requireValue(input.paymentScope === undefined || ['collected_items','unknown','includes_other_items'].includes(input.paymentScope),
    'Invalid payment scope');
  const storeId = atStore(session, input.storeId);
  const remaining = session.remaining;
  const cart = (session.cart ?? []).filter(entry => entry.storeId === storeId);
  const submitted = input.picked ?? cart.map(({id,quantity}) => ({id,quantity}));
  requireValue(Array.isArray(submitted) && submitted.length <= 100, 'Invalid collected items');
  const picked = new Map();
  for (const pick of submitted) {
    fields(pick, ['id', 'quantity']);
    const row = atAllocation(session, storeId, pick.id);
    requireValue(!picked.has(row.id) && !(session.cart ?? []).some(entry => entry.id === row.id && entry.storeId !== storeId),
      'Item was collected at another visit or was submitted twice', 409);
    picked.set(row.id, count(pick.quantity, 1, row.unit === 'g' ? 999_999 : row.quantity));
  }
  if (cart.length) requireValue(cart.length === picked.size && cart.every(entry => picked.get(entry.id) === entry.quantity),
    'Review changes to the recorded cart before closing', 409);
  const paidCents = input.paidCents == null ? null : count(input.paidCents, 0, 1_000_000_000);
  requireValue(picked.size || paidCents === null || paidCents === 0, 'An empty stop cannot carry a payment');
  const items = estimatedItems(session, now, picked, storeId);
  const lines = [], invalidated = [];
  const itemById = new Map(items.map(item => [item.id,item]));
  for (const row of remaining.lines) {
    const quantity = picked.get(row.id) || 0;
    if (quantity && row.promotion && !itemById.get(row.id).promotion) invalidated.push(row);
    if (quantity >= row.quantity) continue;
    const left = { ...row, quantity: row.quantity - quantity };
    const releasedLock = left.lockedStoreId === storeId;
    if (releasedLock) delete left.lockedStoreId;
    // Uncollected units at a closed stop cannot keep that store's price.
    const outstanding = row.storeId === storeId ? noQuote(left, 'closed_stop') : left;
    lines.push(releasedLock ? {...outstanding, releasedLock:{storeId,reason:'visit_closed'}} : outstanding);
    if (row.storeId === storeId && row.promotion && !invalidated.includes(row)) invalidated.push(row);
  }
  const {selection, heldCart, ...carriedPlan} = remaining;
  const comparedPlanId = selection?.approvalId ?? remaining.comparedPlanId;
  const receipt = { storeId, confirmedPlanRevision:session.activePlanRevision ?? null, closedAt: new Date(now).toISOString(), releaseId: remaining.releaseId,
    paidCents, ...(remaining.settings.clubMemberships?.length && {privateEligibilityUsed:true}), paymentScope:paidCents === null ? 'unknown' : input.paymentScope ?? 'unknown', items, estimate: checkoutEstimate(items,remaining.basketTerms,now),
    ...(comparedPlanId && {comparedPlanId}) };
  return { ...session, receipts: [...session.receipts, receipt],
    cart:(session.cart ?? []).filter(entry => entry.storeId !== storeId),
    shelfObservations:(session.shelfObservations ?? []).filter(entry => entry.storeId !== storeId),
    lostPromotions: lostPromotions(invalidated, []), remaining: { ...carriedPlan, lines,
      ...(remaining.storeOrder && {storeOrder:remaining.storeOrder.filter(store => store !== storeId)}),
      ...(comparedPlanId && {comparedPlanId}),
      ...(remaining.plannedStoreIds && {plannedStoreIds:remaining.plannedStoreIds.filter(s => s !== storeId)}),
      settings: { ...remaining.settings, stores: remaining.settings.stores.filter(store => store.id !== storeId),
        ...(remaining.settings.requiredStoreIds && {requiredStoreIds:remaining.settings.requiredStoreIds.filter(id => id !== storeId)}),
        ...(remaining.settings.clubMemberships && {clubMemberships:remaining.settings.clubMemberships.filter(entry => entry.storeId !== storeId)}) } } };
}

function approvedState(session, plan, basket) {
  const cart = (plan.heldCart ?? []).map(({fromAllocationId, ...pick}) => pick);
  const shelfObservations = (session?.shelfObservations ?? []).flatMap(observation => {
    const matching = plan.lines.filter(row => row.id === observation.id || plan.heldCart?.some(pick =>
      pick.id === row.id && pick.fromAllocationId === observation.id));
    const prior = session.remaining.lines.find(row => row.id === observation.id);
    return matching.filter(row => row.productId === prior?.productId && row.unit === prior.unit &&
      (row.storeId === observation.storeId || (row.storeId === null && !plan.settings.stores.length && observation.storeId === null)))
      .map(row => ({...observation,id:row.id}));
  });
  const removed = (basket.changes ?? []).filter(change => change.quantity === 0).map(change => {
    const prior = session.remaining.lines.find(row => row.id === change.id);
    const held = (session.cart ?? []).find(pick => pick.id === prior.id)?.quantity ?? 0;
    return {id:prior.id, needId:prior.needId ?? prior.id, quantity:prior.quantity - held, unit:prior.unit, action:'removed'};
  });
  return {remaining:plan, cart, shelfObservations,
    ...(removed.length && {removedAllocations:[...(session?.removedAllocations ?? []), ...removed]}),
    lostPromotions:lostPromotions(session?.remaining.lines ?? [], plan.lines)};
}

function undoState(session, operationId, keys) {
  return {operationId, restore:Object.fromEntries(keys.map(key => [key,session[key] ?? []]))};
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

  async function review(user, input, session) {
    const plan = await quoteRemaining(session, input.basket, execute);
    const proposed = approvedState(session,plan,input.basket);
    const estimate = checkoutEstimate(estimatedItems(proposed, now()),plan.basketTerms,now());
    if (!plan.lines.length && !session?.receipts.some(receipt => receipt.items.length)) {
      estimate.totalCents = null; estimate.knownSubtotalCents = null;
    }
    const token = digest([purchaseKey(user), input.sessionId, input.revision, plan, estimate]);
    return {plan,proposed,estimate,token};
  }

  async function preview(user, input) {
    fields(input, ['sessionId', 'revision', 'basket']);
    const { session } = await load(user, input.sessionId);
    atRevision(session, input.revision);
    const {plan,proposed,estimate,token} = await review(user,input,session);
    return { token, plan, estimate, shelfObservations:proposed.shelfObservations, lostPromotions:proposed.lostPromotions };
  }

  async function confirm(user, input, session) {
    const {plan,proposed,estimate,token} = await review(user,input,session);
    requireValue(input.token === token, 'Preview the updated quote before confirming', 409);
    const initial = { sessionId:input.sessionId, original: plan, originalEstimate:estimate, receipts: [], finished: false, operations: [] };
    const confirmedAt = new Date(now()).toISOString();
    const fingerprint = digest(plan);
    const version = input.revision + 1;
    const priorVersions = session?.planVersions ?? [];
    const originalRecord = session && !priorVersions.length ?
      [{revision:1,planId:digest(session.original),confirmedAt:null,estimate:session.originalEstimate ?? coverage(session.original.lines)}] : [];
    const originalPlanId = session?.originalPlanId ?? (session ? digest(session.original) : fingerprint);
    const planObjects = session?.planObjects ?? {};
    const updated = {...(session || initial), ...proposed, undo:null, originalPlanId, activePlanRevision:version,
      planObjects:fingerprint === originalPlanId || Object.hasOwn(planObjects,fingerprint) ? planObjects : {...planObjects,[fingerprint]:plan},
      planVersions:[...priorVersions,...originalRecord,{revision:version,planId:fingerprint,confirmedAt,estimate}]};
    if (session && plan.releaseId === session.remaining.releaseId) {
      updated.undo = undoState(session, input.operationId, ['remaining','cart','shelfObservations','lostPromotions','removedAllocations']);
      updated.undo.restore.activePlanRevision = session.activePlanRevision ?? null;
    }
    return updated;
  }

  async function mutate(user, input, action) {
    const extra = { confirm:['basket','token'], collect:['pick'], 'observe-shelf':['observation'], 'close-stop':['stop'],
      finish:['decisions','nextSessionId'], restore:['sourceSessionId','basis','lineIds'], undo:['undoOf'] }[action];
    requireValue(extra, 'Unknown purchase action');
    fields(input, ['sessionId', 'revision', 'operationId', ...extra]);
    const operationId = id(input.operationId);
    const sessionId = id(input.sessionId);
    const request = digest([action, input]);
    let updated, carried;
    for (let attempt = 0; attempt < 6; attempt++) {
      const { previous, session } = await load(user, sessionId);
      const applied = session?.operations.find(op => op.id === operationId);
      if (applied) {
        requireValue(applied.request === request, 'The operation ID already identifies another command', 409);
        return { appliedRevision: applied.revision, replayed: true, session: await view(session, now()) };
      }
      requireValue(session || action === 'confirm' || action === 'restore', 'Unknown session', 404);
      if (action === 'restore') requireValue(!session, 'Restore into a new shopping context', 409);
      atRevision(session, input.revision);
      if (!updated) {
        if (action === 'confirm') {
          updated = await confirm(user,input,session);
        } else if (action === 'collect') {
          updated = {...collect(session, input.pick), undo:undoState(session, operationId, ['cart'])};
        } else if (action === 'observe-shelf') {
          updated = {...observeShelf(session, input.observation, now()), undo:undoState(session, operationId, ['shelfObservations'])};
        } else if (action === 'close-stop') {
          updated = {...closeStop(await activeSession(session), input.stop, now()), undo:null};
        } else if (action === 'undo') {
          requireValue(id(input.undoOf) === session.undo?.operationId, 'A later action requires a new review', 409);
          updated = {...session, ...session.undo.restore, undo:null};
        } else if (action === 'restore') {
          requireValue(['original','purchased','remaining'].includes(input.basis), 'Choose the source of restored quantities');
          const source = previous?.['trip:' + id(input.sourceSessionId)];
          requireValue(source?.finished, 'A completed source trip is required', 404);
          updated = unpricedCopy(source, sessionId, input.basis, input.lineIds);
        } else {
          updated = {...finishSession(session, input.decisions, now()), undo:null};
          if (updated.remainderDecisions.some(entry => entry.action === 'next_trip')) {
            const target = id(input.nextSessionId);
            requireValue(target !== sessionId, 'Choose a new context for the open quantities', 409);
            carried = unpricedCopy({...updated, revision:input.revision + 1}, target, 'next_trip');
            carried.updatedAt = new Date(now()).toISOString();
            updated.remainderSessionId = target;
          } else requireValue(input.nextSessionId === undefined, 'No remaining quantities selected for transfer');
        }
        updated.revision = input.revision + 1;
        updated.updatedAt = new Date(now()).toISOString();
        updated.operations = [...updated.operations, { id: operationId, request, revision: updated.revision }];
        totals(updated, now()); // Validate aggregate amounts before acknowledging a commit.
      }
      if (carried) requireValue(!previous?.['trip:' + carried.sessionId], 'The next shopping context already exists', 409);
      const next = { ...previous, ['trip:' + sessionId]: updated, ...(carried && {['trip:' + carried.sessionId]:carried}) };
      if (await store.setIfCurrent(purchaseKey(user), previous, next, user)) {
        return { appliedRevision: updated.revision, replayed: false, session: await view(updated, now()) };
      }
    }
    throw Object.assign(new Error('Please retry the session update'), {status: 409});
  }

  async function get(user, sessionId) {
    const { session } = await load(user, sessionId);
    requireValue(session, 'Unknown session', 404);
    return view(session, now());
  }
  async function snapshot(user, sessionId, revision) {
    const {session} = await load(user,sessionId);
    requireValue(session, 'Unknown session',404);
    count(revision,1);
    const entry = session.planVersions?.find(row => row.revision === revision);
    if (!entry) {
      requireValue(!session.planVersions?.length && revision === 1, 'Unknown plan revision',404);
      return {revision:1,planId:digest(session.original),confirmedAt:null,plan:session.original,
        estimate:session.originalEstimate ?? coverage(session.original.lines)};
    }
    const plan = entry.planId === session.originalPlanId ? session.original : session.planObjects[entry.planId];
    requireValue(plan && digest(plan) === entry.planId, 'Plan snapshot is unavailable',503);
    return {...entry,plan};
  }
  async function history(user, cursor, limit) {
    const ledger = await store.get(purchaseKey(user));
    requireValue(!ledger?.deleted, 'Purchase account was deleted', 410);
    return historyPage(ledger, cursor, limit);
  }
  return { preview, mutate, get, history, snapshot };
}

export function purchaseRoutes(store, execute, readJson) {
  const service = purchaseService(store, execute);
  const routes = {
    ['GET ' + base + '/plan']: (url, req, res, me) => service.snapshot(me,url.searchParams.get('sessionId'),Number(url.searchParams.get('revision'))),
    ['GET ' + base + '/history']: (url, req, res, me) => service.history(me, url.searchParams.get('cursor'),
      Number(url.searchParams.get('limit') ?? 20)),
    ['GET ' + base + '/session']: (url, req, res, me) => service.get(me, url.searchParams.get('sessionId')),
    ['POST ' + base + '/preview']: async (url, req, res, me) => service.preview(me, await readJson(req, 48_000)),
  };
  for (const action of ['confirm','collect','observe-shelf','close-stop','finish','restore','undo']) {
    routes['POST ' + base + '/' + action] = async (url, req, res, me) =>
      service.mutate(me, await readJson(req, 48_000), action);
  }
  return routes;
}
