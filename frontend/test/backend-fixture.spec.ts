import { expect, test } from '@playwright/test';
import { fixtureFile, spec } from './fixture';

test('J04/J05 same-origin v1 keeps the canonical basket amounts and store C partial (MZ-02-05, MZ-03-01)', async ({ request }) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE, 'Requires the pinned local fixture map.');
  const fixture = await fixtureFile();
  const quote = {
    operation: 'plan_basket', release_id: fixture.release_id, regions: [fixture.region],
    store_ids: Object.values(fixture.stores), extra_stop_cost_cents: 0,
    lines: spec.lines.map(row => ({
      product_id: fixture.products[row.id].product_id,
      quantity: row.unit === 'g' ? String(row.quantity / 1000) : row.quantity,
      unit: row.unit === 'g' ? 'kg' : 'package',
    })),
  };
  const totals: number[] = [];
  for (const max_stops of [1, 2, 3]) {
    const response = await request.post('/api/serving/v1', { data: { ...quote, max_stops } });
    expect(response.ok()).toBe(true);
    const value = await response.json();
    expect(value.source_context.kind).toBe('synthetic_fixture');
    expect(value.release_id).toBe(fixture.release_id);
    totals.push(value.recommended.product_estimate_cents);
  }
  expect(totals).toEqual(spec.expected.productsByExactStopsCents);

  const response = await request.post('/api/serving/v1', {
    data: { ...quote, max_stops: 1, store_ids: [fixture.stores['demo-c']] },
  });
  expect(response.ok()).toBe(true);
  const partial = await response.json();
  expect(partial.recommended.product_estimate_cents).toBeNull();

  const result = await request.post('/api/serving/v1', {
    data: { operation: 'barcode', code: fixture.products.milk.gtin },
  });
  expect((await result.json()).products[0].id).toBe(fixture.products.milk.product_id);
});

test('J12/J14 signed routes require authorization through the frontend origin', async ({ request }) => {
  for (const route of ['/api/account/v1/profile', '/api/lists/v1/index', '/api/purchases/v1/history']) {
    const response = await request.get(route);
    expect(response.status()).toBe(401);
  }
});
