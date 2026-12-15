import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { safeEqual } from './auth.mjs';
import { testAccountDigests } from './firebase-purchase-auth.mjs';
import { guestCatalogOperations } from './guest-catalog.mjs';
import { runtimeBuild } from './runtime-provenance.mjs';
import { checkReader, stageRouteAllowed } from './stage.mjs';

const keyPattern = /^[A-Za-z0-9_-]{43,128}$/;
const methods = new Set(['GET', 'POST', 'DELETE']);
const requestHeaders = new Set(['accept', 'authorization', 'content-type', 'x-mezol-integration-key']);

function httpsOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.origin !== value) throw Error('Expected a canonical HTTPS origin');
  return url;
}

export function prepareCloudIntegration(env) {
  if (env.MEZOL_CLOUD_INTEGRATION !== '1') return null;
  const northflankHost = env.NF_HOSTS?.split(',')[0];
  const origin = httpsOrigin(env.MEZOL_PUBLIC_ORIGIN || env.RENDER_EXTERNAL_URL ||
    (northflankHost && 'https://' + northflankHost));
  const allowedOrigins = new Set([origin.origin]);
  for (const value of (env.MEZOL_INTEGRATION_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean))
    allowedOrigins.add(httpsOrigin(value).origin);
  const key = env.MEZOL_INTEGRATION_KEY ?? '';
  if (env.MEZOL_STAGE_ROOT || !keyPattern.test(key) || !keyPattern.test(env.SESSION_SECRET ?? '') ||
      env.NODE_ENV !== 'production' || env.IS_PULL_REQUEST === 'true')
    throw Error('Cloud integration requires dedicated keys and a deployed integration service');
  const port = Number(env.PORT || 10000);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Invalid integration port');
  if (env.MEZOL_CLOUD_DATA && env.MEZOL_CLOUD_DATA !== 'retailer') throw Error('Unknown cloud data mode');
  const real = env.MEZOL_CLOUD_DATA === 'retailer';
  const guestCatalog = env.MEZOL_GUEST_CATALOG === '1';
  if (guestCatalog && !real) throw Error('Guest catalog requires verified retailer data');
  checkReader(env.MEZOL_SERVING_ROOT);
  let retailer, fixture, variant, root;
  if (real) {
    const url = new URL(env.MEZOL_RELEASE_URL);
    const releaseKey = env.MEZOL_RELEASE_READER_KEY;
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
        !['/v1/release', '/v2/manifest'].includes(url.pathname) || !/^[a-f0-9]{64}$/.test(releaseKey || '') ||
        env.MEZOL_INTEGRATION_FIXTURE || env.MEZOL_FIXTURE_ROOT)
      throw Error('Retailer mode requires a separate HTTPS release gate');
    retailer = { url: url.href, key: releaseKey, stop: env.MEZOL_RELEASE_STOP === '1' };
  } else {
    variant = env.MEZOL_INTEGRATION_FIXTURE || 'r7';
    if (!['r7', 'r8'].includes(variant)) throw Error('Unknown synthetic fixture');
    root = join(env.MEZOL_FIXTURE_ROOT || '/opt/mezol-fixtures', variant);
    fixture = JSON.parse(readFileSync(join(root, 'fixture.json'), 'utf8'));
    if (fixture.kind !== 'synthetic_fixture' || fixture.variant !== variant || !/^[a-f0-9]{64}$/.test(fixture.release_id))
      throw Error('Invalid synthetic fixture');
  }
  const privateGuest = env.MEZOL_PRIVATE_STORE === 'firestore-private';
  if (privateGuest && !guestCatalog) throw Error('Private Firestore requires guest catalog mode');
  const privateEnabled = privateGuest || env.MEZOL_PRIVATE_STORE === 'firestore-fixture';
  if (privateEnabled) {
    if (env.MEZOL_FIREBASE_AUTH_PROJECT !== 'me-zol' || !env.MEZOL_FIREBASE_WEB_API_KEY)
      throw Error('Cloud integration requires the me-zol Firebase project');
    if (!privateGuest || env.MEZOL_FIREBASE_TEST_UID_SHA256 !== undefined) testAccountDigests(env.MEZOL_FIREBASE_TEST_UID_SHA256);
  } else if (env.MEZOL_PRIVATE_STORE || real) {
    throw Error('Unsupported cloud private store');
  }
  const privateBudget = env.MEZOL_FIREBASE_TEST_UID_SHA256 === undefined
    ? (env.MEZOL_FIRESTORE_PRIVATE_DAILY_OPERATIONS ?? '800') : '800';
  const scoped = {
    PATH: env.PATH,
    NODE_ENV: env.NODE_ENV,
    HOST: '0.0.0.0',
    PORT: String(port),
    SESSION_SECRET: env.SESSION_SECRET,
    MEZOL_PUBLIC_ORIGIN: origin.origin,
    MEZOL_NATIONAL_SHOPPING: '1',
    MEZOL_SERVING_ROOT: env.MEZOL_SERVING_ROOT,
    MEZOL_SERVING_PYTHON: env.MEZOL_SERVING_PYTHON || 'python3',
    MEZOL_SERVING_DATA_KIND: real ? 'retailer_snapshot' : fixture.kind,
    ...(!real && {
      MEZOL_SERVING_STORAGE: join(root, 'storage.json'),
      MEZOL_SERVING_AT: fixture.at,
      MEZOL_REQUIRED_RELEASE: fixture.release_id,
    }),
    MEZOL_READER_COUNT: '1',
    ...(privateGuest
      ? { MEZOL_FIRESTORE_PRIVATE_DAILY_OPERATIONS: privateBudget, MEZOL_FIREBASE_REQUIRE_NAMED_ACCOUNT: '1' }
      : { MEZOL_PRIVATE_BYTES: String(128 * 1024), MEZOL_FIRESTORE_FIXTURE_DAILY_REQUESTS: '800' }),
    MEZOL_API_REQUESTS_PER_MINUTE: '240',
  };
  if (privateEnabled) {
    for (const name of [
      'MEZOL_PRIVATE_STORE', 'MEZOL_FIREBASE_AUTH_PROJECT', 'MEZOL_FIREBASE_WEB_API_KEY',
      'MEZOL_FIREBASE_TEST_UID_SHA256', 'MEZOL_FIRESTORE_FIXTURE_UID', 'MEZOL_FIRESTORE_FIXTURE_EMAIL',
      'MEZOL_FIRESTORE_FIXTURE_PASSWORD', 'MEZOL_FIRESTORE_FIXTURE_REFRESH_TOKEN',
    ]) if (env[name] !== undefined) scoped[name] = env[name];
  }
  const build = runtimeBuild(env);
  return {
    env: scoped, key, authority: origin.host, allowedOrigins, privateEnabled,
    retailer, guestCatalog, privateGuest, release: fixture?.release_id, variant,
    build, revision: build.build_sha ?? null,
  };
}

