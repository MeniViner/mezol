import { createHash, verify as verifySignature } from 'node:crypto';

const certificates = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const toolkit = 'https://identitytoolkit.googleapis.com/v1/accounts:lookup';
const denied = () => Object.assign(new Error('Firebase authentication required'), { status: 401 });
const unavailable = () => Object.assign(new Error('Firebase authentication unavailable'), { status: 503 });
const loopbackBinding = host => host === '127.0.0.1' || host === '::1';
const loopbackClient = host => loopbackBinding(host) || host === '::ffff:127.0.0.1';
const projectFormat = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;

export function firebasePurchaseOwner(project, uid, created) {
  if (!projectFormat.test(project) || typeof uid !== 'string' || !uid || uid.length > 128 ||
      !Number.isSafeInteger(created) || created <= 0) throw new Error('Invalid Firebase account identity');
  const scope = createHash('sha256').update(JSON.stringify([project, uid])).digest('base64url');
  // Local usernames cannot contain a colon. Firebase owns the creation timestamp.
  return { provider: 'firebase', id: 'firebase:' + scope, created };
}

function tokenParts(header, project, now, emulator) {
  if (typeof header !== 'string' || header.length > 16384) throw denied();
  const match = /^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]*)$/i.exec(header);
  if (!match) throw denied();
  const [, encodedHeader, encodedClaims, signature] = match;
  const parsed = encoded => {
    try { return JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')); }
    catch { throw denied(); }
  };
  const jose = parsed(encodedHeader), claims = parsed(encodedClaims);
  const validHeader = emulator ? jose?.alg === 'none' && !signature
    : jose?.alg === 'RS256' && typeof jose.kid === 'string' && jose.kid.length > 0 && jose.kid.length <= 128 && signature;
  if (!validHeader || !claims || claims.aud !== project || claims.iss !== 'https://securetoken.google.com/' + project ||
      typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 128 || claims.firebase?.tenant != null ||
      !Number.isSafeInteger(claims.exp) || claims.exp <= now ||
      !Number.isSafeInteger(claims.iat) || claims.iat > now || claims.iat >= claims.exp ||
      !Number.isSafeInteger(claims.auth_time) || claims.auth_time <= 0 || claims.auth_time > claims.iat) throw denied();
  return { claims, kid: jose.kid, signed: encodedHeader + '.' + encodedClaims, signature, token: match[0].slice(7) };
}

// Google rotates the Firebase Secure Token certificates. Share one fetch across
// concurrent requests and rate-limit refreshes for previously unseen key IDs.
function signingKeys(fetcher, clock) {
  let cached = {}, expires = 0, refreshUnknownAfter = 0, retryAfter = 0, pending;
  async function refresh() {
    const response = await fetcher(certificates, { redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw unavailable();
    const keys = await response.json();
    if (!keys || typeof keys !== 'object' || Array.isArray(keys) || !Object.keys(keys).length) throw unavailable();
    const ttl = Number(/(?:^|[,\s])max-age=(\d+)/i.exec(response.headers.get('cache-control') || '')?.[1] ?? 0);
    cached = keys;
    expires = clock() + Math.min(ttl, 86400) * 1000;
    refreshUnknownAfter = clock() + 60_000;
    return cached;
  }
  return async kid => {
    const time = clock();
    if (expires <= time || (!Object.hasOwn(cached, kid) && time >= refreshUnknownAfter)) {
      if (time < retryAfter) throw unavailable();
      pending ??= refresh().catch(() => {
        retryAfter = clock() + 5_000;
        throw unavailable();
      }).finally(() => { pending = null; });
      await pending;
    }
    if (!Object.hasOwn(cached, kid) || typeof cached[kid] !== 'string') throw denied();
    return cached[kid];
  };
}

// An optional, fail-closed test cohort. Never send account identifiers to logs or telemetry.
export function testAccountDigests(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64},[a-f0-9]{64}$/.test(value)) {
    throw new Error('Expected two MEZOL_FIREBASE_TEST_UID_SHA256 digests');
  }
  const accounts = new Set(value.split(','));
  if (accounts.size !== 2) throw new Error('Expected two distinct test accounts');
  return accounts;
}

