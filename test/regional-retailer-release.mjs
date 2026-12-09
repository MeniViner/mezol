import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { regionalRetailerRelease } from '../lib/regional-retailer-release.mjs';

const python = process.env.MEZOL_SERVING_PYTHON || 'python3';
const root = resolve(process.env.MEZOL_SERVING_ROOT || '.');
const id = raw => createHash('sha256').update(raw).digest('hex');
const tag = sha => '"' + sha + '"';
const key = 'a'.repeat(64);
const timestamp = new Date().toISOString();

const buildArchive = (path, region, name) => execFileSync(python, ['-c', `
from zipfile import ZipFile
import gzip, json, sys
path, region, name, clock = sys.argv[1:]
manifest = {
  "schema_version": 1, "buckets": 256, "currency": "ILS", "generated_at": clock, "search_index": "regional-edges-v1",
  "history_input_loaded": False, "regions": {region: {"resolved_stores": 1, "unresolved_stores": 0}},
  "thresholds": {"fresh_hours": 24, "stale_hours": 48, "future_tolerance_minutes": 15},
}
with ZipFile(path, "w") as archive:
  archive.writestr("retailer-release.json", json.dumps({
    "kind": "retailer_snapshot", "region": region, "price_baseline_at": clock, "price_records": 1}))
  archive.writestr("serving/mezol/v1/manifest.json", json.dumps(manifest))
  archive.writestr(f"serving/mezol/v1/regions/{region}/stores.json.gz", gzip.compress(json.dumps({
    "stores": {f"store-{region}": {"name": name, "city": region}}, "unresolved_stores": {}
  }).encode()))
`, path, region, name, timestamp]);

function release(shards) {
  const descriptor = Object.fromEntries(Object.entries(shards).map(([region, bytes]) => [region,
    { sha256: id(bytes), bytes: bytes.length, resolved_stores: 1, unresolved_stores: 0,
      generated_at: timestamp, price_baseline_at: timestamp }]));
  const manifest = Buffer.from(JSON.stringify({ schema: 2, regions: descriptor }));
  return { id: id(manifest), manifest, shards };
}

const response = (body, etag) => new Response(body, {
  headers: { 'content-length': String(body.length), etag: tag(etag) },
});

test('regional releases download only needed shards, retain one request pin and fail closed', async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'mezol-regions-test-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  async function shard(region, name) {
    const path = join(scratch, name.replaceAll(' ', '-') + '.zip');
    buildArchive(path, region, name);
    return readFile(path);
  }
  const ashkelon = await shard('ashkelon', 'Old Ashkelon'),
    update = await shard('ashkelon', 'New Ashkelon'),
    other = await shard('north', 'Other region');
  const previous = release({ ashkelon, north: other });
  const newest = release({ ashkelon: update, north: other });
  const known = new Map([[previous.id, previous], [newest.id, newest]]);
  let active = previous;
  let corrupt = false, conditional = 0;
  const loads = [];
  t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    assert.equal(headers.authorization, 'Bearer ' + key);
    const pathname = new URL(url).pathname;
    if (pathname === '/v2/manifest') {
      if (headers['if-none-match'] === tag(active.id)) {
        conditional++;
        return new Response(null, { status: 304 });
      }
      if (active === newest) return new Response(active.manifest, { headers: { etag: tag(active.id) } });
      return response(active.manifest, active.id);
    }
    loads.push(pathname);
    const [, , , sha, region] = pathname.split('/');
    assert.ok(known.has(sha), pathname);
    const data = known.get(sha).shards[region];
    return response(corrupt && region === 'north' ? Buffer.alloc(data.length) : data, id(data));
  });

  const runtime = regionalRetailerRelease({
    PATH: process.env.PATH, MEZOL_NATIONAL_SHOPPING: '1', MEZOL_SERVING_ROOT: root,
    MEZOL_SERVING_PYTHON: python, MEZOL_SERVING_DATA_KIND: 'retailer_snapshot',
  }, { url: 'https://gate.example/v2/manifest', key }, { pollMs: 20 });
  t.after(() => runtime.close());
  const query = { operation: 'stores', regions: ['ashkelon'] };
  const regions = await runtime.execute({ operation: 'regions' });
  assert.equal(regions.status, 200);
  assert.deepEqual(regions.data.regions.map(row => row.id), ['ashkelon', 'north']);
  assert.equal(loads.length, 0);
  const stalePlan = await runtime.execute({
    operation: 'basket_for_plan', regions: ['north'], release_id: '0'.repeat(64), lines: [], store_ids: [],
  });
  assert.equal(stalePlan.data.state, 'review_release');
  assert.equal(loads.length, 0);
  const equivalent = await Promise.all([runtime.execute(query), runtime.execute(query)]);
  assert.deepEqual(equivalent.map(({ status, data }) => [status, data.stores[0].name]), [
    [200, 'Old Ashkelon'], [200, 'Old Ashkelon'],
  ]);
  assert.deepEqual(loads, ['/v2/region/' + previous.id + '/ashkelon']);

  async function awaitPointer(target) {
    for (let i = 0; i < 100 && runtime.readiness()?.release_id !== target.id; i++) await wait(10);
    assert.equal(runtime.readiness()?.release_id, target.id);
  }
  await runtime.execute.withSnapshot(async read => {
    active = newest;
    await awaitPointer(newest);
    const pinned = await read(query);
    assert.equal(pinned.data.release_id, previous.id);
    assert.equal(pinned.data.stores[0].name, 'Old Ashkelon');
  });
  const updated = await runtime.execute(query);
  assert.equal(updated.data.release_id, newest.id);
  assert.equal(updated.data.stores[0].name, 'New Ashkelon');
  assert.equal(loads.filter(path => path.endsWith('/ashkelon')).length, 2);

  corrupt = true;
  assert.equal((await runtime.execute({ operation: 'stores', regions: ['north'] })).status, 503);
  corrupt = false;
  const both = await runtime.execute({ operation: 'stores', regions: ['north', 'ashkelon'] });
  assert.deepEqual(both.data.stores.map(row => row.name), ['New Ashkelon', 'Other region']);
  active = previous;
  await awaitPointer(previous);
  assert.equal((await runtime.execute(query)).data.stores[0].name, 'Old Ashkelon');
  assert.equal(loads.filter(path => path.endsWith('/ashkelon')).length, 2);

  const manifest = JSON.parse(previous.manifest);
  manifest.regions.ashkelon.price_baseline_at = new Date(Date.parse(timestamp) - 60_000).toISOString();
  const differentClaims = Buffer.from(JSON.stringify(manifest));
  active = { ...previous, manifest: differentClaims, id: id(differentClaims) };
  await awaitPointer(active);
  assert.equal((await runtime.execute(query)).status, 503, 'a reused digest cannot inherit fresh unverified metadata');
  assert.equal(loads.filter(path => path.endsWith('/ashkelon')).length, 2);
  assert.ok(conditional > 0);
});
