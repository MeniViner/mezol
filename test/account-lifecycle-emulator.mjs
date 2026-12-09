import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { householdClient, createMeZolClient } from '../sdk/client.mjs';

test('owner handover and interrupted account closure protect another family, the shared list and its new owner', async (t) => {
  const project = process.env.GCLOUD_PROJECT,
    auth = process.env.FIREBASE_AUTH_EMULATOR_HOST,
    db = process.env.FIRESTORE_EMULATOR_HOST;
  assert.match(project ?? '', /^demo-/);
  for (const host of [auth, db]) assert.match(host ?? '', /^127\.0\.0\.1:\d+$/);
  const dir = await mkdtemp(join(tmpdir(), 'mz-account-lifecycle-'));
  const server = spawn(process.execPath, ['server.mjs'], {
    env: {
      PATH: process.env.PATH,
      HOST: '127.0.0.1',
      PORT: '0',
      DATA_DIR: dir,
      NODE_ENV: 'test',
      MEZOL_FIREBASE_USE_AUTH_EMULATOR: '1',
      FIREBASE_AUTH_EMULATOR_HOST: auth,
      MEZOL_FIREBASE_AUTH_PROJECT: project
    }
  });
  const closed = once(server, 'close');
  t.after(async () => {
    server.kill();
    await closed;
    await rm(dir, { recursive: true, force: true });
  });
  const [line] = await once(createInterface({ input: server.stdout }), 'line', {
    signal: AbortSignal.timeout(7000)
  });
  const origin = 'http://127.0.0.1:' + line.match(/localhost:(\d+)/)[1];
  const endpoint = 'http://' + auth + '/identitytoolkit.googleapis.com/v1/accounts:';
  const firestore = 'http://' + db + '/v1/projects/' + project + '/databases/(default)/documents/';
  let failIdentityOnce = false;
  async function actor() {
    const response = await fetch(endpoint + 'signUp?key=demo-key', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"returnSecureToken":true}'
    });
    assert.equal(response.status, 200);
    const { localId: uid, idToken } = await response.json();
    const bind = householdClient({
      project,
      emulatorHost: db,
      getIdentity: async () => ({ uid, idToken }),
      fetcher: (url, opts) => {
        if (String(url).includes('accounts:delete') && failIdentityOnce) {
          failIdentityOnce = false;
          return new Response('{}', { status: 503 });
        }
        return fetch(url, opts);
      }
    });
    async function doc(path, fields) {
      return fetch(firestore + path, {
        method: fields ? 'PATCH' : 'GET',
        headers: { authorization: 'Bearer ' + idToken, 'content-type': 'application/json' },
        body: fields ? JSON.stringify({ fields }) : undefined
      });
    }
    return { uid, idToken, bind, doc, api: createMeZolClient({ origin, token: async () => idToken }) };
  }
  const [a, b, outside] = await Promise.all([actor(), actor(), actor()]);
  const home = 'family-' + randomUUID(),
    o = a.bind(a.uid, home),
    m = b.bind(b.uid, home),
    x = outside.bind(outside.uid, home);
  await o.createHome('משפחה');
  await o.createList('shopping', 'משותפת');
  const privacy = a.bind(a.uid);
  const blocked = await privacy.review({ origin });
  assert.equal(blocked.ownedHouseholds[0].id, home);
  const options = {
    origin,
    operationId: 'erase-1',
    authApiKey: 'demo-key',
    authEmulatorHost: auth,
    confirm: 'erase-account-and-private-data'
  };
  await assert.rejects(
    privacy.close({ ...options, reviewed: blocked }),
    (e) => e.code === 'last_owner_transfer_required'
  );
  await assert.rejects(o.leave(), (e) => e.code === 'last_owner_transfer_required');
  const expiresAt = new Date(Date.now() + 600_000).toISOString();
  const invite = await o.invite(b.uid, 'member', expiresAt);
  await m.accept(invite.data.issuedAt);
  await o.offerOwnership(b.uid, { operationId: 'transfer', expiresAt });
  await assert.rejects(x.acceptOwnership('transfer'), (e) => e.status === 403);
  await assert.rejects(m.acceptOwnership('changed'), (e) => e.status === 409);
  await m.acceptOwnership('transfer');
  assert.equal((await m.readHome()).data.ownerUid, b.uid);
  await assert.rejects(o.createList('other', 'ישן'), (e) => e.status === 403);
  const personal = {
    schema: { integerValue: '1' },
    revision: { integerValue: '1' },
    body: { stringValue: '{}' }
  };
  for (const actor of [a, b]) {
    assert.equal((await actor.doc('households/' + actor.uid, personal)).status, 200);
    assert.equal(
      (
        await actor.doc('households/' + actor.uid + '/trips/trip-test', {
          schema: personal.schema,
          body: personal.body
        })
      ).status,
      200
    );
    await actor.api.mutate('lists', 'save-list', {
      revision: 0,
      operationId: 'weekly',
      listId: 'one',
      name: 'אישית',
      items: []
    });
  }
  const exported = await a.api.read('account', 'export', { scopes: 'lists' });
  assert.equal(exported.lists[0].id, 'one');
  assert.deepEqual(exported.selectedScopes, ['lists']);
  assert.equal(exported.profile, undefined);
  assert.equal(exported.purchases, undefined);
  await assert.rejects(a.api.read('account', 'export', { scopes: 'household' }), (e) => e.status === 400);
  const reviewed = await privacy.review({ origin });
  assert.deepEqual(reviewed.ownedHouseholds, []);
  const missingScope = await fetch(origin + '/api/account/v1/private-data', {
    method:'DELETE', headers:{authorization:'Bearer ' + a.idToken, 'content-type':'application/json'},
    body:JSON.stringify({confirm:'erase-private-shopping-data'})
  });
  assert.equal(missingScope.status,400);
  await assert.rejects(
    a.api.erasePrivateData({
      confirm: 'erase-private-shopping-data',
      scope: (await b.api.read('account', 'profile')).scope
    }),
    (e) => e.status === 409
  );
  failIdentityOnce = true;
  await assert.rejects(
    privacy.close({ ...options, reviewed }),
    (e) => e.code === 'private_erasure_committed_identity_pending'
  );
  assert.equal((await a.doc('households/' + a.uid)).status, 404);
  assert.equal((await a.doc('households/' + a.uid + '/trips/trip-test')).status, 404);
  await assert.rejects(a.api.read('account', 'profile'), (e) => e.status === 410);
  await assert.rejects(a.bind(a.uid, 'new-' + randomUUID()).createHome('עוד'), (e) => e.status === 403);
  const resumed = await privacy.review({ origin });
  assert.equal(resumed.stage, 'started');
  assert.equal((await privacy.close({ ...options, reviewed: resumed })).identityDeleted, true);
  await assert.rejects(a.api.read('account', 'profile'), (e) => e.status === 401);
  assert.equal((await m.readList('shopping')).data.name, 'משותפת');
  assert.equal((await b.api.read('lists', 'list', { id: 'one' })).name, 'אישית');
  assert.equal((await b.doc('households/' + b.uid)).status, 200);
});
