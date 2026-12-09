import { createHash } from 'node:crypto';
import { loadBasketTerms, relevantBasketRules } from './basket-promotions.mjs';
import { packageCoverage } from './package-quantities.mjs';
import { resolveIntent } from './intent-quote.mjs';
import { basketPlanInputs, computeBasketPlan } from './basket-plan.mjs';
import { checkoutOffers, linePrice, privateRecommendation } from './checkout-prices.mjs';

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
  fields(input, ['stores', 'extraStopCents', 'maxStops', 'clubMemberships','requiredStoreIds']);
  requireValue(Array.isArray(input.stores) && input.stores.length <= 12, 'Select up to 12 stores');
  const stores = input.stores.map(store => {
    fields(store, ['id', 'region']);
    requireValue(!closed.has(store.id), 'A closed stop cannot be replanned', 409);
    return { id: id(store.id), region: id(store.region) };
  });
  distinct(stores.map(s => s.id));
  requireValue(new Set(stores.map(s => s.region)).size <= 8, 'Select up to eight regions');
  const memberships = input.clubMemberships ?? [];
  requireValue(Array.isArray(memberships) && memberships.length <= 48, 'Invalid club memberships');
  const active = memberships.map(entry => {
    fields(entry, ['storeId', 'clubId']);
    requireValue(stores.some(store => store.id === entry.storeId) && entry.clubId !== '0', 'Invalid membership scope');
    return {storeId:id(entry.storeId), clubId:id(entry.clubId)};
  });
  distinct(active.map(entry => JSON.stringify([entry.storeId, entry.clubId])));
  const required = input.requiredStoreIds ?? [];
  requireValue(Array.isArray(required) && required.length <= (input.maxStops ?? 3) &&
    required.every(id => stores.some(store => store.id === id)), 'Required stops exceed the available choices');
  distinct(required);
  return { stores, ...(required.length && {requiredStoreIds:[...required].sort()}), ...(active.length && {clubMemberships:active}), extraStopCents: count(input.extraStopCents ?? 0, 0, 100_000_000),
    maxStops: count(input.maxStops ?? 3, 1, 3) };
}

function need({ id: key, needId, name, productId, quantity, unit, lockedStoreId, requirements, approval, condition, packageTarget, packageMatch }) {
  requireValue(typeof name === 'string' && name.trim() && name.length <= 180, 'Invalid item name');
  requireValue(productId === null || (typeof productId === 'string' && /^[a-f0-9]{32}$/.test(productId)), 'Invalid serving product');
  const priceableUnit = unit === 'package' || unit === 'g';
  const openUnit = productId === null && (unit === 'piece' || unit === 'ml');
  requireValue(priceableUnit || openUnit, 'Choose a package or weight before pricing a piece or volume');
  if (packageTarget != null) {
    fields(packageTarget,['unit','quantity','allowExcess']);
    requireValue(['g','ml','piece'].includes(packageTarget.unit) && typeof packageTarget.allowExcess === 'boolean',
      'Invalid package target or surplus consent');
    count(packageTarget.quantity,1,999_999);
    requireValue(unit === 'package', 'Choose commercial packages for a package target');
  }
  if (requirements != null) {
    fields(requirements, ['manufacturer','package_count','requires_dietary_proof']);
    if ('manufacturer' in requirements) requireValue(typeof requirements.manufacturer === 'string' &&
      requirements.manufacturer.trim() && requirements.manufacturer.length <= 120, 'Invalid required manufacturer');
    if ('package_count' in requirements) count(requirements.package_count, 1, 999_999);
    if ('requires_dietary_proof' in requirements) requireValue(typeof requirements.requires_dietary_proof === 'boolean', 'Invalid proof requirement');
  }
  if (condition != null) {
    fields(condition, ['type','maxCents']);
    if (condition.type === 'verified_promotion') requireValue(!('maxCents' in condition), 'Unexpected promotion condition');
    else {
      requireValue(condition.type === 'maximum_unit_price', 'Unsupported price condition');
      count(condition.maxCents,0,1_000_000_000);
    }
  }
  return { id: id(key), ...(packageTarget && {packageTarget}), ...(packageMatch && {packageMatch}), ...(requirements && {requirements}), ...(approval && {approval}), ...(condition && {condition}), ...(needId != null && {needId:id(needId)}), name: name.trim(), productId, quantity: count(quantity, 1, 999_999), unit,
    ...(lockedStoreId != null && {lockedStoreId: id(lockedStoreId)}) };
}

