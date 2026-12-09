// Disposable end-to-end deployment drill. Never point this at an existing service.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, unlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request, Agent } from 'node:https';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { recoverPrivateStore } from '../scripts/private-recovery.mjs';
import { createStore } from '../lib/store.mjs';

test(
  'isolated TLS stage, denied access, service stop, timed rollback and private restore',
  { timeout: 60000 },
  async (t) => {
    const base = mkdtempSync(join(tmpdir(), 'mz-drill-')),
      root = join(base, 'test');
    const env = {
      PATH: process.env.PATH,
      MEZOL_SERVING_ROOT: process.env.MEZOL_SERVING_ROOT,
      MEZOL_SERVING_PYTHON: process.env.MEZOL_SERVING_PYTHON || 'python3',
      // These must never be inherited by the stage.
      MEZOL_MONITOR_TOKEN: 'denied',
      UPSTASH_REDIS_REST_URL: 'https://invalid.invalid',
      UPSTASH_REDIS_REST_TOKEN: 'denied',
    };
    const reservation = createServer().listen(0, '127.0.0.1');
    await once(reservation, 'listening');
    const port = reservation.address().port;
    reservation.close();
    await once(reservation, 'close');
    const cli = (name, ...args) =>
      execFileSync(process.execPath, ['scripts/stage.mjs', name, root, ...args], { env, stdio: 'pipe' });
    const bytes = (name) => readFileSync(join(root, name));
    const mapping = (variant) => JSON.parse(bytes(variant + '/fixture.json'));
    let child, closed;
    const agents = {};
    async function stop() {
      if (!child) return;
      for (const agent of Object.values(agents)) agent.destroy();
      child.kill('SIGTERM');
      await closed;
      child = null;
    }
    t.after(async () => {
      await stop();
      rmSync(base, { recursive: true, force: true });
    });
    cli('init', String(port));
    assert.throws(() => cli('init', String(port)));
    for (const id of ['phone-a', 'phone-b', 'anonymous']) {
      agents[id] = new Agent({
        keepAlive: true,
        ca: bytes('ca.pem'),
        ...(id !== 'anonymous' && {
          cert: bytes(id + '.pem'),
          key: bytes(id + '.key'),
        }),
      });
    }
    async function start() {
      child = spawn(process.execPath, ['scripts/stage.mjs', 'serve', root], {
        env,
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      closed = once(child, 'close');
      const [banner] = await once(createInterface({ input: child.stdout }), 'line', {
        signal: AbortSignal.timeout(8000),
      });
      assert.match(banner, /^Isolated mTLS staging/);
    }
    function call(path, { body, client = 'phone-a', headers = {} } = {}) {
      const encoded = body && JSON.stringify(body);
      return new Promise((resolve, reject) => {
        const req = request(
          {
            host: '127.0.0.1',
            port,
            path,
            agent: agents[client],
            method: body ? 'POST' : 'GET',
            signal: AbortSignal.timeout(10000),
            headers: {
              ...(body && {
                'content-type': 'application/json',
                'content-length': Buffer.byteLength(encoded),
              }),
              ...headers,
            },
          },
          (res) => {
            const chunks = [];
            res
              .on('data', (data) => chunks.push(data))
              .on('error', reject)
              .on('end', () => {
                try {
                  resolve({
                    status: res.statusCode,
                    data: JSON.parse(Buffer.concat(chunks)),
                    retry: res.headers['retry-after'],
                  });
                } catch (e) {
                  reject(e);
                }
              });
          },
        );
        req.on('error', reject);
        req.end(encoded);
      });
    }
    const query = (variant, client = 'phone-a') => {
      const f = mapping(variant);
      return call('/api/serving/v1', {
        client,
        body: {
          operation: 'basket',
          regions: [f.region],
          store_ids: [f.stores['demo-a']],
          lines: [{ product_id: f.products.chicken.product_id, unit: 'kg', quantity: '1' }],
        },
      });
    };
    function verify(response, variant) {
      const f = mapping(variant);
      assert.equal(response.status, 200);
      assert.equal(response.data.release_id, f.release_id);
      assert.equal(response.data.source_context.kind, 'synthetic_fixture');
      assert.equal(response.data.source_context.evaluation_clock, 'replay');
      assert.equal(
        response.data.lines[0].stores[f.stores['demo-a']].line_total_cents,
        variant === 'r7' ? 2800 : 3100,
      );
    }
    const kv = join(root, 'private'),
      store = createStore({}, kv);
    await store.set('list-library:v1:deleted:1', { demo: true });
    await store.set('list-library:v1:retained:2', { marker: 'new-test' });
    const backup = join(base, 'backup'),
      privacy = join(base, 'privacy'),
      key = randomBytes(32).toString('base64');
    await recoverPrivateStore('snapshot', kv, backup, key);
    await store.erasePrivateDocuments(['list-library:v1:deleted:1']);
    await recoverPrivateStore('privacy-index', kv, privacy, key);
    await start();
    assert.throws(() => cli('select', 'r8'));
    await assert.rejects(call('/healthz', { client: 'anonymous' }));
    assert.equal((await call('/api/contract/v1/openapi.json')).data.openapi, '3.1.0');
    for (const path of ['/', '/api/auth/register', '/api/session', '/api/admin/metrics', '/api/prices']) {
      assert.equal((await call(path, { ...(path.endsWith('register') && { body: {} }) })).status, 404);
    }
    assert.equal(
      (await call('/api/account/v1/profile', { headers: { cookie: 'split_session=test' } })).status,
      401,
    );
    assert.equal(
      (
        await call('/api/serving/v1', {
          body: { operation: 'regions' },
          headers: { origin: 'https://untrusted.invalid' },
        })
      ).status,
      403,
    );
    assert.equal((await call('/healthz', { headers: { host: '127.0.0.1:1' } })).status, 403);
    verify(await query('r7'), 'r7');
    const timings = [];
    for (let group = 0; group < 12; group++) {
      await Promise.all(Array.from({length:8},async (_,index)=>{
        const began = performance.now();
        verify(await query('r7',index%2 ? 'phone-a' : 'phone-b'),'r7');
        timings.push(performance.now()-began);
      }));
    }
    timings.sort((a,b)=>a-b);
    const tlsP95Ms = +timings[Math.ceil(timings.length*0.95)-1].toFixed(2);
    const barrier = join(root, 'r7', 'objects', 'STOP');
    writeFileSync(barrier, 'test', { flag: 'wx' });
    const outage = await query('r7');
    assert.equal(outage.status, 503);
    assert.equal(outage.retry, '1');
    unlinkSync(barrier);
    verify(await query('r7', 'phone-b'), 'r7');
    await stop();
    cli('select', 'r8');
    await start();
    verify(await query('r8'), 'r8');
    const then = performance.now();
    await stop();
    cli('select', 'r7');
    await start();
    verify(await query('r7'), 'r7');
    const rollbackMs = Math.ceil(performance.now() - then);
    await stop();
    assert.ok(rollbackMs < 300000);
    const offline = join(base, 'restore'),
      begin = performance.now();
    await recoverPrivateStore('restore', offline, backup, key, privacy);
    const restored = createStore({}, offline);
    assert.deepEqual(await restored.get('list-library:v1:deleted:1'), { deleted: true });
    assert.deepEqual(await restored.get('list-library:v1:retained:2'), { marker: 'new-test' });
    t.diagnostic(
      JSON.stringify({
        scope: 'loopback mTLS synthetic',
        tlsRequests:timings.length,tlsConcurrency:8,tlsP95Ms,
        rollbackMs,
        restoreMs: Math.ceil(performance.now() - begin),
        statuses: [200, outage.status, 200],
        agorot: [2800, 3100, 2800],
        erasurePreserved: true,
      }),
    );
    assert.equal(existsSync(join(root, 'writer.lock')), false);
    writeFileSync(
      join(root, 'test-accounts.json'),
      JSON.stringify({
        project: 'me-zol',
        webApiKey: 'x'.repeat(24),
        uidHashes: ['a'.repeat(64), 'b'.repeat(64)],
      }),
      { mode: 0o600 },
    );
    assert.throws(() => cli('check'));
  },
);
