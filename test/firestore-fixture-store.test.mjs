import assert from 'node:assert/strict';
import test from 'node:test';
import { createStore } from '../lib/store.mjs';
import { firestoreFixtureStore } from '../lib/firestore-fixture-store.mjs';

const fixture = {
  MEZOL_PRIVATE_STORE: 'firestore-fixture',
  MEZOL_FIREBASE_AUTH_PROJECT: 'me-zol',
  MEZOL_FIREBASE_WEB_API_KEY: 'fixture-key',
  MEZOL_FIRESTORE_FIXTURE_UID: 'mezol-cloud-01234567890123456789',
  MEZOL_FIRESTORE_FIXTURE_REFRESH_TOKEN: 'fixture-refresh',
};

test('Firestore fixture rejects a production credential, wrong project, mixed provider and unsafe emulator configuration', () => {
  assert.equal(createStore(fixture).kind, 'firestore-fixture');
  assert.throws(() => createStore({ ...fixture, MEZOL_FIRESTORE_FIXTURE_UID: 'real-customer' }), /dedicated/);
  assert.throws(() => createStore({ ...fixture, MEZOL_FIREBASE_AUTH_PROJECT: 'other-project' }), /existing me-zol/);
  assert.throws(() => createStore({ ...fixture, UPSTASH_REDIS_REST_TOKEN: 'other-store' }), /legacy private store/);
  assert.throws(() => createStore({ ...fixture, FIRESTORE_EMULATOR_HOST: '127.0.0.1:8888' }), /existing me-zol/);
  assert.throws(() => createStore({ ...fixture, MEZOL_FIRESTORE_FIXTURE_EMULATOR: '1' }), /demo project/);
  assert.throws(() => createStore({ ...fixture, MEZOL_PRIVATE_BYTES: '1048576' }), /byte budget/);
});

test('A mismatched service identity fails closed before any request can reach Firestore', async () => {
  const seen = [];
  const store = firestoreFixtureStore(fixture, {
    fetcher: async (url, request) => {
      seen.push(new URL(url).hostname);
      assert.equal(request.redirect, 'error');
      return Response.json({ user_id: 'unrelated-user', id_token: 'for-other-uid', expires_in: '3600' });
    },
  });
  await assert.rejects(store.get('synthetic'), { status: 503 });
  assert.deepEqual(seen, ['securetoken.googleapis.com']);
});

test('integration bounds database exchanges until the next UTC budget day', async () => {
  let clock = Date.UTC(2026, 11, 9);
  let exchanges = 0;
  const store = firestoreFixtureStore({ ...fixture, MEZOL_FIRESTORE_FIXTURE_DAILY_REQUESTS: '1' }, {
    clock: () => clock,
    fetcher: async url => {
      if (new URL(url).hostname === 'securetoken.googleapis.com') {
        return Response.json({ user_id: fixture.MEZOL_FIRESTORE_FIXTURE_UID, id_token: 'scoped-token', expires_in: '3600' });
      }
      exchanges++;
      return Response.json({ error: { status: 'NOT_FOUND' } }, { status: 404 });
    },
  });
  assert.equal(await store.get('first'), null);
  await assert.rejects(store.get('over-budget'), { status: 429 });
  assert.equal(exchanges, 1);
  clock += 86_400_000;
  assert.equal(await store.get('next-day'), null);
  assert.equal(exchanges, 2);
});
