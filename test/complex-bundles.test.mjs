import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { verifiedBasketTerms, relevantBasketRules, storeDiscounts } from '../lib/basket-promotions.mjs';
import { computeBasketPlan, planBasket } from '../lib/basket-plan.mjs';
import { createStore } from '../lib/store.mjs';
import { purchaseService } from '../lib/purchases.mjs';

const release = 'b'.repeat(64),
  at = '2026-12-08T08:00:00Z';
const [x, y, z, w, v] = [1, 2, 3, 4, 5].map((n) => n.toString(16).padStart(32, '0'));
const proof = {
  store_id: 'a',
  club_id: '0',
  qualifying_basis: 'listed_before_discounts',
  stacking: 'exclusive_in_store',
  uses_per_visit: 1,
  starts_at: '2026-12-08T01:00:00Z',
  ends_at: '2026-12-09T00:00:00Z',
  verified_at: '2026-12-08T00:00:00Z',
  source_ref: 'Synthetic v0.7 package group evidence',
  proof_sha256: createHash('sha256').update('v0.7 commercial package condition, synthetic').digest('hex')
};
const group = {
  ...proof,
  id: 'group',
  method: 'fixed_package_bundle',
  components: [
    { product_id: x, packages: 2 },
    { product_id: y, packages: 1 }
  ],
  group_price_cents: 2500
};
const second = {
  ...proof,
  id: 'second',
  method: 'second_package_percent',
  product_id: x,
  discount_bps: 5000,
  rounding: 'per_discounted_package_half_up'
};
const file = (rules) => ({
  schema_version: 1,
  kind: 'synthetic_fixture',
  release_id: release,
  currency: 'ILS',
  rules
});
const item = (productId, quantity, unitCents, storeId = 'a') => ({
  productId,
  storeId,
  unit: 'package',
  quantity,
  shelfCents: unitCents * quantity,
  estimateCents: unitCents * quantity
});
const adjust = (items, rules = [group], time = at) => storeDiscounts(items, rules, time);
const cents = (items, rules = [group], time = at) =>
  items.reduce((n, row) => n + row.estimateCents, 0) -
  adjust(items, rules, time).reduce((n, rule) => n + rule.additionalDiscountCents, 0);

function dataset(productIds, units, prices, stores) {
  const request = {
    operation: 'plan_basket',
    release_id: release,
    regions: ['r'],
    store_ids: stores,
    max_stops: Math.min(3, stores.length),
    extra_stop_cost_cents: 0,
    price_basis: 'verified_promotions',
    lines: productIds.map((product_id, i) => ({ product_id, unit: 'package', quantity: units[i] }))
  };
  const execute = async (query) => ({
    status: 200,
    data: {
      schema_version: 1,
      release_id: release,
      currency: 'ILS',
      generated_at: at,
      at,
      shelf_fresh_hours: 1,
      lines: query.lines.map((row) => {
        const i = productIds.indexOf(row.product_id),
          quantity = Number(row.quantity);
        return {
          ...row,
          quantity: String(quantity),
          stores: Object.fromEntries(
            query.store_ids.map((store) => {
              const price = prices[i][stores.indexOf(store)];
              return [
                store,
                price === null
                  ? { price_status: 'missing' }
                  : {
                      price_status: 'listed',
                      quantity_status: 'supported',
                      price_cents: price,
                      line_total_cents: quantity * price,
                      freshness: { status: 'fresh', source_timestamp: at }
                    }
              ];
            })
          )
        };
      })
    }
  });
  return { request, execute };
}

