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

test('shadow alias backfill and regional reader agree on scoped v1 products', () => {
  execFileSync(python, ['-P', resolve('test/identity-shadow.py')], {
    env: { ...process.env, PYTHONPATH: root, PYTHONDONTWRITEBYTECODE: '1' }
  });
});

const buildArchive = (path, region, name, options = {}) => execFileSync(python, ['-c', `
from datetime import datetime, timedelta
from hashlib import sha256
from zipfile import ZipFile
import gzip, json, sys
path, region, name, clock, options = sys.argv[1:]
options = json.loads(options)
store_id = options.get("storeId", f"store-{region}")
baseline = options.get("baseline", clock)
ident = "1" * 32
price_bucket = sha256(ident.encode()).digest()[0]
promo_id = "first-offer"
promo_bucket = sha256(promo_id.encode()).digest()[0] % 16
promo_enabled = name == "Promotion fixture"
promo_baseline = clock if promo_enabled else None
manifest = {
  "schema_version": 1, "buckets": 256, "currency": "ILS", "generated_at": clock,
  "search_index": "regional-compact-v2" if promo_enabled else "regional-edges-v1",
  "history_input_loaded": bool(options), "regions": {region: {"resolved_stores": 1, "unresolved_stores": 0}},
  "thresholds": {"fresh_hours": 24, "stale_hours": 48, "future_tolerance_minutes": 15},
}
root = f"serving/mezol/v1/regions/{region}"
with ZipFile(path, "w") as archive:
  def write(name, value):
    archive.writestr(name, gzip.compress(json.dumps(value).encode()))
  release = {"kind": "retailer_snapshot", "region": region, "price_baseline_at": baseline, "price_records": 1}
  if "partition" in options:
    release["partition"] = options["partition"]
  archive.writestr("retailer-release.json", json.dumps(release))
  archive.writestr("serving/mezol/v1/manifest.json", json.dumps(manifest))
  store = {"name": name, "city": region, "source_timestamp": clock, "source_key": store_id,
           "data_kind": "pages", "audit": {}, "price_coverage": "available",
           "promotion_baseline_at": promo_baseline, "unattributed_promotions": 0, "history_coverage": "available"}
  if promo_enabled:
    store["promotion_index"] = "store-bucket-v1"
  write(f"{root}/stores.json.gz", {"stores": {store_id: store}, "unresolved_stores": {}})
  product = {"id": ident, "gtin": "07290000311715", "name": "חלב", "manufacturer": "יצרן",
             "weighted": False, "identity_confidence": "gtin_package_reported", "listed_regions": [region]}
  write(f"{root}/prices/{price_bucket:02x}.json.gz", {ident: {
    "product": product,
    "stores": {store_id: {"price_cents": options.get("price", 250), "price_basis": "package",
                         "promo_ids": [promo_id] if promo_enabled else [],
                         "allows_discount": True, "retailer_item_code": "123", "item_type": "1"}}
  }})
  if promo_enabled:
    expires = (datetime.fromisoformat(clock.replace("Z", "+00:00")) + timedelta(hours=1)).isoformat()
    record = {"value": {"promotion_id": promo_id, "starts_at": clock.replace("Z", "+00:00"), "ends_at": expires, "club_id": "0",
                        "description": "Two for four", "unsupported_reasons": [], "source_terms": ["unused"] * 100_000,
                        "rule": {"operation": "fixed_total", "retailer_item_code": "123", "item_type": "1",
                                 "quantity": 2, "maximum_quantity": 2, "minimum_basket_cents": 0, "offer_price_cents": 400}},
              "scope": [store_id], "source_timestamp": clock, "provenance": {"published_at": clock}}
    write(f"{root}/promotions/{store_id}/{promo_bucket:02x}.json.gz", {promo_id: record})
  if options:
    search_bucket = sha256("חל".encode()).digest()[0]
    barcode_bucket = sha256(product["gtin"].encode()).digest()[0]
    write(f"serving/mezol/v1/catalog/search/{search_bucket:02x}.json.gz", [product])
    write(f"serving/mezol/v1/catalog/barcode/{barcode_bucket:02x}.json.gz", [product])
    write(f"history/mezol/v1/{region}/prices/{price_bucket:02x}.json.gz", {ident: [{
      "id": store_id, "store_id": store_id, "observed_at": baseline, "effective_at": baseline,
      "before": None, "after": None
    }]})
`, path, region, name, timestamp, JSON.stringify(options)]);

