// Use the actual Auth and Firestore emulators with the repository Security Rules.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import test from 'node:test';
import { createStore } from '../lib/store.mjs';

const project = process.env.GCLOUD_PROJECT;
assert.match(project ?? '', /^demo-[a-z0-9-]+$/);
function local(name) {
  const authority = process.env[name];
  assert.match(authority ?? '', /^127\.0\.0\.1:[1-9]\d{0,4}$/);
  return 'http://' + authority;
}
const auth = local('FIREBASE_AUTH_EMULATOR_HOST') + '/identitytoolkit.googleapis.com/v1';
const db = local('FIRESTORE_EMULATOR_HOST') + '/v1/projects/' + project + '/databases/(default)/documents/';
const headers = { 'content-type': 'application/json' };
const exec = promisify(execFile);

async function action(path, body, extraHeaders = {}) {
  const response = await fetch(auth + path, { method: 'POST', headers: { ...headers, ...extraHeaders },
    body: JSON.stringify(body) });
  const data = await response.json();
  assert.equal(response.status, 200, data.error?.message);
  return data;
}

test('Firebase fixture persistence survives restart and protects commits, scope and erasure', async () => {
  const id = randomUUID();
  const uid = 'mezol-cloud-' + id;
  const email = 'cloud-' + id + '@example.test';
  const password = 'test-only-' + randomUUID();
  const seeded = await action('/projects/' + project + '/accounts', { localId: uid, email, password },
    { authorization: 'Bearer owner' });
  assert.equal(seeded.localId, uid);
  const outside = await action('/accounts:signUp?key=demo-key', { returnSecureToken: true });
  const service = await action('/accounts:signInWithPassword?key=demo-key', { email, password, returnSecureToken: true });
  const env = {
    FIREBASE_AUTH_EMULATOR_HOST: process.env.FIREBASE_AUTH_EMULATOR_HOST,
    FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST,
    NODE_ENV: 'test',
    MEZOL_PRIVATE_STORE: 'firestore-fixture',
    MEZOL_PRIVATE_BYTES: '4096',
    MEZOL_FIREBASE_AUTH_PROJECT: project,
    MEZOL_FIRESTORE_FIXTURE_EMULATOR: '1',
    MEZOL_FIRESTORE_FIXTURE_UID: uid,
  };
  const first = createStore({ ...env, MEZOL_FIRESTORE_FIXTURE_EMAIL: email, MEZOL_FIRESTORE_FIXTURE_PASSWORD: password });
  const restarted = createStore({ ...env, MEZOL_FIRESTORE_FIXTURE_REFRESH_TOKEN: service.refreshToken });
  const sourceKey = 'fixture-owner-source';
  const purchaseKey = 'fixture-owner-ledger';
  const main = db + 'households/' + uid;
  const url = main + '/trips/trip-mezol-cloud-state-v1';
  const realUserPath = db + 'households/' + outside.localId;
  const bearer = user => ({ headers: { authorization: 'Bearer ' + user.idToken } });

  assert.equal(first.kind, 'firestore-fixture');
  assert.equal(await first.get(sourceKey), null);
  await first.set(sourceKey, { revision: 1, subject: 'חלב סינתטי' });
  assert.deepEqual(await restarted.get(sourceKey), { revision: 1, subject: 'חלב סינתטי' });
  const { stdout } = await exec(process.execPath, ['--input-type=module', '-e',
    "import { createStore } from './lib/store.mjs'; console.log(JSON.stringify(await createStore(process.env).get('fixture-owner-source')));",
  ], {
    cwd: new URL('..', import.meta.url),
    env: { ...env, MEZOL_FIRESTORE_FIXTURE_REFRESH_TOKEN: service.refreshToken },
  });
  assert.deepEqual(JSON.parse(stdout), { revision: 1, subject: 'חלב סינתטי' });
  assert.equal((await fetch(url, bearer(outside))).status, 403);
  assert.equal((await fetch(url)).status, 403);
  assert.equal((await fetch(main, bearer(service))).status, 404);
  assert.equal((await fetch(realUserPath, bearer(service))).status, 403);
  assert.equal((await fetch(url, { ...bearer(outside), method: 'PATCH', body: JSON.stringify({ fields: {
    schema: { integerValue: '1' }, body: { stringValue: '{}' },
  } }) })).status, 403);

  const owner = { provider: 'firebase', id: 'fixture-owner', created: 123 };
  const agreement = { revision: 1, subject: 'חלב סינתטי' };
  const concurrent = await Promise.all([
    first.setIfCurrent(sourceKey, agreement, { revision: 2, winner: 'first' }, owner),
    restarted.setIfCurrent(sourceKey, agreement, { revision: 2, winner: 'restarted' }, owner),
  ]);
  assert.equal(concurrent.filter(Boolean).length, 1);
  assert.deepEqual(await restarted.get(sourceKey), { revision: 2, winner: concurrent[0] ? 'first' : 'restarted' });
  const independent = await Promise.all([
    first.set('side-a', 'written A'),
    restarted.set('side-b', 'written B'),
  ]);
  assert.deepEqual(independent, [true, true]);
  assert.equal(await first.get('side-b'), 'written B');
  assert.equal(await restarted.get('side-a'), 'written A');

  const payment = { completed: true, paidCents: 817 };
  await restarted.set(purchaseKey, payment);
  assert.deepEqual(await first.get(purchaseKey), payment);
  await assert.rejects(first.set('over-budget', 'א'.repeat(3000)), { status: 507 });
  assert.equal(await restarted.get('over-budget'), null);
  await first.set('large', 'a'.repeat(3000));
  await assert.rejects(restarted.set('budget-overflow', 'x'.repeat(500)), { status: 507 });
  await restarted.erasePrivateDocuments([sourceKey, purchaseKey]);
  assert.deepEqual(await first.get(sourceKey), { deleted: true });
  assert.deepEqual(await first.get(purchaseKey), { deleted: true });
  assert.equal(await first.setIfCurrent(purchaseKey, payment, { paidCents: 1 }, owner), false);

  const legacy = { id: 'legacy', created: 99 };
  await first.set('user:legacy', legacy);
  assert.equal(await restarted.setIfCurrent('data:legacy', null, { created: 19 }, { ...legacy, created: 98 }), false);
  assert.equal(await restarted.setIfCurrent('data:legacy', null, { created: 19 }, legacy), true);
  assert.equal(await first.deleteAccount({ ...legacy, created: 98 }, ['data:legacy']), false);
  assert.equal(await first.deleteAccount(legacy, ['data:legacy']), true);
  assert.equal(await restarted.get('data:legacy'), null);
  assert.equal(await restarted.get('user:legacy'), null);

  const damaged = await fetch(url, { method: 'PATCH', headers: { ...bearer(service).headers, ...headers },
    body: JSON.stringify({ fields: { schema: { integerValue: '1' }, body: { stringValue: 'a different application format' } } }) });
  assert.equal(damaged.status, 200);
  await assert.rejects(first.get(sourceKey), { status: 503 });
  await assert.rejects(first.set(sourceKey, {}), { status: 503 });
  const stillDamaged = await (await fetch(url, bearer(service))).json();
  assert.equal(stillDamaged.fields.body.stringValue, 'a different application format');
});
