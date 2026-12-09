import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { previewSally } from '../scripts/preview-sally.mjs';
import { previewLegacyLists } from '../lib/legacy-lists.mjs';

const exec = promisify(execFile);
const app = fileURLToPath(new URL('../server.mjs', import.meta.url));
const cli = fileURLToPath(new URL('../scripts/migrate-legacy-lists.mjs', import.meta.url));
const state = {
  version:1, saved:{tomato:650,blades:2}, today:{tomato:1200,missing:1},
  categories:{tomato:'ירקות שאני אוהב'}, known:{
    tomato:{id:'tomato',name:'עגבניות',basis:1000,sku:'עגבנייה בתפזורת',cat:'פירות וירקות'},
    blades:{id:'blades',name:'סכיני גילוח',sku:'סכיני גילוח',pack:'5 יחידות',serving:{id:'a'.repeat(32)}},
  }, custom:{}, repeat:['tomato'], logs:[{id:'synthetic'}],
  imports:[{name:'לשבת',text:'2 × חלב 3%\nחלב 1%\nחלב 1%\n~טחינה~\n'}],
};
const envelope = {local:state,base:{...state,saved:{}},dirty:true,revision:3};

test('historical envelopes, Firestore heads and raw text preserve quantities and uncertainty', () => {
  const before = JSON.stringify(envelope);
  for (const input of [state,envelope,{schema:1,body:JSON.stringify(state),revision:3}]) {
    const {selected,problems,warnings} = previewLegacyLists(input,['saved','import:0']);
    assert.deepEqual(problems,[]);
    assert.deepEqual(selected[0].items.map(r=>[r.name,r.unit,r.quantity,r.category,r.productId]),[
      ['עגבניות','g',650,'ירקות שאני אוהב',null],['סכיני גילוח','package',2,'',null]]);
    assert.equal(selected[0].items[1].note,'5 יחידות');
    assert.deepEqual(selected[1].items.map(r=>[r.name,r.quantity]),[['חלב 3%',2],['חלב 1%',1],['חלב 1%',1]]);
    assert.equal(selected[1].items[0].note,'2 × חלב 3%');
    assert.equal(new Set(selected[1].items.map(r=>r.id)).size,3);
    assert.ok(warnings.includes('checked_text_rows_stay_in_source'));
    assert.ok(warnings.includes('trips_and_receipts_remain_in_source'));
    assert.ok(warnings.includes('fresh_package_confirmation_required'));
  }
  const measured = previewLegacyLists({...state,imports:[{name:'רשימת טקסט',text:'2 חלב 3%\n0.625 ק״ג עוף\n200 מ״ל מיץ\n- לחם\n500 גר\' בשר'}]},['import:0']);
  assert.deepEqual(measured.selected[0].items.map(r=>[r.name,r.quantity,r.unit]),[
    ['חלב 3%',2,'piece'],['עוף',625,'g'],['מיץ',200,'ml'],['לחם',1,'piece'],["500 גר' בשר",1,'piece']]);
  assert.deepEqual(previewLegacyLists(envelope,['today']).problems,[{selector:'today',row:2,issue:'missing_product_details'}]);
  assert.throws(()=>previewLegacyLists({list:'unverified',items:[]},[]),/Expected/);
  assert.equal(JSON.stringify(envelope),before);
});

