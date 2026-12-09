// Requires the paired national checkout. Generates one labeled replica in a disposable directory.
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createMeZolClient } from '../sdk/client.mjs';
import { installProof, syntheticProof } from './catalog-attributes-fixture.mjs';

test('paired SDK and serving reader enforce current exact-package evidence through lookup, alternatives and approval', async (t) => {
  const engine = process.env.MEZOL_SERVING_ROOT,
    python = process.env.MEZOL_SERVING_PYTHON || 'python3';
  assert.ok(engine, 'Set MEZOL_SERVING_ROOT to the paired data repository');
  const app = fileURLToPath(new URL('../', import.meta.url)),
    dir = await mkdtemp(join(tmpdir(), 'mezol-attr-release-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const releaseDir = join(dir, 'release'),
    evidenceDir = join(dir, 'attributes');
  await promisify(execFile)(python, [join(app, 'scripts/build-backend-fixture.py'), releaseDir], {
    env: { ...process.env, PYTHONPATH: engine, PYTHONDONTWRITEBYTECODE: '1' }
  });
  const release = JSON.parse(await readFile(join(releaseDir, 'fixture.json'), 'utf8'));
  const proc = spawn(process.execPath, [join(app, 'server.mjs')], {
    env: {
      PATH: process.env.PATH,
      HOST: '127.0.0.1',
      PORT: '0',
      DATA_DIR: join(dir, 'private'),
      NODE_ENV: 'test',
      MEZOL_NATIONAL_SHOPPING: '1',
      MEZOL_SERVING_PYTHON: python,
      MEZOL_SERVING_ROOT: engine,
      MEZOL_SERVING_STORAGE: join(releaseDir, 'storage.json'),
      MEZOL_SERVING_AT: release.at,
      MEZOL_SERVING_DATA_KIND: 'synthetic_fixture',
      MEZOL_CATALOG_ATTRIBUTE_ROOT: evidenceDir,
      MEZOL_CATALOG_ATTRIBUTE_FIXTURES: '1'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const exited = once(proc, 'close');
  t.after(async () => {
    proc.kill();
    await exited;
  });
  const [banner] = await once(createInterface({ input: proc.stdout }), 'line', {
    signal: AbortSignal.timeout(7000)
  });
  const origin = 'http://127.0.0.1:' + banner.match(/localhost:(\d+)/)[1];
  const client = createMeZolClient({ origin });
  const { product_id: ident, gtin: code } = release.products.milk,
    regions = [release.region];
  const before = await client.catalog({ operation: 'product', ident, regions });
  assert.equal(before.product.verified_attributes, undefined);
  const proof = syntheticProof(before.product, release.release_id),
    installed = await installProof(evidenceDir, proof);
  const req = {
    brand: proof.claims.brand,
    required_claims: [proof.claims.declarations[0]],
    requires_dietary_proof: true
  };
  const approval = { product_id: ident, release_id: release.release_id };
  const product = await client.catalog({ operation: 'product', ident, regions });
  const scan = await client.catalog({ operation: 'barcode', code, regions });
  for (const row of [product, scan]) {
    assert.equal(row.source_context.attribute_evidence, 'online_required');
    assert.equal(row.source_context.kind, 'synthetic_fixture');
  }
  assert.equal(scan.products[0].verified_attributes.evidence_sha256, installed.hash);
  const discovery = await client.catalog({ operation: 'discover', text: 'חלב', regions, requirements: req });
  assert.ok(discovery.candidates.find((c) => c.product.id === ident).eligible_for_selection);
  const store = Object.values(release.stores)[0];
  const match = await client.catalog({
    operation: 'alternatives',
    source_product_id: ident,
    regions,
    store_ids: [store],
    mode: 'exact',
    requirements: req,
    target: { unit: 'ml', quantity: 1000 },
    release_id: release.release_id
  });
  assert.equal(match.state, 'locked');
  assert.equal(match.baseline.product.verified_attributes.evidence_sha256, installed.hash);
  const request = {
    operation: 'resolve_intent',
    lookup: { product_id: ident, regions },
    approval,
    requirements: req,
    quote: { regions, store_ids: [store], unit: 'package', quantity: 2 }
  };
  const approved = await client.catalog(request);
  assert.equal(approved.state, 'confirmed');
  const shelf = (
    await client.catalog({
      operation: 'basket',
      regions,
      store_ids: [store],
      lines: [{ product_id: ident, unit: 'package', quantity: 2 }]
    })
  ).lines[0].stores[store];
  assert.equal(approved.quote.lines[0].stores[store].line_total_cents, shelf.line_total_cents);
  const registered = await fetch(origin + '/api/auth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'attr-reviewer', password: 'local-synthetic-profile' })
  });
  assert.equal(registered.status, 200);
  const cookie = registered.headers.get('set-cookie').split(';')[0];
  const privateClient = createMeZolClient({
    origin,
    fetcher: (url, options) =>
      fetch(url, {
        ...options,
        headers: { ...options.headers, ...(options.credentials === 'same-origin' && { cookie }) }
      })
  });
  const trip = {
    sessionId: 'test-attributes',
    revision: 0,
    basket: {
      settings: { stores: [{ id: store, region: regions[0] }], maxStops: 1 },
      changes: [
        {
          id: 'selected',
          name: 'חלב',
          quantity: 2,
          unit: 'package',
          productId: ident,
          requirements: req,
          approval: { lookup: request.lookup, releaseId: release.release_id }
        }
      ]
    }
  };
  const preview = await privateClient.mutate('purchases', 'preview', trip);
  assert.ok(preview.token);
  await writeFile(installed.entry, JSON.stringify({ schema_version: 1, status: 'withdrawn' }));
  const again = await client.catalog(request);
  assert.equal(again.state, 'needs_clarification');
  assert.equal(again.quote, null);
  assert.equal(again.candidates[0].catalog_profile.brand, null);
  await assert.rejects(
    privateClient.mutate('purchases', 'confirm', {
      ...trip,
      token: preview.token,
      operationId: 'accept-after-withdrawal'
    }),
    (error) => error.status === 409
  );
  await assert.rejects(
    privateClient.read('purchases', 'session', { sessionId: trip.sessionId }),
    (error) => error.status === 404
  );
});
