const uidPattern = /^mezol-cloud-[a-z0-9-]{16,64}$/;
const demoProject = /^demo-[a-z0-9-]{1,24}$/;
export const noStore = () => Object.assign(new Error('Private Firebase storage unavailable'), { status: 503 });

function localOrigin(host) {
  const address = /^(?:127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})$/.exec(host ?? '');
  if (!address || Number(address[1]) > 65535) throw new Error('Firebase storage emulator requires loopback');
  return 'http://' + host;
}

function configuration(env) {
  const project = env.MEZOL_FIREBASE_AUTH_PROJECT;
  const uid = env.MEZOL_FIRESTORE_FIXTURE_UID;
  if (!uidPattern.test(uid ?? '')) throw new Error('Firebase storage requires a dedicated mezol-cloud UID');
  const emulator = env.MEZOL_FIRESTORE_FIXTURE_EMULATOR === '1';
  let auth = 'https://identitytoolkit.googleapis.com';
  let database = 'https://firestore.googleapis.com';
  let secureToken = 'https://securetoken.googleapis.com';
  if (emulator) {
    if (!demoProject.test(project ?? '') || env.NODE_ENV === 'production') {
      throw new Error('Firebase storage emulator requires an explicit demo project');
    }
    auth = localOrigin(env.FIREBASE_AUTH_EMULATOR_HOST) + '/identitytoolkit.googleapis.com';
    secureToken = localOrigin(env.FIREBASE_AUTH_EMULATOR_HOST) + '/securetoken.googleapis.com';
    database = localOrigin(env.FIRESTORE_EMULATOR_HOST);
  } else if (project !== 'me-zol' || env.FIREBASE_AUTH_EMULATOR_HOST || env.FIRESTORE_EMULATOR_HOST) {
    throw new Error('Hosted Firebase storage requires the existing me-zol project');
  }
  const webApiKey = emulator ? 'demo-key' : env.MEZOL_FIREBASE_WEB_API_KEY;
  const refreshToken = env.MEZOL_FIRESTORE_FIXTURE_REFRESH_TOKEN;
  const email = env.MEZOL_FIRESTORE_FIXTURE_EMAIL;
  const password = env.MEZOL_FIRESTORE_FIXTURE_PASSWORD;
  if (!webApiKey || (refreshToken ? email || password : !email || !password || password.length < 24)) {
    throw new Error('Firebase storage requires a web API key and one dedicated identity credential');
  }
  const documents = 'projects/' + project + '/databases/(default)/documents';
  return {
    uid, email, password, refreshToken, documents,
    documentRoot: database + '/v1/' + documents,
    login: auth + '/v1/accounts:signInWithPassword?key=' + encodeURIComponent(webApiKey),
    refresh: secureToken + '/v1/token?key=' + encodeURIComponent(webApiKey),
  };
}

export async function requestJson(fetcher, url, init = {}) {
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

// Count individual documents, including a failed attempt and its authentication retry.
export function firestoreTransport(env, dailyOperations, { fetcher = fetch, clock = Date.now } = {}) {
  const settings = configuration(env);
  const identity = authenticate(settings, fetcher);
  let budgetDay, operations = 0;
  function admit(cost) {
    if (!dailyOperations) return;
    const time = clock();
    const day = Math.floor(time / 86_400_000);
    if (day !== budgetDay) {
      budgetDay = day;
      operations = 0;
    }
    if (operations + cost > dailyOperations)
      throw Object.assign(new Error('Private Firebase storage daily operation limit reached'), {
        status: 429, retryAfter: Math.ceil(((day + 1) * 86_400_000 - time) / 1000),
      });
    operations += cost;
  }

  return {
    root: settings.documentRoot, documents: settings.documents, uid: settings.uid,
    async request(suffix, init, cost = 1) {
      const call = credential => {
        admit(cost);
        return requestJson(fetcher, settings.documentRoot + suffix, {
          ...init, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + credential },
        });
      };
      const credential = await identity();
      const result = await call(credential);
      return result.status === 401 ? call(await identity(credential)) : result;
    },
  };
}
