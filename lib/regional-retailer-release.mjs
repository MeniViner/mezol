import { createHash } from 'node:crypto';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { servingExecutor } from './serving.mjs';
import { fetchAndUnpack, readReleaseObject, staleMs } from './retailer-archive.mjs';

const digestPattern = /^[0-9a-f]{64}$/;
const regionPattern = /^[a-z0-9][a-z0-9-]{0,47}$/;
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

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const tag = id => '"' + id + '"';
const error = (status = 503) => Object.assign(Error('Retailer region unavailable'), { status });
const fresh = descriptor => Date.now() - descriptor.baseline <= staleMs;

function date(value) {
  return typeof value === 'string' && value.length <= 48 ? Date.parse(value) : NaN;
}

function decodeManifest(bytes, id) {
  if (digest(bytes) !== id) throw error();
  const input = JSON.parse(bytes.toString('utf8'));
  if (input?.schema !== 2 || !input.regions || typeof input.regions !== 'object' || Array.isArray(input.regions))
    throw error();
  const entries = Object.entries(input.regions);
  if (entries.length < 1 || entries.length > maxRegions) throw error();
  const regions = new Map(entries.map(([region, record]) => {
    const generated = date(record?.generated_at), baseline = date(record?.price_baseline_at);
    const { sha256, bytes, resolved_stores, unresolved_stores } = record ?? {};
    if (!regionPattern.test(region) || !digestPattern.test(sha256 || '') ||
        !Number.isSafeInteger(bytes) || bytes < 1 || bytes > maxRegionBytes ||
        !Number.isSafeInteger(resolved_stores) || resolved_stores < 1 || resolved_stores > 64 ||
        !Number.isSafeInteger(unresolved_stores) || unresolved_stores < 0 ||
        !Number.isFinite(generated) || !Number.isFinite(baseline) ||
        generated > Date.now() + 900_000 || baseline > generated + 900_000) throw error();
    return [region, { sha256, bytes, resolved_stores, unresolved_stores, generated, baseline }];
  }));
  if ([...regions.values()].reduce((sum, item) => sum + item.bytes, 0) > maxReleaseBytes) throw error();
  return { id, regions, generated_at: new Date(Math.max(...[...regions.values()].map(r => r.generated))).toISOString(),
    defaultRegions: [...new Set(['ashkelon', 'ness-ziona', ...[...regions.keys()].sort()])]
      .filter(region => regions.has(region)), users: 0, retired: false };
}

