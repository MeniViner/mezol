// Evaluate a conditional need from a just-read, store-specific public basket cell.
// Loyalty memberships stay in the caller's private account or guest context.
export function promotionCondition(reply, productId, storeId, { clubIds = [], now = Date.now() } = {}) {
  const unknown = (reason) => ({ state: 'unknown', reason, promotion_id: null });
  const evaluated = Date.parse(reply?.at);
  if (!Number.isFinite(now) || !Number.isFinite(evaluated) || now < evaluated || now - evaluated > 300_000)
    return unknown('refresh_quote');
  const line = reply?.lines?.find((item) => item.product_id === productId);
  const cell = line?.stores?.[storeId];
  if (
    !cell ||
    reply.delivery?.mode === 'cached' ||
    cell.price_status !== 'listed' ||
    cell.freshness?.status !== 'fresh' ||
    cell.promotion_freshness?.status !== 'fresh' ||
    cell.quantity_status !== 'supported' ||
    !Number.isSafeInteger(cell.line_total_cents)
  )
    return unknown('coverage');
  if (cell.promotion_status === 'no_linked_offers')
    return { state: 'false', reason: 'no_linked_offers', promotion_id: null };
  if (cell.promotion_status !== 'offers_present' || !cell.promotions?.length) return unknown('terms');
  let unresolved = false;
  const offers = [];
  for (const offer of cell.promotions) {
    const start = Date.parse(offer.starts_at),
      end = Date.parse(offer.ends_at);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
      unresolved = true;
      continue;
    }
    if (now < start || now >= end) continue;
    if (offer.eligibility === 'club_quote' && !clubIds.includes(offer.club_id)) continue;
    if (
      !['eligible', 'club_quote'].includes(offer.eligibility) ||
      !Number.isSafeInteger(offer.offer_total_cents) ||
      offer.offer_total_cents < 0
    ) {
      unresolved = true;
      continue;
    }
    if (offer.offer_total_cents < cell.line_total_cents) offers.push(offer);
  }
  offers.sort(
    (a, b) => a.offer_total_cents - b.offer_total_cents || String(a.id).localeCompare(String(b.id))
  );
  if (offers.length)
    return {
      state: 'true',
      reason: 'verified_offer',
      promotion_id: offers[0].id,
      estimate_cents: offers[0].offer_total_cents,
      shelf_cents: cell.line_total_cents
    };
  return unresolved
    ? unknown('terms')
    : { state: 'false', reason: 'no_applicable_discount', promotion_id: null };
}

// Derive in-app notices for explicitly subscribed product/store pairs. De-dup at the
// offer and price level across releases; the private caller persists acknowledged ids.
export function promotionNotices(
  reply,
  { enabled = false, subscriptions = [], clubIds = [], acknowledged = [], now = Date.now() } = {}
) {
  if (
    !enabled ||
    reply?.source_context?.kind !== 'retailer_snapshot' ||
    reply.source_context.evaluation_clock !== 'current' ||
    reply.delivery?.mode === 'cached'
  )
    return [];
  const seen = new Set(acknowledged),
    notices = [];
  for (const { product_id, store_id, min_saving_cents = 1 } of subscriptions) {
    if (!Number.isSafeInteger(min_saving_cents) || min_saving_cents < 1) continue;
    const condition = promotionCondition(reply, product_id, store_id, { clubIds, now });
    if (condition.state !== 'true' || condition.shelf_cents - condition.estimate_cents < min_saving_cents)
      continue;
    const offer = reply.lines
      .find((line) => line.product_id === product_id)
      .stores[store_id].promotions.find((candidate) => candidate.id === condition.promotion_id);
    const key = JSON.stringify([
      product_id,
      store_id,
      offer.id,
      offer.ends_at,
      condition.estimate_cents,
      condition.shelf_cents
    ]);
    if (seen.has(key)) continue;
    seen.add(key);
    notices.push({
      key,
      product_id,
      store_id,
      release_id: reply.release_id,
      ends_at: offer.ends_at,
      ...condition
    });
  }
  return notices;
}

// Collection order can suggest a private department order for a branch. Using
// distinct completed visits prevents retries or a single large trip dominating it.
export function suggestDepartmentOrder({ consent = false, storeId, visits = [], departments = [] }) {
  if (!consent || !storeId || !departments.length) return null;
  const known = new Set(departments),
    positions = new Map(),
    seen = new Set();
  for (const visit of visits) {
    if (
      visit.storeId !== storeId ||
      !visit.id ||
      seen.has(visit.id) ||
      !visit.closed ||
      !Array.isArray(visit.departments)
    )
      continue;
    const sequence = [...new Set(visit.departments.filter((key) => known.has(key)))];
    if (sequence.length < 2) continue;
    seen.add(visit.id);
    sequence.forEach((key, index) => {
      const record = positions.get(key) ?? { sum: 0, visits: 0 };
      record.sum += index / (sequence.length - 1);
      record.visits++;
      positions.set(key, record);
    });
  }
  const recurring = departments.filter((key) => (positions.get(key)?.visits ?? 0) >= 2);
  if (recurring.length < 2) return null;
  const score = (key) => positions.get(key).sum / positions.get(key).visits;
  const ordered = recurring.slice().sort((a, b) => score(a) - score(b));
  const observed = new Set(recurring);
  let index = 0;
  return {
    storeId,
    visits: seen.size,
    previous: departments.slice(),
    suggested: departments.map((key) => (observed.has(key) ? ordered[index++] : key))
  };
}
