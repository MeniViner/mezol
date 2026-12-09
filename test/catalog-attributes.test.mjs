import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withCatalogAttributes, includesAttributeEvidence } from '../lib/catalog-attributes.mjs';
import { inspectProduct, resolveIntent } from '../lib/intent-quote.mjs';
import { discover } from '../lib/discovery.mjs';
import { validateRequirements } from '../sdk/catalog-requirements.mjs';
import { installProof, syntheticProof } from './catalog-attributes-fixture.mjs';

const id = 'a'.repeat(32),
  release = 'b'.repeat(64),
  now = Date.parse('2026-12-09T00:00:00Z');
const product = {
  id,
  gtin: '07290001045688',
  name: 'חלב עם כיתוב בדיקה',
  weighted: false,
  manufacturer: 'יצרן בדיקה',
  quantity: '1',
  quantity_unit: 'ליטר',
  quantity_in_package: '1',
  quantity_in_package_raw: null,
  identity_confidence: 'gtin_package_reported'
};
const requirement = {
  required_claims: [{ kind: 'dietary_declaration', name: 'הצהרת בדיקה' }],
  requires_dietary_proof: true
};
async function runtime(t) {
  const root = await mkdtemp(join(tmpdir(), 'mz-attribute-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = {
    MEZOL_CATALOG_ATTRIBUTE_ROOT: root,
    MEZOL_CATALOG_ATTRIBUTE_FIXTURES: '1',
    MEZOL_SERVING_DATA_KIND: 'synthetic_fixture'
  };
  const source = structuredClone(product);
  let time = now,
    version = release,
    lookup = 'exact';
  const raw = async (q) => {
    const data = { schema_version: 1, release_id: version, generated_at: new Date(now).toISOString() };
    if (q.operation === 'search' || q.operation === 'barcode')
      return {
        status: 200,
        data: {
          ...data,
          lookup_state: q.operation === 'barcode' ? lookup : undefined,
          products: [source],
          has_more: false
        }
      };
    return { status: 200, data: { ...data, product: source } };
  };
  const run = withCatalogAttributes(raw, env, () => time);
  return {
    root,
    env,
    raw,
    run,
    source,
    lookup: (state) => {
      lookup = state;
    },
    time: (n) => {
      time = n;
    },
    release: (r) => {
      version = r;
    },
    row: async () => (await run({ operation: 'product' })).data.product
  };
}

test('current release, source rights, reviewed pack and named declarations act together', async (t) => {
  const r = await runtime(t);
  const proof = syntheticProof(product, release, now);
  const { hash } = await installProof(r.root, proof);
  const row = await r.row(),
    attr = row.verified_attributes;
  assert.equal(attr.evidence_sha256, hash);
  assert.equal(attr.claims.brand, 'מותג בדיקה');
  assert.equal(attr.coverage, 'listed_declarations_only');
  assert.equal(attr.source.url, proof.source.url);
  assert.equal(includesAttributeEvidence({ product: row }), true);
  assert.equal(
    inspectProduct(row, {
      ...requirement,
      brand: attr.claims.brand,
      pack_content: { quantity: 1000, unit: 'ml' }
    }).eligible_for_selection,
    true
  );
  assert.deepEqual(inspectProduct(row, { requires_dietary_proof: true }).missing, ['dietary_proof']);
  const ingredient = { kind: 'ingredient_declaration', name: 'רכיב בדיקה' };
  assert.deepEqual(
    inspectProduct(row, { requires_dietary_proof: true, required_claims: [ingredient] }).missing,
    ['dietary_proof']
  );
  assert.deepEqual(
    inspectProduct(row, { required_claims: [{ ...ingredient, name: 'שם שלא נבדק' }] }).missing,
    ['required_claims']
  );
  const certification = { kind: 'certification', name: 'אישור בדיקה' };
  assert.equal(
    inspectProduct(row, { requires_dietary_proof: true, required_claims: [certification] })
      .eligible_for_selection,
    true
  );
  assert.deepEqual(inspectProduct(row, { brand: 'מותג אחר' }).conflicts, ['brand']);
  const all = await discover({ operation: 'discover', text: 'חלב', requirements: requirement }, r.run);
  assert.equal(all.data.families[0].evidence, 'reviewed_package');
  assert.equal(includesAttributeEvidence(all.data), true);
  assert.equal(
    (
      await resolveIntent(
        {
          lookup: { product_id: id, regions: ['r'] },
          requirements: requirement,
          approval: { release_id: release, product_id: id }
        },
        r.run
      )
    ).data.state,
    'confirmed'
  );
  r.time(now + 3_600_000);
  assert.equal(inspectProduct(row, requirement).eligible_for_selection, false);
  assert.equal((await r.row()).verified_attributes, undefined);
});

test('a withdrawn, unreadable or damaged proof cannot establish a claim; the catalog still serves the original SKU', async (t) => {
  const r = await runtime(t),
    proof = syntheticProof(product, release, now);
  let files = await installProof(r.root, proof);
  for (const damage of [
    async () => writeFile(files.entry, JSON.stringify({ schema_version: 1, status: 'withdrawn' })),
    async () => writeFile(files.path, 'different contents'),
    async () => rm(files.path),
    async () => writeFile(files.entry, Buffer.alloc(1025)),
    async () => writeFile(files.path, Buffer.alloc(16385))
  ]) {
    await damage();
    const result = await r.row();
    assert.deepEqual(result, product);
    assert.equal(inspectProduct(result, requirement).eligible_for_selection, false);
    files = await installProof(r.root, proof);
  }
  r.release('c'.repeat(64));
  assert.deepEqual(await r.row(), product);
  r.release(release);
  r.lookup('ambiguous');
  assert.equal((await r.run({ operation: 'barcode' })).data.products[0].verified_attributes, undefined);
  r.source.quantity = '2';
  assert.equal((await r.row()).verified_attributes, undefined);
  r.source.quantity = '1';
  r.source.name = 'חלב 500 מיליליטר';
  assert.equal((await r.row()).verified_attributes, undefined);
  r.source.name = 'חלב מארז 2 × 500 מ״ל';
  assert.equal((await r.row()).verified_attributes, undefined);
  r.source.name = product.name;
  r.source.identity_confidence = 'store_scoped';
  assert.equal((await r.row()).verified_attributes, undefined);
});

test('fixture gates, exact structured proof and source rights fail closed without a lookup outage', async (t) => {
  const r = await runtime(t),
    original = syntheticProof(product, release, now);
  for (const change of [
    { rights: { ...original.rights, scope: 'read-only' } },
    { rights: { ...original.rights, valid_until: original.reviewed_at } },
    { rights: { ...original.rights, url: 'http://example.invalid/' } },
    { reviewed_at: original.valid_until },
    { source: { ...original.source, url: 'https://private@example.invalid/' } },
    { pack: { ...original.pack, count: 6 } },
    { gtin: '01234567890128' },
    { product_id: 'c'.repeat(32) },
    { kind: 'operator_reviewed' },
    { claims: { brand: 'מותג', price_cents: 699 } },
    { claims: { net_content: { quantity: 1500, unit: 'ml' } } },
    { claims: { declarations: [original.claims.declarations[0], original.claims.declarations[0]] } },
    { claims: { declarations: [{ kind: 'certification', name: 'test' }] } }
  ]) {
    await installProof(r.root, { ...original, ...change }, id);
    assert.deepEqual(await r.row(), product);
  }
  await installProof(r.root, original);
  for (const options of [
    { NODE_ENV: 'production' },
    { MEZOL_CATALOG_ATTRIBUTE_FIXTURES: '0' },
    { MEZOL_SERVING_DATA_KIND: 'retailer_snapshot' },
    { MEZOL_SERVING_DATA_KIND: 'unclassified' }
  ]) {
    const checked = withCatalogAttributes(r.raw, { ...r.env, ...options }, () => now);
    assert.deepEqual((await checked({ operation: 'product' })).data.product, product);
  }
  const fixtureProof = { ...original, kind: 'operator_reviewed' };
  await installProof(r.root, fixtureProof);
  const reviewed = withCatalogAttributes(
    r.raw,
    { ...r.env, MEZOL_SERVING_DATA_KIND: 'retailer_snapshot' },
    () => now
  );
  assert.equal(
    (await reviewed({ operation: 'product' })).data.product.verified_attributes.kind,
    'operator_reviewed'
  );
});

test('untrusted published fields and request-injected assertions never authorize a hard constraint', async (t) => {
  const r = await runtime(t);
  r.source.verified_attributes = { claims: { brand: 'injected', declarations: requirement.required_claims } };
  const clean = await r.row();
  assert.equal(clean.verified_attributes, undefined);
  assert.equal(inspectProduct(r.source, requirement).eligible_for_selection, false);
  assert.throws(
    () => validateRequirements({ required_claims: [{ kind: 'certification', name: 'abc', proven: true }] }),
    (e) => e.status === 400
  );
  assert.throws(
    () =>
      validateRequirements({
        required_claims: [
          { kind: 'certification', name: 'a' },
          { kind: 'certification', name: 'A' }
        ]
      }),
    (e) => e.status === 400
  );
  assert.throws(
    () => validateRequirements({ required_claims: [{ kind: 'not_contains', name: 'a' }] }),
    (e) => e.status === 400
  );
  assert.throws(
    () => validateRequirements({ verified_attributes: r.source.verified_attributes }),
    (e) => e.status === 400
  );
  const mismatched = syntheticProof(product, release, now);
  mismatched.claims.family = {
    family_id: 'pasta',
    family: 'פסטה',
    department_id: 'pantry',
    department: 'מזווה'
  };
  r.source.name = 'חלב פרה 3% שומן';
  await installProof(r.root, mismatched);
  const row = await r.row();
  assert.equal(inspectProduct(row, { family_id: 'pasta' }).eligible_for_selection, false);
});
