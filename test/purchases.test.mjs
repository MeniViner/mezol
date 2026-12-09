import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createStore } from '../lib/store.mjs';
import { purchaseService } from '../lib/purchases.mjs';
import { planBasket } from '../lib/basket-plan.mjs';
import { linePrice } from '../lib/checkout-prices.mjs';

const user = { id: 'shopper', created: 1000 };
const razor = 'ab'.repeat(16), pasta = 'cd'.repeat(16), fruit = 'ee'.repeat(16);
const timestamp = '2026-12-08T10:00:00.000Z';
const stores = ['north', 'south'].map(id => ({ id, region: 'one' }));
const line = (id, productId, quantity = 1, unit = 'package') => ({ id, name: id, productId, quantity, unit });
const initial = { sessionId: 'trip1', revision: 0, basket: { settings: { stores },
  changes: [line('blades', razor, 2), line('pasta', pasta)] } };
const error = status => value => value?.status === status;

function prices() {
  const state = { release: 'release-1', offline: false, requests: [], expired: false };
  const execute = async request => {
    state.requests.push(request);
    if (state.offline) return { status: 503 };
    const lines = request.lines.map(({ product_id, quantity, unit: requestedUnit }) => {
      const base = { [razor]: [900, 1200], [pasta]: [440, 290], [fruit]: [600, 700] }[product_id];
      const result = Object.fromEntries(request.store_ids.map(key => {
        if (!base) return [key, {price_status: 'missing'}];
        const unit = base[key === 'north' ? 0 : 1];
        const promotions = !state.expired && key === 'north' && product_id === razor && quantity === 2
          ? [{ id: 'two-pack', eligibility: 'eligible', club_id:'0', starts_at:'2026-12-07T00:00:00Z', offer_total_cents: 1000,
            ends_at: '2026-12-09T10:00:00Z' }] : [];
        return [key, { price_status: 'listed', price_cents: unit, line_total_cents: Math.round(unit * Number(quantity)),
          freshness: { status: 'fresh', source_timestamp: timestamp }, promotion_freshness:{status:'fresh',source_timestamp:timestamp}, quantity_status:'supported', promotions }];
      }));
      return { product_id, quantity:String(quantity), unit:requestedUnit, stores: result };
    });
    return { status: 200, data: { schema_version: 1, currency: 'ILS', at: timestamp, generated_at: timestamp,
      release_id: state.release, shelf_fresh_hours:24, lines } };
  };
  return { state, execute };
}

async function environment(t, execute) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mezol-purchase-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createStore({}, dir);
  await store.set('user:' + user.id, user);
  return { dir, store, service: purchaseService(store, execute, () => Date.parse(timestamp)) };
}
async function confirm(service, input = initial, operationId = 'approve') {
  const {token} = await service.preview(user, input);
  const request = { ...input, token, operationId };
  return { request, ...await service.mutate(user, request, 'confirm') };
}
const close = (revision, operationId, storeId, picked, paidCents) => ({
  sessionId: 'trip1', revision, operationId, stop: { storeId, picked, paidCents },
});

