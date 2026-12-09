import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { catalogAlternatives } from '../lib/catalog-alternatives.mjs';
import { servingRoute } from '../lib/serving.mjs';

const release = 'f'.repeat(64),
  otherRelease = 'e'.repeat(64);
const at = '2026-12-08T09:00:00Z',
  timestamp = '2026-12-08T07:00:00Z';
const pageCursor = '1'.repeat(24) + '.10';
const id = (n) => n.toString(16).padStart(32, '0');
function rice(n, grams, name = 'אורז לבן') {
  return {
    id: id(n),
    name,
    manufacturer: 'יצרן',
    quantity: String(grams),
    quantity_unit: 'גרם',
    weighted: false,
    quantity_in_package: '1'
  };
}
const original = rice(1, 500),
  alternate = rice(2, 400);
const request = {
  operation: 'alternatives',
  release_id: release,
  source_product_id: original.id,
  text: 'אורז',
  target: { unit: 'g', quantity: 1000 },
  regions: ['south'],
  store_ids: ['a', 'b']
};
const data = (extra) => ({
  status: 200,
  data: { schema_version: 1, release_id: release, generated_at: timestamp, ...extra }
});
function reader({
  products = [original, alternate],
  prices = new Map([
    [original.id, [600, 650]],
    [alternate.id, [440, 500]]
  ]),
  source = original,
  visit = () => {},
  cell = () => {},
  searchPages,
  switchAt
} = {}) {
  return async (req) => {
    visit(req);
    if (switchAt?.(req)) return data({ release_id: otherRelease, state: 'review_release' });
    if (req.operation === 'product')
      return data({ state: source ? 'found' : 'not_listed_in_regions', product: source });
    if (req.operation === 'search')
      return data(searchPages?.(req) ?? { products, has_more: false, next_cursor: null });
    assert.equal(req.operation, 'basket_for_checkout');
    const lines = req.lines.map((line) => ({
      ...line,
      quantity: String(line.quantity),
      stores: Object.fromEntries(
        req.store_ids.map((store, i) => {
          const price = prices.get(line.product_id)?.[i];
          const record = {
            price_status: price === undefined ? 'missing' : 'listed',
            quantity_status: 'supported',
            price_cents: price ?? null,
            line_total_cents: price === undefined ? null : Math.round(price * Number(line.quantity)),
            freshness: { status: 'fresh', source_timestamp: timestamp },
            source: { store_id: store, source_key: store + '|public', retained: false },
            promotion_status: 'no_linked_offers',
            promotion_freshness: { status: 'fresh', source_timestamp: timestamp },
            promotions: []
          };
          cell(record, line.product_id, store);
          return [store, record];
        })
      )
    }));
    return data({ at, currency: 'ILS', lines });
  };
}
const run = async (options = {}, backend = {}) =>
  (await catalogAlternatives({ ...request, ...options }, reader(backend))).data;

test('a lower unit price can cost more for the requested kilo; keep uncovered and excess decisions separate', async () => {
  const cell = (row, id) => {
    row.comparable_unit_price = { per: 'kg', price_cents: id === original.id ? 1200 : 1100 };
  };
  const strict = await run({}, { cell });
  const alt = strict.candidates[0];
  assert.deepEqual(
    [strict.baseline.quantity.commercial_quantity, alt.quantity.commercial_quantity, alt.quantity.excess],
    [2, 3, 200]
  );
  assert.equal(alt.decision, 'review_excess');
  assert.equal(alt.approval_lookup, undefined);
  assert.deepEqual(alt.stores[0].comparable_unit_price, { per: 'kg', price_cents: 1100 });
  assert.deepEqual([strict.baseline.stores[0].estimate_cents, alt.stores[0].estimate_cents], [1200, 1320]);
  assert.deepEqual(alt.stores[0].comparison, {
    difference_cents: 120,
    saving_cents: null,
    state: 'approval_or_evidence_required'
  });
  const allowed = await run({ target: { ...request.target, allow_excess: true } }, { cell });
  assert.equal(allowed.candidates[0].decision, 'awaiting_choice');
  assert.deepEqual(allowed.candidates[0].stores[0].comparison, {
    difference_cents: 120,
    saving_cents: null,
    state: 'different_supplied_amount'
  });
  assert.equal(allowed.basket_recalculation_required, true);
});

