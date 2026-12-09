import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { firebasePurchaseAuth, firebasePurchaseOwner } from '../lib/firebase-purchase-auth.mjs';
import { createStore } from '../lib/store.mjs';
import { sourceListsKey, sourceListService } from '../lib/source-lists.mjs';
import { purchaseKey, purchaseService, eraseFirebasePurchaseAccount } from '../lib/purchases.mjs';

const project = 'demo-mezol-purchases';
const now = 2_000_000_000;
const env = {MEZOL_FIREBASE_AUTH_PROJECT:project, MEZOL_FIREBASE_WEB_API_KEY:'local-fixture'};
const keys = generateKeyPairSync('rsa', {modulusLength:2048});
const uid = 'shopper-a';
const claims = { iss:'https://securetoken.google.com/' + project, aud:project, sub:uid,
  iat:now - 90, exp:now + 3500, auth_time:now - 120, firebase:{ sign_in_provider:'password' } };
const account = {localId:uid, createdAt:String((now - 180) * 1000 + 731), validSince:String(now - 150)};
const denied = err => err.status === 401;
function token(payload = claims, {kid = 'test-key', alg = 'RS256', key = keys.privateKey} = {}) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const content = encode({alg, kid}) + '.' + encode(payload);
  return content + '.' + (alg === 'none' ? '' : sign('RSA-SHA256', Buffer.from(content), key).toString('base64url'));
}
const request = jwt => ({headers:{authorization:'Bearer ' + jwt}, socket:{remoteAddress:'127.0.0.1'}});
const json = (body, status = 200, headers) => new Response(JSON.stringify(body), {status, headers});
function fixture(lookup = () => json({users:[account]}), settings = {}) {
  const requests = [];
  const auth = firebasePurchaseAuth({...env,...settings,NODE_ENV:'production'}, '0.0.0.0', {
    clock:() => now * 1000,
    fetcher:async (url, init) => {
      requests.push(String(url));
      if (String(url).startsWith('https://www.googleapis.com/robot/v1/metadata/x509/')) {
        assert.equal(init.redirect, 'error');
        return json({'test-key':keys.publicKey.export({format:'pem',type:'spki'})}, 200, {'cache-control':'public,max-age=3600'});
      }
      assert.equal(String(url),'https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=local-fixture');
      assert.deepEqual(Object.keys(JSON.parse(init.body)), ['idToken']);
      return lookup();
    },
  });
  return { auth, requests };
}

test('production verifies RSA signature, project and lifecycle and scopes UID to its exact creation', async () => {
  const {auth, requests} = fixture();
  const candidate = token();
  const owner = await auth(request(candidate));
  assert.deepEqual(owner, firebasePurchaseOwner(project, uid, Number(account.createdAt)));
  assert.notEqual(purchaseKey(owner), purchaseKey({id:uid,created:Number(account.createdAt)}));
  assert.notEqual(purchaseKey(owner), purchaseKey(firebasePurchaseOwner('another-project', uid, Number(account.createdAt))));
  assert.notEqual(purchaseKey(owner), purchaseKey(firebasePurchaseOwner(project, uid, Number(account.createdAt) + 1)));
  assert.deepEqual(await auth(request(candidate)), owner);
  assert.equal(requests.length,3);
  const other = generateKeyPairSync('rsa',{modulusLength:2048});
  for (const invalid of [token(claims,{key:other.privateKey}), token(claims,{alg:'none'}), token(claims,{kid:'different'}),
    token({...claims,iss:'https://securetoken.google.com/other'}), token({...claims,aud:'other'}),
    token({...claims,exp:now}), token({...claims,iat:now + 1}), token({...claims,auth_time:now + 1}),
    token({...claims,firebase:{tenant:'another'}})]) {
    await assert.rejects(auth(request(invalid)), denied);
  }
  assert.equal(requests.length,3);
});

test('published signing keys rotate while the previous set is cached and concurrent requests share a refresh', async () => {
  let time = now * 1000, reads = 0;
  const pub = keys.publicKey.export({format:'pem',type:'spki'});
  const auth = firebasePurchaseAuth(env, '127.0.0.1', {
    clock:() => time,
    fetcher:async url => {
      if (!String(url).includes('/metadata/x509/')) return json({users:[account]});
      reads++;
      return json(reads === 1 ? {'test-key':pub} : {'next-key':pub},200,{'cache-control':'max-age=3600'});
    },
  });
  await auth(request(token()));
  const next = request(token(claims,{kid:'next-key'}));
  await assert.rejects(auth(next),denied);
  time += 61_000;
  await Promise.all([auth(next),auth(next)]);
  assert.equal(reads,2);
});

