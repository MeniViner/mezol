// Integrated loopback HTTP, Chromium IndexedDB and real demo Firebase Auth tokens.
// PLAYWRIGHT_MODULE and CHROME_PATH follow the browser harness convention used in this repository.
import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {checkAccountPair} from '../scripts/check-account-pair.mjs';
import {householdClient} from '../sdk/household.mjs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

test('real Chromium contexts recover guest transfer, suppress offline learning and resolve shared picks using Firebase emulators',async t=>{
  const auth=process.env.FIREBASE_AUTH_EMULATOR_HOST, project=process.env.GCLOUD_PROJECT;
  assert.match(auth??'',/^127\.0\.0\.1:\d+$/);
  assert.match(project??'',/^demo-[a-z0-9-]+$/);
  const {chromium,devices}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE):'playwright');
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
  const context=await browser.newContext(devices['iPhone 13']);
  async function open() {
    const page=await context.newPage();
    await page.goto(origin+'/healthz');
    await page.evaluate(async()=>{
      const {openOfflineShopping}=await import('/api/sdk/v1/offline-shopping.mjs');
      const {guestLibrary}=await import('/api/sdk/v1/guest-library.mjs');
      window.guest=await guestLibrary(await openOfflineShopping(),'phone');
    });
    return page;
  }
  let page=await open();
  await page.evaluate(async()=>{
    const items=Array.from({length:30},(_,i)=>({id:'need-'+i,name:'פריט '+i,quantity:1,unit:'piece'}));
    await guest.save('list',{id:'local',name:'שבועי',items},{localRevision:0,operationId:'save'});
    await guest.save('draft',{id:'trip',items:items.slice(0,6)},{localRevision:1,operationId:'draft',activate:true});
    await guest.save('list',{id:'other',name:'לשבת',items:[]},{localRevision:2,operationId:'other-list'});
    await guest.moveItem({sourceListId:'local',targetListId:'other',itemId:'need-0',operationId:'move',localRevision:3});
  });
  await page.close();
  page=await open();
  const moved=await page.evaluate(async()=>{
    const {library,localRevision}=await guest.read();
    await guest.undo({localRevision,operationId:'undo-move'});
    return {sizes:library.lists.map(row=>row.items.length),draft:library.drafts[0].items.length};
  });
  assert.deepEqual(moved,{sizes:[29,1],draft:6});
  const preview=await page.evaluate(target=>guest.review(target,{listIds:['local'],draftIds:['trip'],activateDraft:true}),target);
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
  const partial=await page.evaluate(async()=>{
    const {preview}=await guest.pending();
    try {
      await guest.confirm(preview,async body=>({scope:body.scope,operationId:body.operationId,appliedRevision:body.revision+1,
        mapping:{lists:[],drafts:[],purchases:[],preferences:[]}}));
    } catch(e) {return {error:e.code,recorded:(await guest.pending()).ack};}
  });
  assert.deepEqual(partial,{error:'unmatched_migration_receipt',recorded:null});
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
    settings:{learning:true,personalization:true,measurement:true}});
  assert.equal(consent.status,200);
  const measured=await api('account/v1/measure-journey',alice,{
    scope:target.scope,revision:consent.data.revision,operationId:'consume-metrics',
    consentRevision:1,journey:'first-list',durationMs:25000,clarifications:1,completed:true,
  });
  assert.equal(measured.status,200);
  await page.evaluate(async({token,scope})=>{
    const {openOfflineShopping}=await import('/api/sdk/v1/offline-shopping.mjs');
    const {offlineAccount}=await import('/api/sdk/v1/account-sync.mjs');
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
    const {localRevision,state}=await privateAccount.read();
    await privateAccount.enqueue('consents',{settings:{learning:false,measurement:false}},{localRevision,operationId:'offline-disable'});
    const {profile}=(await privateAccount.read()).state;
    return {value:profile.consents.learning,suggestions:await privateAccount.suggestions(),
      before:state.profile.measurementWeeks.length,remaining:profile.measurements.length,hasWeeks:'measurementWeeks' in profile};
  });
  assert.deepEqual(disabled,{value:false,suggestions:[],before:1,remaining:0,hasWeeks:false});
  await context.setOffline(false);
  assert.equal((await page.evaluate(()=>privateAccount.synchronize())).status,'synced');
  assert.equal((await api('account/v1/profile',alice)).data.profile.consents.learning,false);

  // A second device edits branch preferences while the first is offline.
  const live=(await api('account/v1/profile',alice)).data;
  await context.setOffline(true);
  await page.evaluate(async()=>{
    const {localRevision}=await privateAccount.read();
    await privateAccount.enqueue('consents',{settings:{personalization:false}},{localRevision,operationId:'offline-personalization'});
  });
  assert.equal((await api('account/v1/stores',alice,{revision:live.revision,operationId:'remote-exclusion',
    scope:live.scope,stores:[{storeId:'a',role:'excluded'},{storeId:'a',role:'primary',contextRef:'home'}]})).status,200);
  await context.setOffline(false);
  assert.equal((await page.evaluate(()=>privateAccount.synchronize())).status,'conflict');
  const resolved=await page.evaluate(async()=>{
    const record=await privateAccount.read(), fresh=await privateAccount.review();
    const choice={localRevision:record.localRevision,operationId:'offline-personalization',
      replacement:{action:'consents',input:{settings:{personalization:false}},operationId:'reviewed-personalization'}};
    let stale;
    try {await privateAccount.resolve({...choice,remoteRevision:fresh.revision-1});} catch(e) {stale=e.code;}
    await privateAccount.resolve({...choice,remoteRevision:fresh.revision});
    const sync=await privateAccount.synchronize();
    const basket={store_ids:['a','b'],lines:[{locked_store_id:'a'}]};
    const blocked=await privateAccount.planStores(basket,{contextRef:'home'});
    const allowed=await privateAccount.planStores(basket,{contextRef:'home',allowForThisTrip:['a']});
    const later=await privateAccount.planStores({...basket,lines:[]},{contextRef:'home'});
    return {stale,status:sync.status,blocked:blocked.reason,allowed:allowed.request.store_ids,later:later.request.store_ids};
  });
  assert.deepEqual(resolved,{stale:'refresh_conflict',status:'synced',blocked:'excluded_locked_store',allowed:['a','b'],later:['b']});
  assert.equal((await api('account/v1/profile',alice)).data.profile.consents.personalization,false);

  const firestore=process.env.FIRESTORE_EMULATOR_HOST;
  assert.match(firestore??'',/^127\.0\.0\.1:\d+$/);
  const homeId='home-'+randomUUID(),listId='shared',sessionId='s',visitId='a';
  const bind=user=>householdClient({project,emulatorHost:firestore,getIdentity:async()=>({uid:user.localId,idToken:user.idToken})})(user.localId,homeId);
  const owner=bind(alice), member=bind(bob);
  // A member joins with both a saved private list and an active personal shop.
  const base=(await api('account/v1/profile',bob)).data;
  const privateName='רשימת בוב פרטית';
  assert.equal((await api('lists/v1/save-list',bob,{revision:base.revision,operationId:'private-save',
    listId:'private',name:privateName,items:[{id:'milk',name:'חלב'}]})).status,200);
  const basket={sessionId:'private-trip',revision:0,basket:{settings:{stores:[{id:'north',region:'demo'}]},
    changes:[{id:'milk',name:'חלב',productId:null,quantity:2,unit:'package'}]}};
  const previewTrip=await api('purchases/v1/preview',bob,basket);
  assert.equal(previewTrip.status,200);
  const confirmed=await api('purchases/v1/confirm',bob,{...basket,operationId:'private-start',token:previewTrip.data.token});
  assert.equal(confirmed.status,200);
  const privateSession='purchases/v1/session?sessionId=private-trip';
  const beforeJoin=await api(privateSession,bob);
  assert.equal(beforeJoin.status,200);
  await owner.createHome('קנייה משותפת');
  const invitation=await owner.invite(bob.localId,'member',new Date(Date.now()+600_000).toISOString());
  await member.accept(invitation.data.issuedAt);
  const memberExport=(await api('account/v1/export',bob)).data;
  assert.deepEqual(memberExport.lists.map(row=>row.name),[privateName]);
  for (const secret of [alice.localId,alice.idToken,bob.idToken,'שבועי','emulator-only-integration'])
    assert.ok(!JSON.stringify(memberExport).includes(secret));
  assert.deepEqual(await api(privateSession,bob),beforeJoin);
  assert.equal((await api(privateSession,alice)).status,404);
  assert.equal((await api('lists/v1/list?id=private',alice)).status,404);
  assert.deepEqual((await owner.ownedLists({size:10})).rows,[]);
  await owner.createList(listId,'בבית');
  await owner.putItem(listId,'milk',{name:'חלב',quantity:2,unit:'package',revision:0,operationId:'make-milk'});
  await owner.createSession(listId,sessionId);
  const remote=owner.visit(listId,sessionId,visitId);
  await remote.create('store-a');await remote.assign(bob.localId);
  const secondBrowser=await browser.newContext(devices['Pixel 7']);
  async function shopper(ctx,user) {
    const tab=await ctx.newPage();
    await tab.goto(origin+'/healthz');
    const {scope}=(await api('account/v1/profile',user)).data;
    await tab.evaluate(async settings=>{
      const {scope,project,firestore,identity,homeId,listId,sessionId,visitId}=settings;
      const {openOfflineShopping}=await import('/api/sdk/v1/offline-shopping.mjs');
      const {householdClient}=await import('/api/sdk/v1/household.mjs');
      const {offlineVisit}=await import('/api/sdk/v1/visit-sync.mjs');
      const auth=householdClient({project,emulatorHost:firestore,getIdentity:async()=>identity,
        async fetcher(url,options) {
          // The connection stays down through the immediate receipt lookup.
          if (window.dropVisitAck===null) throw new TypeError('disconnected');
          const response=await fetch(url,options);
          if (window.dropVisitAck && response.ok && url.endsWith(':commit') &&
              JSON.parse(options.body).writes.some(w=>w.update?.name.endsWith('/operations/'+window.dropVisitAck))) {
            window.dropVisitAck=null;
            throw new TypeError('lost visit acknowledgement');
          }
          return response;
        }});
      const home=auth(identity.uid,homeId);
      const local=await (await openOfflineShopping()).activate(scope);
      window.probe=challenge=>auth(identity.uid).probe({challenge,device:local});
      window.visit=await offlineVisit(local,home,
        {actorUid:identity.uid,homeId,listId,sessionId,visitId});
      await visit.refresh();
    },{scope,project,firestore,identity:{uid:user.localId,idToken:user.idToken},homeId,listId,sessionId,visitId});
    return tab;
  }
  const first=await shopper(context,alice);
  let second=await shopper(secondBrowser,bob);
  const challenge=randomBytes(32).toString('hex');
  const env={MEZOL_FIREBASE_AUTH_PROJECT:project,MEZOL_PUBLIC_ORIGIN:origin,MEZOL_PAIR_CHALLENGE:challenge,
    MEZOL_FIREBASE_TEST_UID_SHA256:users.map(u=>createHash('sha256').update(u.localId).digest('hex')).join(',')};
  const probes=await Promise.all([first,second].map(tab=>tab.evaluate(ch=>probe(ch),challenge)));
  for (const user of users) {
    assert.ok(!JSON.stringify(probes).includes(user.idToken));
    assert.ok(!JSON.stringify(probes).includes(user.localId));
  }
  assert.deepEqual(checkAccountPair(probes,env),{status:'pair_preflight_passed',environment:'emulator',
    accounts:2,installations:2,physicalDevicesVerified:false,fieldJourneyVerified:false});
  assert.throws(()=>checkAccountPair([probes[0],probes[0]],env),/duplicate_identity/);
  assert.throws(()=>checkAccountPair([probes[0],{...probes[1],installation:probes[0].installation}],env),/same_scope/);
  assert.throws(()=>checkAccountPair(probes,env,Date.now()+16*60_000),/stale_or_future/);
  assert.throws(()=>checkAccountPair(probes,{...env,MEZOL_PAIR_CHALLENGE:'1'.repeat(64)}),/target_changed/);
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
  assert.deepEqual(await first.evaluate(async()=>{
    window.dropVisitAck='alice-two';
    const result=await visit.synchronize();
    const dropped=window.dropVisitAck;
    delete window.dropVisitAck;
    return [dropped,result.status,(await visit.read()).queue.length];
  }),[null,'retryable',1]);
  assert.equal((await remote.read()).data.revision,1);
  assert.equal((await first.evaluate(()=>visit.synchronize())).status,'synced');
  assert.equal((await remote.read()).data.revision,1);
  assert.equal((await remote.pick('milk')).data.quantity,2);
  assert.deepEqual((await remote.activity(0)).operations.map(op=>op.operationId),['alice-two']);
  assert.equal(await first.evaluate(async()=>(await visit.read()).queue.length),0);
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
  // Acknowledged partial edits can be undone after a reload. An excess still
  // needs its own confirmation, and the compensating event retains the same base.
  await pick(second,'reduce-count');
  assert.equal((await second.evaluate(()=>visit.synchronize())).status,'synced');
  await second.close();
  second=await shopper(secondBrowser,bob);
  const reopened=await second.evaluate(ch=>probe(ch),challenge);
  assert.equal(reopened.installation,probes[1].installation);
  await secondBrowser.setOffline(true);
  const rejected=await second.evaluate(async()=>{
    const {localRevision}=await visit.read();
    try {await visit.undo({localRevision,undoOf:'reduce-count',operationId:'undo-count'});} catch(e){return e.code;}
  });
  assert.equal(rejected,'confirm_prior_overage');
  await second.evaluate(async()=>{
    const {localRevision}=await visit.read();
    await visit.undo({localRevision,undoOf:'reduce-count',operationId:'undo-count',excessConfirmed:true});
  });
  await secondBrowser.setOffline(false);
  assert.equal((await second.evaluate(()=>visit.synchronize())).status,'synced');
  assert.equal((await remote.pick('milk')).data.quantity,4);
  // A removed then reinvited collector cannot silently replay a previous
  // generation's offline command even if checkout and list versions still match.
  await secondBrowser.setOffline(true);
  await pick(second,'old-grant');
  await owner.revoke(bob.localId);
  const next=await owner.invite(bob.localId,'member',new Date(Date.now()+600_000).toISOString());
  await member.accept(next.data.issuedAt);
  await remote.assign(bob.localId);
  await secondBrowser.setOffline(false);
  assert.equal((await second.evaluate(()=>visit.synchronize())).status,'permission_denied');
  const revoked=await second.evaluate(()=>visit.read());
  assert.deepEqual(revoked.blockedIds,['old-grant']);
  assert.equal(revoked.state,null);
  assert.equal((await remote.pick('milk')).data.quantity,4);
  await second.evaluate(()=>visit.reauthorize());
  await pick(second,'counted-two');
  await second.evaluate(async()=>{
    const local=await visit.read();
    await visit.enqueue({kind:'close',operationId:'store-payment',revision:local.state.visit.revision,paidCents:1500},local.localRevision);
  });
  assert.equal((await second.evaluate(()=>visit.synchronize())).status,'synced');
  assert.equal((await remote.pick('milk')).data.quantity,2);
  assert.equal((await remote.read()).data.paidCents,1500);
  assert.equal(await second.evaluate(async()=>{
    const {localRevision}=await visit.read();
    try {await visit.undo({localRevision,operationId:'too-late',undoOf:'counted-two'});} catch(e){return e.code;}
  }),'review_current_pick');
  await owner.revoke(bob.localId);
  const blocked=await second.evaluate(async()=>{
    try {await visit.refresh();} catch(e) {if(e.status!==403) throw e;}
    return visit.read();
  });
  assert.equal(blocked.blocked,true);assert.equal(blocked.state,null);
});
