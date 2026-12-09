import { storeDiscounts } from './basket-promotions.mjs';
import { linePrice } from './checkout-prices.mjs';
import { count, coverage, digest, distinct, fields, id, noQuote, requireValue } from './purchase-plan.mjs';

const basis = {package:'package', piece:'piece', g:'kg', ml:'litre'};

export function atStore(session, storeId) {
  const plan = session.remaining;
  if (storeId === null) {
    requireValue(!plan.settings.stores.length && !session.receipts.some(receipt => receipt.storeId === null),
      'Choose an open visit', 409);
    return null;
  }
  id(storeId);
  requireValue(plan.settings.stores.some(store => store.id === storeId), 'This stop is closed or unselected', 409);
  requireValue(!plan.plannedStoreIds || plan.plannedStoreIds.includes(storeId), 'This store is outside the approved route', 409);
  return storeId;
}

export function atAllocation(session, storeId, key) {
  const row = session.remaining.lines.find(item => item.id === id(key));
  requireValue(row && (!row.storeId || row.storeId === storeId) && (!row.lockedStoreId || row.lockedStoreId === storeId),
    'Item is unavailable at this stop', 409);
  return row;
}

export function collect(session, pick) {
  fields(pick, ['id','storeId','quantity']);
  const storeId = atStore(session, pick.storeId);
  const row = atAllocation(session, storeId, pick.id);
  const quantity = count(pick.quantity, 0, row.unit === 'g' ? 999_999 : row.quantity);
  const cart = session.cart ?? [];
  const previous = cart.find(entry => entry.id === row.id);
  requireValue(!previous || previous.storeId === storeId, 'Return the item before changing its stop', 409);
  const other = cart.filter(entry => entry.id !== row.id);
  return {...session, cart:quantity ? [...other, {id:row.id, storeId, quantity}] : other};
}

export function observeShelf(session, observation, now) {
  fields(observation, ['id','storeId','unitCents','basis']);
  const storeId = atStore(session, observation.storeId);
  const row = atAllocation(session, storeId, observation.id);
  requireValue(observation.basis === basis[row.unit], 'The observed price basis does not match the shopping unit');
  const observations = (session.shelfObservations ?? []).filter(entry => !(entry.id === row.id && entry.storeId === storeId));
  if (observation.unitCents !== null) observations.push({id:row.id, storeId, basis:observation.basis,
    unitCents:count(observation.unitCents, 0, 1_000_000_000), observedAt:new Date(now).toISOString(), source:'shopper'});
  return {...session, shelfObservations:observations};
}

export function itemEstimate(row, quantity, groupUnchanged, observation, now) {
  const promotion = groupUnchanged && !observation && row.promotion &&
    Number.isSafeInteger(row.promotion.validThrough) && now <= row.promotion.validThrough && Date.parse(row.promotion.endsAt) > now
    ? row.promotion : null;
  // Keep the original apportioned agorot for a fully accepted multi-need SKU
  // when the terms still apply. A private observation has its own price basis.
  const useQuote = quantity === row.quantity && !observation && (!row.promotion || promotion);
  const unitBasis = row.unit === 'g' || row.unit === 'ml' ? 1000 : 1;
  const regularShelfCents = quantity === row.quantity && row.regularShelfCents != null ? row.regularShelfCents :
    linePrice(row.unitCents,quantity,unitBasis);
  const estimateCents = useQuote ? row.estimateCents : observation ? linePrice(observation.unitCents,quantity,unitBasis) : regularShelfCents;
  return {...row, quantity, regularShelfCents, estimateCents, promotion, ...(observation && {shelfObservation:observation})};
}

export function estimatedItems(session, now, picks, stopId) {
  const rows = session.remaining.lines;
  const observations = session.shelfObservations ?? [];
  const group = (storeId, productId) => JSON.stringify([storeId, productId]);
  const changed = new Set(observations.map(entry => group(entry.storeId, rows.find(row => row.id === entry.id)?.productId)));
  if (picks) {
    for (const row of rows) {
      if ((row.storeId ?? stopId) === stopId && (picks.get(row.id) ?? 0) !== row.quantity) changed.add(group(stopId,row.productId));
    }
  }
  return rows.flatMap(row => {
    const quantity = picks ? picks.get(row.id) ?? 0 : Math.max(row.quantity,
      session.cart?.find(entry => entry.id === row.id)?.quantity ?? 0);
    if (!quantity) return [];
    const storeId = picks ? stopId : row.storeId ?? session.cart?.find(entry => entry.id === row.id)?.storeId ?? null;
    const observation = observations.find(entry => entry.id === row.id && entry.storeId === storeId);
    return [{...itemEstimate(row, quantity, !changed.has(group(storeId,row.productId)), observation, now), storeId}];
  });
}

