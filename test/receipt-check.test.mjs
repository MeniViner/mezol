import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkReceiptPair, ReceiptCheckError } from '../lib/receipt-check.mjs';
import { loadBasketTerms } from '../lib/basket-promotions.mjs';
import { purchaseService } from '../lib/purchases.mjs';
import { createStore } from '../lib/store.mjs';
import { accountOffers } from '../lib/account-notices.mjs';

const store = 'mezol:store:v1:9900000000002:1:7',
  product = 'c'.repeat(32),
  second = 'd'.repeat(32);
const release = 'a'.repeat(64),
  region = 'test',
  at = '2026-12-08T12:00:00Z',
  now = Date.parse(at);
const generated = '2026-12-08T11:50:00Z',
  baseline = '2026-12-08T11:30:00Z';
const envelope = { schema_version: 1, release_id: release, generated_at: generated };
const identifiers = ['0012345678905', '0075678164125'];
const evidence = ['synthetic test positive', 'synthetic test negative'];
const hash = (value) => createHash('sha256').update(value).digest('hex');
function record(field = true) {
  return {
    schema_version: 1,
    currency: 'ILS',
    mode: field ? 'consented_pair' : 'feed_only',
    release_id: release,
    store_id: store,
    region,
    campaign_id: 'offer',
    cases: [2, 1].map((quantity, i) => ({
      at,
      clubs: [],
      lines: [
        {
          gtin: identifiers[0],
          product_id: product,
          quantity,
          unit: 'package',
          ...(field && { net_cents: i ? 800 : 1000, promotion_id: i ? null : 'offer' })
        }
      ],
      ...(field && {
        consent: true,
        whole_receipt: true,
        branch_and_packages_checked: true,
        redacted_sha256: hash(evidence[i]),
        paid_cents: i ? 800 : 1000,
        basket_discount_cents: 0,
        basket_promotion_id: null
      })
    }))
  };
}
function cell(quantity) {
  return {
    price_status: 'listed',
    price_cents: 800,
    line_total_cents: 800 * quantity,
    quantity_status: 'supported',
    freshness: { status: 'fresh', source_timestamp: generated },
    promotion_freshness: { status: 'fresh', source_timestamp: baseline },
    promotion_status: 'offers_present',
    source: { store_id: store, provenance: 'retailer', observed_at: generated, retained: false },
    provenance: { provider: 'retailer', sha256: hash('mocked fixture only') },
    promotions: [
      {
        id: 'offer',
        club_id: '0',
        stacking: 'exclusive',
        minimum_basket_cents: 0,
        source_timestamp: baseline,
        starts_at: '2026-12-01T00:00:00Z',
        ends_at: '2026-12-12T00:00:00Z',
        eligibility: quantity === 2 ? 'eligible' : 'ineligible_quantity',
        offer_total_cents: quantity === 2 ? 1000 : null,
        reason_codes: quantity === 2 ? [] : ['ineligible_quantity']
      }
    ]
  };
}
function reader(patch = () => {}) {
  return (time, requests) => {
    assert.equal(time, at);
    assert.doesNotMatch(JSON.stringify(requests), /clubs|membership|net_cents|consent|paid|proof|redacted/i);
    return requests.map((request) => {
      assert.deepEqual(request.store_ids, [store]);
      assert.deepEqual(request.regions, [region]);
      if (request.operation === 'barcode') {
        const gtin = request.code.padStart(14, '0');
        return {
          status: 200,
          data: {
            ...envelope,
            query_gtin: gtin,
            has_more: false,
            products: [
              {
                gtin,
                id: request.code === identifiers[0] ? product : second,
                weighted: false,
                store_id: store
              }
            ]
          }
        };
      }
      assert.equal(request.operation, 'basket_for_checkout');
      assert.equal(request.release_id, release);
      return {
        status: 200,
        data: {
          ...envelope,
          at,
          currency: 'ILS',
          shelf_fresh_hours: 1,
          lines: request.lines.map((line) => {
            const source = cell(line.quantity);
            if (line.product_id === second)
              Object.assign(source, { promotions: [], promotion_status: 'no_linked_offers' });
            patch(source, line);
            return { ...line, quantity: String(line.quantity), stores: { [store]: source } };
          })
        }
      };
    });
  };
}
const verify = (data, patch, overrides) =>
  checkReceiptPair(data, {
    field: true,
    readRelease: reader(patch),
    verifyProof: (sha) => evidence.map(hash).includes(sha),
    terms: { state: 'not_supplied', rules: [] },
    now,
    ...overrides
  });

