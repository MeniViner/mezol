import { verifiedPromotion } from '../sdk/offer-eligibility.mjs';
import { hasShelfFreshnessPolicy } from './basket-promotions.mjs';
export { verifiedPromotion };

// Public planning and a subsequent private confirmation must use the same
// validity interval. A campaign end alone cannot establish source freshness.
export function currentOffer(cell, basket, clubs = [], at = basket.at) {
  if (!hasShelfFreshnessPolicy(basket)) return null;
  const first = Date.parse(cell?.freshness?.source_timestamp);
  const second = Date.parse(cell?.promotion_freshness?.source_timestamp);
  const time = Date.parse(at);
  const validThrough = Math.min(first, second) + Math.floor(basket.shelf_fresh_hours * 3_600_000);
  if (!Number.isSafeInteger(validThrough) || !(Math.max(first, second) <= time && time <= validThrough)) return null;
  const offer = verifiedPromotion(cell, at, clubs);
  return offer && {...offer, validThrough};
}