function guestRoute(method, path) {
  if (method === 'POST') return ['/api/serving/v1', '/api/route/v1/estimate'].includes(path);
  if (method !== 'GET') return false;
  return path === '/api/contract/v1/openapi.json' ||
    path.startsWith('/api/sdk/v1/') || /^\/api\/catalog\/v1\/images(?:\/|$)/.test(path);
}

const deny = status => Object.assign(new Error(status === 404 ? 'Not found' : 'Integration access denied'), { status });

export function cloudAccess(config, req, res, route, pathname, privateShopping) {
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('x-robots-tag', 'noindex, nofollow');
  res.setHeader('cross-origin-resource-policy', 'same-origin');
  if (route === 'GET /healthz') return false; // public provider liveness probe, no downstream work
  const origin = req.headers.origin;
  if (req.headers.host !== config.authority ||
      (origin !== undefined && !config.allowedOrigins.has(origin)) ||
      (origin === undefined && ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site']))) throw deny(403);
  if (origin) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('access-control-expose-headers', 'Retry-After');
    res.setHeader('cross-origin-resource-policy', 'cross-origin');
    res.setHeader('vary', 'Origin');
  }
  const allowed = (method) => (method === 'GET' && pathname === '/readyz') ||
    stageRouteAllowed(method + ' ' + pathname, pathname, config.privateEnabled ? privateShopping : {});
  const needsKey = method => !(config.guestCatalog && guestRoute(method, pathname)) &&
    !(config.privateGuest && Object.hasOwn(privateShopping, method + ' ' + pathname));
  if (req.method === 'OPTIONS') {
    const method = req.headers['access-control-request-method'];
    const headers = (req.headers['access-control-request-headers'] || '').toLowerCase().split(',').map(h => h.trim());
    if (!origin || !methods.has(method) || !allowed(method) ||
        (needsKey(method) && !headers.includes('x-mezol-integration-key')) || headers.some(h => !requestHeaders.has(h))) throw deny(403);
    res.setHeader('access-control-allow-methods', method);
    res.setHeader('access-control-allow-headers', [...requestHeaders].join(', '));
    res.setHeader('access-control-max-age', '300');
    res.setHeader('vary', 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers');
    res.writeHead(204).end();
    return true;
  }
  if (needsKey(req.method) && !safeEqual(req.headers['x-mezol-integration-key'] || '', config.key)) throw deny(403);
  if (!allowed(req.method)) throw deny(404);
  if ((Object.hasOwn(privateShopping, route) || (config.retailer && !config.guestCatalog && route === 'POST /api/serving/v1')) &&
      !req.headers.authorization)
    throw Object.assign(new Error('Firebase bearer required'), { status: 401 });
  return false;
}

export function cloudContract(source, config) {
  const contract = JSON.parse(source);
  contract.servers = [{ url: config.env.MEZOL_PUBLIC_ORIGIN, description: config.guestCatalog ? 'Guest retailer catalog and Firebase account API' :
    config.retailer ? 'Authenticated retailer integration' : 'Restricted synthetic integration' }];
  contract.components.securitySchemes.integrationKey = {
    type: 'apiKey', in: 'header', name: 'X-MeZol-Integration-Key',
  };
  for (const [pathname, item] of Object.entries(contract.paths)) {
    if (pathname === '/healthz') continue;
    for (const [method, operation] of Object.entries(item)) {
      if (!methods.has(method.toUpperCase())) continue;
      const requiresFirebase = (config.retailer && !config.guestCatalog && pathname === '/api/serving/v1' && method === 'post') ||
        operation.security?.some(requirement => Object.hasOwn(requirement, 'firebaseIdToken'));
      if (!config.privateEnabled && requiresFirebase) {
        delete item[method];
        continue;
      }
      const keyRequired = !(config.guestCatalog && guestRoute(method.toUpperCase(), pathname)) &&
        !(config.privateGuest && requiresFirebase);
      const security = { ...(keyRequired && { integrationKey: [] }), ...(requiresFirebase && { firebaseIdToken: [] }) };
      operation.security = Object.keys(security).length ? [security] : [];
    }
    if (!Object.keys(item).length) delete contract.paths[pathname];
  }
  if (config.guestCatalog) {
    const request = contract.components.schemas.ServingRequest;
    request.oneOf = request.oneOf.filter(({ $ref }) => guestCatalogOperations.has($ref.split('Request_').at(-1)));
    const operation = contract.paths['/api/serving/v1'].post;
    const responses = operation['x-operation-response-schemas'];
    operation['x-operation-response-schemas'] = Object.fromEntries(
      Object.entries(responses).filter(([id]) => guestCatalogOperations.has(id)));
  }
  return JSON.stringify(contract);
}
