import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { servingExecutor } from './serving.mjs';

const unpack = fileURLToPath(new URL('../serving/unpack-release.py', import.meta.url));
const run = promisify(execFile);
const maximum = 16_000_000;
const staleMs = 72 * 60 * 60_000;

function active(snapshot) {
  return snapshot && Date.now() - Date.parse(snapshot.details.price_baseline_at) <= staleMs;
}

async function download(response, length, expected, directory) {
  let bytes = 0;
  const hash = createHash('sha256');
  const file = join(directory, 'bundle.zip');
  await pipeline(Readable.fromWeb(response.body), new Transform({
    transform(chunk, _, callback) {
      bytes += chunk.length;
      if (bytes > length) return callback(Error('Invalid archive size'));
      hash.update(chunk);
      callback(null, chunk);
    },
  }), createWriteStream(file, { flags: 'wx', mode: 0o600 }));
  if (bytes !== length || hash.digest('hex') !== expected) throw Error('Release checksum mismatch');
  return file;
}

export function retailerRelease(env, config) {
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
        if (response.status !== 200 || !id || !Number.isSafeInteger(length) || length <= 0 || length > maximum) {
          await response.body?.cancel();
          throw Error('Unavailable retailer release');
        }
        const directory = await mkdtemp(join(tmpdir(), 'mezol-retailer-'));
        candidate = { id, directory, users: 0, retired: false };
        const archive = await download(response, length, id, directory);
        await run(env.MEZOL_SERVING_PYTHON, ['-I', unpack, archive, directory], { timeout: 10_000 });
        await rm(archive);
        const details = JSON.parse(await readFile(join(directory, 'retailer-release.json'), 'utf8'));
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
    readiness: () => active(current) ? { ...current.details, release_id: current.id, lastCheckedAt, lastError } : null,
  };
}