test('normal CLI → owner HTTP API supports preview, safe replay and atomic undo protecting edits', async t => {
  const dir = await mkdtemp(join(tmpdir(),'mezol-legacy-source-'));
  const file = join(dir,'fictional.json');
  await writeFile(file,JSON.stringify(envelope));
  const server=spawn(process.execPath,[app],{cwd:dir,env:{PATH:process.env.PATH,PORT:'0',HOST:'127.0.0.1',
    DATA_DIR:dir,SESSION_SECRET:'local-migration-fixture',MEZOL_NATIONAL_SHOPPING:'0'},stdio:['ignore','pipe','inherit']});
  const closed=once(server,'close');
  t.after(async()=>{server.kill();await closed;await rm(dir,{recursive:true,force:true});});
  const [banner]=await once(createInterface({input:server.stdout}),'line',{signal:AbortSignal.timeout(5000)});
  const origin='http://127.0.0.1:'+ /localhost:(\d+)/.exec(banner)[1];
  async function api(path,cookie,body) {
    const res=await fetch(origin+'/api/'+path,{method:body?'POST':'GET',headers:{'content-type':'application/json',...(cookie?{cookie}:{})},
      ...(body?{body:JSON.stringify(body)}:{})});
    return {status:res.status,cookie:res.headers.get('set-cookie')?.split(';')[0],data:(await res.json()).data};
  }
  const register=async name=>(await api('auth/register',null,{username:name,password:'fixture-password'})).cookie;
  const alice=await register('migrate-alice'), bob=await register('migrate-bob');
  const run=async (args,extra={})=>JSON.parse((await exec(process.execPath,[cli,file,...args],
    {env:{PATH:process.env.PATH,MEZOL_LISTS_ORIGIN:origin,MEZOL_LISTS_COOKIE:alice,...extra}})).stdout);
  const selections=['--source','old-phone','--select','saved','--select','import:0'];
  const dry=await run(selections,{MEZOL_LISTS_ORIGIN:'invalid'});
  assert.equal(dry.mode,'preview');assert.equal(dry.selected.length,2);
  assert.equal((await api('lists/v1/index',alice)).data.revision,0);
  await assert.rejects(run(['--apply','--source','old-phone','--select','today']),/cannot be represented/);
  await assert.rejects(run([...selections,'--apply'],{MEZOL_LISTS_ORIGIN:'https://example.invalid'}),/loopback/);
  const attempts=await Promise.all([run([...selections,'--apply']),run([...selections,'--apply'])]);
  assert.deepEqual(attempts.map(x=>x.revision),[1,1]);
  const after=(await api('lists/v1/index',alice)).data;
  assert.equal(after.lists.length,2);
  const [saved, imported]=after.lists;
  const list=async id=>(await api('lists/v1/list?id='+id,alice)).data;
  assert.deepEqual((await list(saved.id)).items,dry.selected[0].items);
  assert.equal((await api('lists/v1/index',bob)).data.lists.length,0);
  assert.equal((await api('lists/v1/list?id='+saved.id,bob)).status,404);
  assert.equal((await run([...selections,'--apply'])).replayed,true);
  const changedSource=structuredClone(envelope);
  changedSource.local.saved.tomato=777;
  await writeFile(file,JSON.stringify(changedSource));
  await assert.rejects(run([...selections,'--apply']),/409/);
  assert.equal((await list(saved.id)).items[0].quantity,650);
  changedSource.local.saved.tomato=650;
  changedSource.local.imports[0].name='renamed in historical source';
  await writeFile(file,JSON.stringify(changedSource));
  await assert.rejects(run([...selections,'--apply']),/409/);
  await writeFile(file,JSON.stringify(envelope));
  // An offline draft keeps its own copy even if its unedited source is later rolled back.
  await api('lists/v1/compose-draft',alice,{revision:1,operationId:'from-import',draftId:'week',
    selections:[{listId:saved.id,listRevision:1,itemIds:[dry.selected[0].items[0].id]}]});
  const edit=await api('lists/v1/save-list',alice,{revision:2,operationId:'edit',listId:imported.id,
    name:'changed after migration',items:(await list(imported.id)).items});
  assert.equal(edit.status,200);
  await assert.rejects(run([...selections,'--undo']),/409/);
  assert.equal((await api('lists/v1/index',alice)).data.lists.length,2);
  assert.equal((await run([...selections,'--apply'])).revision,3);
  assert.equal((await list(imported.id)).name,'changed after migration');
  const undo=['--source','old-phone','--select','saved','--undo'];
  assert.equal((await run(undo)).listCount,1);
  assert.equal((await run(undo)).replayed,true);
  assert.equal((await api('lists/v1/list?id='+saved.id,alice)).status,404);
  assert.equal((await api('lists/v1/draft?id=week',alice)).data.sources[0].item.quantity,650);
  await assert.rejects(run([...selections,'--apply']),/409/);
  assert.equal((await list(imported.id)).name,'changed after migration');
  assert.equal(await readFile(file,'utf8'),JSON.stringify(envelope));
  await writeFile(file,'2 חלב\n~נרכש~\n2 חלב\n0.5 קילו עגבניות\nלחם רק אם יש מבצע');
  const args=['--format','sally-copy','--select','sally','--source','pasted'];
  const sally=await run(args);
  assert.ok(sally.warnings.includes('duplicate_rows_retained'));
  assert.ok(sally.warnings.includes('checked_text_rows_stay_in_source'));
  assert.deepEqual(sally.selected[0].items.map(i=>i.quantity),[2,2,500,1]);
  assert.equal(sally.selected[0].items.at(-1).intent.condition,'promotion');
  assert.equal((await run([...args,'--apply'])).listCount,2);
  assert.equal((await run([...args,'--apply'])).replayed,true);
  assert.equal((await run([...args,'--undo'])).listCount,1);
});


test('legacy Sally record validates positional categories, strips the private link and retains held decisions',()=>{
  const input={listId:'98765432-1234-abcd-bbbb-1234567890ab',items:'חלב\n~לחם~\nלהסיר תפוחים\n2 מארזים ביצים',departments:[3,2,1,3]};
  const preview=data=>previewSally(data,['sally'],'sally-record');
  const result=preview(input);
  assert.equal(JSON.stringify(result).includes(input.listId),false);
  const [milk,held,eggs]=result.selected[0].items;
  assert.equal(milk.category,'חלב וביצים');
  assert.equal(held.intent.action,'remove');
  assert.equal(held.category,'פירות וירקות');
  assert.equal(eggs.unit,'package');
  assert.equal(eggs.quantity,2);
  assert.throws(()=>preview({...input,departments:[0]}),/mapping/);
  assert.throws(()=>preview({...input,uid:'private'}),/record/);
  assert.throws(()=>preview({...input,items:'https://app.heysally.co.il/list/'+input.listId}),/without links/);
  assert.throws(()=>preview({...input,departments:[0,0,0,13]}),/mapping/);
  assert.equal(previewSally('~הכול נרכש~',['sally'],'sally-copy').problems[0].issue,'no_active_items');
});
