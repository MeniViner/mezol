import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createMeZolClient,
  parseShoppingText,
  referenceSuggestions,
  promotionCondition,
  promotionNotices,
  suggestDepartmentOrder
} from '../sdk/client.mjs';
import { normalizeStoredIntent } from '../sdk/shopping-intent.mjs';
import { discover } from '../lib/discovery.mjs';
import { requestBudget } from '../lib/request-budget.mjs';

test('Hebrew preview retains counts, source spelling, loose weights, conditional and removal decisions', () => {
  const input =
    '2 חלב 3 אחוז,6 ביצים, עגבניות בערך קילו, 2 שישיות מים\nקולה אם יש מבצע\nבלי הביצים בסוף\nהגבינה הרגילה\nמשהו לשבת';
  const { rows, raw } = parseShoppingText(input);
  assert.equal(raw, input);
  assert.deepEqual(
    rows.map((x) => [x.name, x.quantity, x.unit, x.intent.status]),
    [
      ['חלב 3%', 2, 'piece', 'open'],
      ['ביצים', 6, 'piece', 'open'],
      ['עגבניות', 1, 'kg', 'open'],
      ['מים', 2, 'package', 'open'],
      ['קולה', 1, 'piece', 'conditional'],
      ['הביצים', 1, 'piece', 'requires_review'],
      ['הגבינה הרגילה', 1, 'piece', 'requires_review'],
      ['משהו לשבת', 1, 'piece', 'requires_review']
    ]
  );
  assert.equal(rows[2].intent.approximate, true);
  assert.equal(rows[3].intent.packCount, 6);
  assert.equal(rows[4].intent.condition, 'promotion');
  assert.equal(rows[5].intent.action, 'remove');
  assert.equal(rows[7].intent.action, 'suggest');
  assert.equal(
    rows.every((x) => x.productId === null),
    true
  );
  assert.equal(parseShoppingText('0.75 קילו עוף, לחם מלא וקולה').rows.length, 3);
  assert.equal(parseShoppingText('0,75 קילו עוף').rows[0].quantity, 0.75);
  assert.equal(parseShoppingText('חלב 3% 1 ליטר').rows[0].quantity, 1);
  assert.equal(parseShoppingText('0 ביצים').rows[0].intent.status, 'requires_review');
  assert.equal(parseShoppingText(Array(30).fill('חלב').join('\n')).rows.length, 30);
  const saved = { phrase: 'הגבינה הרגילה', productId: 'a'.repeat(32), releaseId: 'b'.repeat(64) };
  assert.deepEqual(referenceSuggestions(rows[6], [saved, saved].slice(0, 1)), [
    { productId: saved.productId, releaseId: saved.releaseId, requires_confirmation: true }
  ]);
  assert.deepEqual(referenceSuggestions(rows[0], [saved]), []);
  assert.throws(() => normalizeStoredIntent({ ...rows[0].intent, price: 1 }));
  assert.throws(() => parseShoppingText('x'.repeat(401)));
});

test('discovery exposes open needs and rejects unverified product constraints without forwarding private context', async () => {
  const products = [
    { id: 'a'.repeat(32), name: 'טונה במים', manufacturer: 'דוגמה', quantity: 0.5, quantity_unit: 'קילוגרם' },
    { id: 'b'.repeat(32), name: 'טונה בשמן', manufacturer: 'דוגמה', quantity: 500, quantity_unit: 'גרם' }
  ];
  const execute = async (input) => {
    assert.deepEqual(input, { operation: 'search', text: 'טונה', regions: ['demo'], limit: 2 });
    return {
      status: 200,
      data: {
        schema_version: 1,
        release_id: 'c'.repeat(64),
        generated_at: '2026-12-08T08:00:00Z',
        products,
        has_more: true,
        next_cursor: 'next'
      }
    };
  };
  const request = {
    operation: 'discover',
    text: 'טונה',
    query_version: 7,
    regions: ['demo'],
    limit: 2,
    requirements: { tuna_medium: 'water', pack_content: { quantity: 500, unit: 'g' } }
  };
  const { data } = await discover(request, execute);
  assert.equal(data.query_version, 7);
  assert.equal(data.candidates[0].eligible_for_selection, true);
  assert.deepEqual(data.candidates[1].conflicts, ['tuna_medium']);
  assert.equal(data.next_cursor, 'next');
  assert.equal(data.open_need.product_id, null);
  assert.deepEqual(
    (await discover({ ...request, requirements: { brand: 'דוגמה' } }, execute)).data.candidates[0].missing,
    ['brand']
  );
  await assert.rejects(() =>
    discover({ ...request, requirements: { pack_content: { unit: 'g', quantity: 0 } } }, execute)
  );
});