// Explain the winning price per store. A mutually exclusive basket promotion
// replaces all line offers at that stop even when some of them qualified.
function explainCheckout(rows, estimate, terms) {
  if (!rows.length || estimate.totalCents === null || rows.some(row => row.retainedSource ||
      row.shelfObservation || !Number.isSafeInteger(row.regularShelfCents))) return estimate;
  const listed = rows.reduce((sum,row) => sum + row.regularShelfCents,0);
  if (!Number.isSafeInteger(listed) || listed <= estimate.totalCents) return estimate;
  const applied = (estimate.basketAdjustments ?? []).filter(rule => rule.additionalDiscountCents > 0);
  const replaced = new Set(applied.map(rule => rule.storeId));
  const membershipRequired = rows.some(row => row.promotion?.membershipRequired && !replaced.has(row.storeId)) ||
    applied.some(rule => terms.rules.some(t => t.id === rule.id && t.store_id === rule.storeId && t.club_id !== '0'));
  const money = cents => '₪' + Math.floor(cents/100) + '.' + String(cents%100).padStart(2,'0');
  const discount = listed - estimate.totalCents;
  const text = 'מחיר המדף של הפריטים הוא ' + money(listed) + '. לפי תנאי המבצעים ההנחה היא ' +
    money(discount) + ' והאומדן הוא ' + money(estimate.totalCents) + '.' +
    (membershipRequired ? ' ההנחה תלויה בזכאות שלך במועדון.' : '') + ' הסכום הסופי ייקבע בקופה.';
  return {...estimate,promotionExplanation:{listedCents:listed,discountCents:discount,membershipRequired,text}};
}

export function checkoutEstimate(rows, terms, now) {
  const estimate = coverage(rows);
  if (estimate.totalCents === null || !rows.length) return estimate;
  if (!terms?.rules.length) return explainCheckout(rows,estimate,terms);
  const evidence = rows.map(row => ({storeId:row.storeId, productId:row.productId, estimateCents:row.estimateCents,
    quantity:row.quantity,unit:row.unit,retained:row.retainedSource === true,
    thresholdStale:!Number.isSafeInteger(row.bundleShelfValidThrough) || now > row.bundleShelfValidThrough,
    bundleStale:!Number.isSafeInteger(row.bundleShelfValidThrough) || now > row.bundleShelfValidThrough,
    observed:Boolean(row.shelfObservation) || (terms.releaseId !== row.priceReleaseId),shelfCents:row.regularShelfCents ?? linePrice(row.unitCents,row.quantity,row.unit === 'g' || row.unit === 'ml' ? 1000 : 1)}));
  const adjustments = storeDiscounts(evidence,terms.rules,new Date(now).toISOString());
  const discount = adjustments.reduce((sum,rule) => sum + rule.additionalDiscountCents,0);
  return explainCheckout(rows,{...estimate,knownSubtotalCents:estimate.knownSubtotalCents - discount,totalCents:estimate.totalCents - discount,
    itemEstimateBeforeBasketDiscountsCents:estimate.totalCents, basketAdjustments:adjustments},terms);
}

// A possible transfer opens the ordinary remainder preview. Only its new target quote
// can establish the effect on the entire basket. These options never move an allocation.
function promotionReview(session, storeId, estimate, cart) {
  const missing = estimate.basketAdjustments?.find(row =>
    row.storeId === storeId && (row.shortfallCents > 0 || row.missingPackages?.length));
  if (!missing) return [];
  const rule = session.remaining.basketTerms.rules.find(row => row.store_id === storeId && row.id === missing.id);
  const shortages = new Map((missing.missingPackages ?? []).map(row => [row.productId,row.packages]));
  const choices = [{action:'continue_without_promotion',promotionId:missing.id}];
  for (const row of session.remaining.lines) {
    if (!row.productId || !row.storeId || row.storeId === storeId ||
        (row.lockedStoreId && row.lockedStoreId !== storeId)) continue;
    const open = row.quantity - (cart.find(p => p.id === row.id)?.quantity ?? 0);
    if (open <= 0) continue;
    if (missing.shortfallCents > 0 ? !rule.eligible_products.includes(row.productId) :
        (row.unit !== 'package' || !shortages.has(row.productId))) continue;
    choices.push({action:'preview_existing_transfer',promotionId:missing.id,allocationId:row.id,
      sourceStoreId:row.storeId,targetStoreId:storeId,unit:row.unit,
      maxOpenQuantity:Math.min(open,shortages.get(row.productId) ?? open),requiresQuote:true});
  }
  return choices;
}