test('approved estimates, partial purchase and replanning use only outstanding items and stores', async t => {
  const {state, execute} = prices();
  const {service, dir} = await environment(t, execute);
  const {session: original} = await confirm(service);
  assert.equal(original.totals.original.totalCents, 1290);
  assert.equal(original.totals.revisedEstimateCents, 1290);
  assert.equal(original.original.releaseId, 'release-1');
  assert.equal(original.remaining.lines[0].promotion.id, 'two-pack');
  const purchase = close(1, 'pay-north', 'north', [{id:'blades', quantity:1}], 850);
  state.offline = true;
  const {session: paid} = await service.mutate(user, purchase, 'close-stop');
  assert.equal(paid.receipts[0].paidCents, 850);
  assert.equal(paid.totals.revisedEstimateCents, null);
  assert.equal(paid.receipts[0].estimate.totalCents, 900);
  assert.equal(paid.receipts[0].items[0].promotion, null);
  assert.equal(paid.remaining.lines[0].quantity, 1);
  assert.equal(paid.remaining.lines[0].storeId, null);
  assert.equal(paid.totals.remaining.totalCents, null);
  assert.deepEqual(paid.lostPromotions, [{lineId:'blades', storeId:'north', promotionId:'two-pack'}]);
  const pending = {sessionId:'trip1', revision:2, basket:{changes:[line('carrot', null)]}};
  await assert.rejects(service.preview(user, pending), error(503));
  state.offline = false;
  state.release = 'release-2';
  const {session: changed} = await confirm(service, pending, 'approve-rest');
  assert.deepEqual(state.requests.at(-1), {operation:'basket', store_ids:['south'], regions:['one'],
    lines:[{product_id:razor, quantity:1, unit:'package'}, {product_id:pasta, quantity:1, unit:'package'}]});
  assert.deepEqual(changed.original, original.original);
  assert.deepEqual(changed.receipts, paid.receipts);
  assert.equal(changed.remaining.releaseId, 'release-2');
  assert.deepEqual(changed.totals.remaining, {lines:3, priced:2, knownSubtotalCents:1490, totalCents:null});
  const {session: last} = await service.mutate(user,
    close(3, 'pay-south', 'south', [{id:'pasta', quantity:1}], null), 'close-stop');
  assert.equal(last.totals.actualPaidCents, null);
  assert.equal(last.totals.knownPaidCents, 850);
  assert.equal(last.totals.receiptsWithoutAmount, 1);
  const {session: finished} = await service.mutate(user, {sessionId:'trip1',revision:4,operationId:'finish'}, 'finish');
  assert.deepEqual(finished.remaining.lines.map(x => x.id), ['blades','carrot']);
  assert.equal(finished.finished, true);
  // New adapter, no shared process memory and no live prices available.
  const reopened = purchaseService(createStore({}, dir), null);
  assert.deepEqual(await reopened.get(user, 'trip1'), finished);
  assert.equal((await reopened.mutate(user, purchase, 'close-stop')).appliedRevision, 2);
  assert.equal((await reopened.get(user, 'trip1')).receipts.length, 2);
  await assert.rejects(reopened.mutate(user, {...purchase, operationId:'other', revision:5}, 'close-stop'), error(409));
});

test('preview never changes the approved plan; a new release or expired offer needs confirmation', async t => {
  const {execute, state} = prices();
  const {service} = await environment(t, execute);
  const {token} = await service.preview(user, initial);
  state.release = 'release-2';
  await assert.rejects(service.mutate(user, {...initial,token,operationId:'apply-old'}, 'confirm'), error(409));
  await assert.rejects(service.get(user, 'trip1'), error(404));
  await confirm(service);
  state.expired = true;
  const updated = {sessionId:'trip1',revision:1,basket:{}};
  const preview = await service.preview(user, updated);
  assert.equal(preview.estimate.totalCents, 2090);
  assert.deepEqual(preview.lostPromotions, [{lineId:'blades', storeId:'north', promotionId:'two-pack'}]);
  assert.equal((await service.get(user, 'trip1')).totals.remaining.totalCents, 1290);
  await confirm(service, updated, 'expire');
  assert.equal((await service.get(user, 'trip1')).totals.original.totalCents, 1290);
});

test('concurrent retries commit once; competing payment bodies, stale revisions and lost ownership are rejected', async t => {
  const {execute} = prices();
  const {service, store} = await environment(t, execute);
  await confirm(service);
  const payment = close(1, 'same-key', 'north', [{id:'blades',quantity:2}], 0);
  const results = await Promise.all(Array.from({length:6}, () => service.mutate(user, payment, 'close-stop')));
  assert.equal(results.filter(r => !r.replayed).length, 1);
  assert.equal(results[0].session.totals.actualPaidCents, 0);
  assert.equal(results[0].session.receipts[0].estimate.totalCents, 1000);
  const changed = {...payment, stop:{...payment.stop, paidCents:500}};
  await assert.rejects(service.mutate(user, changed, 'close-stop'), error(409));
  await assert.rejects(service.mutate(user, {...payment, operationId:'another'}, 'close-stop'), error(409));
  await assert.rejects(service.preview(user, {sessionId:'trip1',revision:2,basket:{settings:{stores}}}), error(409));
  await assert.rejects(service.preview(user, {sessionId:'trip1',revision:2,basket:{changes:[line('blades', razor)]}}), error(409));
  await store.del('user:' + user.id);
  await assert.rejects(service.mutate(user, {sessionId:'trip1',revision:2,operationId:'finish'}, 'finish'), error(409));
});