test('only a same-store complete fresh quote can generate a per-need saving, including ties', async () => {
  const same = rice(3, 500);
  const compare = await run(
    {},
    {
      products: [same],
      prices: new Map([
        [original.id, [600, 650]],
        [same.id, [600, 625]]
      ])
    }
  );
  assert.equal(compare.candidates[0].stores[0].comparison.saving_cents, 0);
  assert.equal(compare.candidates[0].stores[1].comparison.saving_cents, 50);
  assert.deepEqual(compare.lower_prices_by_store, [
    { store_id: 'a', choices: [] },
    { store_id: 'b', choices: [{ product_id: same.id, saving_cents: 50 }] }
  ]);
  const absent = await run(
    {},
    {
      products: [same],
      prices: new Map([
        [original.id, [600]],
        [same.id, [640, 100]]
      ])
    }
  );
  assert.deepEqual(
    absent.candidates[0].stores.map((row) => row.comparison.state),
    ['higher_price', 'missing_comparable_price']
  );
  assert.equal(absent.candidates[0].stores[1].comparison.difference_cents, null);
  for (const [expect, mutate] of [
    [
      'retained',
      (cell) => {
        cell.source.retained = true;
      }
    ],
    [
      'provenance_unverified',
      (cell) => {
        cell.source.retained = null;
      }
    ],
    [
      'aging',
      (cell) => {
        cell.freshness.status = 'aging';
      }
    ],
    [
      'stale',
      (cell) => {
        cell.freshness.status = 'stale';
      }
    ],
    [
      'future',
      (cell) => {
        cell.freshness.source_timestamp = '2026-12-09T00:00:00Z';
      }
    ],
    [
      'unverified_amount',
      (cell) => {
        cell.line_total_cents = 1;
      }
    ]
  ]) {
    const result = await run(
      {},
      {
        products: [same],
        prices: new Map([
          [original.id, [600, 650]],
          [same.id, [450, 455]]
        ]),
        cell: (cell, id, store) => {
          if (id === same.id && store === 'a') mutate(cell);
        }
      }
    );
    assert.equal(result.candidates[0].stores[0].reason, expect);
    assert.equal(result.candidates[0].stores[0].comparison.saving_cents, null);
    assert.equal(result.candidates[0].stores[1].comparison.saving_cents, 390);
  }
});

test('a price difference for the same quantity can use a verified public offer; club or basket terms need their own context', async () => {
  const same = rice(3, 500),
    promo = {
      id: 'three',
      club_id: '0',
      eligibility: 'eligible',
      offer_total_cents: 1050,
      starts_at: timestamp,
      ends_at: '2026-12-08T11:00:00Z',
      source_timestamp: timestamp,
      stacking: 'exclusive',
      minimum_basket_cents: 0
    };
  const withTerm = (changes = {}, status = 'offers_present') =>
    run(
      { price_basis: 'public_promotions' },
      {
        products: [same],
        prices: new Map([
          [original.id, [600, 600]],
          [same.id, [600, 600]]
        ]),
        cell: (c, id) => {
          if (id !== same.id) return;
          c.promotion_status = status;
          c.promotions = [{ ...promo, ...changes }];
        }
      }
    );
  const offer = (await withTerm()).candidates[0].stores[0];
  assert.deepEqual(
    [offer.shelf_total_cents, offer.estimate_cents, offer.promotion_id, offer.comparison.saving_cents],
    [1200, 1050, 'three', 150]
  );
  const club = (await withTerm({ club_id: 'member', eligibility: 'club_quote' })).candidates[0].stores[0];
  assert.deepEqual([club.estimate_cents, club.promotion_id, club.comparison.saving_cents], [1200, null, 0]);
  for (const change of [
    { minimum_basket_cents: 3000 },
    { eligibility: 'conditions_unverified' },
    { ends_at: timestamp },
    { offer_total_cents: -50 },
    { source_timestamp: '2026-12-09T00:00:00Z' }
  ]) {
    const row = (await withTerm(change)).candidates[0].stores[0];
    assert.equal(row.estimate_cents, null);
    assert.equal(row.comparison.saving_cents, null);
    assert.equal(row.shelf_total_cents, 1200);
  }
  const missing = (await withTerm({}, 'feed_not_loaded')).candidates[0].stores[0];
  assert.equal(missing.reason, 'promotion_coverage');
  assert.equal(missing.estimate_cents, null);
});

