import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {accountService} from '../lib/account-platform.mjs';
import {createStore} from '../lib/store.mjs';
import {sourceListService} from '../lib/source-lists.mjs';
import {eraseFirebasePurchaseAccount,purchaseKey} from '../lib/purchases.mjs';
import {ownerScope} from '../lib/private-profile.mjs';

const appTime=Date.parse('2026-12-08T10:00:00Z'), iso=ms=>new Date(ms).toISOString();
const product='a'.repeat(32), release='b'.repeat(64), storeId='mezol:store:v1:7290000000000:0:5';
const user={provider:'firebase',id:'firebase:test-a',created:10}, other={...user,id:'firebase:test-b'};
const item={id:'milk',name:'חלב',quantity:2,unit:'package',productId:product,category:'חלב'};
const egg={id:'egg',name:'ביצים',quantity:1,unit:'package',productId:'c'.repeat(32),category:'ביצים'};
const status=code=>e=>e.status===code;
async function fixture(t,execute) {
  const dir=await mkdtemp(path.join(tmpdir(),'mezol-private-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const store=createStore({},dir), lists=sourceListService(store), clock={at:appTime};
  const account=accountService(store,()=>clock.at,execute);
  const write=(act,revision,body={},actor=user)=>account.write(actor,act,{
    revision,operationId:'op-'+revision,scope:ownerScope(actor),...body});
  return {dir,store,lists,clock,account,write};
}
test('owner-bound profiles and receipt-based recurring suggestions require fresh consent and explicit list choice',async t=>{
  const {store,account,write,lists,clock}=await fixture(t);
  await lists.write(user,'save-list',{listId:'week',name:'שבועי',items:[],revision:0,operationId:'list'});
  const receiptRows=[1,2].map(i=>['trip:s'+i,{sessionId:'s'+i,receipts:[{closedAt:iso(appTime+i),items:[item]}]}]);
  await store.set(purchaseKey(user),Object.fromEntries(receiptRows));
  assert.deepEqual((await account.read(user,'suggestions')).suggestions,[]);
  await write('consents',1,{settings:{learning:true,personalization:true}});
  clock.at+=5;
  const {suggestions,consentRevision,listRevision}=await account.read(user,'suggestions','week');
  assert.equal(consentRevision,1);assert.equal(listRevision,1);assert.equal(suggestions.length,1);
  const [{suggestionId,alreadyPresent,observedPurchases,quantity}]=suggestions;
  assert.deepEqual([alreadyPresent,observedPurchases,quantity],[false,2,2]);
  assert.deepEqual((await account.read(other,'suggestions')).suggestions,[]);
  await assert.rejects(write('apply-recurring',2,{scope:ownerScope(other)}),status(409));
  await write('apply-recurring',2,{selected:[{suggestionId,quantity:3}],listId:'week',listRevision,consentRevision});
  assert.equal((await lists.read(user,'list','week')).items[0].quantity,3);
  await assert.rejects(write('apply-recurring',3,{selected:[{suggestionId,quantity:3}],listId:'week',listRevision:3,consentRevision}),status(409));
  await write('feedback',3,{suggestionId,response:'defer',consentRevision});
  assert.deepEqual((await account.read(user,'suggestions')).suggestions,[]);
  await write('preference',4,{preference:{id:'p1',targetKind:'family',targetId:'milk',kind:'required',attribute:'kosher',value:'בחירה מפורשת'}});
  await write('reset-learning',5);
  assert.equal((await account.read(user,'profile')).profile.preferences.length,1);
  assert.deepEqual((await account.read(user,'suggestions')).suggestions,[]);
  await write('consents',6,{settings:{learning:false,personalization:false}});
  await assert.rejects(write('feedback',7,{suggestionId,response:'accept',consentRevision:1}),status(409));
  const exported=await account.read(user,'export');assert.equal(exported.purchases.length,2);assert.equal(exported.lists.length,1);
  assert.deepEqual((await account.read(other,'export')).purchases,[]);
  await eraseFirebasePurchaseAccount(store,user);
  await assert.rejects(account.read(user,'export'),status(410));
  await assert.rejects(write('consents',7,{settings:{learning:true}}),status(410));
});
test('guest import is atomic, protects target identity, retains distinct same-name lists and recovers after lost ack',async t=>{
  const {account,write,lists,dir}=await fixture(t);
  await lists.write(user,'save-list',{listId:'source',name:'בבית',items:[egg],revision:0,operationId:'create'});
  const migration={sourceId:'guest:device',migrationId:'review',activeDraftId:'draft',lists:[
    {id:'guest-source',name:'בבית',items:[item]}],drafts:[{id:'draft',items:[item,egg]}]};
  const broken={...migration,drafts:[{id:'draft',items:[{...item,quantity:-1}]}]};
  await assert.rejects(write('import-guest',1,broken),status(400));
  assert.equal((await lists.read(user,'index')).lists.length,1);
  await assert.rejects(write('import-guest',1,{...migration,scope:ownerScope(other)}),status(409));
  const outcomes=await Promise.all([write('import-guest',1,migration),write('import-guest',1,migration)]);
  assert.deepEqual(outcomes.map(r=>r.replayed).sort(),[false,true]);
  assert.deepEqual(outcomes[0].mapping,outcomes[1].mapping);
  const reopened=accountService(createStore({},dir));
  const replay=await reopened.write(user,'import-guest',{...migration,scope:ownerScope(user),operationId:'op-1',revision:1});
  assert.equal(replay.replayed,true);
  const exported=await reopened.read(user,'export');
  assert.equal(exported.lists.length,2);assert.equal(exported.lists[1].items[0].productId,null);
  assert.deepEqual(exported.lists.map(l=>l.name),['בבית','בבית']);
  assert.equal(exported.activeDraftId,replay.mapping.drafts[0].targetId);
  assert.deepEqual(exported.drafts[0].items.map(row=>row.quantity),[2,1]);
  assert.deepEqual((await reopened.read(other,'export')).lists,[]);
  await assert.rejects(write('import-guest',2,{...migration,migrationId:'duplicate'}),status(409));
});
test('private store/club scoping and offer evidence govern foreground notices; a stale consent change invalidates delivery',async t=>{
  let reply, history, pending, pause; const publicRequests=[];
  const {clock,account,write,lists}=await fixture(t,async request=>{
    publicRequests.push(request);
    if (pause) await new Promise(resolve=>{pending=resolve;});
    return {status:200,data:request.operation==='history'?history:reply};
  });
  await lists.write(user,'save-list',{listId:'week',name:'בבית',items:[item],revision:0,operationId:'list'});
  const check={scope:ownerScope(user),listId:'week',itemId:'milk',region:'region-a',storeId,releaseId:release};
  assert.equal((await account.offers(user,check)).state,'disabled');
  await write('notifications',1,{settings:{kinds:['promotion','price-drop'],minDropCents:200}});
  const timing={status:'fresh',source_timestamp:iso(appTime-1000)};
  const promotion={id:'p1',club_id:'same',eligibility:'club_quote',starts_at:iso(appTime-1000),ends_at:iso(appTime+60000),
    offer_total_cents:1200,minimum_basket_cents:null};
  const cell={price_status:'listed',freshness:timing,quantity_status:'supported',price_cents:700,line_total_cents:1400,
    promotions:[promotion],promotion_freshness:timing};
  reply={release_id:release,schema_version:1,at:iso(appTime),shelf_fresh_hours:24,generated_at:iso(appTime-5000),currency:'ILS',lines:[
    {product_id:product,unit:'package',quantity:'2',stores:{[storeId]:cell}}]};
  history={product_id:product,release_id:release,history_input_loaded:true,events:[
    {store_id:storeId,observed_at:iso(appTime-1000),before_cents:900,after_cents:700,same_basis:true}]};
  await write('loyalty',2,{retailerId:'different-chain',clubId:'same',membershipState:'declared'});
  assert.deepEqual((await account.offers(user,check)).candidates.map(c=>c.kind),['price-drop']);
  const observed=history.events[0];
  for (const variation of [{before_cents:800}, {same_basis:false}, {identity_transition:'entered'}]) {
    history.events=[{...observed,...variation}];
    assert.deepEqual((await account.offers(user,check)).candidates,[]);
  }
  history.events=[observed];
  history.product_id='another-package';
  assert.deepEqual((await account.offers(user,check)).candidates,[]);
  history.product_id=product;
  await write('loyalty',3,{retailerId:'7290000000000',clubId:'same',membershipState:'declared'});
  const both=await account.offers(user,check);
  assert.deepEqual(both.candidates.map(c=>c.kind),['promotion','price-drop']);
  assert.equal(both.candidates[0].estimatedOfferCents,1200);
  cell.promotion_freshness={...timing,source_timestamp:iso(appTime+1)};
  assert.deepEqual((await account.offers(user,check)).candidates.map(c=>c.kind),['price-drop']);
  cell.promotion_freshness=timing;
  assert.deepEqual((await account.offers(user,check)).candidates,both.candidates);
  assert.ok(!JSON.stringify(publicRequests).includes('same'));
  assert.ok(!JSON.stringify(publicRequests).includes('חלב'));
  await write('dismiss-notice',4,{candidateId:both.candidates[1].candidateId});
  assert.deepEqual((await account.offers(user,check)).candidates.map(c=>c.kind),['promotion']);
  promotion.eligibility='basket_requirement';
  assert.deepEqual((await account.offers(user,check)).candidates,[]);
  await write('stores',5,{stores:[{storeId,role:'excluded'}]});
  assert.equal((await account.offers(user,check)).state,'not_relevant');
  assert.deepEqual((await account.read(user,'planning-context')).stores,[{storeId,role:'excluded'}]);
  await write('stores',6,{stores:[]});
  clock.at+=100000;
  assert.equal((await account.offers(user,check)).state,'price_unavailable');
  clock.at=appTime;
  pause=true;
  const inFlight=account.offers(user,check);
  while (!pending) await new Promise(resolve=>setImmediate(resolve));
  await write('notifications',7,{settings:{kinds:[],minDropCents:0}});
  pause=false;pending();
  await assert.rejects(inFlight,status(409));
});
test('branch-specific manual order is reversible without learning and does not become a learned sequence', async t=>{
  const {account,write}=await fixture(t);
  const order={storeId,source:'manual',departments:['חלב','ביצים'],consentRevision:0};
  await write('department-order',0,order);
  const state=await account.read(user,'profile');
  assert.deepEqual(state.profile.approvedOrders,[{storeId,source:'manual',departments:order.departments}]);
  assert.deepEqual(state.departmentSuggestions,[]);
  assert.deepEqual((await account.read(other,'profile')).profile.approvedOrders,[]);
  for (const patch of [{source:'invented'},{departments:['א',' א ']},{departments:[]}])
    await assert.rejects(write('department-order',1,{...order,...patch}),status(400));
  await assert.rejects(write('department-order',1,{...order,consentRevision:1}),status(409));
  await write('department-order',1,{...order,departments:null});
  assert.deepEqual((await account.read(user,'profile')).profile.approvedOrders,[]);
});

test('coarse private measurements and suggested department orders require explicit consent, history and selection',async t=>{
  const {account,write,lists,store}=await fixture(t);
  const measurement={journey:'first-list',durationMs:1000,clarifications:1,completed:true,consentRevision:0};
  await assert.rejects(write('measure-journey',0,measurement),status(409));
  await write('consents',0,{settings:{measurement:true,learning:true,personalization:true}});
  await write('measure-journey',1,{...measurement,consentRevision:1});
  await lists.write(user,'save-list',{listId:'list',name:'מקור',items:[item,egg],revision:2,operationId:'list'});
  const ledger={};
  for (let i=0;i<2;i++) {
    const sessionId='trip-'+i, revision=3+2*i;
    await lists.write(user,'compose-draft',{draftId:sessionId,selections:[{listId:'list',listRevision:3,itemIds:['milk','egg']}],
      revision,operationId:'draft-'+i});
    const draft=await lists.read(user,'draft',sessionId);
    ledger['trip:'+sessionId]={sessionId,receipts:[{closedAt:iso(appTime+1000),storeId,items:draft.items}]};
    await store.set(purchaseKey(user),ledger);
    await write('record-order',revision+1,{sessionId,storeId,sequence:draft.items.map(row=>row.id),consentRevision:1});
  }
  const state=await account.read(user,'profile');
  assert.equal(state.departmentSuggestions.length,1);
  assert.deepEqual(state.departmentSuggestions[0].departments,['חלב','ביצים']);
  await write('department-order',7,{storeId,departments:['חלב','ביצים'],consentRevision:1});
  await write('department-order',8,{storeId,departments:null,consentRevision:1});
  await write('reset-learning',9);
  assert.equal((await account.read(user,'profile')).departmentSuggestions.length,0);
  await write('consents',10,{settings:{measurement:false}});
  assert.deepEqual((await account.read(user,'profile')).profile.measurements,[]);
});

test('source-list Undo restores the observed quantity once and cannot overwrite a later edit',async t=>{
  const {lists}=await fixture(t);
  const save=(revision,quantity)=>lists.write(user,'save-list',{revision,operationId:'save-'+revision,
    listId:'a',name:'שבועי',items:[{...item,quantity}]});
  await save(0,2);
  await save(1,3);
  const undo={revision:2,operationId:'undo',sourceOperationId:'save-1'};
  await lists.write(user,'undo-edit',undo);
  assert.equal((await lists.read(user,'list','a')).items[0].quantity,2);
  assert.equal((await lists.write(user,'undo-edit',undo)).replayed,true);
  await save(3,4);
  await save(4,5);
  await assert.rejects(lists.write(user,'undo-edit',{...undo,revision:5,operationId:'outdated',sourceOperationId:'save-3'}),status(409));
  assert.equal((await lists.read(user,'list','a')).items[0].quantity,5);
});

test('private OpenAPI operations enumerate the runnable account routes',async t=>{
  const {accountRoutes}=await import('../lib/account-platform.mjs');
  const {readFile}=await import('node:fs/promises');
  const contract=JSON.parse(await readFile(new URL('../docs/backend-v0.7/contracts/account-v1.openapi.json',import.meta.url)));
  const expected=Object.entries(contract.paths).flatMap(([path,methods])=>Object.keys(methods).map(method=>method.toUpperCase()+' '+path));
  assert.deepEqual(Object.keys(accountRoutes((await fixture(t)).store,()=>{})).sort(),expected.sort());
});

test('transferred guest history retains reported amounts, restores to a distinct draft, and preferences require conflict review',async t=>{
  const {account,write}=await fixture(t);
  const preference={id:'guest-pref',targetKind:'family',targetId:'milk',attribute:'package',kind:'preferred',value:'ליטר'};
  await write('preference',0,{preference:{...preference,id:'manual',value:'שני ליטר'}});
  const paid={visitId:'one',storeId,closedAt:iso(appTime),items:[item],paidCents:1500};
  const other={...paid,visitId:'two',paidCents:null};
  const ack=await write('import-guest',1,{sourceId:'junior',sourceRevision:5,migrationId:'m',lists:[],drafts:[],
    purchases:[{id:'old-trip',receipts:[paid,other]}],preferences:[preference]});
  const purchaseId=ack.mapping.purchases[0].targetId, guestPreferenceId=ack.mapping.preferences[0].targetId;
  const history=await account.read(user,'guest-history');
  assert.equal(history.purchases[0].source,'guest_reported');
  assert.deepEqual(history.purchases[0].receipts.map(r=>r.paidCents),[1500,null]);
  const profile=await account.read(user,'profile');
  assert.equal(profile.profile.preferences[0].value,'שני ליטר');
  await assert.rejects(write('adopt-guest-preference',2,{guestPreferenceId}),status(409));
  await write('adopt-guest-preference',2,{guestPreferenceId,replacePreferenceId:'manual'});
  await write('restore-guest-purchase',3,{purchaseId,draftId:'restored'});
  const exported=await account.read(user,'export');
  assert.deepEqual(exported.purchases,[]);
  assert.deepEqual(exported.guestReportedPurchases,history.purchases);
  assert.equal(exported.profile.preferences[0].value,'ליטר');
  assert.equal(exported.drafts[0].items.length,2);
  assert.ok(exported.drafts[0].items.every(r=>r.productId===null));
  assert.equal((await account.read(user,'suggestions')).suggestions.length,0);
});

test('weekly aggregates use the server clock, deduplicate retries, expire and erase with consent',async t=>{
  const {write,account,clock}=await fixture(t);
  await write('consents',0,{settings:{measurement:true}});
  const measure={journey:'recurring-list',consentRevision:1,durationMs:60000,completed:true,clarifications:2};
  for (let week=0;week<15;week++) {
    clock.at=appTime+week*604800000;
    await write('measure-journey',week+1,measure);
    await write('measure-journey',week+1,measure);
  }
  const weeks=(await account.read(user,'profile')).profile.measurementWeeks;
  assert.equal(weeks.length,13);
  assert.ok(weeks.every(row=>row.samples===1 && row.completedWithinMinute===1 && row.totalClarifications===2));
  await write('consents',16,{settings:{measurement:false}});
  assert.equal((await account.read(user,'profile')).profile.measurementWeeks,undefined);
});

test('AC-413/414 recurring selection preserves milk, omits bread and requires fresh review after concurrent edits',async t=>{
  const {store,account,write,lists}=await fixture(t);
  await lists.write(user,'save-list',{listId:'week',name:'שבועי',items:[item],revision:0,operationId:'create'});
  await write('consents',1,{settings:{learning:true,personalization:true}});
  const bread={...egg,id:'bread',name:'לחם',productId:'d'.repeat(32)};
  const trip=i=>({sessionId:'s'+i,receipts:[{closedAt:iso(appTime+i),items:[item,egg,bread]}]});
  const ledger={'trip:s1':trip(1),'trip:alias':trip(1)};
  await store.set(purchaseKey(user),ledger);
  const read=()=>account.read(user,'suggestions','week');
  assert.equal((await read()).suggestions.length,0);
  ledger['trip:s2']=trip(2);
  await store.set(purchaseKey(user),ledger);
  const initial=await read();
  assert.equal(initial.suggestions.find(x=>x.productId===product).alreadyPresent,true);
  const selected=[{suggestionId:initial.suggestions.find(x=>x.productId===egg.productId).suggestionId,quantity:1}];
  const apply=snapshot=>write('apply-recurring',snapshot.revision,{listId:'week',listRevision:snapshot.listRevision,
    consentRevision:snapshot.consentRevision,selected});
  await lists.write(user,'save-list',{listId:'week',name:'עדכני',items:[item],revision:2,operationId:'edit'});
  await assert.rejects(apply(initial),status(409));
  const current=await read();
  await apply(current);
  await apply(current);
  const saved=await lists.read(user,'list','week');
  assert.equal(saved.name,'עדכני');
  assert.deepEqual(saved.items.map(x=>[x.productId,x.quantity]),[[product,2],[egg.productId,1]]);
  ledger['trip:s3']={sessionId:'s3',receipts:[{closedAt:iso(appTime+3),items:[{...bread,unit:'g'}]}]};
  await store.set(purchaseKey(user),ledger);
  assert.equal((await read()).suggestions.some(x=>x.productId===bread.productId),false);
});