async function demands(current, changes, receipts, execute) {
  requireValue(Array.isArray(changes) && changes.length <= 100, 'Invalid item changes');
  const remaining = new Map(current.map(row => [row.id, need(row)]));
  const purchased = new Set(receipts.flatMap(stop => stop.items.map(row => row.id)));
  distinct(changes.map(change => id(change?.id)));
  for (const change of changes) {
    fields(change, ['id', 'name', 'productId', 'quantity', 'unit', 'lockedStoreId', 'requirements', 'approval','condition','packageTarget']);
    if (change.quantity === 0) {
      requireValue(Object.keys(change).length === 2 && remaining.delete(change.id), 'Only an outstanding item can be removed');
      continue;
    }
    const previous = remaining.get(change.id);
    requireValue(previous || !purchased.has(change.id), 'Use a new need ID for a new purchase', 409);
    const proposed = need({ ...previous, ...change });
    const differentSku = previous?.productId && proposed.productId !== previous.productId;
    if (differentSku && previous.requirements) requireValue(digest(proposed.requirements) === digest(previous.requirements),
      'A replacement must satisfy the current hard constraints', 409);
    const constrained = proposed.requirements && Object.keys(proposed.requirements).length;
    const packageNeedsCheck = proposed.packageTarget &&
      (!previous?.packageMatch || change.packageTarget || ('quantity' in change && previous?.quantity !== proposed.quantity));
    if (proposed.productId === null) {
      delete proposed.approval;
      delete proposed.packageMatch;
    }
    else if (change.approval || differentSku || packageNeedsCheck || (constrained && (!previous?.approval || change.requirements))) {
      fields(change.approval, ['lookup','releaseId']);
      requireValue(execute, 'Catalog verification is unavailable', 503);
      const result = await resolveIntent({operation:'resolve_intent',lookup:change.approval.lookup,
        requirements:proposed.requirements ?? {}, approval:{product_id:proposed.productId, release_id:change.approval.releaseId}},execute);
      requireValue(result.status === 200, 'Catalog verification is unavailable', 503);
      requireValue(result.data.state === 'confirmed' && result.data.selected_product_id === proposed.productId,
        'This replacement requires a verified, approved package and matching constraints', 409);
      if (proposed.packageTarget) {
        const candidate = result.data.candidates.find(row => row.product.id === proposed.productId);
        proposed.packageMatch = packageCoverage(candidate.product,proposed.packageTarget);
        requireValue(proposed.packageMatch && proposed.packageMatch.packages === proposed.quantity &&
          (proposed.packageTarget.allowExcess || !proposed.packageMatch.excess),
          'Review the actual packages, unit basis and any surplus before approving', 409);
      }
    }
    if (!proposed.packageTarget) delete proposed.packageMatch;
    remaining.set(change.id, proposed);
  }
  requireValue(remaining.size <= 50, 'A session can quote up to 50 outstanding lines');
  return [...remaining.values()];
}

