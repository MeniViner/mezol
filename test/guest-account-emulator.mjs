// Integrated loopback HTTP, Chromium IndexedDB and real demo Firebase Auth tokens.
// PLAYWRIGHT_MODULE and CHROME_PATH follow the browser harness convention used in this repository.
import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {householdClient} from '../sdk/household.mjs';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

test('real Chromium contexts recover guest transfer, suppress offline learning and resolve shared picks using Firebase emulators',async t=>{
  const auth=process.env.FIREBASE_AUTH_EMULATOR_HOST, project=process.env.GCLOUD_PROJECT;
  assert.match(auth??'',/^127\.0\.0\.1:\d+$/);
  assert.match(project??'',/^demo-[a-z0-9-]+$/);
  const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE):'playwright');
  const users=await Promise.all([1,2].map(async()=>{
    const r=await fetch('http://'+auth+'/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({returnSecureToken:true})});
    assert.equal(r.status,200);
    return r.json();
  }));
  const dir=await mkdtemp(path.join(tmpdir(),'mz-auth-guest-'));
  Object.assign(process.env,{MEZOL_FIREBASE_AUTH_PROJECT:project,MEZOL_FIREBASE_USE_AUTH_EMULATOR:'1',NODE_ENV:'test',
    HOST:'127.0.0.1',DATA_DIR:dir,UPSTASH_REDIS_REST_URL:'',MEZOL_NATIONAL_SHOPPING:'0',
    SESSION_SECRET:'emulator-only-integration',INVITE_CODE:''});
  const original=http.Server.prototype.listen;
  let server,listening;
  const ready=new Promise(resolve=>{listening=resolve;});
  t.mock.method(http.Server.prototype,'listen',function(){
    server=this;return original.call(this,0,'127.0.0.1',listening);
  });
  await import(process.env.MEZOL_TEST_SERVER_ENTRY?pathToFileURL(process.env.MEZOL_TEST_SERVER_ENTRY):'../server.mjs');
  await ready;
  t.after(async()=>{
    server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true});
  });
  const origin='http://127.0.0.1:'+server.address().port;
  const api=async(path,user,body)=>{
    const r=await fetch(origin+'/api/'+path,{method:body?'POST':'GET',headers:{
      ...(user && {authorization:'Bearer '+user.idToken}),'content-type':'application/json'},...(body && {body:JSON.stringify(body)})});
    return {status:r.status,data:(await r.json()).data};
  };
  const [alice,bob]=users;
  assert.equal((await api('account/v1/export')).status,401);
  assert.equal((await api('lists/v1/save-list',alice,{revision:0,operationId:'existing',listId:'existing',name:'שבועי',items:[]})).status,200);
  const target=(await api('account/v1/profile',alice)).data;
  assert.match(target.scope,/^[a-f0-9]{64}$/);
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
  t.after(()=>browser.close());
  const context=await browser.newContext();
  async function modules(ctx) {
    for (const file of ['offline-shopping','guest-library','visit-sync','household','account-sync']) {
      const source=await readFile(new URL('../sdk/'+file+'.mjs',import.meta.url));
      await ctx.route(origin+'/sdk/'+file+'.mjs',route=>route.fulfill({contentType:'text/javascript',body:source}));
    }
  }
  await modules(context);
  async function open() {
    const page=await context.newPage();
    await page.goto(origin+'/healthz');
    await page.evaluate(async()=>{
      const {openOfflineShopping}=await import('/sdk/offline-shopping.mjs');
      const {guestLibrary}=await import('/sdk/guest-library.mjs');
      window.guest=await guestLibrary(await openOfflineShopping(),'phone');
    });
    return page;
  }
  let page=await open();
  const preview=await page.evaluate(async target=>{
    const items=Array.from({length:30},(_,i)=>({id:'need-'+i,name:'פריט '+i,quantity:1,unit:'piece'}));
    await guest.save('list',{id:'local',name:'שבועי',items},{localRevision:0,operationId:'save'});
    await guest.save('draft',{id:'trip',items:items.slice(0,6)},{localRevision:1,operationId:'draft',activate:true});
    return guest.review(target,{listIds:['local'],draftIds:['trip'],activateDraft:true});
  },target);
  assert.equal((await api('account/v1/import-guest',bob,preview.request)).status,409);
  const lost=await page.evaluate(async({preview,token})=>{
    try {
      await guest.confirm(preview,async body=>{
        const response=await fetch('/api/account/v1/import-guest',{method:'POST',headers:{
          authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)});
        if (!response.ok) throw Error('HTTP '+response.status);
        throw Error('simulated lost response after commit');
      });
    } catch(e) {return e.message;}
  },{preview,token:alice.idToken});
  assert.equal(lost,'simulated lost response after commit');
  await page.close();
  page=await open();
  const recovered=await page.evaluate(async token=>{
    const pending=await guest.pending();
    const ack=await guest.confirm(pending.preview,async body=>{
      const response=await fetch('/api/account/v1/import-guest',{method:'POST',headers:{
        authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)});
      if (!response.ok) throw Error('HTTP '+response.status);
      return (await response.json()).data;
    });
    return {ack,local:(await guest.read()).library.lists[0].items.length,pending:(await guest.pending()).ack};
  },alice.idToken);
  assert.equal(recovered.local,30);
  assert.equal(recovered.ack.replayed,true);assert.deepEqual(recovered.pending,recovered.ack);
  const exported=(await api('account/v1/export',alice)).data;
  assert.deepEqual(exported.lists.map(l=>l.name),['שבועי','שבועי']);
  assert.equal(exported.lists[1].items.length,30);
  assert.equal(exported.drafts[0].items.length,6);
  assert.equal(exported.activeDraftId,recovered.ack.mapping.drafts[0].targetId);
  assert.deepEqual((await api('account/v1/export',bob)).data.lists,[]);

  const consent=await api('account/v1/consents',alice,{scope:target.scope,revision:exported.revision,operationId:'consent',
    settings:{learning:true,personalization:true}});
  assert.equal(consent.status,200);
  await page.evaluate(async({token,scope})=>{
    const {openOfflineShopping}=await import('/sdk/offline-shopping.mjs');
    const {offlineAccount}=await import('/sdk/account-sync.mjs');
    const store=await openOfflineShopping();
    const request=async(path,body)=>{
      const r=await fetch(path,{method:body?'POST':'GET',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
        ...(body && {body:JSON.stringify(body)})});
      if (!r.ok) throw Object.assign(Error('HTTP '+r.status),{status:r.status});
      return (await r.json()).data;
    };
    window.privateAccount=offlineAccount(await store.activate(scope),request);
    await privateAccount.refresh();
  },{token:alice.idToken,scope:target.scope});
  await context.setOffline(true);
  const disabled=await page.evaluate(async()=>{
    const {localRevision}=await privateAccount.read();
    await privateAccount.enqueue('consents',{settings:{learning:false}},{localRevision,operationId:'offline-disable'});
    return {value:(await privateAccount.read()).state.profile.consents.learning,suggestions:await privateAccount.suggestions()};
  });
  assert.deepEqual(disabled,{value:false,suggestions:[]});
  await context.setOffline(false);
  assert.equal((await page.evaluate(()=>privateAccount.synchronize())).status,'synced');
  assert.equal((await api('account/v1/profile',alice)).data.profile.consents.learning,false);

  const firestore=process.env.FIRESTORE_EMULATOR_HOST;
  assert.match(firestore??'',/^127\.0\.0\.1:\d+$/);
  const homeId='home-'+randomUUID(),listId='shared',sessionId='s',visitId='a';
  const bind=user=>householdClient({project,emulatorHost:firestore,getIdentity:async()=>({uid:user.localId,idToken:user.idToken})})(user.localId,homeId);
  const owner=bind(alice), member=bind(bob);
  await owner.createHome('קנייה משותפת');
  const invitation=await owner.invite(bob.localId,'member',new Date(Date.now()+600_000).toISOString());
  await member.accept(invitation.data.issuedAt);
  await owner.createList(listId,'בבית');
  await owner.putItem(listId,'milk',{name:'חלב',quantity:2,unit:'package',revision:0,operationId:'make-milk'});
  await owner.createSession(listId,sessionId);
  const remote=owner.visit(listId,sessionId,visitId);
  await remote.create('store-a');await remote.assign(bob.localId);
  const secondBrowser=await browser.newContext();await modules(secondBrowser);
  async function shopper(ctx,user) {
    const tab=await ctx.newPage();
    await tab.goto(origin+'/healthz');
    const {scope}=(await api('account/v1/profile',user)).data;
    await tab.evaluate(async settings=>{
      const {scope,project,firestore,identity,homeId,listId,sessionId,visitId}=settings;
      const {openOfflineShopping}=await import('/sdk/offline-shopping.mjs');
      const {householdClient}=await import('/sdk/household.mjs');
      const {offlineVisit}=await import('/sdk/visit-sync.mjs');
      const home=householdClient({project,emulatorHost:firestore,getIdentity:async()=>identity})(identity.uid,homeId);
      window.visit=await offlineVisit(await (await openOfflineShopping()).activate(scope),home,
        {actorUid:identity.uid,homeId,listId,sessionId,visitId});
      await visit.refresh();
    },{scope,project,firestore,identity:{uid:user.localId,idToken:user.idToken},homeId,listId,sessionId,visitId});
    return tab;
  }
  const first=await shopper(context,alice);
  let second=await shopper(secondBrowser,bob);
  async function pick(tab,opId) {
    return tab.evaluate(async op=>{
      const saved=await visit.read();
      await visit.enqueue({kind:'pick',operationId:op,revision:saved.state.visit.revision,needId:'milk',needRevision:1,quantity:2},saved.localRevision);
    },opId);
  }
  await Promise.all([context.setOffline(true),secondBrowser.setOffline(true)]);
  await Promise.all([pick(first,'alice-two'),pick(second,'bob-two')]);
  await second.close();
  await context.setOffline(false);
  assert.equal((await first.evaluate(()=>visit.synchronize())).status,'synced');
  await secondBrowser.setOffline(false);
  second=await shopper(secondBrowser,bob);
  assert.equal((await second.evaluate(()=>visit.synchronize())).status,'conflict');
  await second.evaluate(async()=>{
    const local=await visit.read(), current=await visit.review();
    await visit.resolve({localRevision:local.localRevision,operationId:'bob-two',remoteRevision:current.visit.revision,
      replacement:{kind:'pick',operationId:'confirmed-four',revision:current.visit.revision,needId:'milk',needRevision:1,quantity:4,excessConfirmed:true}});
  });
  assert.equal((await second.evaluate(()=>visit.synchronize())).status,'synced');
  assert.equal((await remote.pick('milk')).data.quantity,4);
  await pick(second,'counted-two');
  await second.evaluate(async()=>{
    const local=await visit.read();
    await visit.enqueue({kind:'close',operationId:'store-payment',revision:local.state.visit.revision,paidCents:1500},local.localRevision);
  });
  assert.equal((await second.evaluate(()=>visit.synchronize())).status,'synced');
  assert.equal((await remote.pick('milk')).data.quantity,2);
  assert.equal((await remote.read()).data.paidCents,1500);
  await owner.revoke(bob.localId);
  const blocked=await second.evaluate(async()=>{
    try {await visit.refresh();} catch(e) {if(e.status!==403) throw e;}
    return visit.read();
  });
  assert.equal(blocked.blocked,true);assert.equal(blocked.state,null);
});
