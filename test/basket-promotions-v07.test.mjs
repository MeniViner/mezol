import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { computeBasketPlan, planBasket } from '../lib/basket-plan.mjs';
import { verifiedBasketTerms, storeDiscounts } from '../lib/basket-promotions.mjs';
import { createStore } from '../lib/store.mjs';
import { purchaseService } from '../lib/purchases.mjs';
import { itemEstimate, checkoutEstimate } from '../lib/shopping-visit.mjs';

const release = 'b'.repeat(64), at = '2026-12-08T08:00:00Z';
const ids = Array.from({length:16},(_,i)=>(i+1).toString(16).padStart(32,'0'));
const rule = {id:'threshold-200',store_id:'a',club_id:'0',method:'fixed_basket_discount',
  qualifying_basis:'listed_before_discounts',eligible_products:ids,minimum_cents:20000,discount_cents:2000,
  stacking:'exclusive_in_store',uses_per_visit:1,starts_at:'2026-12-08T00:00:00Z',ends_at:'2026-12-09T00:00:00Z',
  verified_at:'2026-12-08T00:00:00Z',source_ref:'MeZol v0.7 synthetic EX-08',
  proof_sha256:createHash('sha256').update('Synthetic EX-08 qualifying-spend terms').digest('hex')};
const file = {schema_version:1,release_id:release,kind:'synthetic_fixture',currency:'ILS',rules:[rule]};
const trusted = verifiedBasketTerms(release,file);
test('legacy open quotes without a source deadline lose both line and threshold discounts',()=>{
  const now=Date.parse(at);
  const legacy={priceReleaseId:release,storeId:'a',productId:ids[0],quantity:1,unit:'package',
    unitCents:20000,regularShelfCents:20000,estimateCents:16000,
    promotion:{id:'still-live',endsAt:rule.ends_at}};
  const row=itemEstimate(legacy,1,true,null,now);
  assert.equal(row.promotion,null);
  assert.equal(row.estimateCents,20000);
  const result=checkoutEstimate([row],{releaseId:release,rules:[rule]},now);
  assert.equal(result.totalCents,20000);
  assert.equal(result.promotionExplanation,undefined);
  assert.equal(legacy.estimateCents,16000);
});
const build = (prices) => {
  const request = {operation:'plan_basket',release_id:release,regions:['r'],store_ids:['a','b'],max_stops:2,extra_stop_cost_cents:0,
    price_basis:'verified_promotions',lines:prices.map((_,i)=>({product_id:ids[i],unit:'package',quantity:1}))};
  const execute = async query => ({status:200,data:{schema_version:1,currency:'ILS',release_id:release,at,generated_at:at,shelf_fresh_hours:24,
    lines:query.lines.map(row => ({...row,quantity:String(row.quantity),stores:Object.fromEntries(query.store_ids.map(id => {
      const cents=prices[ids.indexOf(row.product_id)][id === 'a'?0:1];
      return [id,cents === null?{price_status:'missing'}:{price_status:'listed',price_cents:cents,
        line_total_cents:cents*Number(row.quantity),quantity_status:'supported',freshness:{status:'fresh',source_timestamp:at}}];
    }))}))}});
  return {request,execute};
};

test('a more expensive shelf assignment can yield the best split after a verified store threshold; the solver reports its proof budget',async () => {
  const sample = build([[12000,12200],[8000,7900],[1000,100]]);
  const data = (await sample.execute(sample.request)).data;
  const before = computeBasketPlan(sample.request,data);
  assert.deepEqual(before.best_by_stop_count[2].assignments.map(row=>row.store_id),['a','b','b']);
  const after = computeBasketPlan(sample.request,data,trusted);
  assert.deepEqual(after.best_by_stop_count[2].assignments.map(row=>row.store_id),['a','a','b']);
  assert.equal(after.best_by_stop_count[2].shelf_total_cents,20100);
  assert.equal(after.best_by_stop_count[2].product_estimate_cents,18100);
  assert.equal(after.optimization.optimality,'proven_for_supported_terms');
  const larger = build(Array.from({length:16},(_,i)=>[1600+i*20,1650+i*10]));
  assert.equal(computeBasketPlan(larger.request,(await larger.execute(larger.request)).data,trusted).optimization.optimality,'best_found');
});

