import { matchesPartitionRelease } from './runtime-provenance.mjs';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { servingExecutor } from './serving.mjs';
import { fetchAndUnpack, readReleaseObject } from './retailer-archive.mjs';

const digestPattern = /^[0-9a-f]{64}$/;
const regionPattern = /^[a-z0-9][a-z0-9-]{0,47}$/;
const retailerScope = /^(\d{13})(?:-(\d{1,6})-(\d{1,6}))?$/;
const canonicalStore = /^mezol:store:v1:(\d{13}):(\d{1,6}):(\d{1,6})$/;
const manifestLimit = 16_384;
const maxRegions = 8;
const maxDownloads = 2;
const maxRegionBytes = 24_000_000;
const maxReleaseBytes = 64_000_000;
const maxDiskBytes = 128_000_000;
const refreshMs = 180_000;
const supported = new Set([
  'directory', 'regions', 'stores', 'product', 'search', 'barcode',
  'basket', 'basket_for_plan', 'basket_for_checkout', 'history',
]);
const thresholds = { fresh_hours: 24, stale_hours: 48, future_tolerance_minutes: 15 };
const shelfLifetime = thresholds.stale_hours * 60 * 60_000;
const unzip = promisify(gunzip);

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const tag = id => '"' + id + '"';
const error = (status = 503) => Object.assign(Error('Retailer region unavailable'), { status });
const fresh = (descriptor, now) => now < descriptor.baseline + shelfLifetime;

function partitionScope(key) {
  const [region, suffix, extra] = key.split('--');
  const scope = suffix && retailerScope.exec(suffix);
  if (!regionPattern.test(region) || extra !== undefined || suffix !== undefined && !scope) throw error();
  return { region, gln: scope?.[1] ?? null, subChain: scope?.[2] ? Number(scope[2]) : null,
    store: scope?.[3] ? Number(scope[3]) : null };
}

function includesStore(partition, storeId) {
  const store = canonicalStore.exec(storeId);
  return store && partition.gln === store[1] && (partition.store === null ||
    partition.subChain === Number(store[2]) && partition.store === Number(store[3]));
}

function date(value) {
  return typeof value === 'string' && value.length <= 48 ? Date.parse(value) : NaN;
}

// Keep W03 metadata off the cache descriptor. A retained archive can have a
// different ingestion outcome on the next pointer, never a newer price basis.
function provenance(record) {
  const value = record?.partition_provenance_v1;
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw error();
  return { partition_provenance_v1: value };
}

function decodeManifest(bytes, id, now) {
  if (digest(bytes) !== id) throw error();
  const input = JSON.parse(bytes.toString('utf8'));
  if (input?.schema !== 2 || !input.regions || typeof input.regions !== 'object' || Array.isArray(input.regions))
    throw error();
  const entries = Object.entries(input.regions);
  if (entries.length < 1 || entries.length > maxRegions || !matchesPartitionRelease(input, now, shelfLifetime)) throw error();
  const markets = new Map();
  const byPartition = new Map();
  const partitions = new Map(entries.map(([key, record]) => {
    byPartition.set(key, provenance(record));
    const scope = partitionScope(key);
    const generated = date(record?.generated_at), baseline = date(record?.price_baseline_at);
    const { sha256, bytes, resolved_stores, unresolved_stores } = record ?? {};
    if (!digestPattern.test(sha256 || '') ||
        !Number.isSafeInteger(bytes) || bytes < 1 || bytes > maxRegionBytes ||
        !Number.isSafeInteger(resolved_stores) || resolved_stores < 1 || resolved_stores > 64 ||
        !Number.isSafeInteger(unresolved_stores) || unresolved_stores < 0 ||
        !Number.isFinite(generated) || !Number.isFinite(baseline) ||
        generated > now + 900_000 || baseline > generated + 900_000) throw error();
    const partition = { ...scope, key, sha256, bytes, resolved_stores, unresolved_stores, generated, baseline };
    const market = markets.get(scope.region) ?? [];
    if (market.some(existing => !existing.gln || !scope.gln || existing.gln === scope.gln &&
        (existing.store === null || scope.store === null ||
          existing.subChain === scope.subChain && existing.store === scope.store))) throw error();
    market.push(partition);
    markets.set(scope.region, market);
    return [key, partition];
  }));
  if ([...partitions.values()].reduce((sum, item) => sum + item.bytes, 0) > maxReleaseBytes) throw error();
  return { id, partitions, markets, byPartition, ...provenance(input), unavailable: new Set(),
    generated_at: new Date(Math.max(...[...partitions.values()].map(r => r.generated))).toISOString(),
    defaultRegions: [...new Set(['ashkelon', 'ness-ziona', ...[...markets.keys()].sort()])]
      .filter(region => markets.has(region)), users: 0, retired: false };
}

