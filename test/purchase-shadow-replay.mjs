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

async function withLocalServer(asOf, verify) {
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
    async function call(path, body, expectedStatus = 200) {
      const response = await fetch('http://127.0.0.1:' + port + path, {
        method: body ? 'POST' : 'GET',
        headers: {'content-type':'application/json', ...(cookie ? {cookie} : {})},
        ...(body ? {body: JSON.stringify(body)} : {}),
        signal: AbortSignal.timeout(12000),
      });
      if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
      assert.equal(response.status, expectedStatus, path);
      const json = await response.json();
      return json.success ? json.data : json;
    }
    return await verify(call);
  } finally {
    child.kill();
    try { await closed; } finally { await rm(directory, {recursive:true, force:true}); }
  }
}

async function replay(asOf, fresh, previousApproval) {
  return withLocalServer(asOf, async call => {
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
    const op = (name, body, status) => call('/api/purchases/v1/' + name, body, status);
    const sessionId = 'one-trip';
    const draft = {sessionId, revision:0, basket:{settings:{stores:[{id:storeId, region:'h-live'}]},
      changes:[{id:'razors', name:'סכיני גילוח', productId, quantity:2, unit:'package'}]}};
    const compared = await call('/api/serving/v1', {operation:'plan_basket', release_id:release,
      regions:['h-live'], store_ids:[storeId], max_stops:3, extra_stop_cost_cents:0,
      lines:[{product_id:productId, quantity:2, unit:'package', locked_store_id:storeId}]});
    assert.equal(compared.state, fresh ? 'complete' : 'unpriced');
    draft.basket.selection = {inputs:compared.inputs, approvalId:compared.approval_id, route:{storeId}};
    if (previousApproval) {
      assert.notEqual(previousApproval, compared.approval_id);
      const stale = {...draft, basket:{...draft.basket, selection:{...draft.basket.selection, approvalId:previousApproval}}};
      await op('preview', stale, 409);
    }
    const preview = await op('preview', draft);
    assert.equal(preview.estimate.totalCents, fresh ? 2000 : null);
    assert.equal(preview.plan.selection.approvalId, compared.approval_id);
    assert.equal(preview.plan.lines[0].lockedStoreId, storeId);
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
    assert.equal(trip.remaining.lines[0].lockedStoreId, undefined);
    assert.deepEqual(trip.original.selection.route, compared.single_store_options[0]);
    assert.equal(trip.receipts[0].comparedPlanId, compared.approval_id);
    console.log(asOf, cell.freshness.status, '→', preview.estimate.totalCents,
      'estimated agorot for two packs, one receipt, one pack left, unknown actual payment');
    return compared.approval_id;
  });
}

async function promotionSample() {
  const store = 'mezol:store:v1:7290058197699:0:48';
  const reference = 'cb927ccc3f8b9cf2ec231f220c1fcc931fb35e0054e66ccab78ff87e72f1c6ac';
  await withLocalServer('2026-12-08T00:36:48.008622+00:00', async call => {
    const catalog = await call('/api/serving/v1', {operation:'resolve_intent',lookup:{code:'7290108352894'}});
    assert.equal(catalog.release_id, reference);
    const productId = catalog.candidates[0].product.id;
    const compared = await call('/api/serving/v1', {operation:'plan_basket',release_id:reference,
      regions:['pilot'],store_ids:[store],max_stops:1,extra_stop_cost_cents:0,
      lines:[{product_id:productId, quantity:2, unit:'package', locked_store_id:store}]});
    const selection = {inputs:compared.inputs, approvalId:compared.approval_id, route:'recommended'};
    const sessionId = 'public-promotion';
    const draft = {sessionId,revision:0,basket:{settings:{stores:[{id:store, region:'pilot'}],maxStops:1},selection,
      changes:[{id:'care',name:'פריט',quantity:2,unit:'package',productId}]}};
    await call('/api/auth/register', {username:'shadow_replay',password:'local-fixture-only'});
    const preview = await call('/api/purchases/v1/preview',draft);
    assert.equal(preview.plan.selection.route.shelf_total_cents,1780);
    assert.equal(preview.estimate.totalCents,1000);
    assert.equal(preview.plan.lines[0].promotion.id,'27569');
    await call('/api/purchases/v1/confirm',{...draft,token:preview.token,operationId:'approve'});
    const {session} = await call('/api/purchases/v1/close-stop',{sessionId,revision:1,operationId:'paid',
      stop:{storeId:store,picked:[{id:'care',quantity:1}],paidCents:null}});
    assert.equal(session.receipts[0].estimate.totalCents,890);
    assert.equal(session.receipts[0].paidCents,null);
    assert.equal(session.lostPromotions[0].promotionId,'27569');
    assert.equal(session.remaining.lines[0].quantity,1);
    console.log('Good Pharm 048, public offer 27569: 1780 shelf, 1000 for two, 890 for one, unknown actual payment.');
  });
}

