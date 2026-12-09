// Real IndexedDB and two tabs. Uses only a loopback module server, without any UI or cloud service.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE):'playwright');
const moduleText=await readFile(new URL('../sdk/offline-shopping.mjs',import.meta.url));
const server=createServer((req,res)=>{
  if (req.url==='/offline.mjs') {
    res.writeHead(200,{'content-type':'text/javascript'});
    return res.end(moduleText);
  }
  res.writeHead(200,{'content-type':'text/html'});res.end('<!doctype html><title>Storage integration</title>');
});
server.listen(0,'127.0.0.1');
await once(server,'listening');
const origin='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
try {
  const context=await browser.newContext();
  async function open(page,scope) {
    await page.goto(origin);
    await page.evaluate(async scope=>{
      const {openOfflineShopping}=await import('/offline.mjs');
      window.store=await openOfflineShopping();
      window.session=await store.activate(scope);
    },scope);
  }
  const a=await context.newPage(), b=await context.newPage();
  await open(a,'guest-1');
  const guest=await a.evaluate(async()=>{
    const items=Array.from({length:30},(_,n)=>({id:'need-'+n,name:'מוצר '+n}));
    const state={lists:[{id:'home',name:'בבית',items}],drafts:[{id:'shop',items:items.slice(0,6)}],activeDraftId:'shop'};
    await session.commit('library',{operationId:'create',action:'create',payload:{},state,localRevision:0,localOnly:true});
    const {previewGuestMigration}=await import('/offline.mjs');
    return previewGuestMigration((await session.read('library')).state,{listIds:['home'],draftIds:['shop'],activateDraft:true});
  });
  assert.equal(await a.evaluate(()=>session.pendingCount()),0);
  assert.equal(guest.lists[0].items.length,30);
  assert.equal(guest.drafts[0].items.length,6);
  await open(a,'guest-1');
  assert.equal(await a.evaluate(async()=>(await session.read('library')).state.lists[0].items.length),30);
  await open(b,'guest-1');
  const writes=await Promise.all([a,b].map((page,n)=>page.evaluate(async n=>{
    try {
      await session.commit('library',{operationId:'parallel-'+n,action:'edit',payload:{n},state:{n},localRevision:1});
      return 'saved';
    } catch(error) {return error.code;}
  },n)));
  assert.deepEqual(writes.sort(),['local_conflict','saved']);
  await a.evaluate(async()=>{
    const result=await session.flush('library',async()=>{throw Error('connection lost after server commit');});
    if (result.status!=='retryable') throw Error('Lost ack');
  });
  await open(a,'guest-1');
  let op=await a.evaluate(async()=>(await session.read('library')).queue[0]);
  const claimed=await a.evaluate(async()=>{
    try {await session.flush('library',async op=>({...op,scope:'other',revision:1}));}
    catch (error) {return error.code;}
  });
  assert.equal(claimed,'unmatched_receipt');
  const ack=await a.evaluate(async()=>{
    return session.flush('library',async op=>({scope:op.scope,context:op.context,operationId:op.operationId,revision:1}));
  });
  assert.equal(ack.status,'synced');
  const after=await a.evaluate(()=>session.read('library'));
  assert.equal(after.lastAck.operationId,op.operationId);
  const failure=await a.evaluate(async()=>{
    try {
      await session.commit('library',{localRevision:3,operationId:'not-cloneable',action:'edit',payload:{},state:{f:()=>42}});
    } catch(error) {return error.name;}
  });
  assert.equal(failure,'DataCloneError');
  const capacity=await a.evaluate(async()=>{
    try {
      await session.commit('library',{localRevision:3,operationId:'oversize',action:'edit',payload:{},state:{text:'א'.repeat(1000001)}});
    } catch(error) {return error.code;}
  });
  assert.equal(capacity,'offline_context_full');
  assert.deepEqual(await a.evaluate(()=>session.read('library')),after);
  await a.evaluate(async()=>{
    await session.commit('trip',{operationId:'pick-1',localRevision:0,action:'pick',payload:{revision:0,quantity:2},state:{quantity:2}});
    await session.commit('trip',{operationId:'close-1',localRevision:1,action:'close',payload:{revision:1},state:{quantity:2,close:'pending'}});
  });
  const conflicted=await a.evaluate(async()=>session.flush('trip',async()=>{throw Object.assign(Error('two independent picks'),{status:409});}));
  assert.equal(conflicted.status,'conflict');
  await a.evaluate(async()=>{
    const state=await session.read('trip');
    await session.resolve('trip',{operationId:'pick-1',localRevision:state.localRevision,state:{quantity:4},replacement:{
      operationId:'resolve-four',action:'pick',payload:{quantity:4,revision:1,excessConfirmed:true}}});
  });
  const ordered=await a.evaluate(async()=>{
    const sent=[];
    await session.flush('trip',async op=>{sent.push(op.operationId);return {...op,revision:2};});
    return sent;
  });
  assert.deepEqual(ordered,['resolve-four']);
  const due=await a.evaluate(()=>session.read('trip'));
  assert.equal(due.queue[0].operationId,'close-1');
  assert.equal(due.queue[0].status,'conflict');
  // A response for the old identity can arrive after sign-out. It cannot acknowledge either owner's queue.
  await a.evaluate(async()=>{
    await session.commit('shared',{operationId:'from-a',localRevision:0,action:'pick',payload:{},state:{privateName:'חלב'}});
    window.release=null;
    window.late=session.flush('shared',op=>new Promise(resolve=>{window.release=()=>resolve({...op,revision:1});})).catch(e=>e.code);
  });
  await a.waitForFunction(()=>typeof window.release==='function');
  await open(b,'account-2');
  assert.equal((await b.evaluate(()=>session.read('shared'))).state,null);
  assert.equal(await a.evaluate(()=>{window.release();return window.late;}),'identity_changed');
  await open(a,'guest-1');
  assert.equal((await a.evaluate(()=>session.read('shared'))).queue.length,1);
  await a.evaluate(async()=>session.flush('shared',async()=>{throw Object.assign(Error('revoked'),{status:403});}));
  const denied=await a.evaluate(()=>session.read('shared'));
  assert.equal(denied.blocked,true);
  assert.equal(denied.state,null);
  assert.deepEqual(denied.blockedIds,['from-a']);
  assert.deepEqual(denied.queue,[]);
  await a.evaluate(async()=>{
    const other=await store.activate('account-2');
    await other.commit('keep',{localRevision:0,operationId:'keep',action:'save',payload:{value:4},state:{value:4},localOnly:true});
    window.session=await store.activate('guest-1');
  });
  assert.equal(await a.evaluate(async()=>{try {await session.eraseLocal({confirmScope:'guest-1'});} catch(e){return e.code;}}),'pending_work');
  assert.equal((await a.evaluate(()=>session.read('trip'))).queue.length,1);
  await a.evaluate(()=>session.eraseLocal({confirmScope:'guest-1',discardPending:true}));
  assert.equal(await a.evaluate(async()=>(await (await store.activate('account-2')).read('keep')).state.value),4);
  assert.equal(await a.evaluate(async()=>(await (await store.activate('guest-1')).read('trip')).state),null);
  await a.evaluate(()=>store.signOut());
  assert.equal(await a.evaluate(async()=>{try {await session.read('library');} catch(e){return e.code;}}),'identity_changed');
  console.log('PASS Chromium IndexedDB: 30-line guest/reopen, two-tab CAS, lost ack, failed write rollback, ordered conflict, identity switch and revocation');
} finally {
  await browser.close();
  await new Promise(resolve=>server.close(resolve));
}
