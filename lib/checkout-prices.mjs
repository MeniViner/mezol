import { basketRoutes, verifiedShelfCells } from './basket-plan.mjs';

export function linePrice(unitCents, units, basis = 1) {
  if (!Number.isSafeInteger(unitCents) || unitCents < 0 || !Number.isSafeInteger(units) || units < 0 ||
      !Number.isSafeInteger(basis) || basis < 1) return null;
  const value = (2n * BigInt(unitCents) * BigInt(units) + BigInt(basis)) / (2n * BigInt(basis));
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw Object.assign(new Error('Amount exceeds supported range'), {status:400});
  return Number(value);
}

function publicPromotion(cell, at) {
  if (cell?.promotion_freshness?.status !== 'fresh' || !Array.isArray(cell.promotions)) return null;
  const time = Date.parse(at);
  const offers = cell.promotions.filter(promo => promo?.eligibility === 'eligible' && promo.club_id === '0' &&
    !promo.minimum_basket_cents && typeof promo.id === 'string' && promo.id &&
    Number.isSafeInteger(promo.offer_total_cents) && promo.offer_total_cents >= 0 &&
    promo.offer_total_cents < cell.line_total_cents && Date.parse(promo.starts_at) <= time && time < Date.parse(promo.ends_at));
  return offers.sort((a, b) => a.offer_total_cents - b.offer_total_cents || a.id.localeCompare(b.id))[0] || null;
}

export function checkoutOffers(input, basket) {
  const shelf = verifiedShelfCells(input, basket);
  const products = new Map(basket.lines.map(line => [line.product_id, line.stores]));
  return shelf.map((offers, index) => offers.map((offer, store) => {
    if (offer.reason) return offer;
    const source = products.get(input.lines[index].product_id)[input.store_ids[store]];
    const promotion = publicPromotion(source, basket.at);
    return {...offer, promotion, estimate: promotion?.offer_total_cents ?? offer.shelf_cents};
  }));
}

// A purchase started without a public comparison retains the established
// preference for maximum covered household needs, then original store order
// across different partial baskets. The allocator is shared with plan_basket.
export function privateRecommendation(input, offers, groups) {
  const costs = offers.map(row => row.map(cell => cell.reason ? cell : {shelf_cents:cell.estimate}));
  const options = [...basketRoutes(input, costs)];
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
  const cost = route => (route.known_subtotal_cents ?? 0) + route.additional_stop_cost_cents;
  return candidates.filter(route => key(route) === anchor).sort((a,b) => cost(a) - cost(b) || storeOrder(a,b))[0];
}