async function ashkelonSample() {
  const stores = ['mezol:store:v1:7290696200003:1:41', 'mezol:store:v1:7290696200003:1:52'];
  const products = ['1088a3bf61b3337eac5c4dc28e9bd92e', 'e7a4fca65963ad42b1c3dc40817cb4b0'];
  await withLocalServer('2026-12-07T21:46:00Z', async call => {
    const directory = await call('/api/serving/v1', {operation:'directory'});
    assert.equal(directory.release_id,'e277d796e4f7c443c4abeeb3a1b2bb0b8e12d5f8ae629b837649b122ba96096a');
    const compared = await call('/api/serving/v1', {operation:'plan_basket',release_id:directory.release_id,
      regions:['ashkelon'],store_ids:stores,max_stops:2,extra_stop_cost_cents:200,
      lines:products.map(product_id => ({product_id, unit:'package', quantity:1}))});
    assert.equal(compared.best_complete_single.shelf_total_cents,3480);
    assert.deepEqual(compared.recommended.assignments.map(line=>line.store_id),stores);
    const sessionId = 'ashkelon';
    const draft = {sessionId, revision:0, basket:{
      settings:{stores:stores.map(id=>({id,region:'ashkelon'})),maxStops:2,extraStopCents:200},
      selection:{inputs:compared.inputs, approvalId:compared.approval_id, route:'best_complete_split'},
      changes:products.map((productId,i)=>({id:'need-'+i,name:'פריט',productId,unit:'package',quantity:1}))}};
    await call('/api/auth/register', {username:'shadow_replay',password:'local-fixture-only'});
    const op = (path,body) => call('/api/purchases/v1/'+path,body);
    const preview = await op('preview',draft);
    assert.equal(preview.plan.selection.route.shelf_total_cents,3180);
    assert.equal(preview.plan.selection.route.effective_total_cents,3380);
    await op('confirm',{...draft,operationId:'confirm',token:preview.token});
    for (const [i,storeId] of stores.entries()) {
      const {session} = await op('close-stop',{sessionId,revision:i+1,operationId:'close-'+i,
        stop:{storeId,picked:[{id:'need-'+i, quantity:1}],paidCents:null}});
      assert.equal(session.receipts[i].comparedPlanId, compared.approval_id);
      assert.equal(session.receipts[i].estimate.totalCents, [1990,1190][i]);
      assert.deepEqual(session.remaining.plannedStoreIds, stores.slice(i+1));
      assert.equal(session.remaining.lines.length,stores.length-i-1);
    }
    console.log('Ashkelon: 3480 single vs 3180 split + 200 stop; two closed receipts (1990 and 1190), no remaining items.');
  });
}

if (process.argv.includes('--two-stops')) {
  await ashkelonSample();
} else if (process.argv.includes('--public-offer')) {
  await promotionSample();
} else {
  const freshApproval = await replay('2026-12-08T02:03:22Z', true);
  await replay('2026-12-08T02:03:24Z', false, freshApproval);
}
