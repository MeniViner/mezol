import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { createMeZolClient } from '../sdk/client.mjs';
import { prepareCloudIntegration } from '../lib/cloud-integration.mjs';
import { firestorePrivateStore } from '../lib/firestore-private-store.mjs';

const origin = 'https://integration.example.com';
const browser = 'https://design-preview.example.com';

test('named production accounts can opt into a bounded budget without expanding the QA profile', () => {
  const env = {
    NODE_ENV: 'production', MEZOL_CLOUD_INTEGRATION: '1', MEZOL_PUBLIC_ORIGIN: origin,
    SESSION_SECRET: 's'.repeat(64), MEZOL_INTEGRATION_KEY: 'i'.repeat(64),
    MEZOL_CLOUD_DATA: 'retailer', MEZOL_GUEST_CATALOG: '1',
    MEZOL_RELEASE_URL: origin + '/v2/manifest', MEZOL_RELEASE_READER_KEY: 'a'.repeat(64),
    MEZOL_SERVING_ROOT: resolve(process.env.MEZOL_SERVING_ROOT),
    MEZOL_PRIVATE_STORE: 'firestore-private', MEZOL_FIREBASE_AUTH_PROJECT: 'me-zol',
    MEZOL_FIREBASE_WEB_API_KEY: 'test-web-key', MEZOL_FIRESTORE_FIXTURE_UID: 'mezol-cloud-test-account-0001',
    MEZOL_FIRESTORE_FIXTURE_REFRESH_TOKEN: 'test-only', MEZOL_FIRESTORE_PRIVATE_DAILY_OPERATIONS: '4000',
  };
  const production = prepareCloudIntegration(env).env;
  assert.equal(production.MEZOL_FIRESTORE_PRIVATE_DAILY_OPERATIONS, '4000');
  assert.equal(production.MEZOL_FIREBASE_REQUIRE_NAMED_ACCOUNT, '1');
  assert.equal(firestorePrivateStore(production).kind, 'firestore-private');
  assert.throws(() => firestorePrivateStore({...production, MEZOL_FIRESTORE_PRIVATE_DAILY_OPERATIONS: '4001'}), /operation budget/);
  const qa = prepareCloudIntegration({...env, MEZOL_FIREBASE_TEST_UID_SHA256: 'a'.repeat(64) + ',' + 'b'.repeat(64)}).env;
  assert.equal(qa.MEZOL_FIRESTORE_PRIVATE_DAILY_OPERATIONS, '800');
});