// One end-user accounts:lookup checks account existence/disablement and returns
// creation time and validSince. Never authenticate by JWT decoding alone.
export function firebasePurchaseAuth(env, host, { fetcher = fetch, clock = Date.now } = {}) {
  const project = env.MEZOL_FIREBASE_AUTH_PROJECT;
  const selected = env.MEZOL_FIREBASE_TEST_UID_SHA256;
  const namedOnly = env.MEZOL_FIREBASE_REQUIRE_NAMED_ACCOUNT === '1';
  const cohort = selected === undefined ? null : testAccountDigests(selected);
  if (cohort && !project) throw new Error('Test accounts require an explicit Firebase project');
  if (!project) return async () => { throw denied(); };
  if (!projectFormat.test(project)) throw new Error('Invalid MEZOL_FIREBASE_AUTH_PROJECT');
  const emulator = env.MEZOL_FIREBASE_USE_AUTH_EMULATOR === '1';
  const emulatorHost = env.FIREBASE_AUTH_EMULATOR_HOST;
  let endpoint = toolkit;
  if (emulator || emulatorHost) {
    const authority = /^(?:127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})$/.exec(emulatorHost || '');
    if (!emulator || env.NODE_ENV === 'production' || !project.startsWith('demo-') || !loopbackBinding(host) ||
        !authority || Number(authority[1]) > 65535) throw new Error('Firebase emulator requires an explicit local demo project and loopback hosts');
    endpoint = 'http://' + emulatorHost + '/identitytoolkit.googleapis.com/v1/accounts:lookup';
  }
  const apiKey = emulator ? 'demo-key' : env.MEZOL_FIREBASE_WEB_API_KEY;
  if (!apiKey) throw new Error('Missing MEZOL_FIREBASE_WEB_API_KEY');
  const url = new URL(endpoint);
  url.searchParams.set('key', apiKey);
  const keyFor = signingKeys(fetcher, clock);
  return async req => {
    if (emulator && !loopbackClient(req.socket.remoteAddress)) throw denied();
    const { claims, kid, signed, signature, token } = tokenParts(req.headers.authorization, project, Math.floor(clock() / 1000), emulator);
    if (!emulator) {
      const key = await keyFor(kid);
      let valid;
      try { valid = verifySignature('RSA-SHA256', Buffer.from(signed), key, Buffer.from(signature, 'base64url')); }
      catch { throw unavailable(); }
      if (!valid) throw denied();
    }
    // Only trust claims after verifying the signature. Check again against the live account below.
    const provider = claims.firebase?.sign_in_provider;
    if (namedOnly && (typeof provider !== 'string' || !provider || provider === 'anonymous')) throw denied();
    if (cohort && !cohort.has(createHash('sha256').update(claims.sub).digest('hex'))) throw denied();
    let response, body;
    try {
      response = await fetcher(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idToken: token }) });
      body = await response.json();
    } catch { throw unavailable(); }
    if (!response.ok) {
      const code = String(body?.error?.message || '').split(' : ',1)[0];
      if (['INVALID_ID_TOKEN', 'TOKEN_EXPIRED', 'USER_DISABLED', 'USER_NOT_FOUND', 'CREDENTIAL_TOO_OLD_LOGIN_AGAIN'].includes(code)) throw denied();
      throw unavailable();
    }
    const record = body?.users?.length === 1 && body.users[0];
    if (!record || record.localId !== claims.sub || record.disabled || record.tenantId != null) throw denied();
    const created = Number(record.createdAt);
    const validSince = Number(record.validSince ?? 0);
    if (!Number.isSafeInteger(created) || created <= 0 || !Number.isSafeInteger(validSince) || validSince < 0) throw unavailable();
    if (claims.auth_time < validSince || claims.auth_time < Math.floor(created / 1000) || claims.exp * 1000 <= clock()) throw denied();
    return firebasePurchaseOwner(project, record.localId, created);
  };
}