test('grams, unmatched items and separate needs for the same SKU survive quantities and checkout', async t => {
  const {execute, state} = prices();
  const {service} = await environment(t, execute);
  const changes = [line('home', razor),line('picnic', razor),line('carrots',fruit,425,'g'),line('open',null)];
  const {session} = await confirm(service, {...initial, basket:{settings:{stores}, changes}});
  assert.deepEqual(state.requests[0].lines, [{product_id:razor,quantity:2,unit:'package'},
    {product_id:fruit,quantity:'0.425',unit:'kg'}]);
  assert.deepEqual(session.original.lines.map(row => row.estimateCents),[500,500,255,null]);
  assert.equal(session.totals.original.totalCents, null);
  const {session: paid} = await service.mutate(user, close(1,'weighed','north',
    [{id:'home',quantity:1},{id:'carrots',quantity:460},{id:'open',quantity:1}], undefined), 'close-stop');
  assert.deepEqual(paid.receipts[0].items.map(row => row.estimateCents),[900,276,null]);
  assert.equal(paid.receipts[0].items[1].quantity,460);
  assert.equal(paid.totals.collected.totalCents, null);
  assert.deepEqual(paid.remaining.lines.map(row => row.id),['picnic']);
});

test('a failed durable write is not acknowledged and does not change the readable account', async t => {
  const {service, dir} = await environment(t, null);
  const unpriced = {...initial, basket:{settings:{stores}, changes:[line('need',null)]}};
  const {token} = await service.preview(user, unpriced);
  await mkdir(path.join(dir, 'kv.json.tmp'));
  await assert.rejects(service.mutate(user, {...unpriced,token,operationId:'approve'}, 'confirm'));
  await assert.rejects(service.get(user, 'trip1'), error(404));
  await rm(path.join(dir, 'kv.json.tmp'), {recursive:true});
  assert.equal((await service.mutate(user, {...unpriced,token,operationId:'approve'}, 'confirm')).appliedRevision, 1);
});

test('HTTP routes isolate accounts, persist an unpriced receipt and erase it on account deletion', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mezol-purchase-http-'));
  Object.assign(process.env, {DATA_DIR:dir, INVITE_CODE:'', SESSION_SECRET:'local-test-only',
    UPSTASH_REDIS_REST_URL:'', MEZOL_NATIONAL_SHOPPING:'0'});
  const listen = http.Server.prototype.listen;
  let server;
  let ready;
  const bound = new Promise(resolve => {ready = resolve;});
  t.mock.method(http.Server.prototype, 'listen', function() {
    server = this;
    return listen.call(this, 0, '127.0.0.1', ready);
  });
  await import('../server.mjs');
  await bound;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(dir, {recursive:true, force:true});
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function api(endpoint, body, cookie, method = body ? 'POST' : 'GET') {
    const resp = await fetch(origin + '/api/' + endpoint, {method,
      headers:{'content-type':'application/json', ...(cookie && {cookie})},
      ...(body && {body:JSON.stringify(body)})});
    return {status:resp.status, cookie:resp.headers.get('set-cookie')?.split(';')[0], ...(await resp.json())};
  }
  const add = name => api('auth/register', {username:name,password:'local-test-password'});
  const alice = (await add('shopper-a')).cookie;
  const bob = (await add('shopper-b')).cookie;
  const prefix = 'purchases/v1/';
  const get = cookie => api(prefix+'session?sessionId=trip1', null, cookie);
  const input = {...initial, basket:{settings:{stores}, changes:[line('need',null,2)]}};
  assert.equal((await api(prefix+'preview',input)).status,401);
  const {data} = await api(prefix+'preview',input,alice);
  const approved = await api(prefix+'confirm',{...input,token:data.token,operationId:'start'},alice);
  assert.equal(approved.data.session.original.lines[0].quantity,2);
  assert.equal((await get(bob)).status,404);
  assert.equal((await api(prefix+'close-stop', close(1,'guess','north',[{id:'need',quantity:1}], 100),bob)).status,404);
  const sealed = await api(prefix+'close-stop',close(1,'paid','north',[{id:'need',quantity:1}], 100),alice);
  assert.equal(sealed.data.session.receipts[0].paidCents,100);
  assert.equal(sealed.data.session.remaining.lines[0].quantity,1);
  assert.equal((await api('me',null,alice,'DELETE')).status,200);
  const sameName = (await add('shopper-a')).cookie;
  assert.equal((await get(alice)).status,401);
  assert.equal((await get(sameName)).status,404);
});

