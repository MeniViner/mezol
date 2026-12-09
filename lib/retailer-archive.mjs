import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const unpack = fileURLToPath(new URL('../serving/unpack-release.py', import.meta.url));
const run = promisify(execFile);
export const archiveLimit = 16_000_000;
export const staleMs = 72 * 60 * 60_000;

export async function readReleaseObject(file) {
  const source = await open(file);
  try {
    const { size } = await source.stat();
    if (size <= 0 || size > 65_536) throw Error('Invalid release metadata size');
    return JSON.parse(await source.readFile('utf8'));
  } finally { await source.close(); }
}

export async function fetchAndUnpack(env, response, length, expected, directory, limit = archiveLimit) {
  const startedAt = performance.now();
  if (!response.body || !Number.isSafeInteger(length) || length <= 0 || length > limit)
    throw Error('Invalid archive size');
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
  const verifiedAt = performance.now();
  await run(env.MEZOL_SERVING_PYTHON, ['-I', unpack, file, directory, '--max-bytes', String(limit)], { timeout: 10_000 });
  await rm(file);
  return { archive_transfer_ms: verifiedAt - startedAt, archive_unpack_ms: performance.now() - verifiedAt };
}
