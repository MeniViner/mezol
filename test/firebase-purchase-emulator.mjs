// Run with a local Firebase Auth emulator and a demo project. See docs/purchase-sessions.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';

test('two real Firebase emulator accounts use preview, confirm, get and close without sharing purchases', async t => {
  const authority = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  assert.match(authority || '', /^127\.0\.0\.1:[1-9]\d{0,4}$/);
  const project = process.env.GCLOUD_PROJECT || 'demo-mezol-purchases';
  assert.match(project, /^demo-/);
  const provider = 'http://' + authority + '/identitytoolkit.googleapis.com/v1/accounts:';
  const firebase = async (action, body) => {
    const res = await fetch(provider + action + '?key=demo-key',{method:'POST', headers:{'content-type':'application/json'},
      body:JSON.stringify(body)});
    assert.equal(res.status,200,'Firebase ' + action);
    return res.json();
  };
  async function administer(action, body) {
    const url = 'http://' + authority + '/identitytoolkit.googleapis.com/v1/projects/' + project + '/accounts:' + action;
    const response = await fetch(url,{method:'POST',headers:{authorization:'Bearer owner','content-type':'application/json'},
      body:JSON.stringify(body)});
    assert.equal(response.status,200,'local emulator account ' + action);
  }
  const users = await Promise.all([1,2].map(() => firebase('signUp',{returnSecureToken:true})));
  const [alice,bob] = users;
  t.after(async () => { for (const u of users) await administer('delete',{localId:u.localId}); });
  const dir = await mkdtemp(path.join(os.tmpdir(),'mz-firebase-http-'));
  Object.assign(process.env,{MEZOL_FIREBASE_AUTH_PROJECT:project, MEZOL_FIREBASE_USE_AUTH_EMULATOR:'1',
    NODE_ENV:'test',HOST:'127.0.0.1',DATA_DIR:dir,UPSTASH_REDIS_REST_URL:'',MEZOL_NATIONAL_SHOPPING:'0',
    SESSION_SECRET:'local-emulator-test',INVITE_CODE:''});
  const original = http.Server.prototype.listen;
  let server, listening;
  const ready = new Promise(resolve => { listening = resolve; });
  t.mock.method(http.Server.prototype,'listen',function() {
    server = this; return original.call(this,0,'127.0.0.1',listening);
  });
  await import('../server.mjs');
  await ready;
  t.after(async () => {
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    await rm(dir,{recursive:true,force:true});
  });
  const origin = 'http://127.0.0.1:' + server.address().port + '/api/';
  async function api(endpoint, credentials = {}, body) {
    const response = await fetch(origin + endpoint,{method:body ? 'POST':'GET',
      headers:{'content-type':'application/json',...credentials},...(body && {body:JSON.stringify(body)})});
    return {status:response.status, data:(await response.json()).data, cookie:response.headers.get('set-cookie')?.split(';')[0]};
  }
  const bearer = u => ({authorization:'Bearer ' + u.idToken});
  const saveList = {revision:0,operationId:'save',listId:'home',name:'רשימת הבית',items:[{id:'milk',name:'חלב'}]};
  assert.equal((await api('lists/v1/save-list',bearer(alice),saveList)).status,200);
  const getList = u => api('lists/v1/list?id=home',bearer(u));
  assert.equal((await getList(alice)).data.items[0].name,'חלב');
  assert.equal((await getList(bob)).status,404);
  assert.equal((await api('lists/v1/save-list',bearer(bob),{...saveList,name:'הרשימה השנייה',items:[]})).status,200);
  assert.equal((await getList(bob)).data.items.length,0);
  assert.equal((await getList(alice)).data.items.length,1);
  const snapshot = path.join(dir,'old-demo.json');
  await writeFile(snapshot, JSON.stringify({version:1,saved:{milk:1},today:{},known:{milk:{name:'חלב',basis:1}}}));
  const cli = fileURLToPath(new URL('../scripts/migrate-legacy-lists.mjs',import.meta.url));
  const invoke = async action => {
    const {stdout} = await promisify(execFile)(process.execPath, [cli,snapshot,'--source','demo','--select','saved',action],
      {env:{PATH:process.env.PATH,MEZOL_LISTS_ORIGIN:new URL(origin).origin,MEZOL_LISTS_BEARER:alice.idToken}});
    return JSON.parse(stdout);
  };
  assert.equal((await invoke('--apply')).listCount,2);
  assert.equal((await invoke('--apply')).replayed,true);
  assert.equal((await api('lists/v1/index',bearer(bob))).data.lists.length,1);
  assert.equal((await invoke('--undo')).listCount,1);
  const prefix = 'purchases/v1/';
  const get = credentials => api(prefix + 'session?sessionId=weekly',credentials);
  const input = {sessionId:'weekly',revision:0,basket:{settings:{stores:[{id:'north',region:'demo'}]},
    changes:[{id:'need',name:'חלב',productId:null,quantity:2,unit:'package'}]}};
  const preview = await api(prefix + 'preview',bearer(alice),input);
  assert.equal(preview.status,200);
  const confirm = await api(prefix + 'confirm',bearer(alice),{...input,operationId:'start',token:preview.data.token});
  assert.equal(confirm.data.session.revision,1);
  assert.equal((await get(bearer(alice))).status,200);
  assert.equal((await get(bearer(bob))).status,404);
  const close = {sessionId:'weekly',revision:1,operationId:'paid',stop:{storeId:'north',picked:[{id:'need',quantity:1}],paidCents:750}};
  assert.equal((await api(prefix+'close-stop',bearer(bob),close)).status,404);
  assert.equal((await api(prefix+'close-stop',bearer(alice),close)).data.session.receipts[0].paidCents,750);
  assert.equal((await api(prefix+'confirm',bearer(bob),{...input,operationId:'start',token:preview.data.token})).status,409);
  const bpreview = await api(prefix+'preview',bearer(bob),input);
  const bconfirmed = await api(prefix+'confirm',bearer(bob),{...input,operationId:'start',token:bpreview.data.token});
  assert.equal(bconfirmed.data.session.receipts.length,0);
  assert.equal((await get(bearer(alice))).data.receipts.length,1);
  assert.equal((await get({'x-firebase-uid':alice.localId})).status,401);
  const local = await api('auth/register',{}, {username:'fixture-local',password:'example-local-password'});
  assert.equal((await get({cookie:local.cookie})).status,404);
  assert.equal((await get({cookie:local.cookie,authorization:'Bearer invalid'})).status,401);
  assert.equal((await api('me/usage',bearer(alice))).status,401);
  await firebase('delete',{idToken:alice.idToken}); users.splice(users.indexOf(alice),1);
  assert.equal((await get(bearer(alice))).status,401);
  assert.equal((await getList(alice)).status,401);
  assert.equal((await get(bearer(bob))).status,200);
  // Represent a revocation strictly after the token's second of authentication.
  const validSince = String(Math.floor(Date.now() / 1000) + 1);
  await administer('update',{localId:bob.localId,validSince});
  assert.equal((await get(bearer(bob))).status,401);
  assert.equal((await getList(bob)).status,401);
});