test('different partial baskets follow the chosen store order; clients cannot supply prices', async t => {
  const execute = async request => ({
    status:200, data:{schema_version:1,currency:'ILS',at:timestamp,generated_at:timestamp,release_id:'r1',lines:request.lines.map(({product_id,quantity,unit}) => {
      const store = product_id === razor ? 'north' : 'south';
      const amount = store === 'north' ? 900 : 100;
      return {product_id,quantity:String(quantity),unit,stores:Object.fromEntries(request.store_ids.map(id => [id, id === store
        ? {price_status:'listed', quantity_status:'supported', price_cents:amount, line_total_cents:amount,
          freshness:{status:'fresh',source_timestamp:timestamp},promotions:[]}
        : {price_status:'missing'}]))};
    })},
  });
  const {service} = await environment(t, execute);
  const changes = [line('razor',razor),line('pasta',pasta)];
  const input = {...initial,basket:{settings:{stores,maxStops:1},changes}};
  const {plan,estimate} = await service.preview(user,input);
  assert.equal(plan.lines[0].storeId,'north');
  assert.equal(estimate.knownSubtotalCents,900);
  assert.equal(estimate.totalCents,null);
  await assert.rejects(service.preview(user,{...input,basket:{...input.basket,changes:[{...changes[0],unitCents:1}]}}),error(400));
});

test('a shopper can choose a different whole-store option and keep its products, scope and costs', async t => {
  const {execute,state} = prices();
  state.release = 'a'.repeat(64);
  const {service} = await environment(t, execute);
  const request = {operation:'plan_basket', release_id:state.release, regions:['one'], store_ids:['north','south'],
    lines:[{product_id:pasta,unit:'package',quantity:1,locked_store_id:'south'},
      {product_id:razor,unit:'package',quantity:2}], max_stops:3, extra_stop_cost_cents:0};
  const {data:compared} = await planBasket(request, execute);
  assert.deepEqual(compared.recommended.assignments.map(row => row.store_id), ['south','north']);
  const selection = {inputs:compared.inputs, approvalId:compared.approval_id, route:{storeId:'south'}};
  const basket = {...initial.basket, selection};
  const {session} = await confirm(service, {...initial, basket});
  assert.deepEqual(session.original.selection.route, compared.single_store_options.find(row => row.store_ids[0] === 'south'));
  assert.deepEqual(session.original.lines.map(row => row.storeId), ['south','south']);
  assert.deepEqual(session.original.lines.map(row => row.estimateCents), [2400,290]);
  assert.equal(session.original.lines[1].lockedStoreId, 'south');
  await assert.rejects(service.mutate(user, close(1,'other','north',[{id:'blades',quantity:1}],null),'close-stop'),error(409));
  const {session:paid} = await service.mutate(user, close(1,'paid','south',[{id:'blades',quantity:1}],null),'close-stop');
  assert.equal(paid.receipts[0].comparedPlanId, compared.approval_id);
  assert.equal(paid.receipts[0].estimate.totalCents,1200);
  assert.equal(paid.remaining.lines.find(row => row.id === 'pasta').lockedStoreId, undefined);
  assert.equal(paid.remaining.selection, undefined);
  assert.deepEqual(paid.original, session.original);
  assert.deepEqual(paid.remaining.plannedStoreIds, []);
});