async function verifyDirectory(entry, directory, region) {
  const manifest = await readReleaseObject(join(directory, 'serving/mezol/v1/manifest.json'));
  const details = await readReleaseObject(join(directory, 'retailer-release.json'));
  const names = Object.keys(manifest.regions || {});
  const row = manifest.regions?.[region];
  if (manifest.schema_version !== 1 || manifest.buckets !== 256 || manifest.currency !== 'ILS' ||
      !['regional-edges-v1', 'regional-compact-v2'].includes(manifest.search_index) || names.length !== 1 ||
      row?.resolved_stores !== entry.resolved_stores || row?.unresolved_stores !== entry.unresolved_stores ||
      date(manifest.generated_at) !== entry.generated || date(details.price_baseline_at) !== entry.baseline ||
      details.kind !== 'retailer_snapshot' || details.region !== region ||
      !Number.isSafeInteger(details.price_records) || details.price_records <= 0 ||
      Object.entries(thresholds).some(([key, expected]) => manifest.thresholds?.[key] !== expected))
    throw error();
  const stores = await stat(join(directory, 'serving/mezol/v1/regions', region, 'stores.json.gz'));
  if (!stores.isFile() || stores.size <= 0) throw error();
  return { directory, history: manifest.history_input_loaded === true, index: manifest.search_index };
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
      await fetchAndUnpack(env, response, item.bytes, item.sha256, folder, maxRegionBytes);
      return await verifyDirectory(item, folder, region);
    } catch (problem) {
      await rm(folder, { recursive: true, force: true });
      throw problem;
    }
  }

  async function acquire(snapshot, region) {
    const item = snapshot.regions.get(region);
    const key = region + ':' + item.sha256;
    let entry = entries.get(key);
    if (!entry) {
      // Reserve capacity before asynchronous I/O. A second caller may share
      // the same download even while its creator waits for disk space.
      if (downloading >= maxDownloads) throw error(429);
      entry = { descriptor: item, bytes: item.bytes, users: 1, pending: true };
      const makeRoom = async () => {
        while (diskBytes + item.bytes > maxDiskBytes || entries.size > maxRegions) await evict();
        diskBytes += item.bytes;
        try {
          const source = await load(snapshot, region, item);
          entry.directory = source.directory;
          return source;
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
    try { return { source: await entry.resolve, release: () => { entry.users--; } }; }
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

function selectedRegions(snapshot, request) {
  if (!request || typeof request !== 'object' || Array.isArray(request) ||
      !supported.has(request.operation)) throw error(400);
  if (request.operation === 'regions') return [];
  if (['basket_for_checkout', 'basket_for_plan'].includes(request.operation) &&
      digestPattern.test(request.release_id || '') && request.release_id !== snapshot.id) return [];
  if (request.regions === undefined &&
      ['search', 'barcode', 'directory'].includes(request.operation)) {
    return snapshot.defaultRegions.filter(region => fresh(snapshot.regions.get(region))).slice(0, 2);
  }
  if (!Array.isArray(request.regions) || !request.regions.length || request.regions.length > maxRegions ||
      new Set(request.regions).size !== request.regions.length ||
      request.regions.some(region => !snapshot.regions.has(region))) throw error(400);
  return [...request.regions].sort();
}

export function regionalRetailerRelease(env, config, { pollMs = refreshMs } = {}) {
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
        candidate = decodeManifest(Buffer.concat(chunks, bytes), id);
        candidate.directory = await mkdtemp(join(tmpdir(), 'mezol-region-manifest-'));
        const file = join(candidate.directory, 'manifest.json');
        await writeFile(file, JSON.stringify({
          schema_version: 1, generated_at: candidate.generated_at, buckets: 256, currency: 'ILS',
          search_index: 'regional-edges-v1', thresholds, history_input_loaded: false,
          regions: Object.fromEntries([...candidate.regions].map(([region, row]) => [region, {
            resolved_stores: row.resolved_stores, unresolved_stores: row.unresolved_stores,
          }])),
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
      const regions = selectedRegions(snapshot, request);
      if (regions.some(region => !fresh(snapshot.regions.get(region)))) throw error();
      // Sequential admission avoids a single multi-region request monopolizing
      // the concurrent cold-download budget. Other readers can join each asset.
      for (const region of regions) held.push(await cache.acquire(snapshot, region));
      const loaded = performance.now();
      const result = await snapshot.execute(request, Object.fromEntries(regions.map((region, i) => [region, held[i].source])));
      if (result.data && request.regions === undefined &&
          ['search', 'barcode', 'directory'].includes(request.operation)) result.data.scope_regions = regions;
      if (result.metrics) result.metrics.region_load_ms = loaded - started;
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
    if (closed || !snapshot || ![...snapshot.regions.values()].some(fresh)) return { status: 503 };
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
  return {
    execute,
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
      const snapshot = current;
      if (!snapshot || ![...snapshot.regions.values()].some(fresh)) return null;
      return {
        release_id: snapshot.id, kind: 'retailer_snapshot', release_schema: 2,
        generated_at: snapshot.generated_at, lastCheckedAt, lastError,
        regions: Object.fromEntries([...snapshot.regions].map(([region, item]) => [region, {
          resolved_stores: item.resolved_stores, unresolved_stores: item.unresolved_stores,
          price_baseline_at: new Date(item.baseline).toISOString(), available: fresh(item),
        }])),
      };
    },
  };
}
