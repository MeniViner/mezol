// Start an isolated app with a local test store, measure one JSON query, then stop it.
// Point storage at a dedicated test namespace because reader quotas are accounted.
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';

const query = JSON.parse(await readFile(process.argv[2], 'utf8'));
const config = process.env.MEZOL_SERVING_STORAGE;
assert.ok(config && process.env.MEZOL_SERVING_ROOT, 'Set an isolated local storage config and engine root');
const directory = await mkdtemp(join(tmpdir(), 'mz-perf-'));
const child = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url))], {
  env: {
    PATH: process.env.PATH,
    HOST: '127.0.0.1',
    PORT: '0',
    DATA_DIR: directory,
    MEZOL_NATIONAL_SHOPPING: '1',
    MEZOL_READER_COUNT: process.env.MEZOL_READER_COUNT || '1',
    MEZOL_API_REQUESTS_PER_MINUTE: '600',
    MEZOL_SERVING_STORAGE: config,
    MEZOL_SERVING_ROOT: process.env.MEZOL_SERVING_ROOT,
    MEZOL_SERVING_PYTHON: process.env.MEZOL_SERVING_PYTHON || 'python3',
    MEZOL_SERVING_DATA_KIND: process.env.MEZOL_SERVING_DATA_KIND || 'unclassified',
    MEZOL_SERVING_AT: process.env.MEZOL_SERVING_AT || '',
  },
  stdio: ['ignore', 'pipe', 'inherit'],
});
const closed = once(child, 'close');
try {
  const [line] = await once(createInterface({ input: child.stdout }), 'line', {
    signal: AbortSignal.timeout(5000),
  });
  const endpoint = 'http://127.0.0.1:' + line.match(/localhost:(\d+)/)[1] + '/api/serving/v1';
  const body = JSON.stringify(query);
  async function read(payload = body) {
    const start = performance.now();
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'accept-encoding': 'gzip' },
      body: payload,
      signal: AbortSignal.timeout(12000),
    });
    const data = await res.json();
    const objects = /(\d+) bytes \/ (\d+) objects/.exec(res.headers.get('server-timing') || '');
    return {
      ms: +(performance.now() - start).toFixed(2),
      status: res.status,
      wireBytes: Number(res.headers.get('content-length')),
      shardBytes: objects ? Number(objects[1]) : null,
      shardObjects: objects ? Number(objects[2]) : null,
      release: data.release_id,
      retryAfter: res.headers.get('retry-after'),
    };
  }
  const cold = await read();
  assert.equal(cold.status, 200);
  const warm = [];
  for (let i = 0; i < 80; i++) {
    const sample = await read();
    assert.equal(sample.release, cold.release);
    warm.push(sample);
  }
  // Interleave distinct regional widths, not a cached response to one body.
  // This deliberately excludes identity/network service time.
  const traffic = [1, 2, 5, 10, 25, 50].map((n) =>
    JSON.stringify({
      ...query,
      lines: query.lines.slice(0, n),
      store_ids: query.store_ids.slice(0, n === 50 ? 40 : 4),
    }),
  );
  const profiles = [];
  for (const concurrency of [4, 8, 16]) {
    const samples = [],
      began = performance.now();
    for (let i = 0; i < 96; i += concurrency) {
      samples.push(
        ...(await Promise.all(
          Array.from({ length: concurrency }, (_, j) => read(traffic[(i + j) % traffic.length])),
        )),
      );
    }
    const seconds = (performance.now() - began) / 1000;
    assert.ok(
      samples.every(
        (x) => (x.status === 200 && x.release === cold.release) || (x.status === 503 && x.retryAfter === '1'),
      ),
    );
    const accepted = samples.filter((x) => x.status === 200);
    const sorted = accepted.map((x) => x.ms).sort((a, b) => a - b);
    const p95Ms = sorted[Math.ceil(sorted.length * 0.95) - 1] ?? null;
    profiles.push({
      concurrency,
      requests: samples.length,
      failures: samples.length - accepted.length,
      p95Ms,
      successfulPerSecond: +(accepted.length / seconds).toFixed(2),
      withinLocalTarget: p95Ms !== null && p95Ms < 500 && accepted.length / samples.length > 0.99,
    });
  }
  const burst = await Promise.all(Array.from({ length: 64 }, () => read()));
  assert.ok(burst.every((x) => [200, 503].includes(x.status)));
  const recovery = await read();
  assert.equal(recovery.status, 200);
  assert.equal(recovery.release, cold.release);
  assert.ok(burst.every((x) => (x.status === 200 ? x.release === cold.release : x.retryAfter === '1')));
  const ranks = warm.map((x) => x.ms).sort((a, b) => a - b);
  const pids = [child.pid];
  try {
    pids.push(
      ...execFileSync('pgrep', ['-P', String(child.pid)], { encoding: 'utf8' })
        .trim()
        .split(/\s+/)
        .map(Number),
    );
  } catch {}
  const resourceSample = execFileSync('ps', ['-o', 'pid=,rss=,time=', '-p', pids.join(',')], {
    encoding: 'utf8',
  })
    .trim()
    .split('\n')
    .map((s) => {
      const [pid, rss, time] = s.trim().split(/\s+/);
      return {
        process: Number(pid) === child.pid ? 'node' : 'reader',
        residentKiB: Number(rss),
        cpuTime: time,
      };
    });
  console.log(
    JSON.stringify({
      cold,
      warm: {
        requests: warm.length,
        medianMs: ranks[39],
        p95Ms: ranks[75],
        responsesWithoutShardReads: warm.filter((x) => x.shardObjects === 0).length,
      },
      readerCount: Number(process.env.MEZOL_READER_COUNT || '1'),
      profiles,
      burst: {
        requests: 64,
        accepted: burst.filter((x) => x.status === 200).length,
        rejected: burst.filter((x) => x.status !== 200).length,
        recovered: true,
        recoveryMs: recovery.ms,
      },
      requestBytes: Buffer.byteLength(body),
      sampledProcesses: resourceSample,
    }),
  );
} finally {
  child.kill();
  await closed;
  await rm(directory, { recursive: true, force: true });
}
