import { createHash } from "node:crypto";

import { hasShelfFreshnessPolicy, loadBasketTerms, priceBasketRoutes, relevantBasketRules } from './basket-promotions.mjs';
import { travelComparison, travelInputs } from './route-costs.mjs';
import { verifiedPromotion } from './offer-eligibility.mjs';

const releaseId = /^[0-9a-f]{64}$/;
const productId = /^[0-9a-f]{32}$/;
const decimal = /^\d{1,9}(?:\.\d{1,12})?$/;

function reject(status) {
  throw Object.assign(new Error(status === 400 ? "Invalid basket plan" : "Unverified serving basket"), { status });
}

function onlyKeys(object, keys) {
  return object !== null && typeof object === "object" && !Array.isArray(object) &&
    Object.keys(object).every(key => keys.includes(key));
}

function identifiers(values, limit) {
  if (!Array.isArray(values) || !values.length || values.length > limit ||
      new Set(values).size !== values.length ||
      values.some(value => typeof value !== "string" || !value.trim() || value.length > 150)) reject(400);
  return [...values].sort();
}

function canonicalDecimal(value) {
  if (typeof value !== "string" || !decimal.test(value)) return null;
  const [integer, fraction = ""] = value.split(".");
  const whole = integer.replace(/^0+(?=\d)/, "");
  const tail = fraction.replace(/0+$/, "");
  if (whole === "0" && !tail || Number(whole) > 100000000 || whole === "100000000" && tail) return null;
  return tail ? whole + "." + tail : whole;
}

export function basketPlanInputs(request) {
  if (!onlyKeys(request, ["operation", "release_id", "lines", "regions", "store_ids", "max_stops", "extra_stop_cost_cents", "price_basis", "required_store_ids", "travel_estimates"]) ||
      request.operation !== "plan_basket" ||
      ("price_basis" in request && !["shelf", "verified_promotions"].includes(request.price_basis)) || typeof request.release_id !== "string" || !releaseId.test(request.release_id) ||
      !Array.isArray(request.lines) || !request.lines.length || request.lines.length > 50 ||
      !Number.isInteger(request.max_stops) || request.max_stops < 1 || request.max_stops > 3 ||
      !Number.isSafeInteger(request.extra_stop_cost_cents) || request.extra_stop_cost_cents < 0 ||
      request.extra_stop_cost_cents > 100000000) reject(400);
  const storeIds = identifiers(request.store_ids, 12);
  const required = request.required_store_ids === undefined || (Array.isArray(request.required_store_ids) && !request.required_store_ids.length)
    ? [] : identifiers(request.required_store_ids, request.max_stops);
  if (required.some(id => !storeIds.includes(id))) reject(400);
  const travel = request.travel_estimates === undefined ? null : travelInputs(request.travel_estimates, storeIds, request.max_stops);
  const seen = new Set();
  const lines = request.lines.map(line => {
    if (!onlyKeys(line, ["product_id", "quantity", "unit", "locked_store_id"]) ||
        "locked_store_id" in line && !storeIds.includes(line.locked_store_id)) reject(400);
    if (line.product_id !== null) {
      if (typeof line.product_id !== "string" || !productId.test(line.product_id) || seen.has(line.product_id)) reject(400);
      seen.add(line.product_id);
    }
    let quantity;
    const countable = line.unit === "package" ||
      line.product_id === null && (line.unit === "piece" || line.unit === "ml");
    if (countable && Number.isSafeInteger(line.quantity) && line.quantity > 0 && line.quantity <= 100000000) {
      quantity = line.quantity;
    } else if (line.unit === "kg") {
      quantity = canonicalDecimal(line.quantity);
    }
    if (!quantity) reject(400);
    return { product_id: line.product_id, quantity, unit: line.unit,
      ...("locked_store_id" in line && { locked_store_id: line.locked_store_id }) };
  });
  return {
    release_id: request.release_id, lines, regions: identifiers(request.regions, 8),
    store_ids: storeIds, max_stops: request.max_stops,
    extra_stop_cost_cents: request.extra_stop_cost_cents,
    ...(required.length && {required_store_ids:required}), ...(travel && {travel_estimates:travel}),
    ...(request.price_basis === "verified_promotions" && {price_basis:request.price_basis}),
  };
}