test('exact package sets use integer prices, verified rounding, and explicit exclusive redemption limits', () => {
  const three = { ...group, components: [{ product_id: x, packages: 3 }] };
  const trusted = verifiedBasketTerms(release, file([three, second]));
  assert.equal(trusted.state, 'loaded');
  const free = { ...three, group_price_cents: 0 };
  assert.equal(verifiedBasketTerms(release, file([free])).state, 'loaded');
  assert.equal(cents([item(x, 3, 1000)], [free]), 0);
  assert.equal(cents([item(x, 2, 1000)], [three]), 2000);
  assert.equal(cents([item(x, 3, 1000)], [three]), 2500);
  assert.equal(cents([item(x, 6, 1000)], [three]), 5500);
  assert.equal(cents([item(x, 7, 1000)], [{ ...three, uses_per_visit: 2 }]), 6000);
  assert.equal(cents([item(x, 1, 1000), item(x, 2, 1000)], [three]), 2500);
  assert.equal(cents([item(x, 2, 1000), item(x, 1, 900, 'b')], [three]), 2900);
  assert.equal(cents([item(x, 1, 1000), item(x, 2, 900, 'b')], [three]), 2800);
  assert.equal(cents([item(x, 3, 900, 'b')], [three]), 2700);
  assert.deepEqual(adjust([item(x, 2, 1000)])[0].missingPackages, [{ productId: y, packages: 1 }]);
  assert.equal(cents([item(x, 3, 1000), item(y, 2, 1000)]), 4500);
  assert.equal(cents([item(x, 3, 101)], [second]), 252);
  assert.equal(cents([item(x, 4, 101)], [{ ...second, uses_per_visit: 2 }]), 302);
  assert.equal(cents([item(x, 2, 101), item(y, 1, 101)], [second]), 252);
  assert.equal(cents([item(x, 3, 1000)], [three, second]), 2500);
  assert.equal(cents([{ ...item(x, 3, 1000), estimateCents: 2300 }], [three, second]), 2300);
  assert.equal(cents([item(x, 3, 1000)], [three], proof.ends_at), 3000);
  assert.equal(cents([item(x, 3, 1000)], [three], '2026-12-08T00:30:00Z'), 3000);
  for (const broken of [
    { unit: 'kg' },
    { quantity: 1.5 },
    { shelfCents: 3001 },
    { observed: true },
    { retained: true }
  ])
    assert.equal(adjust([{ ...item(x, 3, 1000), ...broken }], [three]).length, 0);
  assert.equal(adjust([item(x, 1, 1000), item(x, 2, 999)], [three]).length, 0);
  const restricted = verifiedBasketTerms(release, file([{ ...second, club_id: 'card' }]));
  assert.deepEqual(
    relevantBasketRules(restricted, ['a'], new Set([x]), at, [{ storeId: 'b', clubId: 'card' }]),
    []
  );
  assert.equal(
    relevantBasketRules(restricted, ['a'], new Set([x]), at, [{ storeId: 'a', clubId: 'card' }]).length,
    1
  );
  const badGroups = [
    { components: [] },
    { components: [{ product_id: x, packages: 1 }] },
    {
      components: [
        { product_id: x, packages: 2 },
        { product_id: x, packages: 1 }
      ]
    },
    { components: [{ product_id: x, packages: 1.5 }] },
    { group_price_cents: -1 },
    { starts_at: '2026-02-30T01:00:00Z' },
    { uses_per_visit: 0 },
    { uses_per_visit: 101 },
    { method: 'unverified_mix_and_match' },
    { eligible_products: [x] },
    { stacking: 'unspecified' },
    { couponRequired: true }
  ];
  const badSeconds = [
    { product_id: 'unknown' },
    { discount_bps: 10001 },
    { discount_bps: 25.5 },
    { rounding: 'entire_receipt' },
    { rounding: undefined },
    { components: [{ product_id: x, packages: 2 }] }
  ];
  for (const [base, invalid] of [
    [group, badGroups],
    [second, badSeconds]
  ])
    for (const change of invalid) {
      assert.equal(verifiedBasketTerms(release, file([{ ...base, ...change }])).state, 'invalid_terms');
    }
});

