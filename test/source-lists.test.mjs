import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createStore } from '../lib/store.mjs';
import { sourceListService } from '../lib/source-lists.mjs';

const needs = [
  {id:'one',name:'חלב 1%',quantity:2,unit:'package'},
  {id:'three',name:'חלב 3%',unit:'package'},
  {id:'duplicate',name:'חלב  1%',quantity:1,unit:'package'},
  {id:'measured',name:'חלב 1%',unit:'l',quantity:1.25},
  {id:'note',name:'חלב 1%',unit:'package',note:'רק לילדים'},
  {id:'veg',name:'עגבניות',quantity:3},
];
const conflict = e => e.status === 409;
async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(),'mezol-list-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const db = createStore({}, dir);
  const user = {id:'home',created:42};
  await db.set('user:home',user);
  return {service:sourceListService(db), user, db, dir};
}

test('duplicate suggestions and explicit merging respect variants, private context, units and totals', async t => {
  const {service,user} = await fixture(t);
  const save = {revision:0,operationId:'create',listId:'weekly',name:'שבועי',items:needs};
  await service.write(user,'save-list',save);
  const list = () => service.read(user,'list','weekly');
  assert.deepEqual((await list()).duplicateSuggestions,[['one','duplicate']]);
  const command = {revision:1,operationId:'merge',listId:'weekly',itemIds:['one','duplicate']};
  for (const different of ['three','measured','note']) {
    await assert.rejects(service.write(user,'merge-items',{...command,itemIds:['one',different]}), conflict);
  }
  const repeats = await Promise.all([service.write(user,'merge-items',command),service.write(user,'merge-items',command)]);
  assert.deepEqual(repeats.map(r=>r.replayed).sort(), [false,true]);
  assert.equal((await list()).items[0].quantity,3);
  assert.equal((await list()).items.length,5);
  assert.deepEqual((await list()).duplicateSuggestions,[]);
  await assert.rejects(service.write(user,'merge-items',{...command,itemIds:['one','three']}), conflict);
  const invalid = {...save,operationId:'bad',revision:2};
  for (const items of [[needs[0],needs[0]], [{...needs[0],quantity:1.1}], [{...needs[0],quantity:1.1234,unit:'kg'}]]) {
    await assert.rejects(service.write(user,'save-list',{...invalid,items}),e=>e.status===400);
  }
  assert.equal((await list()).revision,2);
});

test('copy, rename, list order, archive and restore survive a new server store', async t => {
  const {service,user,dir} = await fixture(t);
  const write = (action, revision, data) => service.write(user,action,{revision,operationId:'op'+revision,...data});
  const list = (key) => service.read(user,'list',key);
  await write('save-list',0,{listId:'source',name:'שבת',items:needs});
  await write('copy-list',1,{listId:'source',newId:'copy',name:'שבתי שלי'});
  const initial = await list('source');
  await write('save-list',2,{listId:'copy',name:'אמצע השבוע',items:needs.slice().reverse()});
  await write('order-lists',3,{listIds:['copy','source']});
  await write('archive-list',4,{listId:'source'});
  await assert.rejects(write('save-list',5,{listId:'source',name:'אסור',items:[]}),conflict);
  await write('restore-list',5,{listId:'source'});
  const restored = sourceListService(createStore({},dir));
  assert.deepEqual((await restored.read(user,'index')).lists.map(l=>l.id),['copy','source']);
  const back = await restored.read(user,'list','source');
  assert.equal(back.name,initial.name);
  assert.equal(back.archived,false);
  assert.deepEqual(back.items,initial.items);
  assert.deepEqual((await list('copy')).items.map(x=>x.id),needs.map(x=>x.id).reverse());
});