async function verifyDirectory(entry, directory) {
  const { region } = entry;
  const manifest = await readReleaseObject(join(directory, 'serving/mezol/v1/manifest.json'));
  const details = await readReleaseObject(join(directory, 'retailer-release.json'));
  const names = Object.keys(manifest.regions || {});
  const row = manifest.regions?.[region];
  if (manifest.schema_version !== 1 || manifest.buckets !== 256 || manifest.currency !== 'ILS' ||
      !['regional-edges-v1', 'regional-compact-v2'].includes(manifest.search_index) || names.length !== 1 ||
      row?.resolved_stores !== entry.resolved_stores || row?.unresolved_stores !== entry.unresolved_stores ||
      date(manifest.generated_at) !== entry.generated || date(details.price_baseline_at) !== entry.baseline ||
      details.kind !== 'retailer_snapshot' || details.region !== region ||
      (entry.gln ? details.partition !== entry.key : details.partition !== undefined && details.partition !== region) ||
      !Number.isSafeInteger(details.price_records) || details.price_records <= 0 ||
      Object.entries(thresholds).some(([key, expected]) => manifest.thresholds?.[key] !== expected))
    throw error();
  const storePath = join(directory, 'serving/mezol/v1/regions', region, 'stores.json.gz');
  const stores = await stat(storePath);
  const storeIndexLimit = 1_000_000;
  if (!stores.isFile() || stores.size <= 0 || stores.size > storeIndexLimit) throw error();
  const index = JSON.parse(await unzip(await readFile(storePath), { maxOutputLength: storeIndexLimit }));
  if (!index?.stores || typeof index.stores !== 'object' || Array.isArray(index.stores) ||
      !index?.unresolved_stores || typeof index.unresolved_stores !== 'object' || Array.isArray(index.unresolved_stores))
    throw error();
  const storeIds = Object.keys(index.stores);
  if (storeIds.length !== entry.resolved_stores || Object.keys(index.unresolved_stores).length !== entry.unresolved_stores ||
      entry.gln && storeIds.some(store => !includesStore(entry, store)) || entry.store !== null && storeIds.length !== 1)
    throw error();
  return { region, directory, store_ids: storeIds, history: manifest.history_input_loaded === true,
    index: manifest.search_index, ...provenance(manifest), ...provenance(details) };
}

