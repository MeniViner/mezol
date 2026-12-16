import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { servingExecutor } from './serving.mjs';
import { archiveLimit, fetchAndUnpack, readReleaseObject, staleMs } from './retailer-archive.mjs';
import { regionalRetailerRelease } from './regional-retailer-release.mjs';

function active(snapshot) {
  return snapshot && Date.now() - Date.parse(snapshot.details.price_baseline_at) <= staleMs;
}

export function retailerRelease(env, config) {
  if (new URL(config.url).pathname === '/v2/manifest') return regionalRetailerRelease(env, config);
  let current, lastCheckedAt, lastError;
  const dispose = async (snapshot) => {
    snapshot.execute?.close();
    await rm(snapshot.directory, { recursive: true, force: true });
  };
  const refresh = async () => {
    if (config.stop) return;
    let candidate;
    try {
      const response = await fetch(config.url, {
        redirect: 'error', signal: AbortSignal.timeout(25_000),
        headers: {
          authorization: 'Bearer ' + config.key,
          ...(current && { 'if-none-match': '"' + current.id + '"' }),
        },
      });
      if (response.status !== 304) {
        const id = /^"([a-f0-9]{64})"$/.exec(response.headers.get('etag') || '')?.[1];
        const length = Number(response.headers.get('content-length'));
        if (response.status !== 200 || !id || !Number.isSafeInteger(length) || length <= 0 || length > archiveLimit) {
          await response.body?.cancel();
          throw Error('Unavailable retailer release');
        }
        const directory = await mkdtemp(join(tmpdir(), 'mezol-retailer-'));
        candidate = { id, directory, users: 0, retired: false };
        await fetchAndUnpack(env, response, length, id, directory);
        const details = await readReleaseObject(join(directory, 'retailer-release.json'));
        const baseline = Date.parse(details.price_baseline_at);
        if (details.kind !== 'retailer_snapshot' || !Number.isSafeInteger(details.price_records) ||
            details.price_records <= 0 || !Number.isFinite(baseline) || baseline > Date.now() + 900_000 ||
            Date.now() - baseline > staleMs) throw Error('Unqualified retailer release');
        candidate.details = details;
        candidate.execute = servingExecutor({ ...env, MEZOL_SERVING_RELEASE: directory, MEZOL_REQUIRED_RELEASE: id });
        const probe = await candidate.execute({ operation: 'regions' });
        if (probe.status !== 200 || probe.data.release_id !== id) throw Error('Reader rejected retailer release');
        const previous = current;
        current = candidate;
        candidate = null;
        if (previous) {
          previous.retired = true;
          if (!previous.users) await dispose(previous);
        }
      }
      lastCheckedAt = new Date().toISOString();
      lastError = undefined;
    } catch {
      lastError = 'release_refresh_failed';
      if (candidate) await dispose(candidate).catch(() => {});
    } finally {
      setTimeout(refresh, 180_000).unref();
    }
  };
  void refresh();
  return {
    async execute(request) {
      const snapshot = current;
      if (!active(snapshot)) return { status: 503 };
      snapshot.users++;
      try { return await snapshot.execute(request); }
      finally {
        snapshot.users--;
        if (snapshot.retired && !snapshot.users) await dispose(snapshot).catch(() => {});
      }
    },
    activeReleaseId: () => active(current) ? current.id : null,
    readiness: () => active(current) ? { ...current.details, release_id: current.id, lastCheckedAt, lastError } : null,
  };
}
