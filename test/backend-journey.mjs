import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createMeZolClient, shoppingScanSession } from '../sdk/client.mjs';

const app = fileURLToPath(new URL('../', import.meta.url));
const fixture = process.env.MEZOL_FIXTURE_PATH || join(app, 'test/fixtures/mezol-v07-r7.json');
const engine = process.env.MEZOL_SERVING_ROOT,
  python = process.env.MEZOL_SERVING_PYTHON || 'python3';

test('synthetic fixture runs through a real release, regional API, SDK, durable confirmation and checkout', async (t) => {
  assert.ok(engine, 'Set MEZOL_SERVING_ROOT to the national backend integration checkout');
  const root = await mkdtemp(join(tmpdir(), 'mz-backend-journey-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const spec = JSON.parse(await readFile(fixture, 'utf8'));
  async function open(variant) {
    const dir = join(root, variant);
    await promisify(execFile)(
      python,
      [join(app, 'scripts/build-backend-fixture.py'), dir, '--fixture', fixture, '--variant', variant],
      { env: { ...process.env, PYTHONPATH: engine, PYTHONDONTWRITEBYTECODE: '1' } }
    );
    const data = JSON.parse(await readFile(join(dir, 'fixture.json'), 'utf8'));
    const termsFile = join(dir, 'basket-terms.json');
    const rule = {
      id: 'fixture-milk-eggs',
      store_id: data.stores['demo-a'],
      club_id: '0',
      method: 'fixed_package_bundle',
      qualifying_basis: 'listed_before_discounts',
      stacking: 'exclusive_in_store',
      uses_per_visit: 1,
      starts_at: '2026-12-08T00:00:00Z',
      ends_at: '2026-12-09T00:00:00Z',
      verified_at: '2026-12-08T00:00:00Z',
      source_ref: 'canonical synthetic package group',
      proof_sha256: createHash('sha256').update('synthetic milk and eggs only').digest('hex'),
      components: [
        { product_id: data.products.milk.product_id, packages: 2 },
        { product_id: data.products.eggs.product_id, packages: 1 }
      ],
      group_price_cents: 2200
    };
    await writeFile(
      termsFile,
      JSON.stringify({
        schema_version: 1,
        kind: 'synthetic_fixture',
        currency: 'ILS',
        release_id: data.release_id,
        rules: [rule]
      })
    );
    const child = spawn(process.execPath, [join(app, 'server.mjs')], {
      env: {
        PATH: process.env.PATH,
        PORT: '0',
        HOST: '127.0.0.1',
        DATA_DIR: join(dir, 'private'),
        MEZOL_NATIONAL_SHOPPING: '1',
        MEZOL_SERVING_PYTHON: python,
        MEZOL_SERVING_ROOT: engine,
        MEZOL_SERVING_STORAGE: join(dir, 'storage.json'),
        MEZOL_SERVING_AT: data.at,
        MEZOL_BASKET_TERMS_FILE: termsFile,
        MEZOL_BASKET_TERMS_FIXTURES: '1',
        MEZOL_SERVING_DATA_KIND: 'synthetic_fixture'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const closed = once(child, 'close');
    t.after(async () => {
      child.kill();
      await closed;
    });
    const lines = createInterface({ input: child.stdout });
    const [message] = await once(lines, 'line', { signal: AbortSignal.timeout(6000) });
    const url = 'http://127.0.0.1:' + message.match(/localhost:(\d+)/)[1];
    const account = await fetch(new URL('/api/auth/register', url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'fixture-shopper', password: 'test-only-secret' })
    });
    assert.equal(account.status, 200);
    const cookie = account.headers.get('set-cookie').split(';')[0];
    const client = createMeZolClient({
      origin: url,
      fetcher: (path, options) =>
        fetch(path, {
          ...options,
          headers: { ...options.headers, ...(options.credentials === 'same-origin' ? { cookie } : {}) }
        })
    });
    return { client, data, url };
  }
  const { client, data, url } = await open('r7');
  const crossScheme = await fetch(url + '/api/route/v1/estimate', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: url.replace('http:', 'https:') },
    body: '{}'
  });
  assert.equal(crossScheme.status, 403);
  const mapping = data.products,
    stores = Object.values(data.stores);
  const request = {
    operation: 'plan_basket',
    release_id: data.release_id,
    regions: [data.region],
    store_ids: stores,
    max_stops: 3,
    lines: spec.lines.map((x) => ({
      product_id: mapping[x.id].product_id,
      quantity: x.unit === 'g' ? String(x.quantity / 1000) : x.quantity,
      unit: x.unit === 'g' ? 'kg' : 'package'
    })),
    extra_stop_cost_cents: 0
  };
  const bundle = await client.catalog({
    ...request,
    store_ids: [data.stores['demo-a']],
    max_stops: 1,
    lines: request.lines.slice(0, 2),
    price_basis: 'verified_promotions'
  });
  assert.equal(bundle.recommended.shelf_total_cents, 3200);
  assert.equal(bundle.recommended.product_estimate_cents, 2200);
  const lookup = await client.catalog({ operation: 'barcode', code: mapping.milk.gtin });
  assert.equal(lookup.products.length, 1);
  assert.equal(lookup.products[0].id, mapping.milk.product_id);
  assert.equal(lookup.source_context.kind, 'synthetic_fixture');
  const scanner = shoppingScanSession();
  const frame = scanner.observe(lookup, mapping.milk.product_id);
  assert.equal(frame.state, 'confirm');
  assert.equal(scanner.observe(lookup, mapping.milk.product_id).state, 'duplicate');
  assert.equal(scanner.confirm(frame.proposal, data.release_id).kind, 'match');
  assert.equal((await client.catalog({ operation: 'barcode', code: '0000000000018' })).products.length, 0);
  const search = await client.catalog({
    operation: 'discover',
    text: 'חלב',
    regions: [data.region],
    query_version: 3
  });
  assert.equal(search.query_version, 3);
  assert.equal(search.candidates[0].product.id, mapping.milk.product_id);
  assert.equal(
    (await client.catalog({ operation: 'product', ident: mapping.milk.product_id, regions: [data.region] }))
      .state,
    'found'
  );
  const first = await client.catalog({ operation: 'stores', regions: [data.region], limit: 2 });
  const next = await client.catalog({
    operation: 'stores',
    regions: [data.region],
    limit: 2,
    cursor: first.next_cursor
  });
  assert.equal(new Set([...first.stores, ...next.stores].map((s) => s.id)).size, 3);
  const image = await client.image({
    product_id: mapping.milk.product_id,
    gtin: mapping.milk.gtin,
    category: 'dairy-eggs'
  });
  assert.equal(image.image.kind, 'category');
  const result = [];
  for (const max_stops of [1, 2, 3]) {
    const calculation = await client.catalog({ ...request, max_stops });
    assert.equal(
      calculation.recommended.shelf_total_cents,
      spec.expected.productsByExactStopsCents[max_stops - 1]
    );
    result.push(calculation);
  }
  const partial = await client.catalog({
    ...request,
    lines: [...request.lines, { product_id: null, quantity: 1, unit: 'piece' }]
  });
  assert.equal(partial.state, 'partial');
  assert.equal(partial.savings, null);
  const selection = result[1];
  const basket = {
    settings: { stores: stores.map((id) => ({ id, region: data.region })), maxStops: 2, extraStopCents: 0 },
    changes: spec.lines.map((x) => ({
      id: x.id,
      name: x.name,
      quantity: x.quantity,
      unit: x.unit,
      productId: mapping[x.id].product_id
    })),
    selection: { inputs: selection.inputs, approvalId: selection.approval_id, route: 'recommended' }
  };
  const preview = { sessionId: 'weekly-demo', revision: 0, basket };
  const quote = await client.mutate('purchases', 'preview', preview);
  const confirm = { ...preview, operationId: 'confirm-r7', token: quote.token };
  const saved = await client.mutate('purchases', 'confirm', confirm);
  assert.equal(saved.session.totals.original.totalCents, 9600);
  assert.equal((await client.mutate('purchases', 'confirm', confirm)).replayed, true);
  let trip = await client.read('purchases', 'session', { sessionId: preview.sessionId });
  for (const [label, paidCents] of [
    ['demo-a', 6800],
    ['demo-b', 3100]
  ]) {
    const storeId = data.stores[label];
    const picked = trip.remaining.lines
      .filter((x) => x.storeId === storeId)
      .map(({ id, quantity }) => ({ id, quantity }));
    const op = {
      sessionId: preview.sessionId,
      revision: trip.revision,
      operationId: 'close-' + label,
      stop: { storeId, picked, paidCents }
    };
    trip = (await client.mutate('purchases', 'close-stop', op)).session;
    assert.equal((await client.mutate('purchases', 'close-stop', op)).replayed, true);
    assert.equal(trip.totals.original.totalCents, 9600);
  }
  assert.equal(trip.totals.actualPaidCents, 9900);
  assert.deepEqual(
    trip.receipts.map((x) => x.paidCents),
    [6800, 3100]
  );
  const denied = await fetch(url + '/api/purchases/v1/session?sessionId=weekly-demo');
  assert.equal(denied.status, 401);
  const changed = await open('r8');
  assert.equal((await changed.client.catalog({ ...request, max_stops: 2 })).state, 'review_release');
  const newReq = { ...request, release_id: changed.data.release_id, max_stops: 2 };
  assert.equal((await changed.client.catalog(newReq)).recommended.shelf_total_cents, 9700);
  const locked = {
    ...newReq,
    lines: newReq.lines.map((line, i) => ({
      ...line,
      locked_store_id: selection.recommended.assignments.find((a) => a.line_index === i).store_id
    }))
  };
  assert.equal((await changed.client.catalog(locked)).recommended.shelf_total_cents, 9900);
  const old = await open('stale');
  const stale = await old.client.catalog({
    ...request,
    store_ids: [stores[0]],
    release_id: old.data.release_id,
    max_stops: 1
  });
  assert.equal(stale.state, 'partial');
  assert.equal(stale.savings, null);
  assert.equal(stale.recommended.known_subtotal_cents, 8400);
  const samples = [];
  for (let i = 0; i < 40; i++) {
    const start = performance.now();
    await client.catalog({ ...request, max_stops: 3 });
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  t.diagnostic(
    JSON.stringify({
      fixture: spec.name,
      release: data.release_id,
      stores: 3,
      needs: 6,
      productCents: result.map((x) => x.recommended.shelf_total_cents),
      missingPrice: partial.state,
      paidCents: trip.totals.actualPaidCents,
      requestBytes: Buffer.byteLength(JSON.stringify({ ...request, max_stops: 3 })),
      warmSamples: samples.length,
      medianMs: +samples[19].toFixed(2),
      p95Ms: +samples[37].toFixed(2)
    })
  );
});
