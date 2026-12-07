// Key-pool fallbacks, auth helpers and the Upstash store adapter — all against local fakes (no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createPool } from '../lib/keys.mjs';
import { createStore } from '../lib/store.mjs';
import { hashPassword, checkPassword, sign, verify } from '../lib/auth.mjs';

const fake = (handler) => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    const key = opts.headers['x-api-key'] || '';
    calls.push(key);
    const r = handler(key, calls.length);
    return { status: r.status, ok: r.status < 400, headers: new Map(Object.entries(r.headers || {})), json: async () => r.body ?? { success: true, data: { via: key } } };
  };
  return { calls, fetchImpl };
};
const mk = (f, extra = {}) => createPool({ api: 'http://x', sharedKeys: ['S1', 'S2'], userAgent: 't', fetchImpl: f.fetchImpl, maxWaitMs: 50, ...extra });

test('keyless first (free, no monthly quota), then own key, then shared keys', async () => {
  const f = fake(() => ({ status: 200 }));
  const pool = mk(f, { anonLimit: 2 });
  const via = [];
  for (let i = 0; i < 4; i++) via.push((await pool.request('/p', 'MINE')).via);
  assert.deepEqual(via, ['', '', 'MINE', 'MINE']);
  assert.equal((await pool.request('/p')).via, 'S1');           // a user without a key overflows to the shared pool
});

test('429 on one source falls through to the next; 401 disables a bad key', async () => {
  const f = fake((key) => (key === '' ? { status: 429 } : key === 'MINE' ? { status: 401 } : key === 'S1' ? { status: 429 } : { status: 200 }));
  const pool = mk(f);
  assert.equal((await pool.request('/p', 'MINE')).via, 'S2');
  assert.deepEqual(f.calls, ['', 'MINE', 'S1', 'S2']);
  f.calls.length = 0;
  assert.equal((await pool.request('/p', 'MINE')).via, 'S2');   // cooling/disabled sources are skipped outright
  assert.deepEqual(f.calls, ['S2']);
  const st = pool.status('MINE').slots.map((s) => s.state);
  assert.deepEqual(st, ['cooling', 'disabled', 'cooling', 'ok']);
});

test('everything exhausted → clear 429 error instead of hanging', async () => {
  const pool = mk(fake(() => ({ status: 429 })));
  await assert.rejects(pool.request('/p'), (e) => e.status === 429);
});

test('4xx from the API is passed through, per-minute limit is learned from headers', async () => {
  const f = fake((k, n) => (n === 1 ? { status: 200, headers: { 'x-ratelimit-limit-free': '20' } } : { status: 404, body: { success: false, message: 'Store 999 not found' } }));
  const pool = mk(f, { anonLimit: 5 });
  await pool.request('/a');
  assert.equal(pool.status().slots[0].limit, 19);
  await assert.rejects(pool.request('/b'), (e) => e.status === 404 && /999/.test(e.message));
});

test('passwords and signed sessions', () => {
  const rec = hashPassword('secret12');
  assert.ok(checkPassword('secret12', rec)); assert.ok(!checkPassword('secret13', rec));
  const t = sign({ u: 'meni', v: 1, exp: Date.now() + 1000 }, 'k');
  assert.equal(verify(t, 'k').u, 'meni');
  assert.equal(verify(t, 'other'), null);
  assert.equal(verify(t.replace(/^./, 'x'), 'k'), null);
  assert.equal(verify(sign({ u: 'a', exp: Date.now() - 1 }, 'k'), 'k'), null);
});

test('Upstash REST store adapter', async () => {
  const db = new Map();
  const srv = http.createServer(async (req, res) => {
    let b = ''; for await (const c of req) b += c;
    const [cmd, k, v] = JSON.parse(b);
    if (req.headers.authorization !== 'Bearer tok') { res.writeHead(401); return res.end('{"error":"unauthorized"}'); }
    const result = cmd === 'GET' ? db.get(k) ?? null : cmd === 'SET' ? (db.set(k, v), 'OK') : (db.delete(k), 1);
    res.end(JSON.stringify({ result }));
  }).listen(0);
  const url = `http://127.0.0.1:${srv.address().port}`;
  const s = createStore({ UPSTASH_REDIS_REST_URL: url, UPSTASH_REDIS_REST_TOKEN: 'tok' });
  assert.equal(await s.get('user:a'), null);
  await s.set('user:a', { name: 'א', n: 1 });
  assert.deepEqual(await s.get('user:a'), { name: 'א', n: 1 });
  await s.del('user:a'); assert.equal(await s.get('user:a'), null);
  await assert.rejects(createStore({ UPSTASH_REDIS_REST_URL: url, UPSTASH_REDIS_REST_TOKEN: 'bad' }).get('x'));
  srv.close();
});
