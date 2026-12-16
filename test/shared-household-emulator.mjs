// Run only with local Firestore and Firebase Auth emulators (see docs/shared-households.md).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

const project = process.env.GCLOUD_PROJECT;
assert.match(project ?? '', /^demo-[a-z0-9-]+$/);
function local(name) {
  const value = process.env[name];
  assert.match(value ?? '', /^127\.0\.0\.1:[1-9][0-9]{0,4}$/);
  return 'http://' + value;
}
const auth = local('FIREBASE_AUTH_EMULATOR_HOST');
const firestore = local('FIRESTORE_EMULATOR_HOST');
const documents = 'projects/' + project + '/databases/(default)/documents';

async function signUp() {
  const r = await fetch(auth + '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key', {
    method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({returnSecureToken:true}),
  });
  assert.equal(r.status, 200);
  return r.json();
}
const string = stringValue => ({stringValue});
const int = integerValue => ({integerValue:String(integerValue)});
const bool = booleanValue => ({booleanValue});
const time = timestampValue => ({timestampValue});
const none = {nullValue:null};
function request(user, resource, method='GET', body) {
  return fetch(firestore + '/v1/' + documents + resource, {
    method, headers:{'content-type':'application/json', ...(user ? {authorization:'Bearer '+user.idToken} : {})},
    body:body ? JSON.stringify(body) : undefined,
  });
}
async function expect(request, status) {
  const response = await request;
  const data = await response.json();
  assert.equal(response.status, status, JSON.stringify(data));
  return data;
}
const get = (u,p) => request(u, '/'+p);
const put = (u,p,fields) => request(u, '/'+p, 'PATCH', {fields});
const del = (u,p) => request(u, '/'+p, 'DELETE');

