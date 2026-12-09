import { hasShelfFreshnessPolicy, priceBasketRoutes } from './basket-promotions.mjs';
import { verifiedPromotion } from './offer-eligibility.mjs';
import { basketRoutes, verifiedShelfCells } from './basket-plan.mjs';

export function linePrice(unitCents, units, basis = 1) {
  if (!Number.isSafeInteger(unitCents) || unitCents < 0 || !Number.isSafeInteger(units) || units < 0 ||
      !Number.isSafeInteger(basis) || basis < 1) return null;
  const value = (2n * BigInt(unitCents) * BigInt(units) + BigInt(basis)) / (2n * BigInt(basis));
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw Object.assign(new Error('Amount exceeds supported range'), {status:400});
  return Number(value);
}

export function checkoutOffers(input, basket, memberships = []) {
  const shelf = verifiedShelfCells(input, basket);
  const products = new Map(basket.lines.map(line => [line.product_id, line.stores]));
  return shelf.map((offers, index) => offers.map((offer, store) => {
    if (offer.reason) return offer;
    const source = products.get(input.lines[index].product_id)[input.store_ids[store]];
    const clubs = memberships.filter(entry => entry.storeId === input.store_ids[store]).map(entry => entry.clubId);
    let promotion = verifiedPromotion(source, basket.at, clubs);
    // The immutable manifest defines how long the stored shelf evidence can support a package rule.
    const sourceAt = Date.parse(offer.source_timestamp);
    const validThrough = hasShelfFreshnessPolicy(basket) ? sourceAt + Math.floor(basket.shelf_fresh_hours * 3_600_000) : null;
    if (promotion && hasShelfFreshnessPolicy(basket)) {
      const baseline = Date.parse(source.promotion_freshness?.source_timestamp);
      const end = Math.min(validThrough, baseline + Math.floor(basket.shelf_fresh_hours * 3_600_000));
      promotion = Number.isSafeInteger(end) && Date.parse(basket.at) <= end ? {...promotion,validThrough:end} : null;
    }
    return {...offer, ...(Number.isSafeInteger(validThrough) && {bundleShelfValidThrough:validThrough}), promotion, estimate: promotion?.offer_total_cents ?? offer.shelf_cents};
  }));
}

// A purchase started without a public comparison retains the established
// preference for maximum covered household needs, then original store order
// across different partial baskets. The allocator is shared with plan_basket.
export function privateRecommendation(input, offers, groups, heldStores = [], rules = [], at, budget = {left:240_000,exact:true}) {
  const costs = offers.map(row => row.map(cell => cell.reason ? cell : {shelf_cents:cell.shelf_cents,estimate_cents:cell.estimate,
    ...(cell.retained_source && {retained_source:true})}));
  const stops = route => new Set([...heldStores, ...route.assignments.map(entry => entry.store_id)]).size;
  const base = basketRoutes(input,costs);
  const options = [...(rules.length ? priceBasketRoutes(base,input,costs,rules,at,budget) : base)].filter(route => stops(route) <= input.max_stops &&
    (input.required_store_ids ?? []).every(store => heldStores.includes(store) || route.assignments.some(row => row.store_id === store)));
  if (!options.length) return null;
  const missed = route => route.missing.reduce((n, row) => n + groups[row.line_index].items.length, 0);
  const fewest = Math.min(...options.map(missed));
  const candidates = options.filter(route => missed(route) === fewest);
  const storeOrder = (a, b) => {
    if (a.store_ids.length !== b.store_ids.length) return a.store_ids.length - b.store_ids.length;
    for (let i = 0; i < a.store_ids.length; i++) {
      const diff = input.store_ids.indexOf(a.store_ids[i]) - input.store_ids.indexOf(b.store_ids[i]);
      if (diff) return diff;
    }
    return 0;
  };
  candidates.sort(storeOrder);
  const key = route => route.missing.map(row => row.line_index).join(',');
  const anchor = key(candidates[0]);
  const cost = route => (route.known_estimate_cents ?? 0) + input.extra_stop_cost_cents *
    Math.max(0, stops(route) - Math.max(1, heldStores.length));
  return candidates.filter(route => key(route) === anchor).sort((a,b) => cost(a) - cost(b) || storeOrder(a,b))[0];
}