test('synthetic receipt pair checks every applied campaign and integer amount, while feed replay has no payment', async () => {
  const checked = await verify(record());
  assert.equal(checked.release_authorized, false);
  assert.equal(checked.result, 'matched_pending_manual_review');
  assert.deepEqual(
    checked.cases.map((row) => [row.outcome, row.estimated_cents, row.delta_cents]),
    [
      ['applied', 1000, 0],
      ['withheld', 800, 0]
    ]
  );
  const replay = await verify(record(false), undefined, { field: false, verifyProof: assert.fail });
  assert.equal(replay.result, 'feed_replay_only');
  assert.ok(replay.cases.every((row) => row.paid_cents === null && !('matched' in row)));
  await assert.rejects(verify(record(false)), /invalid_input/);
  const mismatch = record();
  mismatch.cases[0].lines[0].promotion_id = 'another';
  assert.equal((await verify(mismatch)).result, 'discrepancy');
  mismatch.cases[0].lines[0].net_cents = mismatch.cases[0].paid_cents = 1001;
  assert.equal((await verify(mismatch)).cases[0].delta_cents, 1);
  assert.doesNotMatch(
    JSON.stringify(checked),
    /redacted|gtin|club_id|campaign_id|product_id|store_id|2026-/i
  );
});

test('offsetting discrepancies and hidden charges cannot pass a correct grand total', async () => {
  const data = record(),
    sample = data.cases[0];
  sample.lines[0].net_cents--;
  sample.lines.push({
    gtin: identifiers[1],
    product_id: second,
    quantity: 1,
    unit: 'package',
    net_cents: 801,
    promotion_id: null
  });
  sample.paid_cents = 1800;
  const { cases } = await verify(data);
  assert.equal(cases[0].delta_cents, 0);
  assert.equal(cases[0].matched, false);
  assert.deepEqual(cases[0].mismatched_line_indexes, [0, 1]);
  sample.paid_cents++;
  await assert.rejects(verify(data), /receipt_arithmetic/);
});

test('consent, privacy, scope, hashes, limits and actual UTC dates are checked before any quote', async () => {
  for (const patch of [
    { consent: false },
    { whole_receipt: false },
    { branch_and_packages_checked: false },
    { at: '2026-02-30T01:00:00Z' },
    { at: '2026-12-08T12:00:01Z' },
    { paid_cents: 10.5 },
    { card_number: 'sensitive' },
    { redacted_sha256: hash(evidence[1]) },
    { redacted_sha256: 'd'.repeat(64) }
  ]) {
    const data = record();
    Object.assign(data.cases[0], patch);
    await assert.rejects(
      verify(data, undefined, { readRelease: assert.fail }),
      (error) => error instanceof ReceiptCheckError
    );
  }
  for (const patch of [
    { quantity: 0 },
    { unit: 'g' },
    { gtin: '0012345678900' },
    { name: 'sensitive' },
    { net_cents: null }
  ]) {
    const data = record();
    Object.assign(data.cases[0].lines[0], patch);
    await assert.rejects(verify(data), /invalid_input/);
  }
  const noControl = record();
  noControl.cases[1].lines = noControl.cases[0].lines;
  noControl.cases[1].paid_cents = 1000;
  await assert.rejects(verify(noControl), /missing_control/);
});