test('real household members share needs, assigned-shopper progress and revocation across Firebase UIDs', async () => {
  const [owner, member, outside] = await Promise.all([signUp(), signUp(), signUp()]);
  const home = 'sharedHouseholds/h-'+randomUUID();
  const otherHome = 'sharedHouseholds/h-'+randomUUID();
  const trip = home + '/trips/weekly';
  const milk = home + '/needs/milk';
  const pick = trip + '/picks/milk';
  const grant = uid => home + '/members/' + uid;
  const household = u => ({ownerUid:string(u.localId), name:string('קניות הבית')});
  const need = (u,name) => ({name:string(name), addedBy:string(u.localId), quantity:int(3), unit:string('package')});
  const groceries = need(member, 'חלב 3%');
  const assignment = (u,g,revision,closed=false) => ({shopperUid:string(u.localId), shopperGrant:g ?? none, revision:int(revision),closed:bool(closed)});
  const capture = (u,quantity,revision,op,tripRevision=1) => ({pickedBy:string(u.localId), quantity:int(quantity),
    revision:int(revision),operationId:string(op),tripRevision:int(tripRevision)});
  async function invite(by, target, role='member', ttl=600_000) {
    return request(by, ':commit', 'POST', {writes:[{
      update:{name:documents+'/'+grant(target.localId),fields:{state:string('invited'),role:string(role),expiresAt:time(new Date(Date.now()+ttl).toISOString())}},
      updateTransforms:[{fieldPath:'issuedAt',setToServerValue:'REQUEST_TIME'}],
      currentDocument:{exists:false},
    }]});
  }
  async function accept(by, target, invitation) {
    return put(by,grant(target.localId),{...invitation,state:string('active'),acceptedGrantAt:invitation.issuedAt});
  }

  await expect(put(null,home,household(owner)),403);
  await expect(put(member,home,household(owner)),403);
  await expect(put(owner,home,household(owner)),200);
  await expect(put(outside,otherHome,household(outside)),200);
  await expect(get(owner,home),200);
  await expect(get(outside,home),403);
  await expect(get(owner,otherHome+'/needs'),403);
  await expect(put(outside,home+'/needs/bread',need(outside,'לחם')),403);
  // The legacy personal list never appears in shared-home reads.
  const personal='households/'+owner.localId;
  await expect(put(owner,personal,{schema:int(1),revision:int(1),body:string('טיוטה אישית')}),200);
  await expect(get(outside,personal),403);
  await expect(invite(outside,member),403);
  await expect(invite(owner,member,'admin'),403);
  await expect(invite(owner,member,'member',-5000),403);
  await expect(invite(owner,member),200);
  const firstGrant=(await expect(get(member,grant(member.localId)),200)).fields;
  await expect(get(member,home),403);
  await expect(get(member,home+'/needs'),403);
  await expect(get(outside,grant(member.localId)),403);
  const memberTrips='households/'+member.localId+'/trips';
  const history=memberTrips+'/trip-private';
  const receipt={schema:int(1),body:string('פרטי')};
  await expect(put(member,history,receipt),200);
  await expect(accept(outside,member,firstGrant),403);
  await expect(accept(owner,member,firstGrant),403);
  await expect(accept(member,member,{...firstGrant,role:string('viewer')}),403);
  await expect(accept(member,member,firstGrant),200);
  await expect(accept(member,member,firstGrant),200);
  await expect(get(member,home),200);
  await expect(get(member,personal),403);
  assert.deepEqual((await expect(get(member,history),200)).fields,receipt);
  await expect(get(owner,history),403);
  await expect(get(owner,memberTrips),403);
  assert.equal((await expect(get(owner,home+'/members'),200)).documents.length,1);
  await expect(get(member,otherHome),403);
  await expect(get(member,'sharedHouseholds'),403);
  await expect(get(member,home+'/members'),403);
  await expect(get(owner,home+'/members'),200);
  await expect(put(member,milk,need(owner,'חלב')),403);
  await expect(put(member,milk,{...groceries,quantity:int(-1)}),403);
  await expect(put(member,milk,{...groceries,name:string('   ')}),403);
  await expect(put(member,milk,groceries),200);
  await expect(put(member,milk,groceries),200);
  await expect(put(member,milk,need(member,'חלב 1%')),403);
  const sharedRows=await expect(get(owner,home+'/needs'),200);
  assert.equal(sharedRows.documents.length,1);
  assert.deepEqual(sharedRows.documents[0].fields,groceries);
  const ownerTrip=home+'/trips/owner-trip';
  await expect(put(owner,ownerTrip,assignment(owner,none,1)),200);
  const weighed=home+'/needs/chicken';
  await expect(put(member,weighed,{...need(member,'עוף במשקל'),quantity:int(500),unit:string('g')}),200);
  await expect(put(member,ownerTrip+'/picks/chicken',capture(member,630,1,'unassigned')),403);
  await expect(put(owner,ownerTrip+'/picks/chicken',capture(owner,630,1,'weighed')),200);
  assert.equal((await expect(get(member,weighed),200)).fields.quantity.integerValue,'500');
  assert.equal((await expect(get(member,ownerTrip+'/picks/chicken'),200)).fields.quantity.integerValue,'630');
  await expect(put(member,trip,assignment(member,firstGrant.issuedAt,1)),403);
  await expect(put(owner,trip,assignment(outside,none,1)),403);
  await expect(put(owner,trip,assignment(member,firstGrant.issuedAt,1)),200);
  await expect(put(owner,pick,capture(owner,1,1,'wrong-shopper')),403);
  await expect(put(outside,pick,capture(outside,1,1,'wrong-shopper')),403);
  await expect(put(member,pick,capture(member,4,1,'over')),403);
  await expect(put(member,pick,capture(owner,1,1,'impersonate')),403);
  await expect(put(member,trip+'/picks/missing',capture(member,1,1,'missing-need')),403);
  const initial=capture(member,1,1,'first');
  await expect(put(member,pick,initial),200);
  await expect(put(member,pick,initial),200);
  const updateA=capture(member,2,2,'op-two');
  const updateB=capture(member,3,2,'op-three');
  const parallel=await Promise.all([put(member,pick,updateA),put(member,pick,updateB)]);
  assert.deepEqual(parallel.map(r=>r.status).sort(),[200,403]);
  const winner=parallel[0].status===200?updateA:updateB;
  assert.deepEqual((await expect(get(owner,pick),200)).fields,winner);
  await expect(put(member,pick,winner),200);
  await expect(put(member,pick,initial),403);
  await expect(get(outside,pick),403);

  await expect(del(owner,grant(member.localId)),200);
  for (const p of [home,milk,trip,pick]) await expect(get(member,p),403);
  await expect(put(member,pick,capture(member,1,3,'revoked')),403);
  await expect(put(member,home+'/needs/rice',need(member,'אורז')),403);
  await expect(invite(owner,member),200);
  const nextGrant=(await expect(get(member,grant(member.localId)),200)).fields;
  assert.notDeepEqual(firstGrant.issuedAt,nextGrant.issuedAt);
  await expect(accept(member,member,firstGrant),403);
  await expect(accept(member,member,nextGrant),200);
  await expect(get(member,pick),200);
  await expect(put(member,pick,capture(member,1,3,'stale-assignment')),403);
  await expect(put(owner,trip,assignment(member,nextGrant.issuedAt,2)),200);
  await expect(put(member,pick,capture(member,1,3,'old-version',1)),403);
  await expect(put(member,pick,capture(member,1,3,'new-version',2)),200);
  await expect(put(member,trip,assignment(member,nextGrant.issuedAt,3,true)),200);
  await expect(put(member,pick,capture(member,2,4,'closed',3)),403);
  await expect(put(owner,trip,assignment(owner,none,4)),403);
  assert.deepEqual((await expect(get(owner,milk),200)).fields,groceries);

  await expect(invite(owner,outside,'viewer',600),200);
  const expiring=(await expect(get(outside,grant(outside.localId)),200)).fields;
  await new Promise(resolve=>setTimeout(resolve,Math.max(0,Date.parse(expiring.expiresAt.timestampValue)-Date.now()+50)));
  await expect(accept(outside,outside,expiring),403);
  await expect(del(owner,grant(outside.localId)),200);
  await expect(invite(owner,outside,'viewer'),200);
  const readGrant=(await expect(get(outside,grant(outside.localId)),200)).fields;
  await expect(accept(outside,outside,readGrant),200);
  await expect(get(outside,milk),200);
  await expect(get(outside,pick),403);
  await expect(put(outside,home+'/needs/bread',need(outside,'לחם')),403);
  await expect(put(owner,home+'/trips/new',assignment(outside,readGrant.issuedAt,1)),403);
  await expect(del(outside,grant(outside.localId)),200);
  await expect(get(outside,milk),403);
  assert.equal((await expect(get(owner,personal),200)).fields.body.stringValue,'טיוטה אישית');
});