export function visitProgress(session, now) {
  if (session.finished) return [];
  const cart = session.cart ?? [];
  const storeIds = session.remaining.plannedStoreIds ?? session.remaining.settings.stores.map(store => store.id);
  const ordered = session.remaining.storeOrder ?? storeIds;
  const stops = ordered.filter(store => storeIds.includes(store));
  if (!stops.length && !session.remaining.settings.stores.length && session.remaining.lines.length &&
      !session.receipts.some(receipt => receipt.storeId === null)) stops.push(null);
  return stops.map(storeId => {
    const picks = new Map(cart.filter(entry => entry.storeId === storeId).map(entry => [entry.id, entry.quantity]));
    const allocated = session.remaining.lines.filter(row => row.storeId === storeId || picks.has(row.id));
    const needs = new Map();
    for (const row of allocated) {
      const needId = row.needId ?? row.id;
      needs.set(needId, (needs.get(needId) ?? true) && (picks.get(row.id) ?? 0) >= row.quantity);
    }
    const estimate = checkoutEstimate(estimatedItems(session,now,picks,storeId),session.remaining.basketTerms,now);
    const review = promotionReview(session,storeId,estimate,cart);
    return {storeId,allocatedNeeds:needs.size,fullyCollectedNeeds:[...needs.values()].filter(Boolean).length,
      cart:estimate,...(review.length && {promotionReview:review})};
  });
}

export function purchaseCoverage(session) {
  const original = new Map(), purchased = new Map();
  function add(table, row) {
    const needId = row.needId ?? row.id;
    // Physical units from different SKUs or bases cannot verify a matching
    // quantity even when approvals retain the same logical need ID.
    const identity = JSON.stringify([row.productId,row.unit]);
    const quantities = table.get(needId) ?? new Map();
    quantities.set(identity, (quantities.get(identity) ?? 0) + row.quantity);
    table.set(needId,quantities);
  }
  for (const row of session.original.lines) add(original,row);
  for (const receipt of session.receipts) for (const row of receipt.items) add(purchased,row);
  let fullyPurchased = 0, partiallyPurchased = 0, changedNeeds = 0;
  for (const [needId, quantities] of original) {
    const actual = purchased.get(needId);
    if (!actual) continue;
    const complete = [...quantities].every(([key, quantity]) => (actual.get(key) ?? 0) >= quantity);
    if (complete) fullyPurchased++;
    else partiallyPurchased++;
    if (actual.size !== quantities.size || [...actual].some(([key,qty]) => qty !== quantities.get(key))) changedNeeds++;
  }
  return {requested:original.size, purchasedDistinct:purchased.size, fullyPurchased, partiallyPurchased,
    changedNeeds:changedNeeds + [...purchased.keys()].filter(key => !original.has(key)).length};
}

export function completedDifference(session, actualCents) {
  const plan = session.original;
  const reference = plan.selection?.reference;
  if (!session.finished || actualCents === null || !reference || session.remaining.lines.length || !plan.lines.length ||
      session.receipts.some(receipt => receipt.items.length &&
        (receipt.paymentScope !== 'collected_items' || receipt.privateEligibilityUsed))) return null;
  if (plan.lines.some(row => !row.productId || row.estimateCents === null || (row.promotion && reference.basis === 'shelf')) ||
      plan.settings.clubMemberships?.length || (plan.basketTerms?.rules?.length && reference.basis === 'shelf')) return null;
  const tally = rows => {
    const map = new Map();
    for (const row of rows) {
      const key = digest([row.needId ?? row.id, row.productId, row.unit, row.requirements ?? null, row.condition ?? null, row.packageTarget ?? null]);
      map.set(key, (map.get(key) ?? 0) + row.quantity);
    }
    return map;
  };
  const original = tally(plan.lines), purchased = tally(session.receipts.flatMap(receipt => receipt.items));
  if (original.size !== purchased.size || [...original].some(([key, qty]) => purchased.get(key) !== qty)) return null;
  return {basis:'reported_payment_vs_original_estimated_reference', referenceStoreId:reference.storeId,
    referenceReleaseId:plan.releaseId, referenceCents:reference.estimateCents, paidReportedCents:actualCents,
    differenceCents:reference.estimateCents - actualCents, versusOriginalEstimateCents:actualCents - (session.originalEstimate?.totalCents ?? coverage(plan.lines).totalCents)};
}