test('multi-list selection uses pinned sources, distinct line identities and independent active drafts', async t => {
  const {service,user} = await fixture(t);
  const w = (action,revision,body) => service.write(user,action,{revision,operationId:'op'+revision,...body});
  const get = key => service.read(user,'draft',key);
  for (const [i,listId] of ['fridge','office'].entries()) {
    await w('save-list',i,{listId,name:listId,items:needs});
  }
  const selections = [{listId:'fridge',listRevision:1,itemIds:['one','measured','veg']},
    {listId:'office',listRevision:2,itemIds:['one']}];
  await assert.rejects(w('compose-draft',2,{draftId:'trip-A',selections:[{...selections[0],listRevision:2}]}),conflict);
  await w('compose-draft',2,{draftId:'trip-A',selections});
  const trip=await get('trip-A');
  assert.equal(new Set(trip.items.map(row=>row.id)).size,4);
  assert.deepEqual(trip.checkout.input.basket.changes.map(x=>[x.unit,x.quantity]),
    [['package',2],['ml',1250],['piece',3],['package',2]]);
  assert.deepEqual(trip.sources.map(s=>[s.listId,s.item.id]),[['fridge','one'],['fridge','measured'],['fridge','veg'],['office','one']]);
  const before = await service.read(user,'list','fridge');
  const edited = trip.items.map((row,i)=>i===1 ? {...row,productId:'c'.repeat(32)} : row);
  await w('save-draft',3,{draftId:'trip-A',items:edited});
  const unresolved=await get('trip-A');
  assert.equal(unresolved.checkout.input,null);
  assert.deepEqual(unresolved.checkout.unresolvedUnits,[edited[1].id]);
  await w('compose-draft',4,{draftId:'trip-B',selections:[]});
  assert.equal((await service.read(user,'index')).activeDraftId,'trip-B');
  await w('activate-draft',5,{draftId:'trip-A'});
  assert.deepEqual(await service.read(user,'list','fridge'),before);
  await w('archive-list',6,{listId:'fridge'});
  await w('delete-list',7,{listId:'fridge'});
  assert.deepEqual((await get('trip-A')).sources,trip.sources);
  await w('delete-draft',8,{draftId:'trip-A'});
  assert.equal((await service.read(user,'index')).activeDraftId,null);
  assert.equal((await get('trip-B')).items.length,0);
});

test('HTTP checkout, receipt, concurrent retries and account erasure keep independent lists intact', async t => {
  const dir = await mkdtemp(path.join(tmpdir(),'mezol-list-http-'));
  const child = spawn(process.execPath,[fileURLToPath(new URL('../server.mjs',import.meta.url))],{
    env:{PATH:process.env.PATH,HOST:'127.0.0.1',PORT:'0',DATA_DIR:dir,MEZOL_NATIONAL_SHOPPING:'0'},stdio:['ignore','pipe','inherit']});
  const closed = once(child,'close');
  t.after(async()=>{child.kill();await closed;await rm(dir,{recursive:true,force:true});});
  const output = createInterface({input:child.stdout});
  const [banner] = await once(output,'line',{signal:AbortSignal.timeout(6000)});
  const origin = 'http://127.0.0.1:' + /localhost:(\d+)/.exec(banner)[1] + '/api/';
  async function call(route,cookie,body,method=body?'POST':'GET') {
    const response=await fetch(origin+route,{method,headers:{'content-type':'application/json',...(cookie?{cookie}:{})},
      ...(body?{body:JSON.stringify(body)}:{})});
    return {status:response.status,cookie:response.headers.get('set-cookie')?.split(';')[0],...await response.json()};
  }
  const account = async name => (await call('auth/register',null,{username:name,password:'fixture-password'})).cookie;
  const a=await account('list-alice'), b=await account('list-bob');
  const base='lists/v1/';
  assert.equal((await call(base+'index',null)).status,401);
  const command={revision:0,operationId:'retry',listId:'fridge',name:'רשימת הבית',items:[needs[5]]};
  const first=await Promise.all([call(base+'save-list',a,command),call(base+'save-list',a,command)]);
  assert.deepEqual(first.map(x=>x.status),[200,200]);
  assert.deepEqual(first.map(x=>x.data.replayed).sort(),[false,true]);
  assert.equal((await call(base+'list?id=fridge',b)).status,404);
  const list=(await call(base+'list?id=fridge',a)).data;
  const second=await call(base+'save-list',a,{revision:1,operationId:'second',listId:'work',name:'למשרד',items:[
    {...needs[5],quantity:2,category:'למשרד'}]});
  assert.equal(second.status,200);
  const office=(await call(base+'list?id=work',a)).data;
  const selected={listId:'fridge',listRevision:1,itemIds:['veg']};
  assert.equal((await call(base+'compose-draft',b,{revision:0,operationId:'take',draftId:'week',selections:[selected]})).status,404);
  await call(base+'compose-draft',a,{revision:2,operationId:'select',draftId:'week',
    selections:[selected,{listId:'work',listRevision:2,itemIds:['veg']}]});
  const draft=(await call(base+'draft?id=week',a)).data;
  assert.equal((await call(base+'draft?id=week',b)).status,404);
  assert.equal(draft.checkout.input.basket.changes[0].productId,null);
  assert.deepEqual(draft.sources.map(source=>source.listId),['fridge','work']);
  const input=structuredClone(draft.checkout.input);
  input.basket.settings.stores=[{id:'s',region:'r'}];
  const purchases='purchases/v1/';
  const unconverted=structuredClone(input);
  unconverted.basket.changes[0].productId='f'.repeat(32);
  assert.equal((await call(purchases+'preview',a,unconverted)).status,400);
  const quote=await call(purchases+'preview',a,input);
  assert.equal(quote.status,200);
  const approved=await call(purchases+'confirm',a,{...input,operationId:'approve',token:quote.data.token});
  assert.equal(approved.data.session.original.lines[0].unit,'piece');
  const seal={sessionId:'week',revision:1,operationId:'close',stop:{storeId:'s',picked:[{id:draft.items[0].id,quantity:2}],paidCents:null}};
  const paid=await call(purchases+'close-stop',a,seal);
  assert.equal(paid.data.session.receipts[0].items[0].estimateCents,null);
  assert.equal(paid.data.session.remaining.lines[0].quantity,1);
  assert.equal((await call(purchases+'finish',a,{sessionId:'week',revision:2,operationId:'done'})).data.session.finished,true);
  assert.deepEqual((await call(base+'list?id=fridge',a)).data,list);
  assert.deepEqual((await call(base+'list?id=work',a)).data,office);
  assert.deepEqual((await call(base+'draft?id=week',a)).data,draft);
  assert.equal((await call('me',a,null,'DELETE')).status,200);
  assert.ok(!Object.keys(JSON.parse(await readFile(path.join(dir,'kv.json'),'utf8'))).some(key=>key.startsWith('list-library:v1:')));
  assert.equal((await call(base+'index',a)).status,401);
  assert.deepEqual((await call(base+'index',await account('list-alice'))).data.lists,[]);
});