function release(shards, baselines = {}) {
  const descriptor = Object.fromEntries(Object.entries(shards).map(([region, bytes]) => [region,
    { sha256: id(bytes), bytes: bytes.length, resolved_stores: 1, unresolved_stores: 0,
      generated_at: timestamp, price_baseline_at: baselines[region] ?? timestamp }]));
  const manifest = Buffer.from(JSON.stringify({ schema: 2, regions: descriptor }));
  return { id: id(manifest), manifest, shards };
}

const response = (body, etag) => new Response(body, {
  headers: { 'content-length': String(body.length), etag: tag(etag) },
});

test('inactive provenance cannot refresh shelf validity, leak into replies or override an archive baseline', async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'mezol-sidecar-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const file = join(scratch, 'partition.zip');
  const baseline = new Date(Date.parse(timestamp) - 47 * 3600_000).toISOString();
  buildArchive(file, 'ashkelon', 'Retained', { baseline });
  const data = await readFile(file);
  const previous = release({ ashkelon: data }, { ashkelon: baseline });
  const pointer = JSON.parse(previous.manifest);
  let now = Date.parse(timestamp);
  let downloads = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    if (new URL(url).pathname === '/v2/manifest') {
      const bytes = Buffer.from(JSON.stringify(pointer));
      return response(bytes, id(bytes));
    }
    downloads++;
    return response(data, id(data));
  });
  const open = () => {
    const runtime = regionalRetailerRelease({
      PATH: process.env.PATH, MEZOL_NATIONAL_SHOPPING: '1', MEZOL_SERVING_ROOT: root,
      MEZOL_SERVING_PYTHON: python, MEZOL_SERVING_DATA_KIND: 'retailer_snapshot'
    }, { url: 'https://gate.example/v2/manifest', key }, { clock: () => now });
    t.after(() => runtime.close());
    return runtime;
  };
  const request = { operation: 'stores', regions: ['ashkelon'] };
  const legacy = await open().execute(request);
  assert.equal(legacy.status, 200);
  pointer.partition_provenance_v1 = { status: 'partial' };
  pointer.regions.ashkelon.partition_provenance_v1 = {
    status: 'failed', retained: true, price_baseline_at: timestamp, failure_code: 'test_internal_only'
  };
  const current = open();
  const result = await current.execute(request);
  assert.equal(result.status, 200);
  assert.notEqual(result.data.release_id, legacy.data.release_id);
  assert.deepEqual(result.data.scope_availability, legacy.data.scope_availability);
  assert.equal(result.data.scope_availability[0].price_baseline_at, baseline);
  assert.doesNotMatch(JSON.stringify(result.data), /partition_provenance_v1|test_internal_only/);
  for (const malformed of [null, [], 'failed']) {
    pointer.regions.ashkelon.partition_provenance_v1 = malformed;
    assert.equal((await open().execute(request)).status, 503);
  }
  now += 3600_000;
  assert.equal((await current.execute(request)).status, 503);
  assert.equal(downloads, 2);
});

