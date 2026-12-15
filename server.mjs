// Zero-dependency Node (>=18) server for a small group of friends:
//  - accounts (invite code) + personal data sync
//  - cached proxy for api.priceil.dev with API-key fallbacks (lib/keys.mjs)
//  - address geocoding (OpenStreetMap Nominatim), because the API has no store coordinates
import http from 'node:http';
import https from 'node:https';
import { cloudAccess, cloudContract, prepareCloudIntegration } from './lib/cloud-integration.mjs';
import { guestCatalogAdmission } from './lib/guest-catalog.mjs';
import { retailerRelease } from './lib/retailer-release.mjs';
import { dataRelease, runtimeBuild } from './lib/runtime-provenance.mjs';
import { prepareStage, claimStage, stageRouteAllowed } from './lib/stage.mjs';
import { readFile, writeFile } from 'node:fs/promises';
import { finished } from 'node:stream/promises';
import { existsSync, readFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createStore } from './lib/store.mjs';
import { createPool, mask } from './lib/keys.mjs';
import { requestBudget } from './lib/request-budget.mjs';
import { travelEstimates } from './lib/travel-estimates.mjs';
import { userId, validName, hashPassword, checkPassword, sign, verify, safeEqual } from './lib/auth.mjs';
import { runtimeTelemetry } from './admin/servers.mjs';
import { servingExecutor, servingRoute } from './lib/serving.mjs';
import { ownerScope } from './lib/private-profile.mjs';
import { accountRoutes } from './lib/account-platform.mjs';
import { sourceListsKey, sourceListRoutes } from './lib/source-lists.mjs';
import { eraseFirebasePurchaseAccount, purchaseKey, purchaseRoutes } from './lib/purchases.mjs';
import { catalogImagesPath, catalogImagesRoute } from './lib/catalog-images.mjs';
import { firebasePurchaseAuth } from './lib/firebase-purchase-auth.mjs';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const cloud = prepareCloudIntegration(process.env);
const stage = cloud ? null : prepareStage(process.env);
const env = cloud?.env ?? stage?.env ?? process.env;
const build = cloud?.build ?? runtimeBuild(process.env);
if (stage || cloud) {
  // Some optional evidence adapters read process.env at query time.
  for (const name of Object.keys(process.env)) if (name.startsWith('MEZOL_')) delete process.env[name];
  Object.assign(process.env, env);
  if (stage) claimStage(stage.root);
}
const API = env.PRICEIL_API || 'https://api.priceil.dev';
const PORT = Number(env.PORT || 3000);
const HOST = env.HOST || (env.PORT ? '0.0.0.0' : '127.0.0.1');   // hosting platforms set PORT and need 0.0.0.0
const v07Enabled = !!(stage || cloud) || (env.NODE_ENV !== 'production' && ['127.0.0.1','::1'].includes(HOST));
const DATA_DIR = cloud ? mkdtempSync(path.join(tmpdir(), 'mezol-integration-')) : env.DATA_DIR || path.join(__dir, 'data');
const INVITE = (env.INVITE_CODE || '').trim();                    // empty = anyone who reaches the server can register
const UA = 'priceil-split/0.3 (personal grocery tool)';
const TTL = 24 * 3600_000;
const SESSION_DAYS = 60;

mkdirSync(DATA_DIR, { recursive: true });
const store = createStore(env, DATA_DIR);
const releaseRefresh = cloud?.retailer ? retailerRelease(env, cloud.retailer) : null;
const executeServing = releaseRefresh?.execute ?? servingExecutor(env);
function checkedOrigin(value) {
  try {
    const url=new URL(value);
    if (['http:','https:'].includes(url.protocol) && !url.username && !url.password &&
        url.pathname==='/' && !url.search && !url.hash) return url.origin;
  } catch {}
  return null;
}
const publicOrigin = env.MEZOL_PUBLIC_ORIGIN ? checkedOrigin(env.MEZOL_PUBLIC_ORIGIN) : null;
if (env.MEZOL_PUBLIC_ORIGIN && !publicOrigin) throw new Error('Invalid MEZOL_PUBLIC_ORIGIN');
const admitApi = requestBudget(Number(env.MEZOL_API_REQUESTS_PER_MINUTE ?? 240));
const readTravelEstimate = travelEstimates(env.MEZOL_ROUTE_EVIDENCE_ROOT);
const firebaseOwner = firebasePurchaseAuth(env, HOST);
const sharedKeys = [...new Set((env.PRICEIL_API_KEYS || env.PRICEIL_API_KEY || '').split(/[,\s]+/).filter(Boolean))];
const pool = createPool({ api: API, sharedKeys, userAgent: UA });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (status, message) => Object.assign(new Error(message), { status });

