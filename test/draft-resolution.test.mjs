import assert from 'node:assert/strict';
import test from 'node:test';
import { parseShoppingText } from '../sdk/shopping-intent.mjs';
import { proposeDraft, approveDraft } from '../frontend/src/lists/resolve-draft.mjs';

const release_id = 'a'.repeat(64);
const rows = (text) => parseShoppingText(text).rows.map((row, i) => ({ ...row, id: 'n' + i }));
const item = (name, index, store_id = 'A') => ({
  id: String(index).repeat(32),
  name,
  store_id,
  weighted: false,
  quantity_in_package: 1,
  quantity: '1',
  quantity_unit: 'ליטר',
});
const catalog =
  (products, stale = []) =>
  async (input) => {
    if (input.operation === 'stores') return { release_id, stores: [{ id: 'A' }, { id: 'B' }] };
    if (input.operation === 'discover')
      return { release_id, candidates: products.map((product) => ({ product, eligible_for_selection: true })) };
    if (input.operation === 'basket')
      return {
        release_id,
        lines: input.lines.map((line) => ({
          ...line,
          stores: {
            [products.find((p) => p.id === line.product_id).store_id]: {
              price_status: 'listed',
              line_total_cents: 800,
              freshness: { status: stale.includes(line.product_id) ? 'stale' : 'fresh' },
            },
          },
        })),
      };
    assert.equal(input.operation, 'resolve_intent');
    const product = products.find((p) => p.id === input.approval.product_id);
    return {
      release_id,
      state: 'confirmed',
      candidates: [{ product, eligible_for_selection: true }],
      selected_product_id: product.id,
      approval_basis: { lookup: input.lookup, requirements: {} },
    };
  };

test('a Hebrew sentence preserves source, counts, measured units, and distinct needs', () => {
  const list = rows('אני צריכה לקנות שני חלב 3 אחוז ושתי חבילות פסטה, 500גרם עגבניות וחצי קילו תפוחים');
  assert.deepEqual(
    list.map((r) => [r.name, r.quantity, r.unit]),
    [
      ['חלב 3%', 2, 'piece'],
      ['פסטה', 2, 'package'],
      ['עגבניות', 500, 'g'],
      ['תפוחים', 0.5, 'kg'],
    ],
  );
  assert.equal(list[0].intent.raw, 'אני צריכה לקנות שני חלב 3 אחוז');
});

test('ambiguity, conditions and medical constraints stay local and unapproved', async () => {
  const needs = rows('גבינה, חלב ללא לקטוז, קפה או תה, קולה אם יש מבצע, הרגיל שלנו');
  await proposeDraft(needs, () => assert.fail('private context crossed catalog boundary'), ['region'], []);
  assert.ok(needs.every((n) => !n.productId));
});

test('selected branch, fat percentage and freshness must all agree before batch confirmation', async () => {
  const products = [item('חלב 1%', 1), item('חלב 3%', 2, 'B'), item('חלב 3%', 3), item('חלב 3%', 4)];
  const needs = rows('2 חלב 3 אחוז, חלב 1%');
  const api = catalog(products, [products[2].id]);
  const suggestions = await proposeDraft(needs, api, ['region'], ['A']);
  assert.equal(suggestions[0].product.id, products[3].id);
  assert.equal(suggestions[1].product.id, products[0].id);
  const approved = new Map([[needs[0].id, suggestions[0]]]);
  const saved = await approveDraft(needs, approved, api);
  assert.equal(saved[0].quantity, 2);
  assert.equal(saved[0].intent.raw, '2 חלב 3 אחוז');
  assert.equal(saved[0].approval.releaseId, release_id);
  assert.equal(saved[1].productId, null);
  await assert.rejects(
    approveDraft(needs, approved, async (q) => ({ ...(await api(q)), release_id: 'b'.repeat(64) })),
    /release_changed/,
  );
});