// Enumerate whole-line assignments directly. The price expression here uses only generated quantities,
// per-store prices and the explicit commercial example; it does not call the production discount engine.
test('eighty independently priced multi-store oracles agree with proven package and second-item plans', async () => {
  let random = 10231;
  const next = (max) => {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
    return random % max;
  };
  const stores = ['a', 'b', 'c'];
  for (let sample = 0; sample < 80; sample++) {
    const qty = [1 + next(5), 1 + next(3), 1 + next(2), 1, 1],
      prices = qty.map(() => stores.map(() => 200 + next(800)));
    const fixed = 700 + next(400),
      bps = [2500, 5000, 10000][next(3)],
      cap = 1 + next(2),
      stopCost = next(100);
    const offers = [
      { ...group, group_price_cents: fixed, uses_per_visit: cap },
      { ...second, store_id: 'b', discount_bps: bps, uses_per_visit: cap }
    ];
    const known = verifiedBasketTerms(release, file(offers));
    const d = dataset([x, y, z, w, v], qty, prices, stores);
    d.request.extra_stop_cost_cents = stopCost;
    const out = computeBasketPlan(d.request, (await d.execute(d.request)).data, known);
    const best = [Infinity, Infinity, Infinity, Infinity];
    for (let code = 0; code < 3 ** qty.length; code++) {
      let k = code;
      const picks = qty.map(() => {
        const s = k % 3;
        k = Math.floor(k / 3);
        return s;
      });
      let cost = qty.reduce((n, count, i) => n + count * prices[i][picks[i]], 0);
      if (picks[0] === 0 && picks[1] === 0)
        cost -=
          Math.min(Math.floor(qty[0] / 2), qty[1], cap) *
          Math.max(0, 2 * prices[0][0] + prices[1][0] - fixed);
      if (picks[0] === 1)
        cost -= Math.min(cap, Math.floor(qty[0] / 2)) * Math.floor((prices[0][1] * bps + 5000) / 10000);
      const stops = new Set(picks).size;
      best[stops] = Math.min(best[stops], cost);
    }
    assert.equal(out.optimization.optimality, 'proven_for_supported_terms');
    for (const n of [1, 2, 3]) assert.equal(out.best_by_stop_count[n].product_estimate_cents, best[n]);
    assert.equal(
      out.recommended.effective_total_cents,
      Math.min(...best.slice(1).map((v, i) => v + i * stopCost))
    );
    assert.equal(out.savings.net_cents, best[1] - out.recommended.effective_total_cents);
  }
});

test('partial, retained and stale public basket cells cannot buy a group or produce false savings', async () => {
  const d = dataset([x, y], [2, 1], [[1000], [1000]], ['a']);
  const all = (await d.execute(d.request)).data,
    terms = verifiedBasketTerms(release, file([group]));
  assert.equal(computeBasketPlan(d.request, all, terms).recommended.product_estimate_cents, 2500);
  const legacy = structuredClone(all);
  delete legacy.shelf_fresh_hours;
  assert.equal(computeBasketPlan(d.request, legacy, terms).recommended.product_estimate_cents, 3000);
  const retained = structuredClone(all);
  retained.lines[0].stores.a.source = { retained: true };
  assert.equal(computeBasketPlan(d.request, retained, terms).recommended.product_estimate_cents, 3000);
  for (const patch of [
    { price_status: 'missing' },
    { freshness: { status: 'stale', source_timestamp: at } }
  ]) {
    const data = structuredClone(all);
    Object.assign(data.lines[1].stores.a, patch);
    const partial = computeBasketPlan(d.request, data, terms);
    assert.equal(partial.state, 'partial');
    assert.equal(partial.recommended.product_estimate_cents, null);
    assert.equal(partial.savings, null);
  }
});