test('regional baskets reuse price rows and quote a compact promotion without retaining raw terms', async t => {
  const sharded = execFileSync(python, ['-c', 'from serving import model; print(hasattr(model, "promo_shard_path"))'],
    { cwd: root, encoding: 'utf8' }).trim() === 'True';
  const scratch = await mkdtemp(join(tmpdir(), 'mezol-region-prices-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const archive = join(scratch, 'release.zip');
  buildArchive(archive, 'ashkelon', sharded ? 'Promotion fixture' : 'Price fixture');
  const dataset = await readFile(archive);
  const active = release({ ashkelon: dataset });
  t.mock.method(globalThis, 'fetch', async url => new URL(url).pathname === '/v2/manifest'
    ? response(active.manifest, active.id) : response(dataset, id(dataset)));
  const runtime = regionalRetailerRelease({
    PATH: process.env.PATH, MEZOL_NATIONAL_SHOPPING: '1', MEZOL_SERVING_ROOT: root,
    MEZOL_SERVING_PYTHON: python, MEZOL_SERVING_DATA_KIND: 'retailer_snapshot',
  }, { url: 'https://gate.example/v2/manifest', key });
  t.after(() => runtime.close());
  const request = { operation: 'basket', regions: ['ashkelon'], store_ids: ['store-ashkelon'],
    lines: [{ product_id: '1'.repeat(32), quantity: 2 }] };
  const cold = await runtime.execute(request);
  const warm = await runtime.execute(request);
  assert.equal(cold.status, 200);
  assert.equal(warm.status, 200);
  const select = result => result.data.lines[0].stores['store-ashkelon'];
  assert.equal(select(warm).line_total_cents, 500);
  assert.deepEqual(select(warm).promotions.map(promo => [promo.eligibility, promo.offer_total_cents]),
    sharded ? [['eligible', 400]] : []);
  assert.ok(cold.metrics.objects >= 2);
  assert.equal(warm.metrics.objects, 0);
  assert.ok(warm.metrics.cache_bytes < 40_000);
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
  assert.equal(runtime.activeReleaseId(), previous.id);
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
    assert.equal(runtime.activeReleaseId(), newest.id);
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

test('market IDs merge verified retailers and retain unaffected sources through outages and expiry', async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'mezol-market-partitions-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const market = 'ashkelon', otherRegion = 'ness-ziona';
  const chain = '7290027600007', competingChain = '7290058108879', expiredChain = '7290103152017';
  const left = market + '--' + chain, right = market + '--' + competingChain, expired = market + '--' + expiredChain + '-001-005';
  const storeId = (gln, store) => 'mezol:store:v1:' + gln + ':1:' + store;
  const leftStore = storeId(chain, 14), rightStore = storeId(competingChain, 4), expiredStore = storeId(expiredChain, 5);
  const cutoff = new Date(Date.parse(timestamp) - 48 * 3600_000).toISOString();
  let now = Date.parse(timestamp);
  async function artifact(key, { region = market, ...options }) {
    const pathname = join(scratch, Object.keys(options).length + '-' + key + '.zip');
    buildArchive(pathname, region, key, options);
    return readFile(pathname);
  }
  const archives = {
    [left]: await artifact(left, { partition: left, storeId: leftStore, price: 230 }),
    [right]: await artifact(right, { partition: right, storeId: rightStore, price: 310 }),
    [expired]: await artifact(expired, { partition: expired, storeId: expiredStore, price: 190, baseline: cutoff }),
    [otherRegion]: await artifact(otherRegion, { region: otherRegion }),
  };
  const bundled = release({ [market]: await artifact(market, { storeId: leftStore }),
    [otherRegion]: archives[otherRegion] });
  const partitioned = release(archives, { [expired]: cutoff });
  const invalid = release({ [left]: archives[right] });
  const wrongStore = release({ [left]: await artifact(left, { partition: left, storeId: rightStore }) });
  let active = partitioned;
  const known = new Map([partitioned, bundled, invalid, wrongStore].map(record => [record.id, record]));
  const loads = [];
  let missing = right;
  t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    const [, , resource, version, key] = new URL(url).pathname.split('/');
    if (resource === 'manifest') return headers['if-none-match'] === tag(active.id)
      ? new Response(null, { status: 304 }) : response(active.manifest, active.id);
    loads.push(key);
    const archive = known.get(version)?.shards[key];
    return archive && key !== missing ? response(archive, id(archive)) : new Response(null, { status: 404 });
  });
  const runtime = regionalRetailerRelease({
    PATH: process.env.PATH, MEZOL_NATIONAL_SHOPPING: '1', MEZOL_SERVING_ROOT: root,
    MEZOL_SERVING_PYTHON: python, MEZOL_SERVING_DATA_KIND: 'retailer_snapshot',
  }, { url: 'https://gate.example/v2/manifest', key }, { pollMs: 30, clock: () => now });
  t.after(() => runtime.close());
  const regions = await runtime.execute({ operation: 'regions' });
  assert.deepEqual(regions.data.regions.map(row => [row.id, row.resolved_stores]), [[market, 2], [otherRegion, 1]]);
  assert.equal(regions.data.scope_availability.find(item => item.partition === expired).status, 'expired');
  assert.deepEqual(loads, []);
  const query = (operation, options = {}) => runtime.execute({ operation, regions: [market], ...options });
  const lines = [{ product_id: '1'.repeat(32), quantity: 2 }];
  const requestLeft = () => query('basket', { lines, store_ids: [leftStore] });
  const [first, alsoFirst] = await Promise.all([requestLeft(), requestLeft()]);
  assert.equal(first.data.lines[0].stores[leftStore].line_total_cents, 460);
  assert.equal(alsoFirst.status, 200);
  assert.deepEqual(loads, [left], 'concurrent scoped requests download only their retailer');
  const degraded = await query('stores');
  assert.equal(degraded.status, 200);
  assert.deepEqual(degraded.data.stores.map(row => row.id), [leftStore]);
  assert.deepEqual(Object.fromEntries(degraded.data.scope_availability.map(row => [row.partition, row.status])),
    { [left]: 'available', [right]: 'unavailable', [expired]: 'expired' });
  assert.equal((await query('basket', { lines, store_ids: [leftStore, rightStore] })).status, 503);
  assert.equal((await query('basket', { lines, store_ids: [expiredStore] })).status, 503);
  assert.equal((await query('basket', { lines, store_ids: ['unknown'] })).status, 400);
  assert.ok(!loads.includes(expired));
  assert.equal(runtime.readiness().regions[market].resolved_stores, 1);
  assert.equal(runtime.readiness().partitions[right].status, 'unavailable');

  missing = null;
  const compared = await query('basket', { lines, store_ids: [leftStore, rightStore] });
  assert.equal(compared.status, 200);
  const cells = compared.data.lines[0].stores;
  assert.deepEqual([cells[leftStore].line_total_cents, cells[rightStore].line_total_cents], [460, 620]);
  assert.deepEqual(compared.data.scope_regions, [market]);
  assert.equal((await query('search', { text: 'חָלָב' })).data.products.length, 1);
  assert.equal((await query('barcode', { code: '7290000311715', store_ids: [rightStore] })).data.lookup_state, 'exact');
  const history = await query('history', { ident: '1'.repeat(32), store_ids: [leftStore, rightStore] });
  assert.deepEqual(history.data.events.map(event => event.store_id).sort(), [leftStore, rightStore].sort());
  const directory = await runtime.execute({ operation: 'directory' });
  assert.equal(directory.data.stores[leftStore].region, market);
  assert.equal(directory.data.stores[rightStore].region, market);
  assert.deepEqual(directory.data.scope_regions, [market, otherRegion]);
  assert.equal(runtime.readiness().regions[market].resolved_stores, 2);

  async function switchTo(record) {
    active = record;
    for (let attempt = 0; attempt < 50 && runtime.readiness()?.release_id !== record.id; attempt++) await wait(10);
    assert.equal(runtime.readiness()?.release_id, record.id);
  }
  await switchTo(invalid);
  assert.equal((await requestLeft()).status, 503, 'an archive with a mismatched partition claim must fail closed');
  await switchTo(wrongStore);
  assert.equal((await requestLeft()).status, 503, 'an archive with an out-of-scope store must fail closed');
  await switchTo(bundled);
  assert.equal((await requestLeft()).data.lines[0].stores[leftStore].line_total_cents, 500);
  await switchTo(partitioned);
  assert.equal((await requestLeft()).data.lines[0].stores[leftStore].line_total_cents, 460);
  assert.equal(loads.filter(key => key === left).length, 3, 'rollback reuses the prior verified archive');
  now += 48 * 3600_000;
  assert.equal((await requestLeft()).status, 503);
  const allExpired = await runtime.execute({ operation: 'regions' });
  assert.ok(allExpired.data.scope_availability.every(item => item.status === 'expired'));
  assert.equal(runtime.activeReleaseId(), null);
  assert.equal(runtime.readiness(), null);
});

test('bind publisher shadow to original bytes and reject swapped or extended coverage', async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'mezol-proof-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const archive = join(scratch, 'test.zip');
  buildArchive(archive, 'ashkelon', 'fixture');
  const shard = await readFile(archive);
  const original = release({ ashkelon: shard });
  const wire = execFileSync(python, ['-c', `
import sys,json,hashlib
from datetime import datetime,timedelta
from pathlib import Path
doc=json.loads(sys.argv[1])
d=doc['regions']['ashkelon']
stamp=d['generated_at']
clock=datetime.fromisoformat(stamp.replace("Z","+00:00"))
release=hashlib.sha256(json.dumps(doc,sort_keys=True,separators=(',',':')).encode()).hexdigest()
if sys.argv[2]:
    sys.path.insert(0,sys.argv[2]+'/infra/cloud-release')
    sys.path.insert(0,sys.argv[2])
    from partition_provenance import partition_row
    from refresh_partitions import write_shadow_manifest
    row=partition_row(d,clock,source='fixture',attempt={},evidence={},attempted_evidence={})
else:
    row=dict(archive_sha256=d['sha256'],generated_at=stamp,source_published_at=stamp,
             valid_until=(clock+timedelta(hours=48)).isoformat())
doc.update(release_id=release,partition_provenance_v1=dict(schema_version=1,release_id=release,
           checked_at=stamp,partitions={'ashkelon':row}))
if sys.argv[2]:
    path=Path(sys.argv[3])
    write_shadow_manifest(path,doc)
    sys.stdout.buffer.write(path.read_bytes())
else:
    del doc['release_id']
    print(json.dumps(doc))
`, original.manifest.toString(), process.env.MEZOL_TEST_PUBLISHER || '', join(scratch, 'manifest.json')]);
  let bytes = wire;
  t.mock.method(globalThis, 'fetch', async url => new URL(url).pathname === '/v2/manifest'
    ? response(bytes, id(bytes)) : response(shard, id(shard)));
  async function read() {
    const runtime = regionalRetailerRelease({ PATH: process.env.PATH, MEZOL_NATIONAL_SHOPPING: '1',
      MEZOL_SERVING_ROOT: root, MEZOL_SERVING_PYTHON: python, MEZOL_SERVING_DATA_KIND: 'retailer_snapshot' },
    { url: 'https://gate.example/v2/manifest', key });
    try { return await runtime.execute({ operation: 'stores', regions: ['ashkelon'] }); }
    finally { await runtime.close(); }
  }
  assert.equal((await read()).data.release_id, id(wire));
  for (const mutate of [p => p.release_id = key, p => p.partitions.ashkelon.archive_sha256 = key,
    p => p.partitions.ashkelon.valid_until = timestamp, p => p.partitions = {}]) {
    const doc = JSON.parse(wire);
    mutate(doc.partition_provenance_v1);
    bytes = Buffer.from(JSON.stringify(doc));
    assert.equal((await read()).status, 503);
  }
});