let SECRET = env.SESSION_SECRET || '';
async function initSecret() {
  if (SECRET) return;
  SECRET = (await store.get('secret')) || randomBytes(32).toString('hex');
  await store.set('secret', SECRET);
}

// ---------- Price-IL response cache (shared by all users, so friends save each other requests) ----------
const CACHE_FILE = path.join(DATA_DIR, 'cache.json');
let cache = {};
try { if (existsSync(CACHE_FILE)) cache = JSON.parse(readFileSync(CACHE_FILE, 'utf8')); } catch { cache = {}; }
let cacheTimer = null;
const saveCache = () => { clearTimeout(cacheTimer); cacheTimer = setTimeout(() => {
  const now = Date.now(); for (const k in cache) if (now - cache[k].t > TTL) delete cache[k];
  writeFile(CACHE_FILE, JSON.stringify(cache)).catch(() => {});
}, 2000); };

const inflight = new Map();
const monitorToken = (env.MEZOL_MONITOR_TOKEN || '').trim();
const telemetry = monitorToken ? runtimeTelemetry(pool, store, () => Object.keys(cache).length) : null;
const catalogImages = catalogImagesRoute(env.MEZOL_CATALOG_IMAGE_ROOT);
function upstream(pathAndQuery, key) {
  const hit = cache[pathAndQuery];
  if (hit && Date.now() - hit.t < TTL) return Promise.resolve(hit.body);
  if (inflight.has(pathAndQuery)) return inflight.get(pathAndQuery);      // de-duplicate identical parallel calls
  const p = pool.request(pathAndQuery, key)
    .then((data) => { cache[pathAndQuery] = { t: Date.now(), body: data }; saveCache(); return data; })
    .finally(() => inflight.delete(pathAndQuery));
  inflight.set(pathAndQuery, p);
  return p;
}

