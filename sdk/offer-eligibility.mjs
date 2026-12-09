// One offer covers exactly the quantity and store in the trusted serving cell.
// Personal membership is scoped to the private shopper and never sent upstream.
export function verifiedPromotion(cell, at, clubIds = []) {
  if (
    cell?.source?.retained === true ||
    cell?.promotion_freshness?.status !== 'fresh' ||
    !Array.isArray(cell.promotions)
  )
    return null;
  const time = Date.parse(at);
  const offers = cell.promotions.filter((offer) => {
    if (
      !offer ||
      typeof offer.id !== 'string' ||
      !offer.id ||
      !Number.isSafeInteger(offer.offer_total_cents) ||
      offer.offer_total_cents < 0 ||
      offer.offer_total_cents >= cell.line_total_cents ||
      !(Date.parse(offer.starts_at) <= time && time < Date.parse(offer.ends_at))
    )
      return false;
    if (offer.stacking !== undefined && offer.stacking !== 'exclusive') return false;
    if (offer.minimum_basket_cents != null && offer.minimum_basket_cents !== 0) return false;
    if (
      offer.reason_codes != null &&
      (!Array.isArray(offer.reason_codes) ||
        offer.reason_codes.some(
          (code) => !['alternative_not_stacked', 'club_membership_checked_locally'].includes(code)
        ))
    )
      return false;
    if (offer.club_id === '0') return offer.eligibility === 'eligible';
    return (
      typeof offer.club_id === 'string' &&
      offer.club_id.length > 0 &&
      offer.eligibility === 'club_quote' &&
      clubIds.includes(offer.club_id)
    );
  });
  return (
    offers.sort(
      (left, right) =>
        left.offer_total_cents - right.offer_total_cents ||
        (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
    )[0] ?? null
  );
}
