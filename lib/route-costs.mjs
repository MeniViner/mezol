function invalid() {
  throw Object.assign(new Error('Invalid travel estimate basis'), {status:400});
}

function shape(input, keys) {
  return input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).every(key => keys.includes(key));
}

const compareStores = (a,b) => {
  const left=JSON.stringify(a.store_ids), right=JSON.stringify(b.store_ids);
  return left < right ? -1 : left > right ? 1 : 0;
};
const timestamp = value => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));

// Route estimates are volunteered by the shopper. They never establish measured
// driving distance or merchant charges and do not go to the retailer feed.
export function travelInputs(input, stores, maxStops) {
  if (!shape(input,['source','reference_store_id','observed_at','valid_until','excludes_stop_preference','routes']) ||
      input.source !== 'shopper_confirmed_estimate' || !stores.includes(input.reference_store_id) ||
      input.excludes_stop_preference !== true || !timestamp(input.observed_at) || !timestamp(input.valid_until) ||
      Date.parse(input.observed_at) >= Date.parse(input.valid_until) || !Array.isArray(input.routes) ||
      input.routes.length > 298) invalid();
  const seen = new Set();
  const routes = input.routes.map(route => {
    if (!shape(route,['store_ids','cost_cents','distance_meters']) || !Array.isArray(route.store_ids) || !route.store_ids.length ||
        route.store_ids.length > maxStops || new Set(route.store_ids).size !== route.store_ids.length ||
        route.store_ids.some(id => !stores.includes(id)) || !Number.isSafeInteger(route.cost_cents) ||
        route.cost_cents < 0 || route.cost_cents > 100_000_000 ||
        (route.distance_meters != null && (!Number.isSafeInteger(route.distance_meters) ||
          route.distance_meters < 0 || route.distance_meters > 10_000_000))) invalid();
    const ids = [...route.store_ids].sort();
    const key = JSON.stringify(ids);
    if (seen.has(key) || (ids.length === 1 && ids[0] === input.reference_store_id && route.cost_cents !== 0)) invalid();
    seen.add(key);
    return {store_ids:ids, cost_cents:route.cost_cents, distance_meters:route.distance_meters ?? null};
  }).sort(compareStores);
  return {source:input.source,reference_store_id:input.reference_store_id,
    observed_at:input.observed_at,valid_until:input.valid_until,excludes_stop_preference:true,routes};
}

export function travelComparison(travel, at, routes) {
  const valid = Date.parse(travel.observed_at) <= Date.parse(at) && Date.parse(at) < Date.parse(travel.valid_until);
  const estimates = new Map(travel.routes.map(row => [JSON.stringify(row.store_ids),row]));
  const scored = [];
  for (const route of routes) {
    const estimate = valid && estimates.get(JSON.stringify(route.store_ids));
    if (!estimate) continue;
    const score = route.effective_total_cents + estimate.cost_cents;
    if (!Number.isSafeInteger(score)) invalid();
    scored.push({...route, distance_meters:estimate.distance_meters, estimated_travel_cost_cents:estimate.cost_cents,
      travel_adjusted_score_cents:score});
  }
  scored.sort((a,b) => a.travel_adjusted_score_cents - b.travel_adjusted_score_cents || a.stop_count - b.stop_count ||
    compareStores(a,b));
  const complete = valid && routes.length > 0 && routes.length === scored.length;
  const bestByStops = {};
  for (const row of scored) bestByStops[row.stop_count] ??= row;
  return {state:complete ? 'complete' : valid && scored.length ? 'partial' : 'unavailable',
    source:travel.source, reference_store_id:travel.reference_store_id,
    considered_routes:routes.length, priced_routes:scored.length, best_priced_by_stop_count:bestByStops,
    recommended:complete ? scored[0] : null};
}