test('an exact measured request needs a compatible single package, with no implicit excess', async () => {
  const products = [
    item('שמן זית למאור', 1),
    item('שמן זית', 2),
    { ...item('שמן זית', 3), quantity_in_package: null },
  ];
  const needs = rows('1 ליטר שמן זית, שמן זית 2 ליטר, 2 ליטר שמן זית, 1.5 ליטר שמן זית');
  const api = catalog(products);
  const suggestions = await proposeDraft(needs, api, ['region'], []);
  assert.equal(suggestions[0].product.id, products[1].id);
  assert.equal(suggestions[1], null);
  const saved = await approveDraft(needs, new Map([['n0', suggestions[0]]]), api);
  assert.equal(saved[0].unit, 'package');
  assert.equal(saved[0].quantity, 1);
  assert.equal(saved[1].productId, null);
  assert.equal(suggestions[2].count, 2);
  assert.match(suggestions[2].label, /^2 ×/);
  assert.equal(suggestions[3], null);
  const filled = await approveDraft(needs, new Map([['n2', suggestions[2]]]), api);
  assert.equal(filled[2].quantity, 2);
  assert.equal(filled[2].intent.raw, '2 ליטר שמן זית');
  assert.equal(filled[3].unit, 'l');
});

test('stale, blocked and substituted packages cannot silently win', async () => {
  const products = [item('שמן זית', 1), item('שמן זית', 2, 'B'), item('שמן קנולה', 3)];
  const [proposal] = await proposeDraft(
    rows('שמן זית'),
    catalog(products, [products[0].id]),
    ['region'],
    [],
    null,
    [],
    ['B'],
  );
  assert.equal(proposal, null);
});

test('mandatory checks apply before ranking and do not suppress unrelated needs', async () => {
  const items = [item('חלב 3%', 1), item('חלב 3%', 2), item('סוכר לבן', 3)];
  const needs = rows('חלב 3%, סוכר לבן');
  const api = catalog(items);
  const suggestions = await proposeDraft(needs, api, ['region'], [], null, [items[0].id], [],
    async checks => checks.map(row => row.productId === items[0].id ? { ...row, productId: null }
      : row.productId === items[1].id ? { ...row, requirements: { fat_percent: 3 } } : row));
  assert.deepEqual(suggestions.map(s => s.product.id), [items[1].id, items[2].id]);
  assert.deepEqual(suggestions[0].requirements, { fat_percent: 3 });
  assert.deepEqual(suggestions[1].requirements, {});
});

test('mixed quinoa and carrot juice are not the requested single varieties', async () => {
  const products = [item('קינואה לבנה ואדומה', 1), item('מיץ תפוזים וגזר', 2)];
  assert.deepEqual(await proposeDraft(rows('קינואה לבנה, מיץ תפוזים'), catalog(products), ['region'], []), [null, null]);
});

test('chickpeas do not imply prepared hummus dip', async () => {
  const products = [item('חומוס גרגרים בטבילה', 1), item('סלט חומוס גרגרים', 2), item('חומוס גרגרים בתטבילה400ג', 3)];
  assert.deepEqual(await proposeDraft(rows('חומוס גרגרים'), catalog(products), ['region'], []), [null]);
  const dry = item('חומוס גרגרים יבשים', 4);
  const plain = await proposeDraft(rows('חומוס גרגרים'), catalog([...products, dry]), ['region'], []);
  assert.equal(plain[0]?.product.id, dry.id);
  const explicit = await proposeDraft(rows('חומוס גרגרים בטבילה'), catalog(products), ['region'], []);
  assert.equal(explicit[0]?.product.id, products[0].id);
});

test('Hebrew mixed measurements remain one need and retain the source phrase', () => {
  const needs = rows('קילו וחצי עגבניות, שני ליטרים ורבע חלב, שלושת רבעי קילו עוף, שתיים חבילות פסטה, חלב וחצי קילו תפוחים');
  assert.deepEqual(needs.map(({name, quantity, unit}) => [name, quantity, unit]), [
    ['עגבניות', 1.5, 'kg'], ['חלב', 2.25, 'l'], ['עוף', 0.75, 'kg'],
    ['פסטה', 2, 'package'], ['חלב', 1, 'piece'], ['תפוחים', 0.5, 'kg'],
  ]);
  assert.equal(needs[0].intent.raw, 'קילו וחצי עגבניות');
});