test('unverified sources, packages, periods, unsupported terms and stale feeds cannot stand in for negative controls', async () => {
  for (const mutate of [
    (source) => (source.source.retained = true),
    (source) => (source.source.store_id = 'different'),
    (source) => (source.provenance.provider = 'synthetic_fixture'),
    (source) => (source.freshness.status = 'aging'),
    (source) => (source.promotion_freshness.status = 'unknown'),
    (source) => (source.promotion_freshness.source_timestamp = '2026-12-06T00:00:00Z'),
    (source) => (source.promotions[0].minimum_basket_cents = 100),
    (source) => (source.promotions[0].stacking = 'unknown'),
    (source) => (source.promotions[0].ends_at = at),
    (source) => (source.promotions[0].reason_codes = ['requires_coupon']),
    (source) => (source.promotions[0].eligibility = 'conditions_unverified')
  ])
    await assert.rejects(verify(record(), mutate));
  for (const mutate of [
    (answers) => answers[0].data.products.push(answers[0].data.products[0]),
    (answers) => (answers[0].data.products[0].id = second),
    (answers) => (answers[0].data.release_id = 'f'.repeat(64)),
    (answers) => (answers.at(-1).data.at = generated)
  ])
    await assert.rejects(
      verify(record(), undefined, {
        readRelease: (...args) => {
          const answers = reader()(...args);
          mutate(answers);
          return answers;
        }
      })
    );
});

test('private membership is explicit and stays out of reader requests', async () => {
  const data = record();
  data.cases[1].lines[0].quantity = 2;
  data.cases[1].lines[0].net_cents = data.cases[1].paid_cents = 1600;
  const club = (source) =>
    Object.assign(source.promotions[0], {
      club_id: 'club',
      eligibility: 'club_quote',
      reason_codes: ['club_membership_checked_locally']
    });
  await assert.rejects(verify(data, club), /unknown_membership/);
  data.cases.forEach((s, i) => (s.clubs = [{ id: 'club', eligible: !i }]));
  const result = await verify(data, club);
  assert.equal(result.result, 'matched_pending_manual_review');
  assert.equal(result.cases[1].reason, 'club');
});

const rule = {
  id: 'threshold',
  store_id: store,
  club_id: '0',
  method: 'fixed_basket_discount',
  eligible_products: [product],
  qualifying_basis: 'listed_before_discounts',
  stacking: 'exclusive_in_store',
  uses_per_visit: 1,
  minimum_cents: 1500,
  discount_cents: 700,
  starts_at: '2026-12-08T00:00:00Z',
  ends_at: '2026-12-10T00:00:00Z',
  verified_at: generated,
  source_ref: 'Synthetic rule for proof integrity tests',
  proof_sha256: hash(evidence[0])
};

test('exclusive threshold replaces the item discount and the negative case proves insufficient qualifying spend', async () => {
  const data = record();
  data.campaign_id = rule.id;
  const positive = data.cases[0];
  Object.assign(positive, { paid_cents: 900, basket_discount_cents: 700, basket_promotion_id: rule.id });
  Object.assign(positive.lines[0], { net_cents: 1600, promotion_id: null });
  const result = await verify(data, undefined, {
    terms: { state: 'loaded', kind: 'operator_verified', rules: [rule] }
  });
  assert.equal(result.result, 'matched_pending_manual_review');
  assert.equal(result.cases[1].reason, 'threshold');
  assert.equal(result.cases[0].estimated_cents, 900);
});

