// The restricted integration runtime stores synthetic state in one owner-only
// trip document belonging to its dedicated Firebase identity. An end-user ID
// token keeps the existing Firestore Security Rules in force.
import { setTimeout as pause } from 'node:timers/promises';

export const FIRESTORE_FIXTURE_MAX_BYTES = 768 * 1024;
const envelopeKind = 'mezol-cloud-fixture-v1';
import { firestoreTransport, noStore } from './firestore-service.mjs';

function configuration(env) {
  const limit = Number(env.MEZOL_PRIVATE_BYTES ?? FIRESTORE_FIXTURE_MAX_BYTES);
  if (!Number.isSafeInteger(limit) || limit < 1024 || limit > FIRESTORE_FIXTURE_MAX_BYTES) {
    throw new Error('Invalid Firebase fixture private store byte budget');
  }
  const dailyRequests = Number(env.MEZOL_FIRESTORE_FIXTURE_DAILY_REQUESTS ?? 0);
  if (!Number.isSafeInteger(dailyRequests) || dailyRequests < 0 || dailyRequests > 10000) {
    throw new Error('Invalid Firebase fixture request budget');
  }
  return { limit, dailyRequests };
}

function encode(values) {
  return JSON.stringify({ kind: envelopeKind, values });
}

function decode(data) {
  const fields = data?.fields;
  if (fields?.schema?.integerValue !== '1' || typeof fields.body?.stringValue !== 'string' ||
      typeof data.updateTime !== 'string') throw noStore();
  let payload;
  try { payload = JSON.parse(fields.body.stringValue); }
  catch { throw noStore(); }
  if (payload?.kind !== envelopeKind || !payload.values || typeof payload.values !== 'object' ||
      Array.isArray(payload.values)) throw noStore();
  return { values: Object.assign(Object.create(null), payload.values), updateTime: data.updateTime };
}

export function firestoreFixtureStore(env, { fetcher = fetch, clock = Date.now } = {}) {
  const config = configuration(env);
  const cloud = firestoreTransport(env, config.dailyRequests, {fetcher, clock});
  const key = '/households/' + cloud.uid + '/trips/trip-mezol-cloud-state-v1';
  const name = cloud.documents + key;

  async function read() {
    const { status, data } = await cloud.request(key);
    if (status === 404 && data?.error?.status === 'NOT_FOUND') return { values: Object.create(null) };
    if (status !== 200) throw noStore();
    return decode(data);
  }

  async function change(apply, erasure = false) {
    for (let tries = 0; tries < 5; tries++) {
      const { values, updateTime } = await read();
      const previous = encode(values);
      if (!apply(values)) return false;
      const next = encode(values);
      if (next === previous) return true;
      const used = Buffer.byteLength(next);
      // Leave room for deletion markers even at the admission limit.
      if (used > config.limit - (erasure ? 0 : 512) && used >= Buffer.byteLength(previous)) {
        throw Object.assign(new Error('Private storage capacity reached'), { status: 507 });
      }
      const { status, data } = await cloud.request(':commit', {
        method: 'POST',
        body: JSON.stringify({
          writes: [{
            currentDocument: updateTime ? { updateTime } : { exists: false },
            update: {
              name,
              fields: { schema: { integerValue: '1' }, body: { stringValue: next } },
            },
          }],
        }),
      });
      if (status === 200) return true;
      if (!['FAILED_PRECONDITION', 'ABORTED', 'ALREADY_EXISTS'].includes(data?.error?.status)) throw noStore();
      await pause(10 * (tries + 1));
    }
    throw Object.assign(new Error('Please retry the private storage update'), { status: 409 });
  }

  function ownerIsCurrent(values, user) {
    const account = values['user:' + user.id];
    return account && account.created === user.created;
  }

  return {
    kind: 'firestore-fixture',
    get: async key => (await read()).values[key] ?? null,
    set: (key, value) => change(values => { values[key] = value; return true; }),
    del: key => change(values => { delete values[key]; return true; }),
    erasePrivateDocuments: keys => change(values => {
      for (const key of keys) values[key] = { deleted: true };
      return true;
    }, true),
    deleteAccount: (user, keys) => change(values => {
      if (!ownerIsCurrent(values, user)) return false;
      for (const key of ['user:' + user.id, ...keys]) delete values[key];
      return true;
    }),
    setIfCurrent: (key, previous, value, user) => change(values => {
      if (user.provider !== 'firebase' && !ownerIsCurrent(values, user)) return false;
      if (JSON.stringify(values[key] ?? null) !== JSON.stringify(previous)) return false;
      values[key] = value;
      return true;
    }),
  };
}