test('account lookup denies revoked, disabled, deleted and mismatched identities and fails closed on an outage', async () => {
  const jwt = token();
  for (const response of [json({users:[]}), json({users:[{...account, disabled:true}]}),
    json({users:[{...account, validSince:String(now - 30)}]}), json({users:[{...account, createdAt:String(now * 1000)}]}),
    json({users:[{...account,localId:'other'}]}), json({error:{message:'USER_NOT_FOUND'}},400)]) {
    await assert.rejects(fixture(() => response).auth(request(jwt)),denied);
  }
  for (const response of [json({},500),json({error:{message:'API_KEY_INVALID'}},400),json({users:[{localId:uid}]})]) {
    await assert.rejects(fixture(() => response).auth(request(jwt)),error => error.status === 503);
  }
});

test('unsigned emulator tokens require an explicit demo project and both sides on loopback', async () => {
  const demo = {...env, MEZOL_FIREBASE_USE_AUTH_EMULATOR:'1', FIREBASE_AUTH_EMULATOR_HOST:'127.0.0.1:9099'};
  for (const [changes, host] of [[{NODE_ENV:'production'},'127.0.0.1'], [{},'0.0.0.0'],
    [{MEZOL_FIREBASE_USE_AUTH_EMULATOR:'0'},'127.0.0.1'],
    [{MEZOL_FIREBASE_AUTH_PROJECT:'actual-project'},'127.0.0.1'],
    [{FIREBASE_AUTH_EMULATOR_HOST:'example.com:9099'},'127.0.0.1']]) {
    assert.throws(() => firebasePurchaseAuth({...demo,...changes},host));
  }
  const auth = firebasePurchaseAuth(demo,'127.0.0.1',{clock:() => now * 1000,
    fetcher:async () => { throw new Error('unexpected request'); }});
  const req = request(token(claims,{alg:'none'})); req.socket.remoteAddress = '192.0.2.1';
  await assert.rejects(auth(req),denied);
  await assert.rejects(firebasePurchaseAuth({},'127.0.0.1')(request(token())),denied);
});

test('Firebase account deletion erases purchases and prevents stale confirms from restoring personal data', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(),'mz-firebase-erase-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const store = createStore({},dir);
  const service = purchaseService(store,null);
  const owner = firebasePurchaseOwner(project,uid,Number(account.createdAt));
  const input = {sessionId:'weekly',revision:0,basket:{settings:{stores:[]},
    changes:[{id:'need',name:'חלב',productId:null,quantity:1,unit:'package'}]}};
  const {token:preview} = await service.preview(owner,input);
  await service.mutate(owner,{...input,operationId:'start',token:preview},'confirm');
  const key = purchaseKey(owner);
  const before = await store.get(key);
  const lists = sourceListService(store);
  const command = {revision:0, operationId:'save', listId:'home', name:'פרטי', items:[]};
  await lists.write(owner,'save-list',command);
  const privateList = await store.get(sourceListsKey(owner));
  await eraseFirebasePurchaseAccount(store,owner);
  assert.deepEqual(await store.get(sourceListsKey(owner)),{deleted:true});
  assert.equal(await store.setIfCurrent(sourceListsKey(owner),privateList,privateList,owner),false);
  await assert.rejects(lists.read(owner,'index'),err=>err.status===410);
  await assert.rejects(lists.write(owner,'save-list',command),err=>err.status===410);
  assert.deepEqual(await store.get(key),{deleted:true});
  assert.equal(await store.setIfCurrent(key,before,before,owner),false);
  await assert.rejects(service.get(owner,'weekly'),err => err.status === 410);
  const replacement = firebasePurchaseOwner(project,uid,owner.created + 1);
  await assert.rejects(service.get(replacement,'weekly'),err => err.status === 404);
  await eraseFirebasePurchaseAccount(store,replacement);
  assert.equal(await store.setIfCurrent(purchaseKey(replacement),null,before,replacement),false);
});


test('isolated Firebase cohort rejects wrong IDs after signature verification and before private lookup', async () => {
  const hash = id => createHash('sha256').update(id).digest('hex');
  const selected = {MEZOL_FIREBASE_TEST_UID_SHA256:[uid,'second'].map(hash).join(',')};
  for (const malformed of ['', hash(uid), hash(uid)+','+hash(uid), selected.MEZOL_FIREBASE_TEST_UID_SHA256+',extra']) {
    assert.throws(()=>fixture(undefined,{MEZOL_FIREBASE_TEST_UID_SHA256:malformed}), /Expected two/);
  }
  assert.throws(()=>firebasePurchaseAuth(selected,'127.0.0.1'),/explicit Firebase project/);
  const {auth,requests}=fixture(undefined,selected);
  await assert.rejects(auth(request(token({...claims,sub:'unapproved'}))),denied);
  assert.equal(requests.length,1);
  assert.deepEqual(await auth(request(token())),firebasePurchaseOwner(project,uid,Number(account.createdAt)));
  assert.equal(requests.length,2);
});