// ---------- stores ----------
const norm = (s) => String(s || '').replace(/[\s\-"'׳״]/g, '').toLowerCase();
async function getStores(city, key) {
  const items = [];
  for (let page = 1; page < 20; page++) {
    const d = await upstream(`/stores?city=${encodeURIComponent(city)}&limit=100&page=${page}`, key);
    items.push(...d.items);
    if (items.length >= d.total || !d.items.length) break;
  }
  const c = norm(city);
  return items
    .filter((s) => norm(s.city).includes(c) || (!s.city && (norm(s.address).includes(c) || norm(s.storeName).includes(c))))
    .map((s) => {
      const parent = s.chain?.chainName || (s.chainId === '7290027600007' ? 'שופרסל' : '');
      const sub = /^\d*$/.test(s.subchainName || '') ? '' : s.subchainName;
      return { id: s.id, chain: sub || parent || s.chainId, parent: parent || sub || s.chainId,
        name: s.storeName, street: s.address || '', address: [s.address, s.city].filter(Boolean).join(', ') };
    });
}

// ---------- products ----------
const flat = (d) => [d.bestMatch, ...(d.allOthers || [])].filter(Boolean);
async function searchProducts(q, storeIds, key) {
  const enc = encodeURIComponent(q);
  // products that are actually on the shelf in the user's stores make far better candidates than a global search
  const [global, ...locals] = await Promise.all([
    upstream(`/products?q=${enc}&limit=8`, key).then(flat),
    ...storeIds.slice(0, 2).map((id) => upstream(`/products/${encodeURIComponent(id)}/like?q=${enc}&limit=6`, key).then(flat).catch(() => [])),
  ]);
  const list = [], seen = new Set();
  const push = (p, local) => { if (p && !seen.has(p.itemCode)) { seen.add(p.itemCode); list.push({ p, local }); } };
  for (let i = 0; i < 8; i++) { for (const l of locals) push(l[i], true); push(global[i], false); }
  return list.map(({ p, local }) => ({
    barcode: p.itemCode, name: p.itemName?.trim().replace(/\s+/g, ' '), local,
    quantity: p.quantity && Number(p.quantity) ? Number(p.quantity) : null,
    unit: p.unitQty || null, weighted: !!p.isWeighted, manufacturer: p.manufacturerName || null,
  }));
}
async function getPrices(barcode, key) {
  let d;
  try { d = await upstream(`/products/${encodeURIComponent(barcode)}/prices`, key); }
  catch (e) { if (e.status === 404) return { barcode, prices: [] }; throw e; }
  return { barcode, name: d.product?.itemName?.trim(),
    prices: (d.prices || []).map((p) => ({ storeId: Number(p.storeId), price: Number(p.price), date: p.priceUpdateDate })) };
}

// ---------- geocoding (Nominatim: max 1 request/second; results kept in the store) ----------
let geo = {}, geoSaveTimer = null;
const saveGeo = () => { clearTimeout(geoSaveTimer); geoSaveTimer = setTimeout(() => store.set('geo', geo).catch(() => {}), 3000); };
let geoChain = Promise.resolve(), geoLast = 0;
function nominatim(q) {
  if (q in geo) return Promise.resolve(geo[q]);
  const run = async () => {
    if (q in geo) return geo[q];
    await sleep(Math.max(0, geoLast + 1100 - Date.now()));
    geoLast = Date.now();
    const res = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=il&accept-language=he&q=${encodeURIComponent(q)}`,
      { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`geocode HTTP ${res.status}`);
    const [hit] = await res.json();
    geo[q] = hit ? { lat: +hit.lat, lon: +hit.lon, label: hit.display_name?.split(',').slice(0, 3).join(',') } : null;
    saveGeo();
    return geo[q];
  };
  const p = geoChain.then(run, run);
  geoChain = p.catch(() => {});
  return p;
}
const km = (a, b) => {
  const r = (d) => (d * Math.PI) / 180, h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lon - a.lon) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};
async function locateStore(s, city, center) {
  const street = s.street.replace(/[/#*]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!street || /^\d+$/.test(street)) return null;
  const noNum = street.replace(/\d+/g, ' ').replace(/\s+/g, ' ').trim();
  for (const [q, approx] of [[`${street}, ${city}`, false], [`${noNum}, ${city}`, true]]) {
    if (!q.trim() || q.startsWith(',')) continue;
    const hit = await nominatim(q);
    // a hit far from the city (or the city centroid itself) is a wrong match, not a store
    if (hit && (!center || (km(hit, center) < 25 && km(hit, center) > 0.02))) return { lat: hit.lat, lon: hit.lon, approx };
  }
  return null;
}
const geoJobs = new Map(); // city -> { total, done, coords, finished }
async function geoForCity(city, key) {
  let job = geoJobs.get(city);
  if (!job) {
    const stores = await getStores(city, key);
    job = { total: stores.length, done: 0, coords: {}, finished: false };
    geoJobs.set(city, job);
    (async () => {
      let center = null;
      try { center = await nominatim(city); } catch {}
      for (const s of stores) {
        try { const c = await locateStore(s, city, center); if (c) job.coords[s.id] = c; } catch {}
        job.done++;
      }
      job.finished = true;
    })();
  }
  return { total: job.total, done: job.done, finished: job.finished, coords: job.coords };
}

// ---------- accounts ----------
const cookieOf = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((p) => p.length === 2)).split_session;
async function currentUser(req) {
  const tok = verify(cookieOf(req), SECRET);
  if (!tok) return null;
  const u = await store.get('user:' + tok.u);
  // Previously issued tokens only contain their expiry. Recover their issue
  // time so deleting and recreating a username cannot revive the old cookie.
  const sameAccount = u && (tok.created === undefined
    ? u.created == null || tok.exp - SESSION_DAYS * 86400000 >= u.created : tok.created === u.created);
  return sameAccount && u.v === tok.v ? u : null;
}
function sessionCookie(req, user) {
  const secure = publicOrigin?.startsWith('https://') || req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  const token = user ? sign({ u: user.id, created: user.created, v: user.v, exp: Date.now() + SESSION_DAYS * 86400000 }, SECRET) : '';
  return `split_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${user ? SESSION_DAYS * 86400 : 0}${secure}`;
}
const attempts = new Map(); // ip -> { n, reset }
function throttleAuth(req) {
  const ip = req.socket.remoteAddress || '?';
  const now = Date.now(), a = attempts.get(ip);
  if (!a || a.reset < now) { attempts.set(ip, { n: 1, reset: now + 10 * 60_000 }); return; }
  if (++a.n > 15) throw fail(429, 'יותר מדי ניסיונות. נסה שוב בעוד כמה דקות.');
}
async function readJson(req, max = 400_000) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > max) throw fail(413, 'הבקשה גדולה מדי'); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw fail(400, 'JSON לא תקין'); }
}
const publicUser = (u) => ({ name: u.name, hasKey: !!u.apiKey, keyMask: mask(u.apiKey) });

async function register(req, res) {
  throttleAuth(req);
  const { username, password, invite } = await readJson(req);
  if (INVITE && !safeEqual(String(invite || '').trim(), INVITE)) throw fail(403, 'קוד ההזמנה שגוי.');
  if (!validName(username)) throw fail(400, 'שם משתמש: 2 עד 24 תווים, אותיות, ספרות, נקודה, מקף או קו תחתון.');
  if (String(password || '').length < 6) throw fail(400, 'הסיסמה צריכה להיות באורך 6 תווים לפחות.');
  const id = userId(username);
  if (await store.get('user:' + id)) throw fail(409, 'שם המשתמש הזה כבר תפוס.');
  const user = { id, name: String(username).trim(), ...hashPassword(password), v: 1, created: Date.now(), apiKey: '' };
  await store.set('user:' + id, user);
  res.setHeader('set-cookie', sessionCookie(req, user));
  return { user: publicUser(user), data: null };
}
async function login(req, res) {
  throttleAuth(req);
  const { username, password } = await readJson(req);
  const user = await store.get('user:' + userId(username));
  if (!user || !checkPassword(password, user)) throw fail(401, 'שם המשתמש או הסיסמה שגויים.');
  res.setHeader('set-cookie', sessionCookie(req, user));
  return { user: publicUser(user), data: await store.get('data:' + user.id) };
}
async function setKey(req, user) {
  const key = String((await readJson(req)).key || '').trim();
  if (key.length > 200) throw fail(400, 'מפתח לא תקין.');
  let usage = null;
  if (key) {                                     // check it against Price-IL before saving
    const r = await fetch(API + '/me', { headers: { 'x-api-key': key, 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
    if (!r) throw fail(502, 'אין תשובה מ־Price-IL. נסה שוב.');
    if (r.status === 401 || r.status === 403) throw fail(400, 'Price-IL דחה את המפתח. בדוק שהעתקת אותו במלואו.');
    usage = (await r.json().catch(() => ({}))).data ?? null;
  }
  if (user.apiKey && user.apiKey !== key) pool.forget(user.apiKey);
  user.apiKey = key;
  await store.set('user:' + user.id, user);
  return { user: publicUser(user), usage };
}
async function keyUsage(user) {
  if (!user.apiKey) return null;
  const r = await fetch(API + '/me', { headers: { 'x-api-key': user.apiKey, 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
  return r && r.ok ? (await r.json().catch(() => ({}))).data ?? null : null;
}

// ---------- HTTP ----------
const need = (u, k) => { const v = u.searchParams.get(k); if (!v || !v.trim()) throw fail(400, `missing ${k}`); return v.trim().slice(0, 200); };
const open = {   // no session needed
  'GET /healthz': async () => ({ ok: true, ...build, ...dataRelease(releaseRefresh?.activeReleaseId()) }),
  'GET /api/session': async (u, req) => {
    const user = await currentUser(req);
    if (!user) return { user: null, data: null, inviteRequired: !!INVITE };
    const data = await store.get('data:' + user.id);
    return { user: publicUser(user), data, inviteRequired: !!INVITE };
  },
  'POST /api/auth/register': (u, req, res) => register(req, res),
  'POST /api/auth/login': (u, req, res) => login(req, res),
  'POST /api/auth/logout': async (u, req, res) => { res.setHeader('set-cookie', sessionCookie(req, null)); return {}; },
};
const privateShopping = {
  ...purchaseRoutes(store, executeServing, readJson),
  ...sourceListRoutes(store, readJson),
  ...accountRoutes(store, readJson, executeServing),
  'GET /api/account/v1/private-data': async (u, req, res, me) => {
    const current=await store.get(sourceListsKey(me));
    return {scope:ownerScope(me), state:current?.deleted ? 'erased' : 'available'};
  },
  'DELETE /api/account/v1/private-data': async (u, req, res, me) => {
    const body = await readJson(req, 512);
    if (body?.confirm !== 'erase-private-shopping-data') throw fail(400, 'Explicit deletion confirmation required');
    if (me.provider !== 'firebase') throw fail(400, 'Use the account deletion route for a cookie account');
    if (typeof body.scope !== 'string' || Object.keys(body).some(k => !['scope','confirm'].includes(k)))
      throw fail(400, 'Review the account before deletion');
    if (body.scope !== ownerScope(me)) throw fail(409, 'Account changed');
    await eraseFirebasePurchaseAccount(store, me);
    return {erased:true, scope:'private-shopping'};
  },
};
const authed = {
  ...privateShopping,
  'GET /api/stores': (u, req, res, me) => getStores(need(u, 'city'), me.apiKey),
  'GET /api/search': (u, req, res, me) => searchProducts(need(u, 'q'), (u.searchParams.get('storeIds') || '').split(',').filter((x) => /^\d+$/.test(x)), me.apiKey),
  'GET /api/prices': (u, req, res, me) => getPrices(need(u, 'barcode'), me.apiKey),
  'GET /api/geo': (u, req, res, me) => geoForCity(need(u, 'city'), me.apiKey),
  'GET /api/geocode': async (u) => { const hit = await nominatim(need(u, 'q')); if (!hit) throw fail(404, 'הכתובת לא נמצאה'); return hit; },
  'GET /api/status': async (u, req, res, me) => pool.status(me.apiKey),
  'PUT /api/me/data': async (u, req, res, me) => { const body = await readJson(req); await store.set('data:' + me.id, { ...body, _saved: Date.now() }); return { saved: true }; },
  'PUT /api/me/key': (u, req, res, me) => setKey(req, me),
  'GET /api/me/usage': async (u, req, res, me) => ({ usage: await keyUsage(me), pool: pool.status(me.apiKey) }),
  'PUT /api/me/password': async (u, req, res, me) => {
    const { current, next } = await readJson(req);
    if (!checkPassword(current, me)) throw fail(401, 'הסיסמה הנוכחית שגויה.');
    if (String(next || '').length < 6) throw fail(400, 'הסיסמה צריכה להיות באורך 6 תווים לפחות.');
    Object.assign(me, hashPassword(next), { v: me.v + 1 });
    await store.set('user:' + me.id, me);
    res.setHeader('set-cookie', sessionCookie(req, me));
    return {};
  },
  'DELETE /api/me': async (u, req, res, me) => {
    const removed = await store.deleteAccount(me, ['sally:' + me.id, 'data:' + me.id, purchaseKey(me), sourceListsKey(me)]);
    if (!removed) throw fail(409, 'החשבון השתנה. יש להתחבר מחדש.');
    res.setHeader('set-cookie', sessionCookie(req, null));
    return {};
  },
};
const MIME = { '.json': 'application/json; charset=utf-8', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json; charset=utf-8' };
const PUBLIC = path.join(__dir, 'dist');
const serving = servingRoute(env, executeServing, {
  build, allowValidatedOrigin: !!cloud, admit: cloud?.guestCatalog ? guestCatalogAdmission() : null,
});
const sdkModules = new Set([
  'client.mjs', 'catalog-requirements.mjs', 'offer-eligibility.mjs', 'shopping-intent.mjs', 'shopping-signals.mjs',
  'journey-metrics.mjs', 'route-costs.mjs', 'shopping-choices.mjs', 'account-sync.mjs',
  'guest-library.mjs', 'household.mjs', 'account-privacy.mjs', 'offline-shopping.mjs', 'visit-sync.mjs'
]);

let activePrivateRequests = 0;
const admitPrivateAccount = requestBudget(48);

const handle = async (req, res) => {
  let u;
  try {
    if (!req.url.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) throw Error();
    u = new URL(req.url, 'http://x');
  } catch {
    res.writeHead(400, {'cache-control':'no-store'});
    return res.end();
  }
  const route = `${req.method} ${u.pathname}`;
  if (telemetry) res.once('finish', () => telemetry.observe(res.statusCode));
  if (route === 'GET /api/admin/metrics' && telemetry) {
    const allowed = safeEqual(req.headers.authorization || '', 'Bearer ' + monitorToken);
    res.writeHead(allowed ? 200 : 403, {'content-type':'application/json; charset=utf-8', 'cache-control':'no-store'});
    return res.end(JSON.stringify(allowed ? telemetry.snapshot() : {error:'forbidden'}));
  }
  try {
    if (cloud && cloudAccess(cloud, req, res, route, u.pathname, privateShopping)) return;
    if (cloud && route === 'GET /readyz') {
      if (!admitApi(req.socket.remoteAddress)) throw fail(429, 'API request budget reached');
      if (releaseRefresh && !releaseRefresh.activeReleaseId()) throw fail(503, 'Retailer release unavailable');
      const probe = await executeServing({ operation: 'regions' });
      if (probe.status !== 200) throw fail(503, 'Reader unavailable');
      if (cloud.privateEnabled) await (store.probe ? store.probe() : store.get('geo'));
      const evidence = releaseRefresh ? releaseRefresh.readiness()
        : { kind: 'synthetic_fixture', release_id: cloud.release, fixture: cloud.variant };
      if (!evidence?.release_id || evidence.release_id !== probe.data?.release_id)
        throw fail(503, 'Reader release changed during readiness probe');
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ...evidence, revision: cloud.revision,
        build_sha: build.build_sha, image_digest: build.image_digest, ...dataRelease(evidence.release_id),
        durable: cloud.privateEnabled, uptime_seconds: Math.floor(process.uptime()),
        node_rss_bytes: process.memoryUsage.rss() }));
    }
    if (!v07Enabled && /^\/api\/[^/]+\/v1(?:\/|$)/.test(u.pathname)) throw fail(404,'not found');
    if (stage) {
      res.setHeader('x-content-type-options','nosniff');
      res.setHeader('cross-origin-resource-policy','same-origin');
      res.setHeader('referrer-policy','no-referrer');
      if (req.headers.host !== stage.authority || !req.socket.authorized ||
          (req.headers.origin && checkedOrigin(req.headers.origin) !== publicOrigin) ||
          (req.headers['sec-fetch-site'] && !['same-origin','none'].includes(req.headers['sec-fetch-site'])))
        throw fail(403,'Invalid staging origin');
      if (!stageRouteAllowed(route, u.pathname, privateShopping)) throw fail(404,'not found');
      if (Object.hasOwn(privateShopping, route) && !req.headers.authorization) throw fail(401,'Firebase bearer required');
    }
    if (u.pathname.startsWith('/api/') && !admitApi(req.socket.remoteAddress)) {
      res.setHeader('retry-after','60');
      throw fail(429, 'API request budget reached');
    }
    if (!cloud && u.pathname.startsWith('/api/') && req.method !== 'GET' && req.headers.origin) {
      const expected = publicOrigin ?? checkedOrigin((req.socket.encrypted ? 'https://' : 'http://') + req.headers.host);
      if (!expected || checkedOrigin(req.headers.origin) !== expected) {
        throw fail(403, 'cross-site request');
      }
    }
    if (req.method === 'GET' && u.pathname.startsWith('/api/sdk/v1/')) {
      const name = u.pathname.slice('/api/sdk/v1/'.length);
      if (!sdkModules.has(name)) throw fail(404, 'Unknown SDK module');
      const source = await readFile(path.join(__dir, 'sdk', name));
      res.writeHead(200, {'content-type':'text/javascript; charset=utf-8','cache-control':cloud ? 'no-store' : 'no-cache','x-content-type-options':'nosniff'});
      return res.end(source);
    }
    if (route === 'GET /api/contract/v1/openapi.json') {
      const baseSchema = await readFile(path.join(__dir, 'docs/backend-v0.7/openapi.json'));
      const schema = cloud ? cloudContract(baseSchema, cloud) : baseSchema;
      res.writeHead(200, {'content-type':'application/json; charset=utf-8','cache-control':cloud ? 'no-store' : 'no-cache','x-content-type-options':'nosniff'});
      return res.end(schema);
    }
    if (route === 'POST /api/route/v1/estimate') {
      if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw fail(415,'Expected JSON');
      const estimate = await readTravelEstimate(await readJson(req, 2048));
      res.writeHead(200, {'content-type':'application/json; charset=utf-8','cache-control':'no-store'});
      return res.end(JSON.stringify(estimate));
    }
    if (u.pathname === catalogImagesPath || u.pathname.startsWith(catalogImagesPath + '/')) return await catalogImages(req, res, u);
    if (serving && route === 'POST /api/serving/v1') {
      if (cloud?.retailer && !cloud.guestCatalog) {
        const authStarted = performance.now();
        await firebaseOwner(req);
        req.retailerAuthMs = performance.now() - authStarted;
      }
      return await serving(req, res);
    }
    const budgetedPrivate = cloud?.privateGuest && Object.hasOwn(privateShopping, route);
    if (budgetedPrivate) {
      if (activePrivateRequests >= 3) throw Object.assign(fail(429, 'Private API is busy'), {retryAfter: 3});
      activePrivateRequests++;
    }
    try {
      let handler = open[route], me = null;
      if (!handler && authed[route]) {
        me = privateShopping[route] && req.headers.authorization !== undefined
          ? await firebaseOwner(req) : await currentUser(req);
        if (!me) throw fail(401, 'צריך להתחבר מחדש.');
        if (budgetedPrivate && !admitPrivateAccount(me.id))
          throw Object.assign(fail(429, 'Private account request budget reached'), {retryAfter: 60});
        handler = authed[route];
      }
      if (handler) {
        if (!cloud && req.method !== 'GET' && req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) throw fail(403, 'cross-site request');
        const data = await handler(u, req, res, me);
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ success: true, data }));
        if (budgetedPrivate) await finished(res, {cleanup:true}).catch(() => {});
        return;
      }
    } finally {
      if (budgetedPrivate) activePrivateRequests--;
    }
    if (u.pathname.startsWith('/api/')) throw fail(404, 'not found');
    if (u.pathname === '/sally.html') { res.writeHead(302, {location:'/'}); return res.end(); }
    if (u.pathname === '/admin') { res.writeHead(302, {location:'/admin/'}); return res.end(); }
    const rel = ['/', '/live', '/live/'].includes(u.pathname) ? 'index.html' : u.pathname === '/admin/' ? 'admin/index.html' : decodeURIComponent(u.pathname.slice(1));
    const file = path.resolve(PUBLIC, rel);
    if (file !== PUBLIC && !file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
    const buf = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
    res.end(buf);
  } catch (e) {
    const status = e.code === 'ENOENT' || e.code === 'EISDIR' ? 404 : e.status || 502;
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
      ...(e.retryAfter && {'retry-after': String(e.retryAfter)}) });
    res.end(JSON.stringify({ success: false, message: status >= 500 ? 'Service unavailable' : e.message }));
  }
};
const server = stage ? https.createServer(stage.tls,handle) : http.createServer(handle);
if (stage || cloud) {
  server.maxConnections = 96;
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  server.setTimeout(20000, socket => socket.destroy());
  for (const signal of ['SIGTERM','SIGINT']) process.once(signal, () => {
    server.close(() => process.exit(0));
  });
}

await initSecret();
geo = cloud?.privateEnabled ? {} : (await store.get('geo').catch(() => null)) || {};
server.listen(PORT, HOST, () => {
  if (cloud?.retailer) return console.log('Authenticated retailer integration listening');
  if (cloud) return console.log('Restricted cloud integration listening with synthetic fixture ' + cloud.release);
  if (stage) return console.log('Isolated mTLS staging ' + publicOrigin + ' synthetic ' + stage.release);
  console.log(`סל מפוצל → http://localhost:${server.address().port}`);
  console.log(`  storage: ${store.kind} · shared API keys: ${sharedKeys.length} · registration: ${INVITE ? 'invite code' : 'OPEN (set INVITE_CODE before sharing the link)'}`);
});