function regionCache(env, origin, headers) {
  const entries = new Map();
  let diskBytes = 0, downloading = 0;

  function evict() {
    const candidate = [...entries].find(([, entry]) => !entry.users && !entry.pending);
    if (!candidate) throw error(429);
    const [key, entry] = candidate;
    entries.delete(key);
    return rm(entry.directory, { recursive: true, force: true }).then(() => { diskBytes -= entry.bytes; });
  }

  async function load(snapshot, region, item) {
    const folder = await mkdtemp(join(tmpdir(), 'mezol-region-'));
    try {
      const url = new URL('/v2/region/' + snapshot.id + '/' + region, origin);
      const response = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(20_000) });
      if (response.status !== 200 || response.headers.get('etag') !== tag(item.sha256) ||
          Number(response.headers.get('content-length')) !== item.bytes) {
        await response.body?.cancel();
        throw error();
      }
      const timing = await fetchAndUnpack(env, response, item.bytes, item.sha256, folder, maxRegionBytes);
      return { source: await verifyDirectory(item, folder), timing };
    } catch (problem) {
      await rm(folder, { recursive: true, force: true });
      throw problem;
    }
  }

  async function acquire(snapshot, region) {
    const item = snapshot.partitions.get(region);
    const key = region + ':' + item.sha256;
    let entry = entries.get(key);
    const cold = !entry;
    if (cold) {
      // Reserve capacity before asynchronous I/O. A second caller may share
      // the same download even while its creator waits for disk space.
      if (downloading >= maxDownloads) throw error(429);
      entry = { descriptor: item, bytes: item.bytes, users: 1, pending: true };
      const makeRoom = async () => {
        while (diskBytes + item.bytes > maxDiskBytes || entries.size > maxRegions) await evict();
        diskBytes += item.bytes;
        try {
          const result = await load(snapshot, region, item);
          entry.directory = result.source.directory;
          return result;
        } catch (problem) {
          diskBytes -= item.bytes;
          throw problem;
        }
      };
      downloading++;
      entries.set(key, entry);
      entry.resolve = makeRoom().catch(problem => {
        entries.delete(key);
        throw problem;
      }).finally(() => { downloading--; entry.pending = false; });
    } else {
      // The bytes remain identical, but a new pointer can attach a different
      // freshness or coverage claim. Reuse only the claims already verified
      // against this archive before it was admitted to the cache.
      if (Object.entries(item).some(([field, value]) => entry.descriptor[field] !== value)) throw error();
      entry.users++;
      entries.delete(key);
      entries.set(key, entry);
    }
    try {
      const { source, timing } = await entry.resolve;
      return { source, timing: cold ? timing : undefined, release: () => { entry.users--; } };
    }
    catch (problem) { entry.users--; throw problem; }
  }

  return {
    acquire,
    async close() {
      await Promise.allSettled([...entries.values()].map(entry => rm(entry.directory, { recursive: true, force: true })));
      entries.clear();
    },
  };
}

function selection(snapshot, request, now) {
  if (!request || typeof request !== 'object' || Array.isArray(request) ||
      !supported.has(request.operation)) throw error(400);
  if (request.operation === 'regions') return { metadata: true };
  if (['basket_for_checkout', 'basket_for_plan'].includes(request.operation) &&
      digestPattern.test(request.release_id || '') && request.release_id !== snapshot.id) return { metadata: true };
  let regions = request.regions;
  if (request.regions === undefined &&
      ['search', 'barcode', 'directory'].includes(request.operation)) {
    const eligible = snapshot.defaultRegions.filter(region => snapshot.markets.get(region).some(item => fresh(item, now)));
    regions = (eligible.length ? eligible : snapshot.defaultRegions).slice(0, 2);
  }
  if (!Array.isArray(regions) || !regions.length || regions.length > maxRegions ||
      new Set(regions).size !== regions.length || regions.some(region => !snapshot.markets.has(region))) throw error(400);
  const ids = request.store_ids ?? undefined;
  if (ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.length > 64 ||
      new Set(ids).size !== ids.length || ids.some(value => typeof value !== 'string' || value.length > 128))) throw error(400);
  const candidates = [...regions].sort().flatMap(region => snapshot.markets.get(region))
    .sort((a, b) => a.key.localeCompare(b.key, 'en'));
  return { ids, candidates };
}

function availability(snapshot, item, now) {
  return {
    partition: item.key, region: item.region,
    status: !fresh(item, now) ? 'expired' : snapshot.unavailable.has(item.key) ? 'unavailable' : 'available',
    price_baseline_at: new Date(item.baseline).toISOString(),
    shelf_expires_at: new Date(item.baseline + shelfLifetime).toISOString(),
  };
}

function marketCounts(snapshot, candidates, now) {
  const active = candidates.filter(item => availability(snapshot, item, now).status === 'available');
  return {
    resolved_stores: active.reduce((count, item) => count + item.resolved_stores, 0),
    unresolved_stores: active.reduce((count, item) => count + item.unresolved_stores, 0),
  };
}

