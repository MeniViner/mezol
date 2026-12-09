import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localJourneyMetrics, assessTravelOptions } from '../sdk/client.mjs';
import { travelEstimates, travelKey } from '../lib/travel-estimates.mjs';

test('local route observations bind origin, directed stops, expiry and separate travel/time/stop from shelf costs', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'mz-travel-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let now = Date.parse('2026-12-08T08:00:00Z');
  const read = travelEstimates(dir, () => now),
    a = 'mezol:store:v1:9900000000004:1:1',
    b = 'mezol:store:v1:9900000000004:1:2';
  const scope = { origin_zone: 'demo', store_ids: [a, b] };
  assert.equal((await read(scope)).state, 'unavailable');
  const evidence = {
    ...scope,
    schema_version: 1,
    kind: 'synthetic_fixture',
    journey: 'return_to_origin',
    distance_m: 4000,
    duration_s: 900,
    source: {
      provider: 'fixture',
      revision: 'r1',
      license: 'fixture',
      attribution: 'fixture',
      scope: 'display_route_estimates'
    },
    observed_at: new Date(now).toISOString(),
    valid_until: new Date(now + 3600000).toISOString()
  };
  await writeFile(join(dir, travelKey('demo', [a, b]) + '.json'), JSON.stringify(evidence));
  const two = await read(scope);
  assert.equal((await read({ ...scope, store_ids: [b, a] })).state, 'unavailable');
  await assert.rejects(() => read({ ...scope, coordinates: [1, 2] }));
  const plan = {
    approval_id: 'fixture',
    single_store_options: [],
    best_complete_split: {
      complete: true,
      store_ids: [a, b],
      shelf_total_cents: 9600,
      additional_stop_cost_cents: 1000
    }
  };
  const settings = { now, agorotPerKm: 100, timeValuePerHour: 400 };
  const score = assessTravelOptions(plan, [two], settings);
  assert.equal(score.scope, 'submitted_alternatives');
  const promotional = {
    ...plan,
    price_basis: 'verified_promotions',
    best_complete_split: { ...plan.best_complete_split, product_estimate_cents: 9200 }
  };
  assert.equal(assessTravelOptions(promotional, [two], settings).recommended.scoreCents, 10700);
  assert.equal(
    assessTravelOptions({ ...plan, price_basis: 'verified_promotions' }, [two], settings).state,
    'unavailable'
  );
  assert.deepEqual(
    [
      score.recommended.productCents,
      score.recommended.travelCostCents,
      score.recommended.timeValueCents,
      score.recommended.stopPreferenceCents,
      score.recommended.scoreCents
    ],
    [9600, 400, 100, 1000, 11100]
  );
  assert.equal(
    assessTravelOptions({ ...plan, source_context: { kind: 'retailer_snapshot' } }, [two], settings).state,
    'unavailable'
  );
  now += 3600000;
  assert.equal((await read(scope)).reason, 'expired');
  assert.equal(assessTravelOptions(plan, [two], { ...settings, now }).state, 'unavailable');
});

test('local metrics collect only aggregates with explicit opt-in and erase counters on opt-out', () => {
  const data = new Map();
  const storage = {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, v),
    removeItem: (k) => data.delete(k)
  };
  const guest = localJourneyMetrics(storage, 'guest'),
    other = localJourneyMetrics(storage, 'another');
  assert.equal(guest.record('lists'), false);
  guest.consent(true);
  guest.record('lists');
  guest.record('listSeconds', 42);
  assert.equal(guest.read().lists, 1);
  assert.equal(guest.read().listSeconds, 42);
  assert.equal(other.read(), null);
  assert.throws(() => guest.record('shoppingText'));
  guest.consent(false);
  assert.equal(guest.read(), null);
});
