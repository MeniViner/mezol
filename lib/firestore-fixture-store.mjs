// The restricted integration runtime stores synthetic state in one owner-only
// trip document belonging to its dedicated Firebase identity. An end-user ID
// token keeps the existing Firestore Security Rules in force.
import { setTimeout as pause } from 'node:timers/promises';

export const FIRESTORE_FIXTURE_MAX_BYTES = 768 * 1024;
const envelopeKind = 'mezol-cloud-fixture-v1';
const uidPattern = /^mezol-cloud-[a-z0-9-]{16,64}$/;
const demoProject = /^demo-[a-z0-9-]{1,24}$/;
const noStore = () => Object.assign(new Error('Private Firebase storage unavailable'), { status: 503 });

function localOrigin(host) {
  const address = /^(?:127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})$/.exec(host ?? '');
  if (!address || Number(address[1]) > 65535) throw new Error('Firebase fixture emulator requires loopback');
  return 'http://' + host;
}

function configuration(env) {
  const project = env.MEZOL_FIREBASE_AUTH_PROJECT;
  const uid = env.MEZOL_FIRESTORE_FIXTURE_UID;
  if (!uidPattern.test(uid ?? '')) throw new Error('Firebase fixture requires a dedicated mezol-cloud UID');
  const emulator = env.MEZOL_FIRESTORE_FIXTURE_EMULATOR === '1';
  let auth = 'https://identitytoolkit.googleapis.com';
  let database = 'https://firestore.googleapis.com';
  let secureToken = 'https://securetoken.googleapis.com';
  if (emulator) {
    if (!demoProject.test(project ?? '') || env.NODE_ENV === 'production') {
      throw new Error('Firebase fixture emulator requires an explicit demo project');
    }
    auth = localOrigin(env.FIREBASE_AUTH_EMULATOR_HOST) + '/identitytoolkit.googleapis.com';
    secureToken = localOrigin(env.FIREBASE_AUTH_EMULATOR_HOST) + '/securetoken.googleapis.com';
    database = localOrigin(env.FIRESTORE_EMULATOR_HOST);
  } else if (project !== 'me-zol' || env.FIREBASE_AUTH_EMULATOR_HOST || env.FIRESTORE_EMULATOR_HOST) {
    throw new Error('Hosted Firebase fixture requires the existing me-zol project');
  }
  const webApiKey = emulator ? 'demo-key' : env.MEZOL_FIREBASE_WEB_API_KEY;
  const refreshToken = env.MEZOL_FIRESTORE_FIXTURE_REFRESH_TOKEN;
  const email = env.MEZOL_FIRESTORE_FIXTURE_EMAIL;
  const password = env.MEZOL_FIRESTORE_FIXTURE_PASSWORD;
  if (!webApiKey || (refreshToken ? email || password : !email || !password || password.length < 24)) {
    throw new Error('Firebase fixture requires a web API key and one dedicated identity credential');
  }
  const limit = Number(env.MEZOL_PRIVATE_BYTES ?? FIRESTORE_FIXTURE_MAX_BYTES);
  if (!Number.isSafeInteger(limit) || limit < 1024 || limit > FIRESTORE_FIXTURE_MAX_BYTES) {
    throw new Error('Invalid Firebase fixture private store byte budget');
  }
  const dailyRequests = Number(env.MEZOL_FIRESTORE_FIXTURE_DAILY_REQUESTS ?? 0);
  if (!Number.isSafeInteger(dailyRequests) || dailyRequests < 0 || dailyRequests > 10000) {
    throw new Error('Invalid Firebase fixture request budget');
  }
  const documents = 'projects/' + project + '/databases/(default)/documents';
  const name = documents + '/households/' + uid + '/trips/trip-mezol-cloud-state-v1';
  return {
    uid, email, password, refreshToken, limit, dailyRequests,
    login: auth + '/v1/accounts:signInWithPassword?key=' + encodeURIComponent(webApiKey),
    refresh: secureToken + '/v1/token?key=' + encodeURIComponent(webApiKey),
    name,
    document: database + '/v1/' + name,
    commit: database + '/v1/' + documents + ':commit',
  };
}

async function requestJson(fetcher, url, init = {}) {
  try {
    const response = await fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(5000) });
    return { status: response.status, data: await response.json() };
  } catch {
    throw noStore();
  }
}

function authenticate(config, fetcher) {
  let cached;
  let pending;
  let refreshToken = config.refreshToken;
  return async function token(invalid) {
    if (cached?.value === invalid) cached = undefined;
    if (cached?.expires > Date.now() + 60_000) return cached.value;
    pending ??= (async () => {
      const useRefresh = Boolean(refreshToken);
      const result = await requestJson(fetcher, useRefresh ? config.refresh : config.login, useRefresh ? {
        method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }),
      } : {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: config.email, password: config.password, returnSecureToken: true }),
      });
      const { data } = result;
      const uid = data?.[useRefresh ? 'user_id' : 'localId'];
      const value = data?.[useRefresh ? 'id_token' : 'idToken'];
      const expiry = Number(data?.[useRefresh ? 'expires_in' : 'expiresIn']);
      if (result.status !== 200 || uid !== config.uid || typeof value !== 'string' || !value ||
          !Number.isSafeInteger(expiry) || expiry <= 60 || expiry > 3600) throw noStore();
      refreshToken = data[useRefresh ? 'refresh_token' : 'refreshToken'] || refreshToken;
      cached = { value, expires: Date.now() + expiry * 1000 };
      return value;
    })().finally(() => { pending = undefined; });
    return pending;
  };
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
  const identity = authenticate(config, fetcher);

  let budgetDay, databaseRequests = 0;
  function admit() {
    if (!config.dailyRequests) return;
    const currentDay = Math.floor(clock() / 86_400_000);
    if (budgetDay !== currentDay) {
      budgetDay = currentDay;
      databaseRequests = 0;
    }
    if (databaseRequests >= config.dailyRequests)
      throw Object.assign(new Error('Private Firebase fixture daily request limit reached'), { status: 429 });
    databaseRequests++;
  }

  async function request(url, init) {
    const call = credential => {
      admit();
      return requestJson(fetcher, url, {
        ...init, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + credential },
      });
    };
    const credential = await identity();
    const result = await call(credential);
    return result.status === 401 ? call(await identity(credential)) : result;
  }

  async function read() {
    const { status, data } = await request(config.document);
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
      const { status, data } = await request(config.commit, {
        method: 'POST',
        body: JSON.stringify({
          writes: [{
            currentDocument: updateTime ? { updateTime } : { exists: false },
            update: {
              name: config.name,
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
