import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { planBasket } from '../lib/basket-plan.mjs';
import { purchaseService } from '../lib/purchases.mjs';
import { createStore } from '../lib/store.mjs';

const r7 = JSON.parse(await readFile(new URL('./fixtures/mezol-v07-r7.json',import.meta.url),'utf8'));
const user = {id:'canonical-fixture-owner', created:1};
const timestamp = Date.parse(r7.asOf);
const failure = status => reason => reason?.status === status;
const settings = {stores:r7.stores.map(id => ({id,region:r7.region})),maxStops:2,extraStopCents:1000};
const lines = r7.lines.map(({unitCentsByStore, ...line}) => line);
const commercial = lines.map(row => ({product_id:row.productId,
  quantity:row.unit === 'g' ? String(row.quantity / 1000) : row.quantity, unit:row.unit === 'g' ? 'kg' : row.unit}));
const request = {operation:'plan_basket',release_id:r7.releaseId,store_ids:r7.stores,regions:[r7.region],
  max_stops:3,extra_stop_cost_cents:1000,lines:commercial};

function fixtureSource(fixture = r7, alter = () => {}) {
  return async request => {
    if (request.release_id && request.release_id !== fixture.releaseId) return {status:200,data:{release_id:fixture.releaseId}};
    const records = request.lines.map(({product_id,quantity,unit}) => {
      const row = fixture.lines.find(line => line.productId === product_id);
      return {product_id,quantity:String(quantity),unit,stores:Object.fromEntries(request.store_ids.map(store => {
        const unitCents = row?.unitCentsByStore[store];
        if (unitCents == null) return [store,{price_status:'missing'}];
        const cell = {price_status:'listed',quantity_status:'supported',price_cents:unitCents,
          line_total_cents:Math.round(unitCents * Number(quantity)),freshness:{status:'fresh',source_timestamp:fixture.sourceAt},
          promotion_freshness:{status:'fresh',source_timestamp:fixture.sourceAt},promotions:[]};
        alter(cell, row.id, store, Number(quantity));
        return [store,cell];
      }))};
    });
    return {status:200,data:{schema_version:1,currency:'ILS',release_id:fixture.releaseId,
      at:fixture.asOf,generated_at:fixture.generatedAt,shelf_fresh_hours:24,lines:records}};
  };
}

// Deliberately enumerate 3^6 assignments. The production solver uses dynamic
// programming over subsets of stores and never calls this reference.
function enumerate(fixture, locks = []) {
  const best = {}, assignment = [], storeCount = fixture.stores.length;
  let examined = 0, feasible = 0;
  function visit(line) {
    if (line !== fixture.lines.length) {
      for (let store = 0; store < storeCount; store++) { assignment[line] = store; visit(line + 1); }
      return;
    }
    examined++;
    let total = 0;
    for (const [index, row] of fixture.lines.entries()) {
      const store = fixture.stores[assignment[index]], cost = row.unitCentsByStore[store];
      if (cost === null || (locks[index] && locks[index] !== store)) return;
      total += Math.round(cost * row.quantity / (row.unit === 'g' ? 1000 : 1));
    }
    feasible++;
    const stops = new Set(assignment).size;
    if (!(stops in best) || total < best[stops]) best[stops] = total;
  }
  visit(0);
  return {examined, feasible, best};
}