export function finishSession(session, decisions, now) {
  requireValue(!session.cart?.length, 'Close or return the collected items before finishing', 409);
  const rows = session.remaining.lines;
  const values = decisions ?? rows.map(row => ({id:row.id, action:'keep'}));
  requireValue(Array.isArray(values) && values.length === rows.length, 'Choose a disposition for every outstanding allocation');
  const byId = new Map(rows.map(row => [row.id,row]));
  const remainderDecisions = values.map(decision => {
    fields(decision, ['id','action']);
    const row = byId.get(id(decision.id));
    requireValue(row && ['keep','defer','skip','next_trip'].includes(decision.action), 'Invalid remaining allocation decision');
    byId.delete(row.id);
    return {id:row.id, needId:row.needId ?? row.id, quantity:row.quantity, unit:row.unit, action:decision.action};
  });
  return {...session, finished:true, finishedAt:new Date(now).toISOString(), remainderDecisions, lostPromotions:[]};
}

export function unpricedCopy(source, targetId, mode, selectedIds) {
  const rows = mode === 'purchased' ? source.receipts.flatMap(receipt => receipt.items)
    : mode === 'remaining' || mode === 'next_trip' ? source.remaining.lines : source.original.lines;
  const eligible = mode === 'next_trip' ? rows.filter(row => source.remainderDecisions.some(decision =>
    decision.id === row.id && decision.action === 'next_trip')) : rows;
  if (selectedIds != null) {
    requireValue(Array.isArray(selectedIds) && selectedIds.length > 0 && selectedIds.length <= 50, 'Choose one to fifty allocations');
    distinct(selectedIds.map(id));
    requireValue(selectedIds.every(key => eligible.some(row => row.id === key)), 'Unknown source allocation');
  }
  const copied = new Map();
  for (const row of eligible) {
    if (selectedIds && !selectedIds.includes(row.id)) continue;
    const key = digest([row.needId ?? row.id, row.productId, row.unit, row.requirements ?? null, row.condition ?? null, row.packageTarget ?? null]);
    const accumulated = copied.get(key);
    if (accumulated) accumulated.quantity = count(accumulated.quantity + row.quantity, 1, 999_999);
    else copied.set(key, noQuote({id:'restored-' + digest([targetId,key]).slice(0,32),
      name:row.name, unit:row.unit, quantity:row.quantity, productId:row.productId,
      requirements:row.requirements, approval:row.approval, condition:row.condition}, 'restored_without_price'));
  }
  requireValue(copied.size > 0 && copied.size <= 50, 'Select one to fifty distinct needs to restore');
  const plan = {settings:{stores:[], extraStopCents:0,maxStops:3}, releaseId:null,
    priceMode:'list_only', storeOrder:[], lines:[...copied.values()]};
  return {sessionId:targetId, revision:1, original:plan, remaining:plan, receipts:[], cart:[],
    operations:[], finished:false, restoredFrom:{sessionId:source.sessionId, revision:source.revision, mode}};
}

export function historyPage(ledger, cursor, limit) {
  count(limit, 1, 50);
  let last;
  if (cursor != null) {
    requireValue(typeof cursor === 'string' && cursor.length <= 256, 'Invalid history cursor');
    try { last = JSON.parse(Buffer.from(cursor,'base64url').toString()); } catch { requireValue(false, 'Invalid history cursor'); }
    requireValue(Array.isArray(last) && last.length === 2 && typeof last[0] === 'string' && Number.isFinite(Date.parse(last[0])),
      'Invalid history cursor');
    id(last[1]);
  }
  const rows = Object.entries(ledger ?? {}).filter(([key,row]) => key.startsWith('trip:') && row.finished).map(([,row]) => ({
    sessionId:row.sessionId, finishedAt:row.finishedAt ?? row.updatedAt, revision:row.revision,
    completedVisits:row.receipts.length, remainingAllocations:row.remaining.lines.length,
  })).sort((a,b) => a.finishedAt !== b.finishedAt ? (a.finishedAt < b.finishedAt ? 1 : -1) :
    a.sessionId === b.sessionId ? 0 : a.sessionId < b.sessionId ? -1 : 1);
  const page = rows.filter(row => !last || row.finishedAt < last[0] || (row.finishedAt === last[0] && row.sessionId > last[1]));
  const items = page.slice(0, limit);
  const tail = items.at(-1);
  return {items, nextCursor:page.length > limit ? Buffer.from(JSON.stringify([tail.finishedAt,tail.sessionId])).toString('base64url') : null};
}