function groupProducts(lines) {
  const groups = new Map();
  const locks = new Map();
  for (const row of lines) {
    if (!row.productId || !row.lockedStoreId) continue;
    const set = locks.get(row.productId) ?? new Set();
    set.add(row.lockedStoreId);
    locks.set(row.productId, set);
  }
  for (const row of lines) {
    const split = locks.get(row.productId)?.size > 1;
    requireValue(!split || row.lockedStoreId, 'Choose a stop for each allocation of this split SKU', 409);
    const key = JSON.stringify([row.productId ?? 'need:' + row.id, split ? row.lockedStoreId : null]);
    const group = groups.get(key) || { id: row.productId, qty: 0, unit: row.unit, items: [] };
    requireValue(group.unit === row.unit, 'Conflicting units for the same product');
    if (row.lockedStoreId) group.lock = row.lockedStoreId;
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
    input.extra_stop_cost_cents === choices.extraStopCents && same(input.required_store_ids ?? [], choices.requiredStoreIds ?? []) && input.lines.length === groups.length,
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
    requireValue(['recommended','best_complete_single','best_complete_split','travel_recommended'].includes(selection.route), 'Unknown plan option');
  } else {
    fields(selection.route, ['storeId', 'stopCount']);
    if ('storeId' in selection.route) requireValue(!('stopCount' in selection.route) && input.store_ids.includes(selection.route.storeId), 'Select a store in the comparison');
    else count(selection.route.stopCount, 1, input.max_stops);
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
  let quantity = 0, assigned = 0, assignedShelf = 0;
  const total = BigInt(count(offer.estimate));
  const units = BigInt(group.qty);
  const shelf = BigInt(count(offer.shelf_cents));
  for (const row of group.items) {
    quantity += row.quantity;
    const part = Number((2n * total * BigInt(quantity) + units) / (2n * units));
    const shelfPart = Number((2n * shelf * BigInt(quantity) + units) / (2n * units));
    allocations.set(row.id, { ...row, regularShelfCents:shelfPart - assignedShelf, priceReleaseId:offer.releaseId, storeId: offer.storeId, unitCents: offer.unit_price_cents,
      estimateCents: part - assigned,
      ...(row.packageMatch && {comparableUnitPrice:{
        per:{g:'kg',ml:'litre',piece:'piece'}[row.packageMatch.unit],
        regularUnitCents:linePrice(offer.unit_price_cents,row.packageMatch.unit === 'piece' ? 1 : 1000,row.packageMatch.perPackage)}}),
      sourceTimestamp: offer.source_timestamp,
      ...(group.lock && {lockedStoreId:group.lock}),
      promotion: offer.promotion ? { id: offer.promotion.id, endsAt: offer.promotion.ends_at } : null,
      reason: null });
    assigned = part;
    assignedShelf = shelfPart;
  }
}

// Collected units remain at their physical stop. A partial pick becomes a
// separate allocation with the same need identity when a replan is accepted.
function splitCart(session) {
  const open = [], held = [], cart = [];
  for (const row of session?.remaining.lines ?? []) {
    const pick = session.cart?.find(entry => entry.id === row.id);
    if (!pick) {
      open.push(row);
      continue;
    }
    const quantity = Math.min(pick.quantity, row.quantity);
    const partial = quantity < row.quantity;
    const allocationId = partial ? 'cart-' + digest([session.sessionId, row.id, session.revision]).slice(0, 32) : row.id;
    const observed = session.shelfObservations?.find(entry => entry.id === row.id && entry.storeId === pick.storeId);
    const item = {...row, id:allocationId, needId:row.needId ?? row.id, quantity, storeId:pick.storeId,
      priceReleaseId:row.priceReleaseId ?? session.remaining.releaseId, retainedInCart:true};
    // An open reallocation can change quantity/group eligibility. Only the
    // regular source amount survives until the entire offer is reverified.
    if (partial || item.promotion || observed) {
      item.promotion = null;
      item.regularShelfCents = partial ? linePrice(item.unitCents, quantity, item.unit === 'g' || item.unit === 'ml' ? 1000 : 1)
        : item.regularShelfCents ?? linePrice(item.unitCents,quantity,item.unit === 'g' || item.unit === 'ml' ? 1000 : 1);
      item.estimateCents = item.regularShelfCents;
    }
    held.push(item);
    cart.push({...pick, id:allocationId, ...(partial && {fromAllocationId:row.id})});
    if (partial) open.push({...row, needId:item.needId, quantity:row.quantity - quantity});
  }
  return {open, held, cart};
}

async function quoteGroups(planning, groups, selection, execute, memberships) {
  // The serving API permits one line per SKU per request. Differently locked
  // portions of the same SKU receive separate quotes at their exact quantities.
  const batches = [[]];
  const seen = new Set();
  groups.forEach((group, index) => {
    if (group.id && seen.has(group.id)) batches.push([index]);
    else batches[0].push(index);
    if (group.id) seen.add(group.id);
  });
  const offers = [];
  let first;
  for (const [batchIndex, batch] of batches.entries()) {
    const lines = batch.map(index => planning.lines[index]);
    const commercial = lines.filter(line => line.product_id !== null)
      .map(({product_id, quantity, unit}) => ({product_id, quantity, unit}));
    const release = planning.release_id ?? first?.release_id;
    const pinned = selection || (batchIndex > 0 && /^[a-f0-9]{64}$/.test(release));
    const response = await execute({operation:pinned ? 'basket_for_checkout' : 'basket',
      ...(pinned && {release_id:release}), store_ids:planning.store_ids, regions:planning.regions, lines:commercial});
    const data = response.data;
    requireValue(response.status === 200 && data, 'Unable to obtain this basket quote', response.status === 400 ? 400 : 503);
    if (release) requireValue(data.release_id === release, 'The comparison release has changed', 409);
    if (first) requireValue(first.release_id === data.release_id && first.generated_at === data.generated_at,
      'Recheck the basket on one publication', 409);
    first ??= data;
    const checked = checkoutOffers({...planning, lines}, data, memberships);
    batch.forEach((index, offset) => { offers[index] = checked[offset]; });
  }
  return {data:first, offers};
}

export async function quoteRemaining(session, input, execute) {
  fields(input, ['settings', 'changes', 'selection', 'priceMode', 'storeOrder']);
  requireValue(input.priceMode === undefined || input.priceMode === 'list_only', 'Unknown pricing mode');
  requireValue(!(input.priceMode && input.selection), 'List-only shopping cannot confirm a priced comparison');
  const receipts = session?.receipts || [];
  const choices = settings(input.settings ?? session?.remaining.settings, new Set(receipts.map(s => s.storeId)));
  const {open, held, cart} = splitCart(session);
  const heldStores = [...new Set(cart.map(pick => pick.storeId))];
  requireValue(heldStores.every(store => store === null ? !choices.stores.length : choices.stores.some(selected => selected.id === store)) && heldStores.length <= choices.maxStops,
    'Keep stops with collected items or return the items first', 409);
  const lines = await demands(open, input.changes ?? [], receipts, execute);
  requireValue(lines.every(row => !held.some(item => item.id === row.id)), 'Collected allocations are fixed in this visit', 409);
  let groups = groupProducts(lines);
  const storeIds = choices.stores.map(store => store.id);
  requireValue(groups.every(group => !group.lock || storeIds.includes(group.lock)), 'A locked store is closed or unselected', 409);
  const selection = input.selection;
  let planning = {lines:groups.map(commercialLine), store_ids:storeIds, ...(choices.requiredStoreIds && {required_store_ids:choices.requiredStoreIds}),
    regions:[...new Set(choices.stores.map(s => s.region))], max_stops:choices.maxStops, extra_stop_cost_cents:choices.extraStopCents};
  if ('selection' in input) {
    const checked = selectGroups(selection, choices, groups);
    planning = checked.input;
    groups = checked.ordered;
  }
  let releaseId = null;
  let approved = null, terms, rules = [];
  const budget = {left:240_000,exact:true};
  const allocations = new Map();
  if (!input.priceMode && (selection || groups.some(g => g.id) && storeIds.length)) {
    requireValue(execute, 'Price engine is unavailable', 503);
    const {data, offers} = await quoteGroups(planning, groups, selection, execute, choices.clubMemberships);
    releaseId = data.release_id;
    requireValue(typeof releaseId === 'string' && releaseId.length && releaseId.length <= 150, 'Unversioned basket quote', 503);
    for (const [index, group] of groups.entries()) {
      for (const row of group.items) {
        if (row.approval) requireValue(row.approval.releaseId === releaseId, 'Review the substitute on this price publication', 409);
        if (!row.condition) continue;
        for (const [store, offer] of offers[index].entries()) {
          if (offer.reason) continue;
          const eligible = row.condition.type === 'verified_promotion' ? Boolean(offer.promotion) :
            BigInt(offer.estimate) * BigInt(group.unit === 'g' ? 1000 : 1) <= BigInt(row.condition.maxCents) * BigInt(group.qty);
          if (!eligible) offers[index][store] = {reason:'shopping_condition_unmet'};
        }
      }
    }
    terms = await loadBasketTerms(releaseId);
    rules = relevantBasketRules(terms,planning.store_ids,new Set(groups.map(row => row.id)),data.at,choices.clubMemberships);
    let chosen;
    if (selection) {
      const result = computeBasketPlan({...planning, operation:'plan_basket'}, data, terms);
      requireValue(result.approval_id === selection.approvalId, 'Refresh the shelf-price comparison', 409);
      chosen = selection.route === 'travel_recommended' ? result.travel_comparison?.recommended : typeof selection.route === 'string' ? result[selection.route]
        : selection.route.stopCount ? result.best_by_stop_count[selection.route.stopCount]
        : result.single_store_options.find(option => option.store_ids[0] === selection.route.storeId);
      requireValue(chosen, 'The selected route is unavailable', 409);
      requireValue(chosen.assignments.every(assignment => !offers[assignment.line_index][planning.store_ids.indexOf(assignment.store_id)].reason),
        'The selected public route does not meet the private shopping conditions', 409);
      approved = {approvalId:result.approval_id, generatedAt:result.generated_at,
        inputs:result.inputs, option:selection.route, route:chosen, comparisonOptimization:result.optimization,
        reference:result.best_complete_single && {storeId:result.best_complete_single.store_ids[0],
          basis:result.price_basis, estimateCents:result.best_complete_single.product_estimate_cents}};
    } else {
      chosen = privateRecommendation(planning, offers, groups, heldStores, rules, data.at, budget);
    }
    requireValue(chosen && new Set([...heldStores, ...chosen.assignments.map(row => row.store_id)]).size <= choices.maxStops,
      'The collected items and new route exceed the stop limit', 409);
    for (const assignment of chosen.assignments) {
      const index = assignment.line_index, storeId = assignment.store_id;
      const offer = offers[index][planning.store_ids.indexOf(storeId)];
      spreadOffer(groups[index], {...offer, storeId, releaseId}, allocations);
    }
    for (const group of groups) {
      for (const row of group.items) {
        if (!allocations.has(row.id)) allocations.set(row.id, noQuote({...row, ...(group.lock && {lockedStoreId:group.lock})},
          row.condition ? 'shopping_condition_unverified' : group.id ? 'no_fresh_quote' : 'unmatched_need'));
      }
    }
  }
  const planned = lines.map(row => allocations.get(row.id) ?? noQuote(row, input.priceMode ? 'list_only' : row.productId ? 'no_fresh_quote' : 'unmatched_need'));
  const stops = [...new Set([...heldStores, ...(approved ? approved.route.store_ids : choices.stores.map(store => store.id))])];
  const order = input.storeOrder ?? stops;
  requireValue(Array.isArray(order) && order.length === stops.length && new Set(order).size === stops.length &&
    order.every(store => stops.includes(store)), 'Store order must name each available stop once');
  const releases = new Set(held.map(row => row.priceReleaseId).filter(Boolean));
  if (releaseId) releases.add(releaseId);
  const enclosingRelease = releaseId ?? (releases.size === 1 ? [...releases][0] : null);
  return {settings:choices, releaseId:enclosingRelease, ...(releases.size > 1 && {mixedPriceReleases:true}),
    ...(terms && terms.state !== 'not_supplied' && {basketTerms:{state:terms.state,kind:terms.kind ?? null,releaseId,rules},
      optimization:selection ? 'explicitly_selected_route' : budget.exact && !held.length && planned.every(row => row.estimateCents !== null) ? 'proven_for_supported_terms' : 'best_found'}),
    ...(input.priceMode && {priceMode:input.priceMode}),
    ...(approved && {selection:approved, plannedStoreIds:stops}), storeOrder:order,
    ...(cart.length && {heldCart:cart}), lines:[...held, ...planned]};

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