test('SDK caches immutable identity results only for an explicit matching release and request', async () => {
  let fail = 0;
  const release = 'a'.repeat(64),
    response = {
      schema_version: 1,
      release_id: release,
      products: [],
      source_context: { kind: 'synthetic_fixture' }
    };
  const client = createMeZolClient({
    origin: 'http://localhost',
    clock: () => 0,
    fetcher: async (url, options) => {
      assert.equal(url.pathname, '/api/serving/v1');
      assert.equal(options.credentials, 'omit');
      return new Response(JSON.stringify(fail ? { error: 'failed' } : response), { status: fail || 200 });
    }
  });
  const q = { operation: 'search', text: 'חלב' };
  assert.equal((await client.catalog(q)).delivery.mode, 'server');
  fail = 503;
  const cached = await client.catalog(q, { fallbackRelease: release });
  assert.deepEqual(cached.delivery, {
    mode: 'cached',
    saved_at: new Date(0).toISOString(),
    reason: 'failed'
  });
  for (const request of [
    { ...q, text: 'ביצים' },
    { operation: 'plan_basket' },
    { operation: 'resolve_intent' }
  ])
    await assert.rejects(() => client.catalog(request, { fallbackRelease: release }));
  await assert.rejects(() => client.catalog(q, { fallbackRelease: 'b'.repeat(64) }));
  fail = 400;
  await assert.rejects(() => client.catalog(q, { fallbackRelease: release }));
  client.clearCache();
  fail = 503;
  await assert.rejects(() => client.catalog(q, { fallbackRelease: release }));
});

test('SDK accepts legacy and versioned quote metadata and rejects inconsistent release attribution', async () => {
  const release_id = 'a'.repeat(64);
  const old = 'b'.repeat(64);
  const legacy = { schema_version: 1, release_id, state: 'complete' };
  const provenance = { build_sha: 'c'.repeat(40), image_digest: 'sha256:' + 'd'.repeat(64), data_release: release_id };
  let reply = legacy;
  let calls = 0;
  const client = createMeZolClient({
    origin: 'http://localhost',
    fetcher: async () => {
      calls++;
      return Response.json(reply);
    },
  });
  const request = { operation: 'plan_basket', release_id };
  assert.equal((await client.catalog(request)).release_id, release_id);
  reply = { ...legacy, ...provenance };
  assert.deepEqual(await client.catalog(request), { ...reply, delivery: { mode: 'server' } });
  for (const bad of [
    { data_release: old }, { build_sha: 'branch-name' }, { image_digest: null },
    { release_id: old, data_release: old },
  ]) {
    reply = { ...legacy, ...provenance, ...bad };
    const before = calls;
    await assert.rejects(client.catalog(request), { status: 502, code: 'incompatible_contract' });
    assert.equal(calls, before + 1);
  }
  reply = { ...legacy, ...provenance, state: 'review_release', recommended: null, savings: null };
  assert.equal((await client.catalog({ ...request, release_id: old })).state, 'review_release');
  reply = { ...legacy, quote: { schema_version: 1, release_id: old } };
  await assert.rejects(client.catalog({ operation: 'resolve_intent', approval: { release_id } }),
    { status: 502, code: 'incompatible_contract' });
});

