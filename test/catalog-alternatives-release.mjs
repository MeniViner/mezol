import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createMeZolClient } from '../sdk/client.mjs';

const app = fileURLToPath(new URL('../', import.meta.url));
const python = process.env.MEZOL_SERVING_PYTHON || 'python3';
const engine = process.env.MEZOL_SERVING_ROOT;
async function open(t, storage, at, kind, privateDir) {
  const child = spawn(process.execPath, [join(app, 'server.mjs')], {
    env: {
      PATH: process.env.PATH,
      HOST: '127.0.0.1',
      PORT: '0',
      DATA_DIR: privateDir,
      MEZOL_NATIONAL_SHOPPING: '1',
      MEZOL_SERVING_ROOT: engine,
      MEZOL_SERVING_PYTHON: python,
      MEZOL_SERVING_AT: at,
      MEZOL_SERVING_STORAGE: storage,
      MEZOL_SERVING_DATA_KIND: kind
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const closed = once(child, 'close');
  t.after(async () => {
    child.kill();
    await closed;
  });
  const lines = createInterface({ input: child.stdout });
  const [banner] = await once(lines, 'line', { signal: AbortSignal.timeout(6000) });
  return createMeZolClient({ origin: 'http://127.0.0.1:' + banner.match(/localhost:(\d+)/)[1] });
}
async function workspace(t) {
  assert.ok(engine, 'Set MEZOL_SERVING_ROOT to the national revision from integration-lock.json');
  const dir = await mkdtemp(join(tmpdir(), 'mezol-alternatives-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('the actual national release, HTTP bridge and SDK price equal-content alternatives and withhold a missing store', async (t) => {
  const root = await workspace(t),
    storage = join(root, 'release'),
    fixture = join(root, 'input.json');
  // The local fixture builder supplies a one-litre and a 750 ml commercial pack.
  const input = {
    sourceAt: '2026-12-08T06:00:00Z',
    generatedAt: '2026-12-08T06:45:00Z',
    asOf: '2026-12-08T08:00:00Z',
    stores: ['demo-a', 'demo-b'],
    region: 'demo-region',
    lines: [
      {
        id: 'milk',
        name: 'חלב פרה 3% שומן',
        unit: 'package',
        unitCentsByStore: { 'demo-a': 700, 'demo-b': 650 }
      },
      {
        id: 'cleaner',
        name: 'חלב 3% שומן מפוסטר',
        unit: 'package',
        unitCentsByStore: { 'demo-a': 500, 'demo-b': null }
      },
      { id: 'paper', name: 'נייר טואלט', unit: 'package', unitCentsByStore: { 'demo-a': 900, 'demo-b': 500 } }
    ]
  };
  await writeFile(fixture, JSON.stringify(input));
  await promisify(execFile)(
    python,
    [join(app, 'scripts/build-backend-fixture.py'), storage, '--fixture', fixture, '--variant', 'r7'],
    { env: { ...process.env, PYTHONPATH: engine, PYTHONDONTWRITEBYTECODE: '1' } }
  );
  const release = JSON.parse(await readFile(join(storage, 'fixture.json'), 'utf8'));
  const client = await open(
    t,
    join(storage, 'storage.json'),
    release.at,
    'synthetic_fixture',
    join(root, 'private')
  );
  const a = release.stores['demo-a'],
    b = release.stores['demo-b'];
  const body = {
    operation: 'alternatives',
    release_id: release.release_id,
    source_product_id: release.products.milk.product_id,
    text: 'חלב',
    requirements: { family_id: 'milk', fat_percent: 3 },
    target: { unit: 'ml', quantity: 3000 },
    regions: [release.region],
    store_ids: [a, b]
  };
  const matched = await client.catalog(body);
  assert.equal(matched.source_context.kind, 'synthetic_fixture');
  const [row] = matched.candidates;
  assert.equal(row.product.id, release.products.cleaner.product_id);
  assert.deepEqual([matched.baseline.quantity.commercial_quantity, row.quantity.commercial_quantity], [3, 4]);
  assert.equal(row.stores.find((offer) => offer.store_id === a).comparison.saving_cents, 100);
  assert.equal(row.stores.find((offer) => offer.store_id === b).comparison.saving_cents, null);
  const direct = await client.catalog({
    operation: 'basket',
    regions: body.regions,
    store_ids: [a],
    lines: [
      { product_id: body.source_product_id, quantity: 3, unit: 'package' },
      { product_id: row.product.id, quantity: 4, unit: 'package' }
    ]
  });
  assert.deepEqual(
    direct.lines.map((line) => line.stores[a].line_total_cents),
    [2100, 2000]
  );
  const resolution = await client.catalog({
    operation: 'resolve_intent',
    lookup: { code: release.products.cleaner.gtin },
    requirements: body.requirements,
    approval: { product_id: row.product.id, release_id: release.release_id }
  });
  assert.equal(resolution.state, 'confirmed');
  const remainder = { product_id: release.products.paper.product_id, unit: 'package', quantity: 1 };
  const plan = (product, quantity) =>
    client.catalog({
      operation: 'plan_basket',
      release_id: release.release_id,
      regions: body.regions,
      store_ids: body.store_ids,
      max_stops: 1,
      extra_stop_cost_cents: 0,
      lines: [{ product_id: product, unit: 'package', quantity }, remainder]
    });
  const before = await plan(body.source_product_id, 3),
    after = await plan(resolution.selected_product_id, 4);
  // The individual substitution is 100 agorot cheaper in A. B is missing it,
  // so the complete one-store basket becomes 450 agorot more expensive.
  assert.deepEqual(
    [before.recommended.product_estimate_cents, after.recommended.product_estimate_cents],
    [2450, 2900]
  );
  assert.equal((await client.catalog({ ...body, release_id: 'f'.repeat(64) })).state, 'review_release');
});

if (process.env.MEZOL_ALTERNATIVES_GOODPHARM_STORAGE) {
  test('fixed Good Pharm store 970 source can display two commercial packages but lacks unit counts needed for equivalent-content savings', async (t) => {
    const root = await workspace(t);
    const client = await open(
      t,
      process.env.MEZOL_ALTERNATIVES_GOODPHARM_STORAGE,
      '2026-12-09T00:30:00Z',
      'retailer_snapshot',
      join(root, 'private')
    );
    const regions = ['h-live'],
      store_ids = ['mezol:store:v1:7290058197699:0:970'];
    const identified = await client.catalog({
      operation: 'barcode',
      regions,
      store_ids,
      code: '3014260283254'
    });
    assert.equal(identified.products.length, 1);
    const sku = identified.products[0].id;
    const direct = await client.catalog({
      operation: 'basket',
      regions,
      store_ids,
      lines: [{ product_id: sku, quantity: 2, unit: 'package' }]
    });
    assert.equal(direct.lines[0].stores[store_ids[0]].line_total_cents, 2000);
    const checked = await client.catalog({
      operation: 'alternatives',
      release_id: identified.release_id,
      source_product_id: sku,
      text: 'גילוח',
      target: { unit: 'piece', quantity: 5 },
      regions,
      store_ids
    });
    assert.equal(checked.source_context.kind, 'retailer_snapshot');
    assert.equal(checked.baseline.decision, 'needs_evidence');
    assert.ok(checked.candidates.length > 0);
    assert.ok(checked.candidates.every((row) => row.stores.every((c) => c.comparison.saving_cents === null)));
    assert.equal(checked.mixed_packages.options.length, 0);
    t.diagnostic(
      'Good Pharm ' +
        identified.release_id +
        '; confirmed two-pack shelf estimate 2000 agorot; ' +
        checked.candidates_examined +
        ' regional products examined on page; no comparable unit-content saving.'
    );
  });
}
