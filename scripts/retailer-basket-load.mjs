import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';

const [origin, caseFile, concurrencyArg = '4', iterationsArg = '32'] = process.argv.slice(2);
const base = new URL(origin);
const concurrency = Number(concurrencyArg);
const iterations = Number(iterationsArg);
assert.ok(Number.isInteger(concurrency) && concurrency > 0 && concurrency <= 8);
assert.ok(Number.isInteger(iterations) && iterations >= concurrency && iterations <= 64);
const { region, stores: defaultStores, baskets, expectedComplete: defaultComplete } = JSON.parse(await readFile(caseFile, 'utf8'));
const headers = { 'content-type': 'application/json', accept: 'application/json' };
if (process.env.MEZOL_BENCH_INTEGRATION_KEY) headers['x-mezol-integration-key'] = process.env.MEZOL_BENCH_INTEGRATION_KEY;
if (process.env.MEZOL_BENCH_ID_TOKEN) headers.authorization = 'Bearer ' + process.env.MEZOL_BENCH_ID_TOKEN;

async function quote({ lines, stores, expectedComplete }) {
  const start = performance.now();
  const response = await fetch(new URL('/api/serving/v1', base), {
    method: 'POST', headers, redirect: 'error',
    body: JSON.stringify({ operation: 'basket', regions: [region], store_ids: stores, lines }),
    signal: AbortSignal.timeout(20_000),
  });
  const ttfb = performance.now() - start;
  if (!response.ok) {
    await response.body?.cancel();
    return { error: 'HTTP ' + response.status, ttfb };
  }
  const result = await response.json();
  assert.equal(result.source_context.kind, 'retailer_snapshot');
  assert.equal(result.lines.length, lines.length);
  const compared = stores ?? Object.keys(result.lines[0].stores);
  const complete = compared.filter(store => result.lines.every(line => {
    const cell = line.stores[store];
    return cell?.price_status === 'listed' && Number.isSafeInteger(cell.line_total_cents);
  })).length;
  assert.ok(complete >= expectedComplete, 'Incomplete real basket');
  const timing = Object.fromEntries(
    [...(response.headers.get('server-timing') ?? '').matchAll(/(?:^|,)\s*([a-z_]+);dur=([0-9.]+)/g)]
      .map(([, name, value]) => [name, Number(value)]),
  );
  return {
    elapsed: performance.now() - start, ttfb, complete, release: result.release_id,
    timing,
  };
}

function percentiles(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const percentile = (value) => sorted.length ? Math.round(sorted[Math.ceil(value * sorted.length) - 1]) : null;
  return { p50: percentile(0.5), p95: percentile(0.95) };
}

for (const needs of [6, 30, 50]) {
  const fixture = baskets[String(needs)];
  const selected = Array.isArray(fixture)
    ? { lines: fixture, stores: defaultStores, expectedComplete: defaultComplete } : fixture;
  assert.equal(selected.lines.length, needs);
  const first = await quote(selected);
  assert.ok(!first.error, 'First request failed: ' + first.error);
  const completed = [], errors = {};
  await Promise.all(Array.from({ length: concurrency }, (_, offset) => (async () => {
    for (let index = offset; index < iterations; index += concurrency) {
      try {
        const result = await quote(selected);
        if (result.error) errors[result.error] = (errors[result.error] ?? 0) + 1;
        else if (result.release === first.release) completed.push(result);
        else errors.release_changed = (errors.release_changed ?? 0) + 1;
      } catch (error) {
        const kind = error.code === 'ERR_ASSERTION' ? 'invalid_response' : 'transport';
        errors[kind] = (errors[kind] ?? 0) + 1;
      }
    }
  })()));
  console.log(JSON.stringify({
    needs, concurrency, attempted: iterations, completed: completed.length, errors,
    release: first.release, storeIds: selected.stores, completeStores: first.complete,
    firstRequestMs: Math.round(first.elapsed), firstStagesMs: first.timing,
    endToEndMs: percentiles(completed.map(item => item.elapsed)),
    firstByteMs: percentiles(completed.map(item => item.ttfb)),
    stagesMs: Object.fromEntries(Object.keys(first.timing).map(name => [
      name, percentiles(completed.map(item => item.timing[name])),
    ])),
  }));
  if (completed.length !== iterations) process.exitCode = 1;
}
