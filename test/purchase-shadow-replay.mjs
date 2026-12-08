// Replays one archived feed at both sides of the 24-hour freshness boundary.
// Only a loopback child is used, with a temporary directory and throwaway users.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const serverFile = fileURLToPath(new URL('../server.mjs', import.meta.url));
const storeId = 'mezol:store:v1:7290058197699:0:970';
const release = '471dd901b35e27a4d30b667af62a6362072f6df1e0c7c3d40d4ce3ffda3021fc';
const env = process.env;
assert.ok(env.MEZOL_SERVING_ROOT && (env.MEZOL_SERVING_STORAGE || env.MEZOL_SERVING_RELEASE),
  'Mount the 8 December Good Pharm reference release and set the serving engine paths.');

async function replay(asOf, fresh) {
  const directory = await mkdtemp(join(tmpdir(), 'mezol-shadow-purchase-'));
  const child = spawn(process.execPath, [serverFile], {
    env: {PATH: env.PATH, MEZOL_SERVING_ROOT: env.MEZOL_SERVING_ROOT,
      MEZOL_SERVING_STORAGE: env.MEZOL_SERVING_STORAGE || '', MEZOL_SERVING_RELEASE: env.MEZOL_SERVING_RELEASE || '',
      MEZOL_SERVING_PYTHON: env.MEZOL_SERVING_PYTHON || 'python3', MEZOL_SERVING_AT: asOf,
      HOST: '127.0.0.1', PORT: '0', DATA_DIR: directory, MEZOL_NATIONAL_SHOPPING: '1'},
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const closed = once(child, 'close');
  try {
    const output = createInterface({input: child.stdout});
    const [message] = await once(output, 'line', {signal: AbortSignal.timeout(5000)});
    const port = /localhost:(\d+)/.exec(message)?.[1];
    assert.ok(Number(port) > 0, 'Expected a fresh loopback server');
    let cookie = '';
    async function call(path, body) {
      const response = await fetch('http://127.0.0.1:' + port + path, {
        method: body ? 'POST' : 'GET',
        headers: {'content-type':'application/json', ...(cookie ? {cookie} : {})},
        ...(body ? {body: JSON.stringify(body)} : {}),
        signal: AbortSignal.timeout(12000),
      });
      if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
      assert.equal(response.status, 200, path);
      const json = await response.json();
      return json.success ? json.data : json;
    }
    const lookup = {operation: 'resolve_intent', lookup: {code: '3014260283254'}};
    const catalog = await call('/api/serving/v1', lookup);
    assert.equal(catalog.quote, null);
    assert.equal(catalog.release_id, release);
    const productId = catalog.candidates[0].product.id;
    const quote = await call('/api/serving/v1', {...lookup, approval:{product_id: productId, release_id: release},
      quote:{regions:['h-live'],store_ids:[storeId],quantity:2,unit:'package'}});
    const cell = quote.quote.lines[0].stores[storeId];
    assert.equal(cell.line_total_cents, 2000);
    assert.equal(cell.freshness.status, fresh ? 'fresh' : 'aging');

    await call('/api/auth/register', {username:'shadow_replay',password:'local-fixture-only'});
    const op = (name, body) => call('/api/purchases/v1/' + name, body);
    const sessionId = 'one-trip';
    const draft = {sessionId, revision:0, basket:{settings:{stores:[{id:storeId, region:'h-live'}]},
      changes:[{id:'razors', name:'סכיני גילוח', productId, quantity:2, unit:'package'}]}};
    const preview = await op('preview', draft);
    assert.equal(preview.estimate.totalCents, fresh ? 2000 : null);
    await op('confirm', {...draft, operationId:'confirm', token:preview.token});
    const close = {sessionId, revision:1, operationId:'paid-stop',
      stop:{storeId, picked:[{id:'razors',quantity:1}], paidCents:null}};
    const replies = await Promise.all([op('close-stop', close), op('close-stop', close)]);
    assert.deepEqual(replies.map(reply => reply.replayed).sort(), [false, true]);
    await op('finish', {sessionId, revision:2, operationId:'finish'});
    const trip = await op('session?sessionId=' + sessionId);
    assert.equal(trip.finished, true);
    assert.equal(trip.receipts.length, 1);
    assert.equal(trip.receipts[0].estimate.totalCents, fresh ? 1000 : null);
    assert.equal(trip.receipts[0].paidCents, null);
    assert.equal(trip.remaining.lines[0].quantity, 1);
    console.log(asOf, cell.freshness.status, '→', preview.estimate.totalCents,
      'estimated agorot for two packs, one receipt, one pack left, unknown actual payment');
  } finally {
    child.kill();
    try { await closed; } finally { await rm(directory, {recursive:true, force:true}); }
  }
}

await replay('2026-12-08T02:03:22Z', true);
await replay('2026-12-08T02:03:24Z', false);