async function setup(t, source = fixtureSource()) {
  const dir = await mkdtemp(path.join(tmpdir(),'mezol-v07-economic-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const store = createStore({},dir);
  await store.set('user:' + user.id,user);
  const service = purchaseService(store,source,() => timestamp);
  let revision = 0;
  const basketInput = {sessionId:'demo-trip',revision,
    basket:{settings,changes:lines,selection:null}};
  const plan = (await planBasket({...request,max_stops:2},source)).data;
  basketInput.basket.selection = {approvalId:plan.approval_id, inputs:plan.inputs, route:{stopCount:2}};
  async function approve(basket, op) {
    const input = {basket,sessionId:'demo-trip',revision};
    const {token} = await service.preview(user,input);
    const result = await service.mutate(user,{...input,token,operationId:op},'confirm');
    revision = result.appliedRevision;
    return result.session;
  }
  const initial = await approve(basketInput.basket,'approve');
  async function mutate(action, payload, operationId = action + '-' + revision) {
    const input = {sessionId:'demo-trip',revision,operationId,...payload};
    const result = await service.mutate(user,input,action);
    revision = result.appliedRevision;
    return {session:result.session,input};
  }
  return {initial,service,mutate,approve,dir};
}

test('r7 is a marked synthetic six-need fixture with real weight units and all 729 reference assignments',async () => {
  assert.equal(r7.kind,'synthetic_fixture');
  const reference = enumerate(r7);
  assert.deepEqual(reference,{examined:729,feasible:486,best:{1:11100,2:9600,3:9000}});
  const source = fixtureSource();
  const {data:plan} = await planBasket(request,source);
  for (const stops of [1,2,3]) {
    assert.equal(plan.best_by_stop_count[stops].product_estimate_cents,r7.expected.productsByExactStopsCents[stops-1]);
    assert.equal(plan.best_by_stop_count[stops].effective_total_cents,r7.expected.weightedByExactStopsCents[stops-1]);
  }
  assert.equal(plan.recommended.stop_count,2);
  assert.equal((await planBasket({...request,extra_stop_cost_cents:2000},source)).data.recommended.stop_count,1);
  const c = plan.single_store_options[2];
  assert.deepEqual([c.covered_count,c.known_subtotal_cents,c.shelf_total_cents],[5,6900,null]);
  const reversed = (await planBasket({...request,lines:[...request.lines].reverse()},source)).data;
  assert.deepEqual(Object.values(reversed.best_by_stop_count).map(row => row.product_estimate_cents),[11100,9600,9000]);
  const stale = fixtureSource(r7,(cell,id,store) => { if (id === 'chicken' && store === 'demo-a') cell.freshness.status = 'stale'; });
  const stalePlan = (await planBasket(request,stale)).data;
  assert.deepEqual([stalePlan.single_store_options[0].known_subtotal_cents, stalePlan.single_store_options[0].covered_count],[8400,5]);
  assert.deepEqual(stalePlan.retained_prices,[{line_index:3,store_id:'demo-a',freshness:'stale',source_timestamp:r7.sourceAt,shelf_cents:2800}]);
});

test('160 seeded exact-store, missing-price, lock and quantity cases agree with independent enumeration',async () => {
  let seed = 0x071203;
  const random = max => {seed = (Math.imul(seed,1664525)+1013904223) >>> 0; return seed % max;};
  for (let index = 0; index < 160; index++) {
    const fixture = structuredClone(r7);
    fixture.lines = fixture.lines.slice(0, 1 + random(6));
    const locks = fixture.lines.map(() => random(5) ? null : r7.stores[random(3)]);
    for (const row of fixture.lines) {
      row.quantity = row.unit === 'g' ? 125 * (1 + random(18)) : 1 + random(5);
      for (const store of fixture.stores) row.unitCentsByStore[store] = random(5) ? 1 + random(2500) : null;
    }
    const lines = fixture.lines.map((row,i) => ({product_id:row.productId,
      unit:row.unit === 'g' ? 'kg' : row.unit, quantity:row.unit === 'g' ? String(row.quantity/1000) : row.quantity,
      ...(locks[i] && {locked_store_id:locks[i]})}));
    const expected = enumerate(fixture,locks).best;
    const result = (await planBasket({...request,lines},fixtureSource(fixture))).data;
    assert.deepEqual(Object.fromEntries(Object.entries(result.best_by_stop_count).map(([stops,route]) =>
      [stops,route.product_estimate_cents])),expected,'seeded case '+index);
  }
});

test('partial collection resumes, mixed feed/shelf observations transfer only one open carton, paid receipts survive replan',async t => {
  const {service,initial,mutate,approve,dir} = await setup(t);
  assert.equal(initial.totals.original.totalCents,9600);
  let {session:cart,input} = await mutate('collect',{pick:{id:'milk',storeId:'demo-a',quantity:1}});
  assert.deepEqual([cart.visits[0].fullyCollectedNeeds,cart.visits[0].cart.totalCents],[0,700]);
  const afterRestart = purchaseService(createStore({},dir),null,() => timestamp);
  assert.equal((await afterRestart.get(user,'demo-trip')).visits[0].cart.totalCents,700);
  assert.equal((await afterRestart.mutate(user,input,'collect')).replayed,true);
  await assert.rejects(service.mutate(user,{...input,operationId:'stale-change'},'collect'),failure(409));
  ({session:cart} = await mutate('observe-shelf',{observation:{id:'milk',storeId:'demo-a',unitCents:890,basis:'package'}}));
  assert.equal(cart.totals.revisedEstimateCents,9980);
  assert.equal(cart.visits[0].cart.totalCents,890);
  const transfer = await approve({changes:[{id:'milk',lockedStoreId:'demo-b'}]},'transfer-open');
  assert.equal(transfer.original.lines.find(row => row.id === 'milk').storeId,'demo-a');
  assert.equal(transfer.totals.revisedEstimateCents,9890);
  assert.deepEqual(transfer.remaining.lines.filter(row => (row.needId ?? row.id) === 'milk')
    .map(row => [row.storeId,row.quantity]),[['demo-a',1],['demo-b',1]]);
  assert.equal(transfer.cart.length,1);
  await mutate('collect',{pick:{id:'chicken',storeId:'demo-a',quantity:750}});
  ({session:cart} = await mutate('collect',{pick:{id:'paper',storeId:'demo-a',quantity:1}}));
  assert.equal(cart.visits[0].cart.totalCents,5390);
  await mutate('collect',{pick:{id:'chicken',storeId:'demo-a',quantity:1000}});
  const paid = (await mutate('close-stop',{stop:{storeId:'demo-a',paidCents:6300}})).session;
  assert.equal(paid.receipts[0].estimate.totalCents,6090);
  assert.equal(paid.totals.projectedTotalCents,10100);
  const changed = await approve({},'replan-open');
  assert.deepEqual(changed.receipts,paid.receipts);
  assert.equal(changed.remaining.lines.length,4);
  assert.equal(changed.totals.remaining.totalCents,3800);
  assert.equal(changed.original.selection.reference.estimateCents,11100);
});

test('completed trip distinguishes a known payment, estimate, partial report and original comparable reference',async t => {
  for (const paidB of [3100,null]) {
    const {initial,mutate} = await setup(t);
    const pick = store => initial.remaining.lines.filter(row => row.storeId === store).map(({id,quantity}) => ({id,quantity}));
    const first = (await mutate('close-stop',{stop:{storeId:'demo-a',picked:pick('demo-a'),paidCents:6800,paymentScope:'collected_items'}})).session;
    assert.equal(first.totals.projectedTotalCents,9800);
    assert.equal(first.totals.completedTripPaidCents,null);
    const last = (await mutate('close-stop',{stop:{storeId:'demo-b',picked:pick('demo-b'),paidCents:paidB,paymentScope:'collected_items'}})).session;
    const finished = (await mutate('finish',{})).session;
    assert.deepEqual(finished.receipts,last.receipts);
    assert.equal(finished.totals.knownPaidCents,paidB === null ? 6800 : 9900);
    assert.equal(finished.totals.completedTripPaidCents,paidB === null ? null : 9900);
    if (paidB === null) {
      assert.equal(finished.totals.reportedComparison,null);
      assert.equal(finished.totals.projectedTotalCents,null);
    } else {
      assert.equal(finished.totals.reportedComparison.differenceCents,1200);
      assert.equal(finished.totals.reportedComparison.versusOriginalEstimateCents,300);
    }
  }
});

test('close and carry only unpurchased quantities atomically, restore a new unpriced history context and reject duplicate changes',async t => {
  const {service,mutate} = await setup(t);
  await mutate('close-stop',{stop:{storeId:'demo-a',picked:[{id:'milk',quantity:1}],paidCents:700}});
  const before = await service.get(user,'demo-trip');
  const decisions = before.remaining.lines.map(row => ({id:row.id,action:row.id === 'milk' ? 'next_trip' : 'defer'}));
  const {input,session} = await mutate('finish',{decisions,nextSessionId:'next-trip'});
  assert.equal(session.totals.reportedComparison,null);
  assert.equal((await service.mutate(user,input,'finish')).replayed,true);
  const next = await service.get(user,'next-trip');
  assert.equal(next.remaining.lines.length,1);
  assert.deepEqual([next.remaining.lines[0].quantity,next.remaining.lines[0].estimateCents],[1,null]);
  const restored = await service.mutate(user,{sessionId:'from-history',sourceSessionId:'demo-trip',revision:0,
    operationId:'restore1',basis:'purchased'},'restore');
  assert.equal(restored.session.remaining.lines.length,1);
  assert.equal(restored.session.receipts.length,0);
  assert.notEqual(restored.session.remaining.lines[0].id,'milk');
  assert.equal(restored.session.totals.remaining.totalCents,null);
  assert.deepEqual((await service.history(user,null,2)).items.map(row => row.sessionId),['demo-trip']);
  assert.deepEqual((await service.history({id:'other',created:1},null,2)).items,[]);
});

test('public eligible-promotion plans rank by product estimate, separate shelf amount and ignore unsupported conditions',async () => {
  const fixture = structuredClone(r7);
  fixture.lines = fixture.lines.slice(0,1);
  const plan = (quantity, changes={}) => {
    const source = fixtureSource(fixture,(cell,id,store,qty) => {
      cell.price_cents = 1000; cell.line_total_cents = 1000*qty;
      if (store !== 'demo-a' || qty !== 3) return;
      cell.promotions = [{id:'three',club_id:'0',eligibility:'eligible',offer_total_cents:2500,stacking:'exclusive',
        starts_at:'2026-12-01T00:00:00Z',ends_at:'2026-12-10T00:00:00Z',...changes}];
    });
    return planBasket({...request,price_basis:'verified_promotions',lines:[{...commercial[0],quantity}]},source).then(r=>r.data);
  };
  assert.equal((await plan(2)).recommended.product_estimate_cents,2000);
  assert.equal((await plan(3)).recommended.product_estimate_cents,2500);
  assert.equal((await plan(3)).recommended.shelf_total_cents,3000);
  for (const change of [{club_id:'club-3'}, {stacking:'unknown'}, {minimum_basket_cents:1000},
    {reason_codes:['unverified_condition']}, {ends_at:r7.asOf}, {eligibility:'ambiguous'}, {offer_total_cents:-1}]) {
    assert.equal((await plan(3,change)).recommended.product_estimate_cents,3000);
  }
});

test('shopper-confirmed incremental travel and required stores share one basis, withholding ranking when any route is unknown',async () => {
  const routes = [];
  for (let mask = 1; mask < 8; mask++) {
    const store_ids = r7.stores.filter((_,i) => mask & (1 << i));
    routes.push({store_ids,cost_cents:[0,0,400,700][store_ids.length]});
  }
  const travel = {source:'shopper_confirmed_estimate',reference_store_id:'demo-b',observed_at:r7.sourceAt,
    valid_until:'2026-12-08T12:00:00Z',excludes_stop_preference:true,routes};
  const plan = (await planBasket({...request,travel_estimates:travel},fixtureSource())).data;
  const comparison = plan.travel_comparison;
  assert.equal(comparison.state,'complete');
  assert.deepEqual(Object.values(comparison.best_priced_by_stop_count).map(row => row.travel_adjusted_score_cents),[11100,11000,11700]);
  assert.equal(comparison.recommended.product_estimate_cents,9600);
  const partial = (await planBasket({...request,travel_estimates:{...travel,routes:routes.filter(row => row.store_ids.length !== 2)}},fixtureSource())).data;
  assert.equal(partial.travel_comparison.recommended,null);
  assert.equal(partial.travel_comparison.state,'partial');
  assert.equal(partial.recommended.product_estimate_cents,9600);
  const constrained = (await planBasket({...request,required_store_ids:['demo-a','demo-b']},fixtureSource())).data;
  assert.equal(constrained.best_complete_single,null);
  assert.equal(constrained.savings,null);
  await assert.rejects(planBasket({...request,max_stops:1,required_store_ids:['demo-a','demo-b']},fixtureSource()),failure(400));
  await assert.rejects(planBasket({...request,travel_estimates:{...travel,excludes_stop_preference:false}},fixtureSource()),failure(400));
});

test('manual list-only trip, private shelf evidence, undo and unknown payment work with no quote source or identified store',async t => {
  const {service} = await setup(t);
  const input = {sessionId:'manual',revision:0,basket:{settings:{stores:[]},priceMode:'list_only',
    changes:[{id:'open',name:'לא ידוע',productId:null,quantity:3,unit:'piece'}]}};
  const {token,estimate} = await service.preview(user,input);
  assert.equal(estimate.totalCents,null);
  await service.mutate(user,{...input,token,operationId:'manual-open'},'confirm');
  const cmd = (revision,op,body,operationId=op) => service.mutate(user,{sessionId:'manual',revision,operationId,...body},op);
  const picked = await cmd(1,'collect',{pick:{id:'open',storeId:null,quantity:1}});
  assert.equal(picked.session.visits[0].cart.totalCents,null);
  await cmd(2,'observe-shelf',{observation:{id:'open',storeId:null,basis:'piece',unitCents:275}});
  assert.equal((await service.get(user,'manual')).visits[0].cart.totalCents,275);
  const undo = await cmd(3,'undo',{undoOf:'observe-shelf'});
  assert.equal(undo.session.visits[0].cart.totalCents,null);
  const closed = await cmd(4,'close-stop',{stop:{storeId:null,paidCents:null}});
  assert.equal(closed.session.receipts[0].storeId,null);
  assert.equal(closed.session.receipts[0].estimate.totalCents,null);
  assert.equal(closed.session.remaining.lines[0].quantity,2);
  await assert.rejects(cmd(5,'undo',{undoOf:'close-stop'},'too-late'),failure(409));
});

test('replacement approval checks the chosen release, package and previous constraints; only private memberships unlock club estimates',async t => {
  const dir = await mkdtemp(path.join(tmpdir(),'mezol-v07-approvals-'));
  t.after(()=>rm(dir,{force:true,recursive:true}));
  const store = createStore({},dir);
  await store.set('user:'+user.id,user);
  const source = fixtureSource(r7,(cell,id,storeId) => {
    if (id === 'eggs' && storeId === 'demo-b') cell.promotions = [{id:'club-offer',eligibility:'club_quote',club_id:'club-9',
      offer_total_cents:800,stacking:'exclusive',starts_at:r7.sourceAt,ends_at:'2026-12-09T00:00:00Z'}];
  });
  const requests = [];
  const execute = async input => {
    requests.push(input);
    if (input.operation === 'search') return {status:200,data:{schema_version:1,release_id:r7.releaseId,generated_at:r7.generatedAt,
      products:lines.slice(0,2).map(row=>({id:row.productId,name:row.name,manufacturer:row.id === 'eggs' ? 'Other' : 'Maker'})),has_more:false}};
    return source(input);
  };
  const service = purchaseService(store,execute,()=>timestamp);
  const draft = {sessionId:'alternatives',revision:0,basket:{settings,changes:[{...lines[0],requirements:{manufacturer:'Maker'},
    approval:{lookup:{text:'חלב'},releaseId:r7.releaseId}}]}};
  const {token} = await service.preview(user,draft);
  await service.mutate(user,{...draft,token,operationId:'original'},'confirm');
  const change = {id:'milk',productId:lines[1].productId,approval:{lookup:{text:'ביצים'},releaseId:r7.releaseId}};
  const preview = changes => service.preview(user,{sessionId:'alternatives',revision:1,basket:{changes}});
  await assert.rejects(preview([change]),failure(409));
  await assert.rejects(preview([{...change,requirements:{manufacturer:'Other'}}]),failure(409));
  const fresh = {sessionId:'conditional',revision:0,basket:{settings,changes:[
    {...lines[1],condition:{type:'verified_promotion'}}]}};
  const unknown = await service.preview(user,fresh);
  assert.equal(unknown.estimate.totalCents,null);
  assert.equal(unknown.plan.lines[0].reason,'shopping_condition_unverified');
  const scoped = {...fresh,basket:{...fresh.basket,settings:{...settings,clubMemberships:[{storeId:'demo-b',clubId:'club-9'}]}}};
  const member = await service.preview(user,scoped);
  assert.equal(member.estimate.totalCents,800);
  assert.equal(member.plan.lines[0].storeId,'demo-b');
  assert.ok(requests.every(req => !JSON.stringify(req).includes('club-9')));
});

test('one kilogram of rice requires two 500g or three 400g packages; excess, unknown multipacks and misleading unit cost are rejected',async t => {
  const dir = await mkdtemp(path.join(tmpdir(),'mezol-v07-pack-'));
  t.after(()=>rm(dir,{force:true,recursive:true}));
  const storage=createStore({},dir); await storage.set('user:'+user.id,user);
  const fixture=structuredClone(r7);
  fixture.lines[0].unitCentsByStore['demo-a']=600;
  fixture.lines[1].unitCentsByStore['demo-a']=440;
  let countInPack='1';
  const execute=async query => query.operation === 'search' ? {status:200,data:{schema_version:1,release_id:r7.releaseId,
    generated_at:r7.generatedAt,products:fixture.lines.slice(0,2).map((line,i)=>({id:line.productId,name:'אורז',
      weighted:false,quantity:i?'400':'500',quantity_unit:'גרם',quantity_in_package:countInPack})),has_more:false}}
    : fixtureSource(fixture)(query);
  const service=purchaseService(storage,execute,()=>timestamp);
  const quote = (index, count, allowExcess) => service.preview(user,{sessionId:'rice',revision:0,
    basket:{settings:{stores:[{id:'demo-a',region:r7.region}]},changes:[{
      id:'rice',name:'אורז',productId:fixture.lines[index].productId,unit:'package',quantity:count,
      packageTarget:{unit:'g',quantity:1000,allowExcess},approval:{lookup:{text:'אורז'},releaseId:r7.releaseId}}]}});
  const exact = await quote(0,2,false), surplus = await quote(1,3,true);
  assert.deepEqual([exact.estimate.totalCents,exact.plan.lines[0].comparableUnitPrice.regularUnitCents],[1200,1200]);
  assert.deepEqual([surplus.estimate.totalCents,surplus.plan.lines[0].comparableUnitPrice.regularUnitCents,
    surplus.plan.lines[0].packageMatch.excess],[1320,1100,200]);
  await assert.rejects(quote(1,3,false),failure(409));
  await assert.rejects(quote(1,2,true),failure(409));
  countInPack='2';
  await assert.rejects(quote(0,2,true),failure(409));
});

test('each confirmation has an immutable owner-scoped snapshot, including after an undo and a paid visit',async t => {
  const {service,initial,approve,mutate} = await setup(t);
  const first = await service.snapshot(user,'demo-trip',1);
  const second = await approve({changes:[{id:'milk',lockedStoreId:'demo-b'}]},'move-milk');
  const other = await service.snapshot(user,'demo-trip',2);
  assert.notEqual(first.planId,other.planId);
  assert.equal(second.totals.remaining.totalCents,9800);
  const reverted = await mutate('undo',{undoOf:'move-milk'});
  assert.equal(reverted.session.totals.remaining.totalCents,9600);
  assert.equal(reverted.session.activePlanRevision,1);
  const picked = initial.remaining.lines.filter(row => row.storeId === 'demo-a').map(({id,quantity}) => ({id,quantity}));
  await mutate('close-stop',{stop:{storeId:'demo-a',picked,paidCents:6800}});
  assert.deepEqual(await service.snapshot(user,'demo-trip',1),first);
  assert.deepEqual(await service.snapshot(user,'demo-trip',2),other);
  await assert.rejects(service.snapshot({id:'other',created:1},'demo-trip',1),failure(404));
});