test('conditional promotion and notices require verified evidence, consent, scope, clock and distinct offer', () => {
  const now = Date.parse('2026-12-08T10:00:00Z');
  const offer = {
    id: '3for25',
    club_id: 'club',
    eligibility: 'club_quote',
    offer_total_cents: 2500,
    starts_at: '2026-12-08T00:00:00Z',
    ends_at: '2026-12-09T00:00:00Z'
  };
  const cell = {
    price_status: 'listed',
    quantity_status: 'supported',
    freshness: { status: 'fresh' },
    promotion_freshness: { status: 'fresh' },
    promotion_status: 'offers_present',
    promotions: [offer],
    line_total_cents: 3000
  };
  const reply = {
    at: new Date(now).toISOString(),
    release_id: 'r',
    source_context: { kind: 'retailer_snapshot', evaluation_clock: 'current' },
    lines: [{ product_id: 'p', stores: { s: cell } }]
  };
  const settings = {
    enabled: true,
    subscriptions: [{ product_id: 'p', store_id: 's', min_saving_cents: 500 }],
    clubIds: ['club'],
    now
  };
  const [notice] = promotionNotices(reply, settings);
  const multi = { ...reply, lines: [{ product_id: 'p', stores: { s: cell, other: cell } }] };
  const two = {
    ...settings,
    subscriptions: [...settings.subscriptions, { product_id: 'p', store_id: 'other' }]
  };
  assert.deepEqual(promotionNotices(multi, two), []);
  assert.equal(
    promotionNotices(multi, { ...two, memberships: [{ storeId: 's', clubId: 'club' }] }).length,
    1
  );
  for (const extra of [{ stacking: 'unknown' }, { minimum_basket_cents: 20000 }]) {
    const unsafe = {
      ...reply,
      lines: [{ product_id: 'p', stores: { s: { ...cell, promotions: [{ ...offer, ...extra }] } } }]
    };
    assert.equal(promotionCondition(unsafe, 'p', 's', settings).state, 'unknown');
  }
  assert.equal(notice.estimate_cents, 2500);
  assert.deepEqual(promotionNotices(reply, { ...settings, acknowledged: [notice.key] }), []);
  assert.deepEqual(
    promotionNotices({ ...reply, source_context: { kind: 'synthetic_fixture' } }, settings),
    []
  );
  assert.deepEqual(promotionNotices(reply, { ...settings, enabled: false }), []);
  assert.deepEqual(promotionNotices(reply, { ...settings, now: now + 6 * 60000 }), []);
  assert.equal(promotionCondition(reply, 'p', 's', { now }).state, 'false');
  cell.promotions = [{ ...offer, eligibility: 'conditions_unverified' }];
  assert.equal(promotionCondition(reply, 'p', 's', settings).state, 'unknown');
  cell.freshness.status = 'stale';
  assert.equal(promotionCondition(reply, 'p', 's', settings).state, 'unknown');
});

test('department proposals require consent and repeated trips at the same store; admission recovers at expiry', () => {
  const visits = [1, 2].map((id) => ({ id, storeId: 'a', closed: true, departments: ['dairy', 'fruit'] }));
  const options = { storeId: 'a', departments: ['fruit', 'bakery', 'dairy'], visits };
  assert.equal(suggestDepartmentOrder(options), null);
  assert.equal(suggestDepartmentOrder({ ...options, consent: true, visits: [visits[0], visits[0]] }), null);
  assert.deepEqual(suggestDepartmentOrder({ ...options, consent: true }).suggested, [
    'dairy',
    'bakery',
    'fruit'
  ]);
  let now = 0;
  const admit = requestBudget(2, () => now, 2);
  assert.deepEqual(
    [admit('a'), admit('a'), admit('a'), admit('b'), admit('c')],
    [true, true, false, true, false]
  );
  now = 60001;
  assert.equal(admit('c'), true);
});

test('a reviewed product attribute evicts earlier cache entries and requires online revalidation', async () => {
  const release = 'b'.repeat(64),
    request = { operation: 'search', text: 'חלב' };
  let mode = 'ordinary';
  const client = createMeZolClient({
    origin: 'http://127.0.0.1',
    fetcher: async () => {
      if (mode === 'offline') throw new Error('offline');
      return Response.json({
        schema_version: 1,
        release_id: release,
        products: [],
        source_context: mode === 'restricted' ? { attribute_evidence: 'online_required' } : {}
      });
    }
  });
  await client.catalog(request);
  mode = 'restricted';
  await client.catalog(request);
  mode = 'offline';
  await assert.rejects(
    client.catalog(request, { fallbackRelease: release }),
    (e) => e.code === 'network_unavailable'
  );
});

test('Hebrew discovery ranks the product ahead of flavored foods and accessories without collapsing packages', async () => {
  const products = ['פריכיות אורז שוקולד','אורז אדום 500 גרם','אורז','אורז אדום 1 קג']
    .map((name, i) => ({ id: String(i).repeat(32), name }));
  const result = await discover({operation:'discover', text:'אורז'}, async () => ({status:200,data:{products}}));
  assert.deepEqual(result.data.candidates.map(row => row.product.id[0]), ['2','1','3','0']);
  assert.equal(result.data.open_need.product_id, null);
});

test('grocery queries demote non-food uses without hiding explicit requests', async () => {
  const names = ['שמן זית למאור','שמן זית כתית','חטיף בטעם שמן זית'];
  const execute = async () => ({ status: 200, data: { products: names.map(name => ({name})) } });
  for (const [text, first] of [['שמן זית',1],['שמן זית למאור',0]]) {
    const result = await discover({operation:'discover',text}, execute);
    assert.equal(result.data.candidates[0].product.name,names[first]);
    assert.equal(result.data.candidates.length,3);
  }
});
