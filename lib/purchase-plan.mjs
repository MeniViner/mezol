import { createHash } from 'node:crypto';
import { basketPlanInputs, computeBasketPlan } from './basket-plan.mjs';
import { checkoutOffers, privateRecommendation } from './checkout-prices.mjs';

export function requireValue(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}

export function fields(value, allowed) {
  requireValue(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(k => allowed.includes(k)), 'Unexpected request fields');
}

export function id(value) {
  requireValue(typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:|-]{0,127}$/.test(value), 'Invalid identifier');
  return value;
}

export function count(value, min = 0, max = Number.MAX_SAFE_INTEGER) {
  requireValue(Number.isSafeInteger(value) && value >= min && value <= max, 'Invalid amount');
  return value;
}

export function distinct(values) {
  requireValue(new Set(values).size === values.length, 'Duplicate identifiers');
}

export function digest(value) {
  const canonical = JSON.stringify(value, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
  return createHash('sha256').update(canonical).digest('hex');
}

function settings(input, closed) {
  fields(input, ['stores', 'extraStopCents', 'maxStops']);
  requireValue(Array.isArray(input.stores) && input.stores.length <= 12, 'Select up to 12 stores');
  const stores = input.stores.map(store => {
    fields(store, ['id', 'region']);
    requireValue(!closed.has(store.id), 'A closed stop cannot be replanned', 409);
    return { id: id(store.id), region: id(store.region) };
  });
  distinct(stores.map(s => s.id));
  requireValue(new Set(stores.map(s => s.region)).size <= 8, 'Select up to eight regions');
  return { stores, extraStopCents: count(input.extraStopCents ?? 0, 0, 100_000_000),
    maxStops: count(input.maxStops ?? 3, 1, 3) };
}

function need({ id: key, name, productId, quantity, unit, lockedStoreId }) {
  requireValue(typeof name === 'string' && name.trim() && name.length <= 180, 'Invalid item name');
  requireValue(productId === null || (typeof productId === 'string' && /^[a-f0-9]{32}$/.test(productId)), 'Invalid serving product');
  const priceableUnit = unit === 'package' || unit === 'g';
  const openUnit = productId === null && (unit === 'piece' || unit === 'ml');
  requireValue(priceableUnit || openUnit, 'Choose a package or weight before pricing a piece or volume');
  return { id: id(key), name: name.trim(), productId, quantity: count(quantity, 1, 999_999), unit,
    ...(lockedStoreId != null && {lockedStoreId: id(lockedStoreId)}) };
}

function demands(current, changes, receipts) {
  requireValue(Array.isArray(changes) && changes.length <= 100, 'Invalid item changes');
  const remaining = new Map(current.map(row => [row.id, need(row)]));
  const purchased = new Set(receipts.flatMap(stop => stop.items.map(row => row.id)));
  distinct(changes.map(change => id(change?.id)));
  for (const change of changes) {
    fields(change, ['id', 'name', 'productId', 'quantity', 'unit', 'lockedStoreId']);
    if (change.quantity === 0) {
      requireValue(Object.keys(change).length === 2 && remaining.delete(change.id), 'Only an outstanding item can be removed');
      continue;
    }
    const previous = remaining.get(change.id);
    requireValue(previous || !purchased.has(change.id), 'Use a new need ID for a new purchase', 409);
    remaining.set(change.id, need({ ...previous, ...change }));
  }
  requireValue(remaining.size <= 50, 'A session can quote up to 50 outstanding lines');
  return [...remaining.values()];
}

function groupProducts(lines) {
  const groups = new Map();
  for (const row of lines) {
    const key = row.productId ?? 'need:' + row.id;
    const group = groups.get(key) || { id: row.productId, qty: 0, unit: row.unit, items: [] };
    requireValue(group.unit === row.unit, 'Conflicting units for the same product');
    if (row.lockedStoreId) {
      requireValue(!group.lock || row.lockedStoreId === group.lock, 'One approved SKU cannot span conflicting store locks');
      group.lock = row.lockedStoreId;
    }
    group.qty += row.quantity;
    group.items.push(row);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function commercialLine(group) {
  return {product_id: group.id, quantity: group.unit === 'g' ? String(group.qty / 1000) : group.qty,
    unit: group.unit === 'g' ? 'kg' : group.unit, ...(group.lock && {locked_store_id:group.lock})};
}

function selectGroups(selection, choices, groups) {
  fields(selection, ['approvalId', 'inputs', 'route']);
  requireValue(typeof selection.approvalId === 'string' && /^[a-f0-9]{64}$/.test(selection.approvalId), 'Invalid plan fingerprint');
  const input = basketPlanInputs({...selection.inputs, operation:'plan_basket'});
  requireValue(selection.inputs && !Object.hasOwn(selection.inputs, 'operation'), 'Unexpected plan input');
  const storeIds = choices.stores.map(store => store.id).sort();
  const regions = [...new Set(choices.stores.map(store => store.region))].sort();
  const same = (a,b) => a.length === b.length && a.every((value, i) => value === b[i]);
  requireValue(same(input.store_ids, storeIds) && same(input.regions, regions) && input.max_stops === choices.maxStops &&
    input.extra_stop_cost_cents === choices.extraStopCents && input.lines.length === groups.length,
    'The shopping scope or basket has changed', 409);
  const pending = new Set(groups);
  const ordered = input.lines.map(line => {
    const matching = [...pending].filter(group => {
      const local = commercialLine(group);
      return local.product_id === line.product_id && local.quantity === line.quantity && local.unit === line.unit &&
        (!group.lock || group.lock === line.locked_store_id);
    });
    const group = matching.find(g => g.lock === line.locked_store_id) || matching[0];
    requireValue(group, 'The products, units, quantities or store locks have changed', 409);
    pending.delete(group);
    if (line.locked_store_id) group.lock = line.locked_store_id;
    return group;
  });
  if (typeof selection.route === 'string') {
    requireValue(['recommended','best_complete_single','best_complete_split'].includes(selection.route), 'Unknown plan option');
  } else {
    fields(selection.route, ['storeId']);
    requireValue(input.store_ids.includes(selection.route.storeId), 'Select a store in the comparison');
  }
  return {input, ordered};
}

export function noQuote(row, reason) {
  return { ...need(row), storeId: null, unitCents: null, estimateCents: null,
    promotion: null, sourceTimestamp: null, reason };
}

function spreadOffer(group, offer, allocations) {
  // Keep group-only discounts intact. Apportion whole agorot so two needs for
  // the same SKU cannot double-spend a discount or change the group subtotal.
  let quantity = 0, assigned = 0;
  const total = BigInt(count(offer.estimate));
  const units = BigInt(group.qty);
  for (const row of group.items) {
    quantity += row.quantity;
    const part = Number((2n * total * BigInt(quantity) + units) / (2n * units));
    allocations.set(row.id, { ...row, storeId: offer.storeId, unitCents: offer.unit_price_cents,
      estimateCents: part - assigned, sourceTimestamp: offer.source_timestamp,
      ...(group.lock && {lockedStoreId:group.lock}),
      promotion: offer.promotion ? { id: offer.promotion.id, endsAt: offer.promotion.ends_at } : null,
      reason: null });
    assigned = part;
  }
}

export async function quoteRemaining(session, input, execute) {
  fields(input, ['settings', 'changes', 'selection']);
  const receipts = session?.receipts || [];
  const choices = settings(input.settings ?? session?.remaining.settings, new Set(receipts.map(s => s.storeId)));
  const lines = demands(session?.remaining.lines || [], input.changes ?? [], receipts);
  let groups = groupProducts(lines);
  const storeIds = choices.stores.map(store => store.id);
  requireValue(groups.every(group => !group.lock || storeIds.includes(group.lock)), 'A locked store is closed or unselected', 409);
  const selection = input.selection;
  let planning = {lines:groups.map(commercialLine), store_ids:storeIds,
    regions:[...new Set(choices.stores.map(s => s.region))], max_stops:choices.maxStops, extra_stop_cost_cents:choices.extraStopCents};
  if ('selection' in input) {
    const checked = selectGroups(selection, choices, groups);
    planning = checked.input;
    groups = checked.ordered;
  }
  let releaseId = null;
  let approved = null;
  const allocations = new Map();
  if (selection || groups.some(g => g.id) && storeIds.length) {
    requireValue(execute, 'Price engine is unavailable', 503);
    const commercial = planning.lines.filter(line => line.product_id !== null)
      .map(({product_id, quantity, unit}) => ({product_id, quantity, unit}));
    const response = await execute({ operation: selection ? 'basket_for_checkout' : 'basket',
      ...(selection && {release_id:planning.release_id}), store_ids:planning.store_ids, regions:planning.regions, lines:commercial });
    const data = response.data;
    requireValue(response.status === 200 && data, 'Unable to obtain this basket quote', response.status === 400 ? 400 : 503);
    if (selection) requireValue(data.release_id === planning.release_id, 'The comparison release has changed', 409);
    releaseId = data.release_id || data.generated_at;
    requireValue(typeof releaseId === 'string' && releaseId.length, 'Unversioned basket quote', 503);
    const offers = checkoutOffers(planning, data);
    let chosen;
    if (selection) {
      const result = computeBasketPlan({...planning, operation:'plan_basket'}, data);
      requireValue(result.approval_id === selection.approvalId, 'Refresh the shelf-price comparison', 409);
      chosen = typeof selection.route === 'string' ? result[selection.route]
        : result.single_store_options.find(option => option.store_ids[0] === selection.route.storeId);
      requireValue(chosen, 'The selected route is unavailable', 409);
      approved = {approvalId:result.approval_id, generatedAt:result.generated_at,
        inputs:result.inputs, option:selection.route, route:chosen};
    } else {
      chosen = privateRecommendation(planning, offers, groups);
    }
    for (const assignment of chosen.assignments) {
      const index = assignment.line_index, storeId = assignment.store_id;
      const offer = offers[index][planning.store_ids.indexOf(storeId)];
      spreadOffer(groups[index], {...offer, storeId}, allocations);
    }
    for (const group of groups) {
      if (!group.lock) continue;
      for (const row of group.items) {
        if (!allocations.has(row.id)) allocations.set(row.id, noQuote({...row, lockedStoreId:group.lock},
          group.id ? 'no_fresh_quote' : 'unmatched_need'));
      }
    }
  }
  return {settings:choices, releaseId, ...(approved && {selection:approved, plannedStoreIds:approved.route.store_ids}),
    lines:lines.map(row => allocations.get(row.id) ?? noQuote(row, row.productId ? 'no_fresh_quote' : 'unmatched_need'))};
}

export function coverage(lines) {
  const priced = lines.filter(row => row.estimateCents !== null);
  const subtotal = count(priced.reduce((sum, row) => sum + row.estimateCents, 0));
  return { lines: lines.length, priced: priced.length, knownSubtotalCents: priced.length || !lines.length ? subtotal : null,
    totalCents: lines.length === priced.length ? subtotal : null };
}

export function lostPromotions(before, after) {
  const next = new Map(after.map(row => [row.id, row]));
  return before.filter(row => row.promotion && (next.get(row.id)?.storeId !== row.storeId ||
      next.get(row.id)?.promotion?.id !== row.promotion.id))
    .map(row => ({ lineId: row.id, storeId: row.storeId, promotionId: row.promotion.id }));
}
