// Integration uses Firebase Auth tokens and ordinary Firestore requests against a demo project.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {householdClient} from '../sdk/household.mjs';

const project=process.env.GCLOUD_PROJECT, firestore=process.env.FIRESTORE_EMULATOR_HOST, auth=process.env.FIREBASE_AUTH_EMULATOR_HOST;
assert.match(project??'',/^demo-[a-z0-9-]+$/);
for (const host of [firestore,auth]) assert.match(host??'',/^127\.0\.0\.1:\d+$/);
async function actor() {
  const res=await fetch('http://'+auth+'/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({returnSecureToken:true})});
  assert.equal(res.status,200);
  const {localId:uid,idToken}=await res.json();
  return {uid,idToken,bind:householdClient({project,emulatorHost:firestore,getIdentity:async()=>({uid,idToken})})};
}
const denied=error=>error.status===403;
const conflict=error=>error.status===409;

test('scoped list access, concurrent offline picks, explicit overage and immutable payment',async()=>{
  const [owner,member,guest,outside]=await Promise.all([actor(),actor(),actor(),actor()]);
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
  assert.equal(both.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(both.find(r=>r.status==='rejected').reason.status,409);
  const winner=both[0].status==='fulfilled'?[ov,first]:[mv,second];
  assert.equal((await winner[0].mutate(winner[1])).revision,1);
  assert.equal((await ov.pick('milk')).data.quantity,2);
  await assert.rejects(ov.mutate(pick('unchecked',1,4)),denied);
  await ov.mutate(pick('count-four',1,4,true));
  assert.equal((await mv.pick('milk')).data.quantity,4);
  assert.equal((await ov.read()).data.collectedLines,1);
  await ov.mutate(pick('count-two',2,2));
  await ov.mutate({kind:'close',operationId:'paid',revision:3,paidCents:1500});
  await assert.rejects(mv.mutate(pick('late',0,2)),conflict);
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
  await assert.rejects(secondVisit.mutate({kind:'close',operationId:'empty-paid',revision:0,paidCents:100}),denied);
  await secondVisit.mutate({kind:'close',operationId:'unknown',revision:0,paidCents:null});
  assert.equal((await secondVisit.read()).data.paidCents,null);
  await o.revoke(member.uid);
  await assert.rejects(mv.read(),denied);
  await assert.rejects(mv.mutate(pick('after-revoke',4,1)),denied);
  const fresh=await o.invite(member.uid,'member',new Date(Date.now()+600_000).toISOString());
  await m.accept(fresh.data.issuedAt);
  await assert.rejects(m.readList(list),denied);
  await o.grantList(list,member.uid,'edit');
  assert.equal((await mv.read()).data.paidCents,1500);
});
