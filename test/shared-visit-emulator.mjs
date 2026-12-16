// Integration uses Firebase Auth tokens and ordinary Firestore requests against a demo project.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {householdClient} from '../sdk/household.mjs';

const project=process.env.GCLOUD_PROJECT, firestore=process.env.FIRESTORE_EMULATOR_HOST, auth=process.env.FIREBASE_AUTH_EMULATOR_HOST;
assert.match(project??'',/^demo-[a-z0-9-]+$/);
for (const host of [firestore,auth]) assert.match(host??'',/^127\.0\.0\.1:\d+$/);
async function actor(abortOnce, transport=fetch) {
  const res=await fetch('http://'+auth+'/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({returnSecureToken:true})});
  assert.equal(res.status,200);
  const {localId:uid,idToken}=await res.json();
  let aborted=false;
  const fetcher=async(url,options)=>{
    if (options.method==='POST' && JSON.parse(options.body).structuredQuery) {
      assert.ok(new URL(url).pathname.endsWith(':runQuery'), 'Firestore RPC separators must stay literal');
    }
    if (abortOnce && !aborted && url.endsWith(':commit') &&
        JSON.parse(options.body).writes.some(write=>write.update?.name.endsWith('/operations/'+abortOnce))) {
      aborted=true;
      return Response.json({error:{status:'ABORTED'}},{status:409});
    }
    return transport(url,options);
  };
  return {uid,idToken,didAbort:()=>aborted,
    bind:householdClient({project,emulatorHost:firestore,getIdentity:async()=>({uid,idToken}),fetcher})};
}
const denied=error=>error.status===403;
const conflict=error=>error.status===409;

test('scoped list access, concurrent offline picks, explicit overage and immutable payment',async()=>{
  const [owner,member,guest,outside]=await Promise.all([actor('one'),actor('two'),actor(),actor()]);
  const home='home-'+randomUUID(), list='private', session='weekly', visitId='store-a';
  const [o,m,g,x]=[owner,member,guest,outside].map(a=>a.bind(a.uid,home));
  await o.createHome('בדיקה');
  await o.createHome('בדיקה');
  await o.createList(list,'קניות','restricted');
  await o.createList('other','אישית','restricted');
  for (const [user,client,role] of [[member,m,'member'],[guest,g,'guest']]) {
    const expiration=new Date(Date.now()+600_000).toISOString();
    const invitation=await o.invite(user.uid,role,expiration);
    await o.invite(user.uid,role,expiration);
    await assert.rejects(client.readList(list),denied);
    await client.accept(invitation.data.issuedAt);
    await client.accept(invitation.data.issuedAt);
  }
  await assert.rejects(g.readList(list),denied);
  await o.grantList(list,member.uid,'edit');
  await o.grantList(list,guest.uid,'read');
  assert.equal((await g.readList(list)).data.name,'קניות');
  assert.deepEqual((await g.scopedLists()).rows.map(row=>row.id),[list]);
  const firstPage=await o.ownedLists({size:1});
  const lastPage=await o.ownedLists({size:1,cursor:firstPage.nextCursor});
  assert.deepEqual([...firstPage.rows,...lastPage.rows].map(row=>row.id),['other',list]);
  const homePreference={targetId:'milk',attribute:'package',kind:'preferred',value:'ליטר',revision:0,operationId:'set'};
  await o.setPreference('milk',homePreference);
  assert.equal((await m.preferences()).rows[0].value,'ליטר');
  await assert.rejects(g.preferences(),denied);
  await assert.rejects(m.setPreference('another',homePreference),denied);
  await assert.rejects(g.readList('other'),denied);
  const limited=await actor();
  const scoped=limited.bind(limited.uid,home);
  const expiry=new Date(Date.now()+600_000).toISOString();
  await scoped.accept((await o.invite(limited.uid,'limited',expiry)).data.issuedAt);
  await o.grantList(list,limited.uid,'read');
  assert.equal((await scoped.readList(list)).data.name,'קניות');
  await assert.rejects(scoped.readList('other'),denied);
  await assert.rejects(scoped.invite(outside.uid,'member',expiry),denied);
  await assert.rejects(x.readList(list),denied);
  const base={name:'חלב',quantity:2,unit:'package',revision:0,operationId:'need-1'};
  await assert.rejects(g.putItem(list,'milk',base),denied);
  await m.putItem(list,'milk',base);
  await m.putItem(list,'milk',base);
  await assert.rejects(o.putItem(list,'milk',{...base,quantity:3}),conflict);
  await o.createSession(list,session);
  const v=client=>client.visit(list,session,visitId);
  const ov=v(o), mv=v(m), gv=v(g);
  await ov.create('store-a');
  const pick=(operationId,revision,quantity,extra=false)=>({kind:'pick',operationId,revision,quantity,
    needId:'milk',needRevision:1,excessConfirmed:extra});
  await assert.rejects(mv.mutate(pick('unassigned',0,2)),denied);
  await assert.rejects(gv.mutate(pick('viewer',0,1)),denied);
  await ov.assign(member.uid);
  const first=pick('one',0,2), second=pick('two',0,2);
  const both=await Promise.allSettled([ov.mutate(first),mv.mutate(second)]);
  const outcomes=both.map(result=>result.status==='fulfilled' ? 'applied' :
    {status:result.reason?.status,code:result.reason?.code,message:result.reason?.message});
  assert.equal(both.filter(r=>r.status==='fulfilled').length,1,JSON.stringify(outcomes));
  assert.ok(owner.didAbort() || member.didAbort(), 'At least one contender retried an aborted commit');
  assert.equal(both.find(r=>r.status==='rejected').reason.status,409,JSON.stringify(outcomes));
  const winner=both[0].status==='fulfilled'?[ov,first]:[mv,second];
  assert.equal((await winner[0].mutate(winner[1])).revision,1);
  assert.equal((await ov.pick('milk')).data.quantity,2);
  await assert.rejects(ov.mutate(pick('unchecked',1,4)),denied);
  await ov.mutate(pick('count-four',1,4,true));
  assert.equal((await mv.pick('milk')).data.quantity,4);
  assert.equal((await ov.read()).data.collectedLines,1);
  await ov.mutate(pick('count-two',2,2));
  await ov.mutate({kind:'close',operationId:'paid',revision:3,paidCents:1500});
  await assert.rejects(mv.mutate(pick('late',0,1)),conflict);
  assert.equal((await mv.pick('milk')).data.quantity,2);
  assert.equal((await mv.read()).data.revision,4);
  assert.equal((await ov.read()).data.paidCents,1500);
  // Use the owner's authenticated document endpoint directly to exercise the stored rule boundary.
  const root='http://'+firestore+'/v1/projects/'+project+'/databases/(default)/documents/sharedHouseholds/'+home+
    '/lists/'+list+'/sessions/'+session+'/visits/'+visitId;
  async function directChange(suffix,patch) {
    const headers={authorization:'Bearer '+owner.idToken,'content-type':'application/json'};
    const current=await fetch(root+suffix,{headers});
    assert.equal(current.status,200);
    const {fields}=await current.json();
    const response=await fetch(root+suffix,{method:'PATCH',headers,body:JSON.stringify({fields:{...fields,...patch}})});
    return response.status;
  }
  assert.equal(await directChange('',{paidCents:{integerValue:'1700'}}),403);
  assert.equal(await directChange('/picks/milk',{quantity:{integerValue:'3'}}),403);
  assert.equal(await directChange('/operations/paid',{paidCents:{integerValue:'1700'}}),403);
  const events=await mv.activity(1,2);
  assert.deepEqual(events.operations.map(e=>e.visitRevision),[2,3]);assert.equal(events.hasMore,true);
  assert.equal((await mv.activity(3)).operations[0].kind,'close');
  assert.equal((await ov.pick('milk')).data.quantity,2);
  await o.putItem(list,'milk',{...base,name:'שם אחר',revision:1,quantity:5,operationId:'changed'});
  assert.equal((await m.putItem(list,'milk',base)).replayed,true);
  assert.equal((await m.item(list,'milk')).data.quantity,5);
  assert.equal((await ov.picks()).rows[0].requestedQuantity,2);
  assert.equal((await ov.picks()).rows[0].name,'חלב');
  assert.equal((await winner[0].mutate(winner[1])).revision,1);
  await assert.rejects(winner[0].mutate({...winner[1],quantity:1}),conflict);
  const secondVisit=o.visit(list,session,'b');
  await secondVisit.create('store-b');
  await assert.rejects(o.reviewRemainder(list,session),conflict);
  await assert.rejects(secondVisit.mutate({kind:'close',operationId:'empty-paid',revision:0,paidCents:100}),denied);
  await secondVisit.mutate({kind:'close',operationId:'unknown',revision:0,paidCents:null});
  assert.equal((await secondVisit.read()).data.paidCents,null);
  const complete=await o.reviewRemainder(list,session);
  assert.equal(complete.paidCents,null);
  assert.equal(complete.lines[0].requested,2);
  assert.equal(complete.lines[0].remaining,0);
  await assert.rejects(o.carryRemainder(complete,'milk','other','carry-bought'),conflict);
  await o.createSession(list,'partial');
  const partial=o.visit(list,'partial','c');
  await partial.create('store-c');
  await partial.mutate({...pick('first-half',0,2),needRevision:2});
  await partial.mutate({kind:'close',operationId:'paid-part',revision:1,paidCents:1500});
  const review=await o.reviewRemainder(list,'partial');
  assert.deepEqual(review.lines.map(row=>[row.requested,row.collected,row.remaining]),[[5,2,3]]);
  await assert.rejects(o.carryRemainder({...review,lines:[]},'milk','other','wrong'),conflict);
  await assert.rejects(o.carryRemainder(review,'milk',list,'overwrite'),conflict);
  await o.carryRemainder(review,'milk','other','rest');
  assert.equal((await o.carryRemainder(review,'milk','other','rest')).replayed,true);
  await assert.rejects(o.carryRemainder(review,'milk','other','rest-again'),conflict);
  assert.equal((await o.items('other')).rows[0].quantity,3);
  assert.equal((await o.item(list,'milk')).data.quantity,5);
  assert.equal((await partial.read()).data.paidCents,1500);
  await o.revoke(member.uid);
  await assert.rejects(m.reviewRemainder(list,'partial'),denied);
  await assert.rejects(mv.read(),denied);
  await assert.rejects(mv.mutate(pick('after-revoke',4,1)),denied);
  const fresh=await o.invite(member.uid,'member',new Date(Date.now()+600_000).toISOString());
  await m.accept(fresh.data.issuedAt);
  await assert.rejects(m.readList(list),denied);
  await o.grantList(list,member.uid,'edit');
  assert.equal((await mv.read()).data.paidCents,1500);
});

// This suite is serialized in the Auth/Firestore job. The policy is replaced only
// on the numeric loopback demo emulator and restored even on a failed assertion.
test('the isolated policy permits only the approved pair, including direct Firestore requests',async()=>{
  const {cohortConfiguration}=await import('../scripts/stage-accounts.mjs');
  const {readFile}=await import('node:fs/promises');
  const [a,b,c]=await Promise.all([actor(),actor(),actor()]);
  const policy=cohortConfiguration({project:'mezol-review',webApiKey:'local-policy-fixture-only',uids:[a.uid,b.uid]});
  const source=await readFile(new URL('../firestore.rules',import.meta.url),'utf8');
  async function install(content) {
    const response=await fetch('http://'+firestore+'/emulator/v1/projects/'+project+':securityRules',{
      method:'PUT',redirect:'error',signal:AbortSignal.timeout(10000),headers:{'content-type':'application/json'},
      body:JSON.stringify({ignore_errors:false,rules:{files:[{name:'firestore.rules',content}]}})});
    assert.equal(response.status,200);
    const result=await response.json();
    assert.equal((result.issues??[]).filter(issue=>issue.severity==='ERROR').length,0);
  }
  const freshHome=actor=>actor.bind(actor.uid,'guard-'+randomUUID()).createHome('בדיקת הרשאה');
  try {
    await install(policy.rules);
    await Promise.all([freshHome(a),freshHome(b)]);
    await assert.rejects(freshHome(c),denied);
    const request=user=>fetch('http://'+firestore+'/v1/projects/'+project+
      '/databases/(default)/documents/accountClosures/'+user.uid,{headers:{authorization:'Bearer '+user.idToken}});
    assert.equal((await request(a)).status,404);
    assert.equal((await request(c)).status,403);
  } finally { await install(source); }
  await freshHome(c);
});

for (const [abort,after] of [[false,2],[true,5],[true,0]]) {
test('offline pick reconciles only observed conflicts, abort='+abort+', winner after reads='+after,async()=>{
  const home='home-'+randomUUID(), list='shared', session='weekly', visitId='store-a';
  const pick=(operationId)=>({kind:'pick',operationId,revision:0,quantity:1,needId:'milk',needRevision:1});
  const owner=await actor();
  const o=owner.bind(owner.uid,home);
  const ov=o.visit(list,session,visitId);
  let denied=false, staleReads=0, deniedWrites=0;
  const member=await actor(abort?'queued-member':null,async (url,options)=>{
    if (url.endsWith(':commit') && JSON.parse(options.body).writes.some(write=>
        write.update?.name.endsWith('/operations/queued-member'))) {
      deniedWrites++;
      denied=true;
      return Response.json({error:{status:'PERMISSION_DENIED'}},{status:403});
    }
    if (denied && staleReads<after && url.endsWith('/visits/'+visitId)) {
      staleReads++;
      const stale=await fetch(url,options);
      if (staleReads===after) await ov.mutate(pick('owner-winner'));
      return stale;
    }
    return fetch(url,options);
  });
  const m=member.bind(member.uid,home);
  await o.createHome('סופר לבדיקה');
  await o.createList(list,'קניות','restricted');
  const invitation=await o.invite(member.uid,'member',new Date(Date.now()+600_000).toISOString());
  await m.accept(invitation.data.issuedAt);
  await o.grantList(list,member.uid,'edit');
  await o.putItem(list,'milk',{name:'חלב',quantity:2,unit:'package',revision:0,operationId:'need'});
  await o.createSession(list,session);
  await ov.create('store-a');
  await ov.assign(member.uid);
  await assert.rejects(m.visit(list,session,visitId).mutate(pick('queued-member')),
    error=>after ? error.status===409 && error.code==='visit_changed' :
      error.status===403 && error.code==='PERMISSION_DENIED');
  assert.equal(member.didAbort(),abort);
  assert.ok(denied && staleReads===after);
  assert.equal(deniedWrites,1);
  if (!after) {
    assert.equal((await ov.read()).data.revision,0);
    return;
  }
  assert.equal((await ov.read()).data.revision,1);
  assert.equal((await ov.pick('milk')).data.quantity,1);
});
}