test('preserves family, manufacturer, fat, GTIN conflicts and unmet evidence; never silently picks a commercial identity', async () => {
  const unknownQty = { ...rice(4, 500), quantity_in_package: null };
  const multipack = { ...rice(5, 500), quantity_in_package: '4' };
  const unknownUnit = { ...rice(6, 500), quantity_unit: 'מארז' };
  const misleadingTitle = rice(7, 500, 'אורז לבן 4x500 גרם');
  const conflictingSize = rice(8, 500, 'אורז לבן 1 ק״ג');
  const gtin = '00000000000017';
  const result = await run(
    {},
    {
      source: { ...original, gtin },
      products: [
        unknownQty,
        multipack,
        unknownUnit,
        misleadingTitle,
        conflictingSize,
        { ...rice(9, 500), name: 'חלב פרה 3% שומן' },
        { ...rice(10, 500), gtin }
      ]
    }
  );
  assert.deepEqual(
    result.candidates.map((c) => c.decision),
    [
      'needs_evidence',
      'needs_evidence',
      'needs_evidence',
      'needs_evidence',
      'needs_evidence',
      'conflict',
      'conflict'
    ]
  );
  assert.ok(result.candidates.every((c) => !c.stores.length && !c.approval_lookup));
  const siblingCodes = await run(
    {},
    {
      products: [
        { ...rice(11, 500), gtin },
        { ...rice(12, 400), gtin }
      ]
    }
  );
  assert.ok(siblingCodes.candidates.every((row) => row.decision === 'conflict' && !row.stores.length));
  for (const requirements of [{ brand: 'מותג' }, { requires_dietary_proof: true }, { manufacturer: 'אחר' }]) {
    const result = await run({ requirements });
    assert.ok(result.candidates.every((c) => !c.stores.length));
    assert.deepEqual(result.mixed_packages.options, []);
  }
  const milk = { ...rice(2, 1000, 'חלב פרה 1% שומן'), quantity_unit: 'מיליליטר' };
  const resultMilk = await run(
    {
      source_product_id: null,
      requirements: { family_id: 'milk', fat_percent: 3 },
      target: { unit: 'ml', quantity: 1000 }
    },
    { products: [milk] }
  );
  assert.deepEqual(resultMilk.candidates[0].conflicts, ['fat_percent']);
  const family = await run({ source_product_id: null, requirements: { family_id: 'rice' } });
  assert.equal(family.baseline, null);
  assert.ok(family.candidates.every((row) => row.stores.every((o) => o.comparison.saving_cents === null)));
});

test('respects explicitly approved identities, lock mode, regional scope and filtered pagination', async () => {
  const next = rice(5, 500);
  const reads = [];
  const q = {
    mode: 'approved_only',
    approved_product_ids: [next.id],
    approved_release_id: release,
    limit: 2
  };
  const backend = {
    visit: (req) => reads.push(req),
    searchPages: (req) =>
      req.cursor
        ? { products: [next], has_more: false, next_cursor: null }
        : { products: [original, alternate], has_more: true, next_cursor: pageCursor }
  };
  const first = await run(q, backend);
  assert.equal(first.candidates.length, 0);
  assert.equal(first.has_more, true);
  const second = await run({ ...q, cursor: first.next_cursor }, backend);
  assert.deepEqual(
    second.candidates.map((c) => c.product.id),
    [next.id]
  );
  assert.deepEqual(second.candidates[0].approval_lookup, { product_id: next.id, regions: ['south'] });
  assert.equal(second.has_more, false);
  await assert.rejects(
    () => run({ ...q, cursor: first.next_cursor, store_ids: ['other'] }),
    (e) => e.status === 400
  );
  assert.ok(reads.every((r) => !('requirements' in r || 'approved_product_ids' in r)));
  assert.ok(reads.every((r) => r.regions[0] === 'south'));
  const lockedBody = { ...request, mode: 'exact' };
  delete lockedBody.text;
  const actual = (
    await catalogAlternatives(
      lockedBody,
      reader({ visit: (req) => assert.notEqual(req.operation, 'search') })
    )
  ).data;
  assert.deepEqual(
    [actual.state, actual.candidates.length, actual.baseline.product.id],
    ['locked', 0, original.id]
  );
  const changed = await run({ ...q, approved_release_id: otherRelease });
  assert.equal(changed.state, 'review_release');
  assert.deepEqual(changed.candidates, []);
  assert.equal((await run({}, { source: null })).state, 'original_not_listed');
});

test('weighed quotes preserve gram precision including half-up rounding; package count is never a weight', async () => {
  const tomato = { ...rice(1, 1, 'עגבניות'), weighted: true, quantity_unit: 'קילוגרם' };
  const other = { ...tomato, id: alternate.id, name: 'עגבניות שרי' };
  const result = await run(
    { target: { quantity: 625, unit: 'g' } },
    {
      source: tomato,
      products: [other],
      prices: new Map([
        [tomato.id, [2990, 2990]],
        [other.id, [2990, 2840]]
      ])
    }
  );
  assert.equal(result.baseline.quantity.commercial_quantity, '0.625');
  assert.equal(result.baseline.stores[0].estimate_cents, 1869);
  assert.deepEqual(
    result.candidates[0].stores.map((s) => s.comparison.saving_cents),
    [0, 94]
  );
  const wrong = await run({ target: { unit: 'piece', quantity: 1 } }, { source: tomato, products: [other] });
  assert.equal(wrong.candidates[0].decision, 'needs_evidence');
});