function hash(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function textOrder(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function roundedShelfCents(unitCents, quantity) {
  const [whole, fraction = ""] = String(quantity).split(".");
  const denominator = 10n ** BigInt(fraction.length);
  const numerator = BigInt(unitCents) * BigInt(whole + fraction);
  // F rounds the entire positive line to the nearest agora, half up.
  return (2n * numerator + denominator) / (2n * denominator);
}

function priceCell(cell, quantity) {
  if (cell?.price_status !== "listed") return { reason: "missing_price" };
  if (cell.quantity_status !== "supported") return { reason: "unsupported_unit" };
  const freshness = cell.freshness?.status;
  const timestamp = cell.freshness?.source_timestamp;
  if (typeof timestamp !== "string" || !Number.isFinite(Date.parse(timestamp))) return { reason: "unknown_freshness" };
  if (!["fresh", "aging", "stale"].includes(freshness)) return { reason: freshness === "future" ? "future" : "unknown_freshness" };
  if (!Number.isSafeInteger(cell.price_cents) || cell.price_cents <= 0 ||
      !Number.isSafeInteger(cell.line_total_cents) || cell.line_total_cents < 0 ||
      roundedShelfCents(cell.price_cents, quantity) !== BigInt(cell.line_total_cents)) {
    return { reason: "unverified_amount" };
  }
  if (freshness !== "fresh") return { reason: freshness, retained: { shelf_cents: cell.line_total_cents, source_timestamp: timestamp } };
  return { unit_price_cents: cell.price_cents, shelf_cents: cell.line_total_cents, source_timestamp: timestamp,
    ...(cell.source?.retained === true && {retained_source:true}) };
}

export function verifiedShelfCells(input, basket) {
  const expected = input.lines.filter(line => line.product_id !== null);
  if (basket.schema_version !== 1 || basket.currency !== "ILS" || !Array.isArray(basket.lines) ||
      typeof basket.at !== "string" || !Number.isFinite(Date.parse(basket.at)) ||
      typeof basket.generated_at !== "string" || !Number.isFinite(Date.parse(basket.generated_at)) ||
      Date.parse(basket.at) < Date.parse(basket.generated_at) ||
      basket.lines.length !== expected.length) reject(503);
  const rows = new Map(basket.lines.map(row => [row?.product_id, row]));
  if (rows.size !== expected.length) reject(503);
  let upperBound = input.extra_stop_cost_cents * (input.max_stops - 1);
  return input.lines.map(line => {
    if (line.product_id === null) return input.store_ids.map(() => ({ reason: "unresolved_product" }));
    const row = rows.get(line.product_id);
    if (!row || row.unit !== line.unit || canonicalDecimal(row.quantity) !== String(line.quantity) ||
        !row.stores || typeof row.stores !== "object" || Array.isArray(row.stores) ||
        Object.keys(row.stores).length !== input.store_ids.length ||
        input.store_ids.some(store => !Object.hasOwn(row.stores, store))) reject(503);
    const offers = input.store_ids.map(store => line.locked_store_id && store !== line.locked_store_id
      ? { reason: "locked_to_other_store" } : priceCell(row.stores[store], line.quantity));
    upperBound += Math.max(0, ...offers.map(offer => offer.shelf_cents ?? 0));
    if (!Number.isSafeInteger(upperBound)) reject(503);
    return offers;
  });
}

// Each bit records a store that actually received at least one whole line.
// Among allocations with identical used stores, a more expensive prefix can
// never improve the final shelf sum. Missing lines remain explicitly unpriced.
function allocate(input, cells, group) {
  const size = 1 << group.length;
  let states = Array(size).fill(null);
  states[0] = { cents: 0, choices: "" };
  const missing = [];
  const covered = [];
  for (let index = 0; index < cells.length; index++) {
    const offers = group.map(store => cells[index][store]);
    if (offers.every(offer => offer.reason)) {
      missing.push({ line_index: index, reasons: [...new Set(offers.map(offer => offer.reason))] });
      continue;
    }
    covered.push(index);
    const next = Array(size).fill(null);
    for (let mask = 0; mask < size; mask++) {
      const previous = states[mask];
      if (!previous) continue;
      for (let stop = 0; stop < group.length; stop++) {
        const offer = offers[stop];
        if (offer.reason) continue;
        const target = mask | (1 << stop);
        const cents = previous.cents + (offer.estimate_cents ?? offer.shelf_cents);
        const current = next[target];
        if (current && current.cents < cents) continue;
        const choices = previous.choices + stop;
        if (!current || cents < current.cents || choices < current.choices) next[target] = { cents, choices };
      }
    }
    states = next;
  }
  const best = states[size - 1];
  if (!best && (group.length !== 1 || covered.length)) return null;
  const storeIds = group.map(store => input.store_ids[store]);
  const assignments = covered.map((lineIndex, offset) => {
    const store = group[Number(best.choices[offset])];
    return { line_index: lineIndex, store_id: input.store_ids[store], ...cells[lineIndex][store] };
  });
  const stopCount = assignments.length ? group.length : 0;
  const extra = Math.max(0, stopCount - 1) * input.extra_stop_cost_cents;
  const subtotal = assignments.length ? assignments.reduce((sum, entry) => sum + entry.shelf_cents, 0) : null;
  const estimate = best?.cents ?? null;
  return {
    store_ids: storeIds, stop_count: stopCount, covered_count: covered.length,
    complete: !missing.length, known_subtotal_cents: subtotal,
    shelf_total_cents: missing.length ? null : subtotal, additional_stop_cost_cents: extra,
    known_estimate_cents: estimate, product_estimate_cents: missing.length ? null : estimate,
    effective_total_cents: missing.length ? null : estimate + extra,
    distance_meters: null, estimated_travel_cost_cents: null, assignments, missing,
  };
}

function routeOrder(left, right) {
  if (left.covered_count !== right.covered_count) return right.covered_count - left.covered_count;
  // Never compare partial prices across different sets of goods. Prefer the
  // earlier requested lines consistently when two equally sized sets differ.
  for (let i = 0; i < left.missing.length; i++) {
    const difference = right.missing[i].line_index - left.missing[i].line_index;
    if (difference) return difference;
  }
  const leftCost = (left.known_estimate_cents ?? 0) + left.additional_stop_cost_cents;
  const rightCost = (right.known_estimate_cents ?? 0) + right.additional_stop_cost_cents;
  if (leftCost !== rightCost) return leftCost - rightCost;
  if (left.stop_count !== right.stop_count) return left.stop_count - right.stop_count;
  for (let i = 0; i < left.store_ids.length; i++) {
    const byId = textOrder(left.store_ids[i], right.store_ids[i]);
    if (byId) return byId;
  }
  return 0;
}

// Shared by shelf-price comparisons and the private promotion-aware purchase preview.
export function *basketRoutes(input, cells, group = [], start = 0) {
  for (let store = start; store < input.store_ids.length; store++) {
    const next = [...group, store];
    const candidate = allocate(input, cells, next);
    if (candidate) yield candidate;
    if (next.length < input.max_stops) yield* basketRoutes(input, cells, next, store + 1);
  }
}

function buildPlan(input, basket, basketTerms = {state:'not_supplied', rules:[]}) {
  if (!basket || typeof basket !== "object") reject(503);
  if (basket.release_id !== input.release_id) {
    if (basket.release_id !== null && (typeof basket.release_id !== "string" || !releaseId.test(basket.release_id))) reject(503);
    return { schema_version: 1, state: "review_release", release_id: basket.release_id,
      approved_release_id: input.release_id, recommended: null, savings: null };
  }
  const cells = verifiedShelfCells(input, basket);
  const retained_prices = [];
  const includePromotions = input.price_basis === 'verified_promotions';
  const rows = new Map(basket.lines.map(row => [row.product_id, row]));
  for (const [index, offers] of cells.entries()) {
    for (const [store, offer] of offers.entries()) {
      const storeId = input.store_ids[store];
      if (offer.retained) retained_prices.push({line_index:index, store_id:storeId, freshness:offer.reason, ...offer.retained});
      if (!includePromotions || offer.reason) continue;
      const promotion = verifiedPromotion(rows.get(input.lines[index].product_id).stores[storeId], basket.at);
      offer.estimate_cents = promotion?.offer_total_cents ?? offer.shelf_cents;
      offer.promotion_id = promotion?.id ?? null;
    }
  }
  const singles = [];
  const travelRoutes = [];
  const byStops = {};
  let bestSingle = null, bestSplit = null, recommended = null;
  const budget = {left:240_000, exact:true};
  const rules = includePromotions ? relevantBasketRules(basketTerms,input.store_ids,new Set(rows.keys()),basket.at,[],hasShelfFreshnessPolicy(basket)) : [];
  const routes = basketRoutes(input,cells);
  for (const candidate of rules.length ? priceBasketRoutes(routes,input,cells,rules,basket.at,budget) : routes) {
    if (input.required_store_ids?.some(store => !candidate.assignments.some(row => row.store_id === store))) continue;
    if (input.travel_estimates && candidate.complete) travelRoutes.push(candidate);
    if (candidate.complete && (!byStops[candidate.stop_count] || routeOrder(candidate, byStops[candidate.stop_count]) < 0)) {
      byStops[candidate.stop_count] = candidate;
    }
    if (candidate.store_ids.length === 1) {
      singles.push(candidate);
      if (candidate.complete && (!bestSingle || routeOrder(candidate, bestSingle) < 0)) bestSingle = candidate;
    } else if (candidate.complete && (!bestSplit || routeOrder(candidate, bestSplit) < 0)) {
      bestSplit = candidate;
    }
    if (candidate.covered_count && (!recommended || routeOrder(candidate, recommended) < 0)) recommended = candidate;
  }
  // The two references can only be produced from this exact purchase and
  // release. Outside this calculation independently marked "complete" routes
  // do not constitute a savings comparison.
  const savings = recommended?.complete && bestSingle ? {
    baseline_store_id: bestSingle.store_ids[0],
    shelf_cents: bestSingle.shelf_total_cents - recommended.shelf_total_cents,
    net_cents: bestSingle.effective_total_cents - recommended.effective_total_cents,
    ...(includePromotions && {product_estimate_cents:bestSingle.product_estimate_cents - recommended.product_estimate_cents}),
  } : null;
  const splitVsSingle = bestSingle && bestSplit ? {
    baseline_store_id: bestSingle.store_ids[0],
    shelf_difference_cents: bestSingle.shelf_total_cents - bestSplit.shelf_total_cents,
    net_difference_cents: bestSingle.effective_total_cents - bestSplit.effective_total_cents,
  } : null;
  const snapshot = {
    schema_version: 1, state: recommended ? recommended.complete ? "complete" : "partial" : "unpriced",
    release_id: input.release_id, generated_at: basket.generated_at, as_of: basket.at,
    currency: "ILS", price_basis: input.price_basis ?? "shelf", estimate: true, inputs: input,
    best_by_stop_count: byStops, retained_prices,
    ...(input.travel_estimates && {travel_comparison:travelComparison(input.travel_estimates, basket.at, travelRoutes)}),
    optimization: {method:rules.length ? 'subset_dp_and_bounded_promotion_search' : 'exact_store_subset_dp',
      optimality:budget.exact ? 'proven_for_supported_terms' : 'best_found',
      proven_for:budget.exact ? 'selected_stores_and_approved_whole_lines' : null},
    ...(includePromotions && {basket_terms_status:basketTerms.state,basket_terms_kind:basketTerms.kind ?? null}),
    single_store_options: singles, best_complete_single: bestSingle, best_complete_split: bestSplit,
    recommended, savings, split_vs_single: splitVsSingle,
  };
  // Requests at different clock ticks can confirm the same commercial terms.
  // Freshness transitions, offers, locks, source timestamps or coverage changes
  // still change this fingerprint. The original timestamped hash stays available.
  const { as_of, ...terms } = snapshot;
  return { ...snapshot, snapshot_id: hash(snapshot), approval_id: hash(terms) };
}

// The second argument is the server's own F basket. Callers must never take
// this argument from an HTTP body or a household's editable quote/receipt.
export function computeBasketPlan(request, trustedBasket, trustedBasketTerms) {
  return buildPlan(basketPlanInputs(request), trustedBasket, trustedBasketTerms);
}

export async function planBasket(request, execute) {
  const input = basketPlanInputs(request);
  const lines = input.lines.filter(line => line.product_id !== null)
    .map(({ product_id, quantity, unit }) => ({ product_id, quantity, unit }));
  const priced = await execute({
    operation: input.price_basis === 'verified_promotions' ? 'basket_for_checkout' : 'basket_for_plan', release_id: input.release_id,
    lines, regions: input.regions, store_ids: input.store_ids,
  });
  if (priced.status !== 200) return priced;
  const terms = input.price_basis === 'verified_promotions' ? await loadBasketTerms(input.release_id) : undefined;
  return { status: 200, data: buildPlan(input, priced.data, terms), metrics: priced.metrics };
}