test('mounted mixed-SKU terms persist through a private approval, partial picks, shelf observation and sealed receipt', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mezol-complex-bundle-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const termsFile = path.join(dir, 'operator.json');
  await writeFile(termsFile, JSON.stringify(file([group])));
  for (const [key, value] of Object.entries({
    MEZOL_BASKET_TERMS_FILE: termsFile,
    MEZOL_BASKET_TERMS_FIXTURES: '1'
  })) {
    const prior = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (prior === undefined) delete process.env[key];
      else process.env[key] = prior;
    });
  }
  const d = dataset([x, y], [2, 1], [[1000], [1000]], ['a']);
  const plan = (await planBasket(d.request, d.execute)).data;
  assert.equal(plan.recommended.product_estimate_cents, 2500);
  const user = { id: 'bundle-fixture', created: 7 };
  const db = createStore({}, dir);
  await db.set('user:' + user.id, user);
  let now = Date.parse(at);
  const service = purchaseService(db, d.execute, () => now);
  const draft = {
    sessionId: 'visit',
    revision: 0,
    basket: {
      settings: { stores: [{ id: 'a', region: 'r' }], maxStops: 1 },
      changes: d.request.lines.map((r, i) => ({
        id: 'line' + i,
        name: 'Fixture ' + i,
        productId: r.product_id,
        quantity: r.quantity,
        unit: 'package'
      })),
      selection: { inputs: plan.inputs, approvalId: plan.approval_id, route: 'recommended' }
    }
  };
  const preview = await service.preview(user, draft);
  assert.equal(preview.estimate.totalCents, 2500);
  const confirm = { ...draft, token: preview.token, operationId: 'confirm' };
  let session = (await service.mutate(user, confirm, 'confirm')).session;
  async function update(op, data) {
    const command = {
      sessionId: 'visit',
      revision: session.revision,
      operationId: 'op' + session.revision,
      ...data
    };
    session = (await service.mutate(user, command, op)).session;
  }
  const pick = (id, quantity) => update('collect', { pick: { id, storeId: 'a', quantity } });
  await pick('line0', 2);
  assert.equal(session.visits[0].cart.totalCents, 2000);
  assert.deepEqual(session.visits[0].cart.basketAdjustments[0].missingPackages, [
    { productId: y, packages: 1 }
  ]);
  await pick('line1', 1);
  assert.equal(session.visits[0].cart.totalCents, 2500);
  now += 3_600_001;
  assert.equal((await service.get(user, 'visit')).visits[0].cart.totalCents, 3000);
  now = Date.parse(at);
  await update('observe-shelf', {
    observation: { id: 'line1', storeId: 'a', unitCents: 900, basis: 'package' }
  });
  assert.equal(session.visits[0].cart.totalCents, 2900);
  await update('observe-shelf', {
    observation: { id: 'line1', storeId: 'a', unitCents: null, basis: 'package' }
  });
  assert.equal(session.visits[0].cart.totalCents, 2500);
  await pick('line0', 1);
  assert.equal(session.visits[0].cart.totalCents, 2000);
  await update('close-stop', { stop: { storeId: 'a', paidCents: 2150, paymentScope: 'collected_items' } });
  const recovered = await purchaseService(createStore({}, dir), d.execute, () =>
    Date.parse('2027-01-01')
  ).get(user, 'visit');
  assert.equal(recovered.totals.original.totalCents, 2500);
  assert.equal(recovered.receipts[0].estimate.totalCents, 2000);
  assert.equal(recovered.receipts[0].paidCents, 2150);

  // Offers may point to an existing unlocked need. A camera click, query or read cannot transfer it.
  const split = dataset(
    [x, y],
    [2, 1],
    [
      [1000, 1700],
      [1950, 100]
    ],
    ['a', 'b']
  );
  const splitPlan = (await planBasket(split.request, split.execute)).data;
  assert.equal(splitPlan.recommended.product_estimate_cents, 2100);
  const other = purchaseService(db, split.execute, () => Date.parse(at));
  const start = {
    sessionId: 'split',
    revision: 0,
    basket: {
      ...draft.basket,
      settings: {
        stores: [
          { id: 'a', region: 'r' },
          { id: 'b', region: 'r' }
        ],
        maxStops: 2
      },
      selection: { inputs: splitPlan.inputs, approvalId: splitPlan.approval_id, route: 'recommended' }
    }
  };
  const quote = await other.preview(user, start);
  await other.mutate(user, { ...start, token: quote.token, operationId: 'start-split' }, 'confirm');
  const missing = (
    await other.mutate(
      user,
      {
        sessionId: 'split',
        revision: 1,
        operationId: 'collect-a',
        pick: { id: 'line0', storeId: 'a', quantity: 2 }
      },
      'collect'
    )
  ).session;
  const atA = missing.visits.find((visit) => visit.storeId === 'a');
  assert.deepEqual(atA.promotionReview, [
    { action: 'continue_without_promotion', promotionId: 'group' },
    {
      action: 'preview_existing_transfer',
      promotionId: 'group',
      allocationId: 'line1',
      sourceStoreId: 'b',
      targetStoreId: 'a',
      unit: 'package',
      maxOpenQuantity: 1,
      requiresQuote: true
    }
  ]);
  assert.equal(missing.remaining.lines.find((line) => line.id === 'line1').storeId, 'b');
  const held = (
    await other.mutate(
      user,
      {
        sessionId: 'split',
        revision: 2,
        operationId: 'collect-b',
        pick: { id: 'line1', storeId: 'b', quantity: 1 }
      },
      'collect'
    )
  ).session;
  assert.deepEqual(held.visits.find((visit) => visit.storeId === 'a').promotionReview, [
    { action: 'continue_without_promotion', promotionId: 'group' }
  ]);
});