test('clock ticks preserve material terms; changes to an offer, release, lock or basket require a new approval', async t => {
  const {execute:source,state} = prices();
  state.release = 'b'.repeat(64);
  let tick = 0;
  const execute = async request => {
    const response = await source(request);
    response.data.at = new Date(Date.parse(timestamp) + ++tick * 1000).toISOString();
    return response;
  };
  const {service} = await environment(t, execute);
  const request = {operation:'plan_basket', release_id:state.release, regions:['one'], store_ids:['north','south'],
    lines:[{product_id:razor,unit:'package',quantity:2}, {product_id:pasta,unit:'package',quantity:1}],
    max_stops:3, extra_stop_cost_cents:0};
  const {data:compared} = await planBasket(request, execute);
  const {data:later} = await planBasket(request, execute);
  assert.equal(compared.approval_id, later.approval_id);
  assert.notEqual(compared.snapshot_id, later.snapshot_id);
  const selection = {inputs:compared.inputs, approvalId:compared.approval_id, route:'recommended'};
  const draft = {...initial, basket:{...initial.basket,selection}};
  const preview = await service.preview(user,draft);
  assert.equal(preview.plan.selection.route.shelf_total_cents,2090);
  assert.equal(preview.estimate.totalCents,1290);
  assert.deepEqual(preview.plan.lines.map(row=>row.storeId), ['north','south']);
  const changedInput = {...selection.inputs,lines:[{...request.lines[0],locked_store_id:'south'},request.lines[1]]};
  for (const basket of [
    {...draft.basket,changes:[line('blades',razor,1),line('pasta',pasta)]},
    {...draft.basket,settings:{stores,maxStops:1}},
    {...draft.basket,selection:{...selection,inputs:changedInput}},
    {...draft.basket,selection:{...selection,approvalId:'0'.repeat(64)}},
  ]) await assert.rejects(service.preview(user,{...draft,basket}),error(409));
  await assert.rejects(service.preview(user,{...draft,basket:{...draft.basket,selection:{...selection,quotedCents:1}}}),error(400));
  state.expired = true;
  await assert.rejects(service.mutate(user,{...draft,token:preview.token,operationId:'old-offer'},'confirm'),error(409));
  assert.equal((await service.preview(user,draft)).estimate.totalCents,2090);
  state.release = 'c'.repeat(64);
  await assert.rejects(service.preview(user,draft),error(409));
  await assert.rejects(service.get(user,'trip1'),error(404));
});

test('exact gram arithmetic remains safe near the integer limit; missing prices never become zero', () => {
  assert.equal(linePrice(35,100,1000),4);
  assert.equal(linePrice(9007199254740991,999,1000),8998192055486250);
  assert.equal(linePrice(null,200,1000),null);
  assert.throws(()=>linePrice(9007199254740991,2),error(400));
});

test('open volume and pieces preserve their units through public comparison and private approval', async t => {
  const {state,execute} = prices();
  state.release = 'a'.repeat(64);
  const {service} = await environment(t,execute);
  const scope = {operation:'plan_basket',release_id:state.release,regions:['one'],store_ids:['north','south'],
    max_stops:3,extra_stop_cost_cents:0};
  const {data:compared} = await planBasket({...scope,lines:[
    {product_id:razor,quantity:1,unit:'package'},
    {product_id:null,quantity:250,unit:'ml'},
    {product_id:null,quantity:3,unit:'piece'},
  ]},execute);
  const selection = {inputs:compared.inputs,approvalId:compared.approval_id,route:'recommended'};
  const basket = {settings:{stores},selection,changes:[
    line('razor',razor),line('juice',null,250,'ml'),line('produce',null,3,'piece'),
  ]};
  const {session} = await confirm(service,{...initial,basket});
  assert.deepEqual(session.original.lines.map(row=>[row.unit,row.estimateCents]),[['package',900],['ml',null],['piece',null]]);
  const changes = [basket.changes[0],line('juice',null,250,'package'),basket.changes[2]];
  await assert.rejects(service.preview(user,{sessionId:'different-trip',revision:0,basket:{...basket,changes}}),error(409));
  await assert.rejects(planBasket({...scope,lines:[{product_id:razor,quantity:1,unit:'ml'}]},execute),error(400));
});