export function regionalRetailerRelease(env, config, { pollMs = refreshMs, clock = Date.now } = {}) {
  const headers = { authorization: 'Bearer ' + config.key, 'accept-encoding': 'identity' };
  const cache = regionCache(env, config.url, headers);
  let current, lastCheckedAt, lastError, refreshing, timer, closed = false;
  const running = new Set();
  const dispose = async snapshot => {
    snapshot.execute?.close();
    await rm(snapshot.directory, { recursive: true, force: true });
  };

  async function refresh() {
    if (config.stop || closed) return;
    let candidate;
    try {
      const response = await fetch(config.url, {
        headers: { ...headers, ...(current && { 'if-none-match': tag(current.id) }) },
        redirect: 'error', signal: AbortSignal.timeout(12_000),
      });
      if (response.status !== 304 || !current) {
        const header = response.headers.get('etag') || '';
        const id = /^"([a-f0-9]{64})"$/.exec(header)?.[1];
        const lengthHeader = response.headers.get('content-length');
        const length = lengthHeader === null ? null : Number(lengthHeader);
        if (response.status !== 200 || !id || !response.body ||
            (length !== null && (!Number.isSafeInteger(length) || length <= 0 || length > manifestLimit))) {
          await response.body?.cancel();
          throw error();
        }
        const chunks = [];
        let bytes = 0;
        for await (const chunk of response.body) {
          bytes += chunk.length;
          if (bytes > (length ?? manifestLimit)) throw error();
          chunks.push(chunk);
        }
        if (bytes === 0 || (length !== null && bytes !== length)) throw error();
        candidate = decodeManifest(Buffer.concat(chunks, bytes), id, clock());
        if (current) {
          for (const key of current.unavailable) {
            const old = current.partitions.get(key), next = candidate.partitions.get(key);
            if (next && Object.entries(next).every(([field, value]) => old[field] === value))
              candidate.unavailable.add(key);
          }
        }
        candidate.directory = await mkdtemp(join(tmpdir(), 'mezol-region-manifest-'));
        const file = join(candidate.directory, 'manifest.json');
        await writeFile(file, JSON.stringify({
          schema_version: 1, generated_at: candidate.generated_at, buckets: 256, currency: 'ILS',
          ...provenance(candidate),
          search_index: 'regional-edges-v1', thresholds, history_input_loaded: false,
          regions: Object.fromEntries([...candidate.markets].map(([region, items]) =>
            [region, marketCounts(candidate, items, clock())])),
        }), { flag: 'wx', mode: 0o600 });
        candidate.execute = servingExecutor({ ...env, MEZOL_SERVING_REGION_MANIFEST: file, MEZOL_REQUIRED_RELEASE: id });
        // Warm only the interpreter and manifest. Existing requests stay on
        // their previous generation and no regional archives are fetched.
        const probe = await candidate.execute({ operation: 'regions' }, {});
        if (probe.status !== 200 || probe.data.release_id !== id) throw error();
        const previous = current;
        current = candidate;
        candidate = undefined;
        if (previous) {
          previous.retired = true;
          if (!previous.users) await dispose(previous);
        }
      }
      lastCheckedAt = new Date().toISOString();
      lastError = undefined;
    } catch {
      lastError = 'release_refresh_failed';
      if (candidate?.directory) await dispose(candidate).catch(() => {});
    }
  }

  async function schedule() {
    refreshing = refresh();
    await refreshing;
    refreshing = undefined;
    if (!config.stop && !closed) timer = setTimeout(schedule, pollMs).unref();
  }

  async function read(snapshot, request) {
    const started = performance.now();
    const held = [];
    try {
      const now = clock();
      const { metadata, ids, candidates } = selection(snapshot, request, now);
      if (metadata) {
        const result = await snapshot.execute(request, {});
        if (request.operation === 'regions' && result.status === 200) {
          for (const market of result.data.regions)
            Object.assign(market, marketCounts(snapshot, snapshot.markets.get(market.id), now));
          result.data.scope_availability = [...snapshot.partitions.values()].map(item => availability(snapshot, item, now));
        }
        return result;
      }
      const sources = {};
      const tried = [], resolved = new Set(), limited = new Set();
      let blockedStatus;
      async function admit(item) {
        tried.push(item);
        if (!fresh(item, now)) { blockedStatus = 503; return; }
        let lease;
        try {
          lease = await cache.acquire(snapshot, item.key);
        } catch (problem) {
          if (problem.status === 429) limited.add(item.key);
          else snapshot.unavailable.add(item.key);
          blockedStatus = blockedStatus === 503 ? 503 : problem.status || 503;
          return;
        }
        if (!fresh(item, clock())) { blockedStatus = 503; lease.release(); return; }
        held.push(lease);
        snapshot.unavailable.delete(item.key);
        for (const id of lease.source.store_ids) {
          if (resolved.has(id)) throw error();
          resolved.add(id);
        }
        sources[item.key] = { ...lease.source, ...snapshot.byPartition.get(item.key) };
      }
      // Only legacy bundles need to be inspected for an ID without a known
      // partition. Cold acquisitions remain sequential under the shared cap.
      for (const item of candidates)
        if (!ids || ids.some(store => includesStore(item, store))) await admit(item);
      if (ids && ids.some(id => !resolved.has(id))) {
        for (const item of candidates.filter(row => !row.gln)) {
          await admit(item);
          if (ids.every(id => resolved.has(id))) break;
        }
        if (ids.some(id => !resolved.has(id))) throw error(blockedStatus ?? 400);
      }
      const regions = [...new Set(Object.values(sources).map(source => source.region))].sort();
      if (!regions.length) throw error(blockedStatus ?? 503);
      const selected = Object.keys(sources).map(key => snapshot.partitions.get(key));
      const expired = () => selected.some(item => !fresh(item, clock()));
      if (expired()) throw error();
      const normalized = request.regions !== undefined && request.operation !== 'directory'
        ? { ...request, regions }
        : request;
      const loaded = performance.now();
      const result = await snapshot.execute(normalized, sources);
      if (result.status === 200 && expired()) throw error();
      if (result.data) {
        result.data.scope_regions = regions;
        result.data.scope_availability = tried.map(item => {
          const state = availability(snapshot, item, clock());
          return limited.has(item.key) && state.status === 'available' ? { ...state, status: 'unavailable' } : state;
        });
      }
      if (result.metrics) {
        result.metrics.region_load_ms = loaded - started;
        for (const lease of held)
          for (const [name, ms] of Object.entries(lease.timing ?? {}))
            if (Number.isFinite(ms)) result.metrics[name] = (result.metrics[name] ?? 0) + ms;
      }
      return result;
    } catch (problem) {
      return { status: problem.status || 503 };
    } finally {
      for (const lease of held) lease.release();
    }
  }

  async function withSnapshot(task) {
    if (!current) await refreshing;
    const snapshot = current;
    if (closed || !snapshot) return { status: 503 };
    snapshot.users++;
    const pending = Promise.resolve().then(() => task(request => read(snapshot, request)));
    running.add(pending);
    try { return await pending; }
    finally {
      running.delete(pending);
      snapshot.users--;
      if (snapshot.retired && !snapshot.users) await dispose(snapshot).catch(() => {});
    }
  }

  void schedule();
  const execute = request => withSnapshot(pinned => pinned(request));
  execute.withSnapshot = withSnapshot;
  function availableSnapshot(now) {
    if (!current) return null;
    for (const item of current.partitions.values())
      if (fresh(item, now) && !current.unavailable.has(item.key)) return current;
    return null;
  }
  return {
    execute,
    activeReleaseId: () => availableSnapshot(clock())?.id ?? null,
    async close() {
      closed = true;
      clearTimeout(timer);
      await refreshing;
      await Promise.allSettled([...running]);
      if (current) await dispose(current);
      current = undefined;
      await cache.close();
    },
    readiness() {
      const now = clock();
      const snapshot = availableSnapshot(now);
      if (!snapshot) return null;
      return {
        release_id: snapshot.id, kind: 'retailer_snapshot', release_schema: 2,
        generated_at: snapshot.generated_at, lastCheckedAt, lastError,
        regions: Object.fromEntries([...snapshot.markets].map(([region, items]) => {
          const counts = marketCounts(snapshot, items, now);
          return [region, { ...counts, available: counts.resolved_stores > 0,
            price_baseline_at: new Date(Math.min(...items.map(item => item.baseline))).toISOString() }];
        })),
        partitions: Object.fromEntries([...snapshot.partitions].map(([key, item]) => [key, {
          ...availability(snapshot, item, now), resolved_stores: item.resolved_stores,
          unresolved_stores: item.unresolved_stores,
        }])),
      };
    },
  };
}