async function setup(t, patch) {
  const dir = await mkdtemp(join(tmpdir(), 'mezol-test-proof-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const user = { id: 'test', created: 1 },
    db = createStore({}, dir);
  await db.set('user:test', user);
  const clock = { time: now };
  const execute = async (query) =>
    reader(patch)(at, [{ ...query, operation: 'basket_for_checkout', release_id: release }])[0];
  const service = purchaseService(db, execute, () => clock.time);
  const draft = {
    sessionId: 'trip',
    revision: 0,
    basket: {
      settings: { stores: [{ id: store, region }], maxStops: 1 },
      changes: [{ id: 'first', name: 'Test', productId: product, quantity: 2, unit: 'package' }]
    }
  };
  return { dir, user, service, draft, clock };
}

test('open cart drops a line offer after the promo snapshot ages, preserving the original and reported payment', async (t) => {
  const { service, draft, user, clock } = await setup(t);
  const preview = await service.preview(user, draft);
  assert.equal(preview.estimate.promotionExplanation.discountCents, 600);
  assert.equal(preview.estimate.promotionExplanation.listedCents, 1600);
  const approved = await service.mutate(
    user,
    { ...draft, token: preview.token, operationId: 'approve' },
    'confirm'
  );
  clock.time += 1_800_000;
  assert.equal((await service.get(user, 'trip')).totals.remaining.totalCents, 1000);
  clock.time++;
  const active = await service.get(user, 'trip');
  assert.equal(active.totals.remaining.totalCents, 1600);
  assert.equal(active.totals.remaining.promotionExplanation, undefined);
  assert.deepEqual(active.original, approved.session.original);
  const { session } = await service.mutate(
    user,
    {
      sessionId: 'trip',
      revision: 1,
      operationId: 'seal',
      stop: { storeId: store, picked: [{ id: 'first', quantity: 2 }], paidCents: 1530 }
    },
    'close-stop'
  );
  assert.equal(session.receipts[0].paidCents, 1530);
  assert.equal(session.receipts[0].estimate.totalCents, 1600);
  assert.equal(session.lostPromotions[0].promotionId, 'offer');
});

test('proof withdrawal, substitution, symlinks and stale shelf evidence disable operator rules before payment', async (t) => {
  const { dir, service, draft, user, clock } = await setup(t);
  const file = join(dir, 'terms.json'),
    proof = join(dir, rule.proof_sha256 + '.proof');
  const old = process.env.MEZOL_BASKET_TERMS_FILE;
  process.env.MEZOL_BASKET_TERMS_FILE = file;
  t.after(() => {
    if (old === undefined) delete process.env.MEZOL_BASKET_TERMS_FILE;
    else process.env.MEZOL_BASKET_TERMS_FILE = old;
  });
  await writeFile(
    file,
    JSON.stringify({
      schema_version: 1,
      kind: 'operator_verified',
      currency: 'ILS',
      release_id: release,
      rules: [rule]
    })
  );
  assert.equal((await loadBasketTerms(release)).state, 'invalid_terms');
  await symlink(file, proof);
  assert.equal((await loadBasketTerms(release)).state, 'invalid_terms');
  await rm(proof);
  await writeFile(proof, evidence[0]);
  const preview = await service.preview(user, draft);
  assert.equal(preview.estimate.totalCents, 900);
  assert.equal(preview.estimate.promotionExplanation.discountCents, 700);
  const command = { ...draft, token: preview.token, operationId: 'approve' };
  await writeFile(proof, 'tampered');
  await assert.rejects(service.mutate(user, command, 'confirm'), (error) => error.status === 409);
  await writeFile(proof, evidence[0]);
  await service.mutate(user, command, 'confirm');
  clock.time += 3_600_000;
  assert.equal((await service.get(user, 'trip')).totals.remaining.totalCents, 1600);
  clock.time = now;
  await rm(proof);
  assert.equal((await service.get(user, 'trip')).totals.remaining.totalCents, 1000);
  const { session } = await service.mutate(
    user,
    {
      sessionId: 'trip',
      revision: 1,
      operationId: 'seal',
      stop: { storeId: store, picked: [{ id: 'first', quantity: 2 }], paidCents: 999 }
    },
    'close-stop'
  );
  assert.equal(session.receipts[0].estimate.totalCents, 1000);
  assert.equal(session.totals.original.totalCents, 900);
  await writeFile(proof, evidence[0]);
  assert.deepEqual((await service.get(user, 'trip')).receipts, session.receipts);
});

test('offer notices reject retained sources, unverified stacking and unsupported restrictions', async () => {
  const library = {
    profile: {
      notifications: { kinds: ['promotion'], minDropCents: 1 },
      memberships: [],
      stores: [],
      mutedNotices: []
    },
    lists: [{ id: 'list', items: [{ id: 'item', unit: 'package', productId: product, quantity: 2 }] }]
  };
  const get = (patch) =>
    accountOffers(
      library,
      'owner',
      { scope: 'owner', itemId: 'item', listId: 'list', storeId: store, region, releaseId: release },
      async (query) => reader(patch)(at, [query])[0],
      now
    );
  assert.equal((await get()).candidates.length, 1);
  for (const patch of [
    (s) => (s.source.retained = true),
    (s) => (s.promotions[0].stacking = 'unknown'),
    (s) => (s.promotions[0].reason_codes = ['requires_coupon'])
  ])
    assert.deepEqual((await get(patch)).candidates, []);
});

test('CLI rejects sensitive and oversized input without printing its contents or reading a real source', () => {
  const script = fileURLToPath(new URL('../scripts/check-receipts.mjs', import.meta.url));
  for (const input of [
    '{"name":"private-sentinel"}',
    'private-sentinel'.repeat(5000),
    JSON.stringify(record())
  ]) {
    const result = spawnSync(process.execPath, [script, '--field'], {
      input,
      encoding: 'utf8',
      env: { PATH: process.env.PATH }
    });
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /private-sentinel|\.mjs|\/Users\//);
    assert.equal(JSON.parse(result.stderr).release_authorized, false);
  }
});

test('a private club explanation names the condition without revealing the program or claiming a cash saving', async (t) => {
  const { service, draft, user } = await setup(t, (source) =>
    Object.assign(source.promotions[0], {
      club_id: 'secret-program',
      eligibility: 'club_quote',
      reason_codes: ['club_membership_checked_locally']
    })
  );
  const base = await service.preview(user, draft);
  assert.equal(base.estimate.totalCents, 1600);
  assert.equal(base.estimate.promotionExplanation, undefined);
  draft.basket.settings.clubMemberships = [{ storeId: store, clubId: 'secret-program' }];
  const approved = await service.preview(user, draft);
  assert.equal(approved.estimate.promotionExplanation.membershipRequired, true);
  assert.match(approved.estimate.promotionExplanation.text, /מועדון/);
  assert.doesNotMatch(approved.estimate.promotionExplanation.text, /secret-program/);
  assert.equal(
    approved.estimate.promotionExplanation.listedCents - approved.estimate.promotionExplanation.discountCents,
    approved.estimate.totalCents
  );
  draft.basket.changes.push({ id: 'unknown', name: 'Extra', productId: null, unit: 'package', quantity: 1 });
  assert.equal((await service.preview(user, draft)).estimate.promotionExplanation, undefined);
});

test('CLI checks distinct redacted proof bytes and refuses to write a ledger to the serving runtime', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'receipt-replica-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = join(dir, 'copy.json'),
    other = join(dir, 'serving.json');
  const content = JSON.stringify({ backend: 'local', namespace: 'test', runtime_dir: dir });
  await writeFile(config, content);
  await writeFile(other, content);
  const script = fileURLToPath(new URL('../scripts/check-receipts.mjs', import.meta.url));
  const data = record();
  // This case never invokes the reader and must not depend on the CI wall clock.
  for (const sample of data.cases) sample.at = '2000-01-01T00:00:00Z';
  const run = () =>
    spawnSync(process.execPath, [script, '--field'], {
      input: JSON.stringify(data),
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        MEZOL_RECEIPT_PROOFS: dir,
        MEZOL_SERVING_ROOT: dir,
        MEZOL_SERVING_STORAGE: other,
        MEZOL_RECEIPT_REPLICA: config
      }
    });
  for (const proof of evidence) await writeFile(join(dir, hash(proof) + '.redacted'), proof);
  assert.equal(JSON.parse(run().stderr).reason, 'separate_local_replica_required');
  await writeFile(join(dir, hash(evidence[0]) + '.redacted'), 'different');
  assert.equal(JSON.parse(run().stderr).reason, 'unverified_receipt_proof');
});