test('named account drafts are created without activation and updated idempotently at the correct revision', async t => {
  const {service, user, dir} = await fixture(t);
  await service.write(user, 'compose-draft', {revision: 0, operationId: 'legacy', draftId: 'current', selections: []});
  const create = {revision: 1, operationId: 'secondary', draftId: 'secondary', name: 'קנייה נוספת',
    items: [needs[0]], create: true, activate: false};
  const created = await service.write(user, 'save-draft', create);
  assert.equal(created.activeDraftId, 'current');
  assert.equal(created.drafts.find(row => row.id === 'secondary').name, create.name);
  assert.equal((await service.write(user, 'save-draft', create)).replayed, true);
  await assert.rejects(service.write(user, 'save-draft', {...create, revision: 2, operationId: 'duplicate'}), conflict);
  await assert.rejects(service.write(user, 'save-draft', {...create, operationId: 'stale-write', create: false}), conflict);

  const rename = {revision: 2, operationId: 'rename', draftId: 'secondary', items: create.items, name: 'קנייה למחר'};
  await service.write(user, 'save-draft', rename);
  await service.write(user, 'compose-draft', {revision: 3, operationId: 'unselected-compose', draftId: 'composed',
    selections: [], name: 'בחירה מוכנה', activate: false});
  const reloaded = sourceListService(createStore({}, dir));
  assert.equal((await reloaded.read(user, 'index')).activeDraftId, 'current');
  assert.equal((await reloaded.read(user, 'draft', 'secondary')).name, rename.name);
  assert.equal((await reloaded.read(user, 'draft', 'composed')).name, 'בחירה מוכנה');
  await reloaded.write(user, 'save-draft', {revision: 4, operationId: 'activate', draftId: 'secondary',
    items: create.items, activate: true});
  assert.equal((await reloaded.read(user, 'index')).activeDraftId, 'secondary');
  assert.equal((await reloaded.read(user, 'draft', 'secondary')).name, rename.name);
});
