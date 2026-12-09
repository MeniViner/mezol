// Compare only the submitted complete routes for one unchanged basket and price release.
// An ordered stop list is explicit because reversing a route may change its duration.
export function assessTravelOptions(
  plan,
  options,
  { agorotPerKm, timeValuePerHour = 0, now = Date.now() } = {}
) {
  if (
    ![agorotPerKm, timeValuePerHour].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 100000) ||
    !Array.isArray(options) ||
    !options.length ||
    options.length > 32
  )
    throw new TypeError('Invalid route preferences');
  const unknown = (reason) => ({ state: 'unavailable', reason, recommended: null });
  if (!plan?.approval_id || !Array.isArray(plan.single_store_options)) return unknown('missing_comparison');
  const routes = [
    ...plan.single_store_options,
    ...Object.values(plan.best_by_stop_count ?? {}),
    plan.best_complete_split,
    plan.recommended
  ].filter(
    (row) =>
      row?.complete && (plan.inputs?.required_store_ids ?? []).every((id) => row.store_ids.includes(id))
  );
  const results = [];
  let basis, kind, provider, revision;
  for (const option of options) {
    const quote = option,
      ids = quote?.store_ids;
    if (
      quote?.state !== 'observed' ||
      !['verified_provider', 'synthetic_fixture'].includes(quote.kind) ||
      quote.journey !== 'return_to_origin' ||
      !(Date.parse(quote.observed_at) <= now && now < Date.parse(quote.valid_until)) ||
      ![quote.duration_s, quote.distance_m].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 2000000) ||
      !Array.isArray(ids) ||
      new Set(ids).size !== ids.length ||
      !quote.source?.provider ||
      !quote.source?.revision
    )
      return unknown('unverified_route');
    if (
      typeof quote.origin_zone !== 'string' ||
      !quote.origin_zone ||
      (basis && quote.origin_zone !== basis) ||
      (kind && kind !== quote.kind) ||
      (provider && (provider !== quote.source.provider || revision !== quote.source.revision)) ||
      (plan.source_context?.kind === 'retailer_snapshot' && quote.kind === 'synthetic_fixture')
    )
      return unknown('different_basis');
    basis = quote.origin_zone;
    kind = quote.kind;
    provider = quote.source.provider;
    revision = quote.source.revision;
    // Accept only alternatives that belong to this exact comparison.
    const route = routes.find(
      (r) => ids.length === r.store_ids.length && ids.every((id) => r.store_ids.includes(id))
    );
    const productCents =
      plan.price_basis === 'verified_promotions' ? route?.product_estimate_cents : route?.shelf_total_cents;
    if (
      !route ||
      ![productCents, route.shelf_total_cents, route.additional_stop_cost_cents].every(
        (n) => Number.isSafeInteger(n) && n >= 0
      )
    )
      return unknown('incomparable_basket');
    const travelCostCents = Math.round((quote.distance_m * agorotPerKm) / 1000);
    const timeValueCents = Math.round((quote.duration_s * timeValuePerHour) / 3600);
    results.push({
      store_ids: ids,
      productCents,
      shelfCents: route.shelf_total_cents,
      priceBasis: plan.price_basis ?? 'shelf',
      travelCostCents,
      timeValueCents,
      stopPreferenceCents: route.additional_stop_cost_cents,
      scoreCents: productCents + travelCostCents + timeValueCents + route.additional_stop_cost_cents
    });
  }
  results.sort((a, b) => a.scoreCents - b.scoreCents);
  return {
    state: 'compared',
    scope: 'submitted_alternatives',
    kind,
    approval_id: plan.approval_id,
    options: results,
    recommended: results[0]
  };
}