test('mixes only real commercial packs and compares totals for the complete target; the scan advertises caps', async () => {
  const six = rice(6, 600),
    four = rice(4, 400),
    half = rice(1, 500);
  const options = {
    products: [six, four],
    prices: new Map([
      [half.id, [600, 700]],
      [six.id, [610, 620]],
      [four.id, [310, 400]]
    ])
  };
  const result = await run({}, options);
  const best = result.mixed_packages.options.find((r) => r.store_id === 'a');
  assert.deepEqual(best.packages, [
    { product_id: six.id, quantity: 1 },
    { product_id: four.id, quantity: 1 }
  ]);
  assert.deepEqual([best.provided, best.estimate_cents, best.comparison.saving_cents], [1000, 920, 280]);
  const bounded = await run({ target: { unit: 'g', quantity: 999999 } }, options);
  assert.equal(bounded.mixed_packages.state, 'bounded_search');
  const promo = await run({ price_basis: 'public_promotions' }, options);
  assert.equal(promo.mixed_packages.state, 'requires_quantity_specific_promotion_quote');
  assert.deepEqual(promo.mixed_packages.options, []);
});

test('a release switch during validation or pricing invalidates every price, including a cursor that disappeared', async () => {
  for (const step of ['product', 'search', 'pricing']) {
    const result = await run(
      {},
      { switchAt: (req) => req.operation === step || (step === 'pricing' && req.lines?.length) }
    );
    assert.equal(result.state, 'review_release');
    assert.equal(result.release_id, otherRelease);
    assert.equal(result.baseline, null);
    assert.deepEqual(result.candidates, []);
    assert.deepEqual(result.mixed_packages.options, []);
  }
  let switched = false;
  const orig = reader();
  const race = await catalogAlternatives(request, async (req) => {
    if (req.operation === 'search') {
      switched = true;
      return { status: 400 };
    }
    if (switched) return data({ release_id: otherRelease });
    return orig(req);
  });
  assert.equal(race.data.state, 'review_release');
  await assert.rejects(
    () => catalogAlternatives(request, async () => ({ status: 503 })),
    (err) => err.status === 503
  );
});

test('package counts require a proven reference size and exhaustive small baskets agree with mixed-package pricing', async () => {
  const packs = await run({ target: { unit: 'package', quantity: 2 } });
  assert.deepEqual(packs.comparison_target, { unit: 'g', quantity: 1000, allow_excess: false });
  assert.equal(packs.candidates[0].quantity.commercial_quantity, 3);
  const unknown = await run(
    { target: { unit: 'package', quantity: 2 } },
    { source: { ...original, quantity_in_package: null } }
  );
  assert.equal(unknown.state, 'reference_pack_needs_evidence');
  assert.deepEqual(unknown.candidates, []);
  let seed = 30710;
  const draw = (n) => {
    seed = Number((BigInt(seed) * 48271n) % 2147483647n);
    return (seed % n) + 1;
  };
  for (let example = 0; example < 160; example++) {
    const goods = [1, 2, 3].map((k) => rice(k, draw(8)));
    const prices = new Map(goods.map((row) => [row.id, [draw(70)]]));
    const target = draw(25),
      allow = draw(2) === 1;
    const response = await run(
      { store_ids: ['a'], target: { unit: 'g', quantity: target, allow_excess: allow } },
      { products: goods, source: goods[0], prices }
    );
    let best = null;
    for (let i = 0; i < goods.length; i++)
      for (let j = i + 1; j < goods.length; j++) {
        const a = Number(goods[i].quantity),
          b = Number(goods[j].quantity);
        if (a === b) continue;
        for (let x = 1; x <= target; x++)
          for (let y = 1; y <= target; y++) {
            const amount = x * a + y * b;
            if (
              amount < target ||
              (!allow && amount !== target) ||
              amount - a >= target ||
              amount - b >= target
            )
              continue;
            const cents = x * prices.get(goods[i].id)[0] + y * prices.get(goods[j].id)[0];
            if (best === null || cents < best) best = cents;
          }
      }
    assert.equal(response.mixed_packages.options[0]?.estimate_cents ?? null, best);
  }
});

test('public HTTP admission applies to the alternative route and enforces its bounded input', async (t) => {
  const handler = servingRoute({ MEZOL_SERVING_DATA_KIND: 'synthetic_fixture' }, reader());
  const server = createServer(handler).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/api/serving/v1';
  const post = (body) =>
    fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
  const reply = await post(request);
  assert.equal(reply.status, 200);
  const payload = await reply.json();
  assert.equal(payload.source_context.kind, 'synthetic_fixture');
  assert.equal(payload.baseline.stores[0].estimate_cents, 1200);
  for (const body of [
    { ...request, club_ids: ['abc'] },
    { ...request, limit: 21 },
    { ...request, store_ids: ['a', 'a'] },
    { ...request, target: { unit: 'g', quantity: 0 } },
    { ...request, mode: 'approved_only', approved_product_ids: [id(2)] }
  ]) {
    const response = await post(body);
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'invalid_request' });
  }
});
