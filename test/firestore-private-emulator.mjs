// Actual Auth tokens and Firestore Security Rules. Use only on a demo project.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { firebasePurchaseAuth } from '../lib/firebase-purchase-auth.mjs';
import { sourceListRoutes } from '../lib/source-lists.mjs';
import { createStore } from '../lib/store.mjs';

const project=process.env.GCLOUD_PROJECT;
assert.match(project ?? '', /^demo-[a-z0-9-]+$/);
function local(name) {
  assert.match(process.env[name] ?? '', /^127\.0\.0\.1:[1-9]\d{0,4}$/);
  return 'http://' + process.env[name];
}
const auth=local('FIREBASE_AUTH_EMULATOR_HOST')+'/identitytoolkit.googleapis.com/v1';
const db=local('FIRESTORE_EMULATOR_HOST')+'/v1/projects/'+project+'/databases/(default)/documents';
async function action(path, body, headers={}) {
  const res=await fetch(auth+path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
  const result=await res.json();
  assert.equal(res.status,200,result.error?.message);
  return result;
}
const bearer=account=>({authorization:'Bearer '+account.idToken});
const request=account=>({socket:{remoteAddress:'127.0.0.1'},headers:bearer(account)});
const password='example-not-a-real-secret-'+randomUUID();
const newAccount=()=>action('/accounts:signUp?key=demo-key',
  {email:randomUUID()+'@example.test',password,returnSecureToken:true});

test('private storage partitions account incarnations, persists past 128 KiB and erases both streams atomically', async () => {
  const id=randomUUID(), uid='mezol-cloud-'+id, email='guest-store-'+id+'@example.test';
  const created=await action('/projects/'+project+'/accounts',{localId:uid,email,password},{authorization:'Bearer owner'});
  assert.equal(created.localId,uid);
  const service=await action('/accounts:signInWithPassword?key=demo-key',{email,password,returnSecureToken:true});
  const [one,two,visitor]=await Promise.all([newAccount(),newAccount(),action('/accounts:signUp?key=demo-key',{returnSecureToken:true})]);
  const env={
    NODE_ENV:'test',MEZOL_PRIVATE_STORE:'firestore-private',
    MEZOL_FIREBASE_AUTH_PROJECT:project,MEZOL_FIREBASE_USE_AUTH_EMULATOR:'1',MEZOL_FIREBASE_REQUIRE_NAMED_ACCOUNT:'1',
    FIREBASE_AUTH_EMULATOR_HOST:process.env.FIREBASE_AUTH_EMULATOR_HOST,
    FIRESTORE_EMULATOR_HOST:process.env.FIRESTORE_EMULATOR_HOST,
    MEZOL_FIRESTORE_FIXTURE_EMULATOR:'1',MEZOL_FIRESTORE_FIXTURE_UID:uid,
  };
  const authenticate=firebasePurchaseAuth(env,'127.0.0.1');
  const [alice,bob]=await Promise.all([authenticate(request(one)),authenticate(request(two))]);
  await assert.rejects(authenticate(request(visitor)),{status:401});
  const first=createStore({...env,MEZOL_FIRESTORE_FIXTURE_EMAIL:email,MEZOL_FIRESTORE_FIXTURE_PASSWORD:password});
  const restarted=createStore({...env,MEZOL_FIRESTORE_FIXTURE_REFRESH_TOKEN:service.refreshToken});
  const accountKey=(domain,user)=>domain+':v1:'+user.id+':'+user.created;
  const library=accountKey('list-library',alice), ledger=accountKey('purchases',alice);
  const otherLibrary=accountKey('list-library',bob);
  assert.equal(first.kind,'firestore-private');
  await first.probe();
  assert.equal(await first.get(library),null);
  assert.equal(await first.setIfCurrent(library,null,{lists:[]},bob),false);
  const routes=sourceListRoutes(first, async (req, limit) => {
    assert.ok(Buffer.byteLength(JSON.stringify(req.body)) <= limit);
    return req.body;
  });
  for (let revision=0; revision<3; revision++) {
    const body={revision,operationId:'seed-'+revision,listId:'list-'+revision,name:'רשימה לבדיקה',items:
      Array.from({length:360},(_,idx)=>({id:'item-'+idx,name:'פריט '+idx,quantity:1,unit:'package',note:'הערה'.repeat(76)}))};
    const reply=await routes['POST /api/lists/v1/save-list'](null,{body},null,alice);
    assert.equal(reply.revision,revision+1);
  }
  const restartedLibrary=await restarted.get(library);
  assert.ok(Buffer.byteLength(JSON.stringify(restartedLibrary)) > 640*1024);
  assert.deepEqual(restartedLibrary.lists.map(list=>list.items.length),[360,360,360]);
  assert.equal(await restarted.get(otherLibrary),null);
  assert.equal(await restarted.setIfCurrent(otherLibrary,null,{label:'other-user'},bob),true);
  assert.deepEqual(await first.get(otherLibrary),{label:'other-user'});
  const options=await Promise.all([
    first.setIfCurrent(ledger,null,{winner:'one'},alice),
    restarted.setIfCurrent(ledger,null,{winner:'two'},alice),
  ]);
  assert.equal(options.filter(Boolean).length,1);
  const address='/households/'+uid+'/trips/trip-mz-'+createHash('sha256').update(library).digest('hex');
  assert.equal((await fetch(db+address,{headers:bearer(one)})).status,403);
  assert.equal((await fetch(db+address,{headers:bearer(two)})).status,403);
  assert.equal((await fetch(db+address,{headers:bearer(service)})).status,200);
  assert.equal((await fetch(db+address+'-0',{headers:bearer(service)})).status,200);
  await assert.rejects(first.erasePrivateDocuments([ledger,otherLibrary]),/one identity/);
  await restarted.erasePrivateDocuments([ledger,library]);
  assert.deepEqual(await first.get(library),{deleted:true});
  assert.deepEqual(await first.get(ledger),{deleted:true});
  assert.equal(await first.setIfCurrent(ledger,{deleted:true},{resurrected:true},alice),false);
  const body=await (await fetch(db+address+'-0',{headers:bearer(service)})).json();
  assert.equal(body.fields.body.stringValue,'-');
  assert.deepEqual(await restarted.get(otherLibrary),{label:'other-user'});
});
