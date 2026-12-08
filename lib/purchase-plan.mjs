import { createHash } from 'node:crypto';
import { checkoutCell, releaseKey } from '../household/serving.js';
import { nationalPlans } from '../household/serving-plan.js';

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

function need({ id: key, name, productId, quantity, unit }) {
  requireValue(typeof name === 'string' && name.trim() && name.length <= 180, 'Invalid item name');
  requireValue(productId === null || (typeof productId === 'string' && /^[a-f0-9]{32}$/.test(productId)), 'Invalid serving product');
  const priceableUnit = unit === 'package' || unit === 'g';
  const openUnit = productId === null && (unit === 'piece' || unit === 'ml');
  requireValue(priceableUnit || openUnit, 'Choose a package or weight before pricing a piece or volume');
  return { id: id(key), name: name.trim(), productId, quantity: count(quantity, 1, 999_999), unit };
}

function demands(current, changes, receipts) {
  requireValue(Array.isArray(changes) && changes.length <= 100, 'Invalid item changes');
  const remaining = new Map(current.map(row => [row.id, need(row)]));
  const purchased = new Set(receipts.flatMap(stop => stop.items.map(row => row.id)));
  distinct(changes.map(change => id(change?.id)));
  for (const change of changes) {
    fields(change, ['id', 'name', 'productId', 'quantity', 'unit']);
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
    if (!row.productId) continue;
    const group = groups.get(row.productId) || { id: row.productId, qty: 0, unit: row.unit, items: [] };
    requireValue(group.unit === row.unit, 'Conflicting units for the same product');
    group.qty += row.quantity;
    group.items.push(row);
    groups.set(row.productId, group);
  }
  return [...groups.values()];
}

export function noQuote(row, reason) {
  return { ...need(row), storeId: null, unitCents: null, estimateCents: null,
    promotion: null, sourceTimestamp: null, reason };
}

function spreadOffer(group, offer, allocations) {
  // Keep group-only discounts intact. Apportion whole agorot so two needs for
  // the same SKU cannot double-spend a discount or change the group subtotal.
  let quantity = 0, assigned = 0;
  const total = BigInt(count(offer.sum));
  const units = BigInt(group.qty);
  for (const row of group.items) {
    quantity += row.quantity;
    const part = Number((2n * total * BigInt(quantity) + units) / (2n * units));
    allocations.set(row.id, { ...row, storeId: offer.sid, unitCents: offer.each,
      estimateCents: part - assigned, sourceTimestamp: offer.priceDate,
      promotion: offer.promotion ? { id: offer.promotion.id, endsAt: offer.promotion.ends_at } : null,
      reason: null });
    assigned = part;
  }
}

function choosePlan(options, groups, storeOrder, stopCost) {
  const plans = [...options.singles, ...options.pairs, ...options.triples];
  const needsPerProduct = new Map(groups.map(group => [group.id, group.items.length]));
  const missingNeeds = plan => plan.missing.reduce((n, product) => n + needsPerProduct.get(product), 0);
  const fewestMissing = Math.min(...plans.map(missingNeeds));
  const candidates = plans.filter(plan => missingNeeds(plan) === fewestMissing);
  function preferredStops(a, b) {
    if (a.ids.length !== b.ids.length) return a.ids.length - b.ids.length;
    for (let i = 0; i < a.ids.length; i++) {
      const order = storeOrder.indexOf(a.ids[i]) - storeOrder.indexOf(b.ids[i]);
      if (order) return order;
    }
    return 0;
  }
  // Different missing products make subtotals incomparable. Anchor those
  // ties on the shopper's stop order before minimizing cost within one basket.
  candidates.sort(preferredStops);
  const missing = new Set(candidates[0].missing);
  const equivalent = candidates.filter(plan => plan.missing.length === missing.size &&
    plan.missing.every(product => missing.has(product)));
  const adjusted = plan => plan.total + Math.max(0, plan.used.length - 1) * stopCost;
  return equivalent.sort((a, b) => adjusted(a) - adjusted(b) || preferredStops(a, b))[0];
}

export async function quoteRemaining(session, input, execute) {
  fields(input, ['settings', 'changes']);
  const receipts = session?.receipts || [];
  const choices = settings(input.settings ?? session?.remaining.settings, new Set(receipts.map(s => s.storeId)));
  const lines = demands(session?.remaining.lines || [], input.changes ?? [], receipts);
  const groups = groupProducts(lines);
  let releaseId = null;
  const allocations = new Map();
  if (groups.length && choices.stores.length) {
    requireValue(execute, 'Price engine is unavailable', 503);
    const storeIds = choices.stores.map(s => s.id);
    const {status, data} = await execute({ operation: 'basket', store_ids: storeIds,
      regions: [...new Set(choices.stores.map(s => s.region))], lines: groups.map(group => ({
        product_id: group.id, quantity: group.unit === 'g' ? String(group.qty / 1000) : group.qty,
        unit: group.unit === 'g' ? 'kg' : 'package',
      })) });
    requireValue(status === 200 && data?.schema_version === 1 && data.currency === 'ILS' &&
      Array.isArray(data.lines) && Number.isFinite(Date.parse(data.at)), 'Unable to obtain this basket quote', status === 400 ? 400 : 503);
    releaseId = releaseKey(data);
    requireValue(typeof releaseId === 'string' && releaseId.length, 'Unversioned basket quote', 503);
    const products = new Map(data.lines.map(row => [row.product_id, row]));
    const prices = groups.map(group => {
      const cells = Object.create(null);
      for (const store of storeIds) {
        const cell = checkoutCell(products.get(group.id)?.stores[store], [], Date.parse(data.at), data.at);
        if (cell?.freshness === 'fresh') cells[store] = cell;
      }
      return { id: group.id, qty: group.qty, cells };
    });
    const {o} = nationalPlans(prices, storeIds, { cost: choices.extraStopCents,
      stops: choices.maxStops, mode: 'best' });
    const selected = choosePlan(o, groups, storeIds, choices.extraStopCents);
    for (const offer of selected.rows) {
      spreadOffer(groups.find(group => group.id === offer.id), offer, allocations);
    }
  }
  return { settings: choices, releaseId, lines: lines.map(row => allocations.get(row.id) ??
    noQuote(row, row.productId ? 'no_fresh_quote' : 'unmatched_need')) };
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