test('invalid, stale, unproven or mixed stacking terms never discount a receipt', () => {
  const item = {storeId:'a',productId:ids[0],shelfCents:20000,estimateCents:17000};
  assert.equal(storeDiscounts([item],[rule],at)[0].additionalDiscountCents,0);
  assert.equal(storeDiscounts([{...item,observed:true}],[rule],at).length,0);
  assert.equal(storeDiscounts([item],[rule],rule.ends_at).length,0);
  for (const patch of [{stacking:'unknown'}, {qualifying_basis:'unknown'}, {uses_per_visit:2}, {eligible_products:[]},
    {proof_sha256:null}, {unparsedTerms:'excluding some goods'}]) {
    assert.deepEqual(verifiedBasketTerms(release,{...file,rules:[{...rule,...patch}]}),{state:'invalid_terms',rules:[]});
  }
  assert.equal(verifiedBasketTerms('f'.repeat(64),file).state,'other_release');
});

test('same mounted terms drive public comparison, immutable confirmation, 200-to-185 recheck and actual store checkout',async t => {
  const dir = await mkdtemp(path.join(tmpdir(),'mezol-v07-basket-rule-'));
  const old = process.env.MEZOL_BASKET_TERMS_FILE;
  const priorFixtureFlag=process.env.MEZOL_BASKET_TERMS_FIXTURES;
  const target = path.join(dir,'terms.json');
  await writeFile(target,JSON.stringify(file));
  process.env.MEZOL_BASKET_TERMS_FILE = target;
  t.after(async () => {
    if (priorFixtureFlag === undefined) delete process.env.MEZOL_BASKET_TERMS_FIXTURES; else process.env.MEZOL_BASKET_TERMS_FIXTURES=priorFixtureFlag;
    if (old === undefined) delete process.env.MEZOL_BASKET_TERMS_FILE; else process.env.MEZOL_BASKET_TERMS_FILE=old;
    await rm(dir,{recursive:true,force:true});
  });
  const {request,execute} = build([[18500,null],[1500,null]]);
  delete process.env.MEZOL_BASKET_TERMS_FIXTURES;
  assert.equal((await planBasket(request,execute)).data.basket_terms_status,'fixture_disabled');
  process.env.MEZOL_BASKET_TERMS_FIXTURES='1';
  const publicPlan = (await planBasket(request,execute)).data;
  assert.equal(publicPlan.recommended.product_estimate_cents,18000);
  assert.equal(publicPlan.basket_terms_kind,'synthetic_fixture');
  const user={id:'private-fixture',created:0};
  const storage=createStore({},dir);
  await storage.set('user:'+user.id,user);
  const service=purchaseService(storage,execute,()=>Date.parse(at));
  const draft={sessionId:'example',revision:0,basket:{settings:{stores:[{id:'a',region:'r'},{id:'b',region:'r'}],maxStops:2},
    changes:request.lines.map((row,i)=>({id:'item'+i,name:'Fixture '+i,quantity:1,unit:'package',productId:row.product_id})),
    selection:{approvalId:publicPlan.approval_id,inputs:publicPlan.inputs,route:'recommended'}}};
  const review=await service.preview(user,draft);
  assert.equal(review.estimate.totalCents,18000);
  const approved=await service.mutate(user,{...draft,token:review.token,operationId:'approve'},'confirm');
  assert.equal(approved.session.totals.original.totalCents,18000);
  const partial=await service.mutate(user,{sessionId:'example',revision:1,operationId:'collect',
    pick:{id:'item0',storeId:'a',quantity:1}},'collect');
  assert.equal(partial.session.visits[0].cart.totalCents,18500);
  assert.equal(partial.session.visits[0].cart.basketAdjustments[0].shortfallCents,1500);
  const paid=await service.mutate(user,{sessionId:'example',revision:2,operationId:'close',stop:{storeId:'a',paidCents:null}},'close-stop');
  assert.equal(paid.session.receipts[0].estimate.totalCents,18500);
  assert.equal(paid.session.totals.actualPaidCents,null);
  assert.equal(paid.session.totals.original.totalCents,18000);
});
