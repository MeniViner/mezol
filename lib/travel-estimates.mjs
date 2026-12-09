// A licensed, operator-provisioned route observation may be used without sending
// a shopper's address anywhere. A store sequence is directional and round-trip.
import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

const zone = /^[a-z0-9][a-z0-9-]{0,62}$/;
const store = /^mezol:store:v1:[0-9]{13}:[0-9]{1,6}:[0-9]{1,6}$/;
export function travelKey(origin_zone, store_ids) {
  return createHash('sha256')
    .update(JSON.stringify([origin_zone, store_ids, 'return_to_origin']))
    .digest('hex');
}
export function travelEstimates(root, clock = Date.now) {
  if (root && !isAbsolute(root)) throw new Error('MEZOL_ROUTE_EVIDENCE_ROOT must be absolute');
  return async (input) => {
    if (
      !input ||
      typeof input !== 'object' ||
      Array.isArray(input) ||
      Object.keys(input).some((k) => !['origin_zone', 'store_ids'].includes(k)) ||
      typeof input.origin_zone !== 'string' ||
      !zone.test(input.origin_zone) ||
      !Array.isArray(input.store_ids) ||
      input.store_ids.length < 1 ||
      input.store_ids.length > 3 ||
      new Set(input.store_ids).size !== input.store_ids.length ||
      input.store_ids.some((s) => typeof s !== 'string' || !store.test(s))
    )
      throw Object.assign(new Error('Invalid route scope'), { status: 400 });
    const scope = { origin_zone: input.origin_zone, store_ids: input.store_ids, journey: 'return_to_origin' };
    const unavailable = (reason) => ({
      schema_version: 1,
      ...scope,
      state: 'unavailable',
      reason,
      distance_m: null,
      duration_s: null
    });
    if (!root) return unavailable('source_not_configured');
    const key = travelKey(input.origin_zone, input.store_ids);
    let entry;
    try {
      const fh = await open(join(root, key + '.json'), 'r');
      try {
        const stat = await fh.stat();
        if (!stat.isFile() || stat.size < 2 || stat.size > 16000) return unavailable('invalid_evidence');
        entry = JSON.parse(await fh.readFile('utf8'));
      } finally {
        await fh.close();
      }
    } catch (err) {
      return unavailable(err.code === 'ENOENT' ? 'unobserved_route' : 'source_unavailable');
    }
    const source = entry.source;
    const observed = Date.parse(entry.observed_at),
      until = Date.parse(entry.valid_until),
      now = clock();
    if (
      entry.schema_version !== 1 ||
      entry.origin_zone !== scope.origin_zone ||
      entry.journey !== scope.journey ||
      JSON.stringify(entry.store_ids) !== JSON.stringify(scope.store_ids) ||
      !Number.isSafeInteger(entry.distance_m) ||
      entry.distance_m < 0 ||
      entry.distance_m > 2000000 ||
      !Number.isSafeInteger(entry.duration_s) ||
      entry.duration_s < 0 ||
      entry.duration_s > 172800 ||
      !['verified_provider', 'synthetic_fixture'].includes(entry.kind) ||
      !Number.isFinite(observed) ||
      !Number.isFinite(until) ||
      observed > now ||
      until <= observed ||
      !source ||
      !['provider', 'revision', 'license', 'attribution'].every(
        (k) => typeof source[k] === 'string' && source[k].trim() && source[k].length <= 350
      ) ||
      source.scope !== 'display_route_estimates'
    )
      return unavailable('invalid_evidence');
    if (now >= until) return unavailable('expired');
    return {
      schema_version: 1,
      ...scope,
      state: 'observed',
      kind: entry.kind,
      observed_at: entry.observed_at,
      valid_until: entry.valid_until,
      distance_m: entry.distance_m,
      duration_s: entry.duration_s,
      source: {
        provider: source.provider,
        revision: source.revision,
        license: source.license,
        attribution: source.attribution
      }
    };
  };
}