test('cloud routing gates serving and SDK, allows exact browser origin, and pins the fixture', { timeout: 45_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'mezol-cloud-'));
  const reader = resolve(process.env.MEZOL_SERVING_ROOT);
  const python = process.env.MEZOL_SERVING_PYTHON || 'python3';
  const portProbe = createServer().listen(0, '127.0.0.1');
  await once(portProbe, 'listening');
  const port = portProbe.address().port;
  await new Promise(resolve => portProbe.close(resolve));
  const key = randomBytes(32).toString('base64url');
  const buildSha = 'a'.repeat(40), imageDigest = 'sha256:' + 'b'.repeat(64);
  const app = new URL('../server.mjs', import.meta.url);
  let child;
  let diagnostics = '';
  try {
    execFileSync(python, ['-P', 'scripts/build-backend-fixture.py', join(root, 'r7')], {
      env: { ...process.env, PYTHONPATH: reader, PYTHONDONTWRITEBYTECODE: '1' },
    });
    child = spawn(process.execPath, [fileURLToPath(app)], {
      env: {
        ...process.env, NODE_ENV: 'production', MEZOL_CLOUD_INTEGRATION: '1', MEZOL_PUBLIC_ORIGIN: origin,
        MEZOL_FIXTURE_ROOT: root, MEZOL_INTEGRATION_ORIGINS: browser, PORT: String(port),
        MEZOL_INTEGRATION_KEY: key, SESSION_SECRET: randomBytes(32).toString('base64url'),
        MEZOL_IMAGE_REVISION: buildSha, MEZOL_RUNNING_IMAGE_DIGEST: imageDigest,
        MEZOL_SERVING_ROOT: reader, MEZOL_SERVING_PYTHON: python, IS_PULL_REQUEST: 'false',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stderr.on('data', data => { diagnostics += data; });
    child.stdout.resume();
    const request = (path, {headers, method, body} = {}) => new Promise((resolve, reject) => {
      const req = httpRequest({ hostname: '127.0.0.1', port, path, method,
        headers: { host: new URL(origin).host, ...headers, ...(body && {'content-length': Buffer.byteLength(body)}) },
      }, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => resolve(new Response(res.statusCode === 204 ? null : Buffer.concat(chunks),
          { status: res.statusCode, headers: res.headers })));
      });
      req.on('error', reject);
      req.end(body);
    });
    for (let n = 0; n < 100; n++) {
      if (await request('/healthz').then(r => r.ok).catch(() => false)) break;
      if (child.exitCode !== null) throw Error(diagnostics);
      await delay(75);
    }
    const health = await request('/healthz');
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { success: true, data: { ok: true, build_sha: buildSha, image_digest: imageDigest } });
    assert.equal((await request('/api/contract/v1/openapi.json')).status, 403);
    assert.equal((await request('/readyz', { headers: { 'x-mezol-integration-key': key, host: 'wrong.example.com' } })).status, 403);
    const access = { 'x-mezol-integration-key': key };
    assert.equal((await request('/api/auth/register', {method:'POST', headers:access})).status, 404);
    assert.equal((await request('/api/account/v1/private-data', {headers:access})).status, 404);
    const ready = await request('/readyz', { headers: access });
    assert.equal(ready.status, 200);
    const status = await ready.json();
    assert.equal(status.durable, false);
    assert.match(status.release_id, /^[a-f0-9]{64}$/);
    assert.equal(status.data_release, status.release_id);
    assert.equal(status.revision, buildSha);
    assert.equal(status.image_digest, imageDigest);
    const schema = await request('/api/contract/v1/openapi.json', { headers: access }).then(r => r.json());
    assert.equal(schema.servers[0].url, origin);
    assert.deepEqual(schema.paths['/api/serving/v1'].post.security, [{integrationKey:[]}]);
    assert.deepEqual(schema.paths['/healthz'].get.security, []);
    assert.equal(schema.paths['/api/account/v1/private-data'], undefined);
    const preflight = await request('/api/serving/v1', {
      method: 'OPTIONS', headers: { origin: browser, 'access-control-request-method': 'POST',
        'access-control-request-headers': 'x-mezol-integration-key, content-type' },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), browser);
    const evil = await request('/readyz', { headers: { ...access, origin: browser + '.invalid' } });
    assert.equal(evil.status, 403);
    assert.equal(evil.headers.get('access-control-allow-origin'), null);
    let crossOrigin;
    const client = createMeZolClient({ origin, integrationKey: key, fetcher: (url, options) =>
      request(url.pathname + url.search, {
        ...options, headers: { ...options.headers, origin: browser, 'sec-fetch-site': 'cross-site' },
      }).then(result => { crossOrigin = result.headers.get('access-control-allow-origin'); return result; }),
    });
    const catalog = await client.catalog({operation:'regions'});
    assert.equal(crossOrigin, browser);
    assert.equal(catalog.release_id, status.release_id);
    assert.equal(catalog.source_context.kind, 'synthetic_fixture');
    assert.equal((await request('/api/sdk/v1/client.mjs', { headers: access })).headers.get('cache-control'), 'no-store');
  } finally {
    if (child && child.exitCode === null) {
      child.kill();
      await once(child, 'exit');
    }
    await rm(root, { recursive: true, force: true });
  }
});
