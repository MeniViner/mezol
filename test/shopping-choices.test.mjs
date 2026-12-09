import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseShoppingText,
  discoveryChoices,
  comparisonScope,
  clarificationQueue,
  chooseNeed
} from '../sdk/client.mjs';
test('frontend composes four display types locally, respects explicit store exclusions, defers unresolved needs', () => {
  const product = { id: '1'.repeat(32), name: 'חלב 3%' },
    candidate = { product, eligible_for_selection: true };
  const discovery = {
    open_need: { name: 'חלב' },
    release_id: 'b'.repeat(64),
    families: [{ family_id: 'milk', family: 'חלב' }],
    candidates: [candidate, { product: { ...product, id: '2'.repeat(32) }, eligible_for_selection: false }]
  };
  assert.deepEqual(
    discoveryChoices(discovery, { familiarProductIds: [product.id] }).map((x) => x.kind),
    ['need', 'family', 'sku']
  );
  assert.deepEqual(
    discoveryChoices(discovery, { usePersonalHistory: true, familiarProductIds: [product.id] }).map(
      (x) => x.kind
    ),
    ['need', 'family', 'familiar']
  );
  const r = { store_ids: ['a', 'b'], lines: [{ locked_store_id: 'a' }] };
  assert.deepEqual(comparisonScope(r, { excludedStoreIds: ['a'] }).blocked_lines, [0]);
  assert.deepEqual(comparisonScope(r, { excludedStoreIds: ['a'], allowForThisTrip: ['a'] }).request, r);
  const { rows } = parseShoppingText('חלב\nהגבינה הרגילה\nקולה אם יש מבצע');
  assert.deepEqual(
    clarificationQueue(rows).map((x) => x.index),
    [1, 2]
  );
  assert.deepEqual(
    clarificationQueue(rows, { goal: 'price' }).map((x) => x.index),
    [0, 1, 2]
  );
  assert.equal(clarificationQueue([chooseNeed(rows[1], 'defer')]).length, 0);
  assert.equal(chooseNeed(rows[0], 'flexible').productId, null);
  assert.throws(() => chooseNeed(rows[2], 'select', {}));
  assert.equal(
    chooseNeed(rows[0], 'select', { ...discovery, selected_product_id: product.id, state: 'confirmed' })
      .productId,
    product.id
  );
});
