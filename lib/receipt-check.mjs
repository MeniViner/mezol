// Read-only operator acceptance. Keep shopper and payment information out of
// serving requests. A price-file replay can never produce a paid observation.
import { basketPlanInputs } from './basket-plan.mjs';
import { checkoutOffers } from './checkout-prices.mjs';
import { hasShelfFreshnessPolicy, relevantBasketRules, storeDiscounts } from './basket-promotions.mjs';
import { verifiedPromotion } from './offer-eligibility.mjs';

export class ReceiptCheckError extends Error {}
function check(ok, reason = 'invalid_input') {
  if (!ok) throw new ReceiptCheckError(reason);
}

const identifier = (value) => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value);
const digest = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const cents = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000;
const unique = (entries) => new Set(entries).size === entries.length;
function shape(object, names) {
  check(
    object &&
      typeof object === 'object' &&
      !Array.isArray(object) &&
      names.length === Object.keys(object).length &&
      names.every((name) => Object.hasOwn(object, name))
  );
}
function validTime(value, now) {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value) &&
    Date.parse(value) <= now &&
    new Date(value).toISOString().slice(0, 19) === value.slice(0, 19)
  );
}
function validGtin(value) {
  return (
    typeof value === 'string' &&
    /^(?:\d{8}|\d{12,14})$/.test(value) &&
    !/^0+$/.test(value) &&
    [...value.padStart(14, '0')].reduce((sum, d, i) => sum + Number(d) * (i % 2 ? 1 : 3), 0) % 10 === 0
  );
}

function inputs(record, field, now) {
  shape(record, [
    'schema_version',
    'currency',
    'mode',
    'release_id',
    'store_id',
    'region',
    'campaign_id',
    'cases'
  ]);
  check(
    record.schema_version === 1 &&
      record.currency === 'ILS' &&
      record.mode === (field ? 'consented_pair' : 'feed_only') &&
      digest(record.release_id) &&
      identifier(record.region) &&
      identifier(record.campaign_id) &&
      typeof record.store_id === 'string' &&
      /^mezol:store:v1:\d{13}:\d{1,10}:\d{1,10}$/.test(record.store_id) &&
      Array.isArray(record.cases) &&
      record.cases.length === 2
  );
  const plans = [];
  for (const sample of record.cases) {
    shape(sample, [
      'at',
      'clubs',
      'lines',
      ...(field
        ? [
            'consent',
            'whole_receipt',
            'branch_and_packages_checked',
            'redacted_sha256',
            'paid_cents',
            'basket_discount_cents',
            'basket_promotion_id'
          ]
        : [])
    ]);
    check(validTime(sample.at, now), 'invalid_receipt_time');
    check(Array.isArray(sample.clubs) && sample.clubs.length <= 48);
    for (const club of sample.clubs) {
      shape(club, ['id', 'eligible']);
      check(identifier(club.id) && club.id !== '0' && typeof club.eligible === 'boolean');
    }
    check(unique(sample.clubs.map((c) => c.id)));
    if (field) {
      check(
        sample.consent === true &&
          sample.whole_receipt === true &&
          sample.branch_and_packages_checked === true &&
          digest(sample.redacted_sha256),
        'missing_consent_or_scope'
      );
      check(
        cents(sample.paid_cents) &&
          cents(sample.basket_discount_cents) &&
          (sample.basket_discount_cents
            ? identifier(sample.basket_promotion_id)
            : sample.basket_promotion_id === null)
      );
    }
    check(Array.isArray(sample.lines) && sample.lines.length > 0 && sample.lines.length <= 50);
    for (const line of sample.lines) {
      shape(line, [
        'gtin',
        'product_id',
        'unit',
        'quantity',
        ...(field ? ['net_cents', 'promotion_id'] : [])
      ]);
      check(
        validGtin(line.gtin) &&
          line.unit === 'package' &&
          Number.isInteger(line.quantity) &&
          line.quantity > 0 &&
          line.quantity <= 999999 &&
          typeof line.product_id === 'string' &&
          /^[a-f0-9]{32}$/.test(line.product_id)
      );
      if (field)
        check(cents(line.net_cents) && (line.promotion_id === null || identifier(line.promotion_id)));
    }
    check(
      unique(sample.lines.map((line) => line.gtin.padStart(14, '0'))) &&
        unique(sample.lines.map((line) => line.product_id))
    );
    if (field)
      check(
        sample.lines.reduce((n, line) => n + line.net_cents, 0) - sample.basket_discount_cents ===
          sample.paid_cents,
        'receipt_arithmetic'
      );
    plans.push(
      basketPlanInputs({
        operation: 'plan_basket',
        release_id: record.release_id,
        regions: [record.region],
        store_ids: [record.store_id],
        max_stops: 1,
        extra_stop_cost_cents: 0,
        lines: sample.lines.map(({ product_id, quantity, unit }) => ({ product_id, quantity, unit }))
      })
    );
  }
  if (field) check(unique(record.cases.map((sample) => sample.redacted_sha256)), 'duplicate_receipt');
  return plans;
}

// A missing permission, lost GTIN match or ambiguous restriction must never be
// misclassified as a successful negative control.
function inspectOffers(cell, sample, time, campaign, productId, hours) {
  const slot = cell.source;
  const promoAt = Date.parse(cell.promotion_freshness?.source_timestamp);
  check(
    slot?.retained !== true &&
      slot?.provenance === 'retailer' &&
      cell.provenance?.provider === 'retailer' &&
      digest(cell.provenance.sha256) &&
      Date.parse(slot.observed_at) <= time &&
      Date.parse(cell.freshness?.source_timestamp) <= time,
    'unverified_retailer'
  );
  check(
    cell.promotion_freshness?.status === 'fresh' &&
      promoAt <= time &&
      time <= promoAt + hours * 3_600_000 &&
      Array.isArray(cell.promotions) &&
      cell.promotion_status === (cell.promotions.length ? 'offers_present' : 'no_linked_offers'),
    'promotion_coverage'
  );
  check(unique(cell.promotions.map((offer) => offer.id)), 'ambiguous_offer');
  let target;
  for (const offer of cell.promotions) {
    const club = sample.clubs.find((entry) => entry.id === offer.club_id);
    check(offer.club_id === '0' || club, 'unknown_membership');
    check(
      offer.stacking === 'exclusive' &&
        offer.minimum_basket_cents === 0 &&
        Date.parse(offer.source_timestamp) <= time &&
        Date.parse(offer.starts_at) <= time &&
        time < Date.parse(offer.ends_at),
      'unverified_terms'
    );
    const quantityDenied =
      offer.eligibility === 'ineligible_quantity' &&
      offer.offer_total_cents === null &&
      offer.reason_codes?.length === 1 &&
      offer.reason_codes[0] === 'ineligible_quantity';
    if (!quantityDenied)
      check(
        verifiedPromotion({ ...cell, promotions: [offer] }, sample.at, [offer.club_id]),
        'unverified_terms'
      );
    if (offer.id === campaign)
      target = {
        key: productId,
        reason: quantityDenied ? 'quantity' : club?.eligible === false ? 'club' : null
      };
  }
  return target;
}

function verifiedCase(record, sample, plan, answers, terms) {
  const store = record.store_id,
    time = Date.parse(sample.at);
  check(
    Array.isArray(answers) &&
      answers.length === sample.lines.length + 1 &&
      answers.every((reply) => reply.status === 200 && reply.data?.release_id === record.release_id),
    'release_or_scope'
  );
  const basket = answers.at(-1).data;
  check(
    hasShelfFreshnessPolicy(basket) &&
      Date.parse(basket.at) === time &&
      Date.parse(basket.generated_at) <= time,
    'source_clock'
  );
  for (const [index, line] of sample.lines.entries()) {
    const result = answers[index].data,
      sku = result.products?.[0];
    check(
      result.generated_at === basket.generated_at &&
        result.has_more === false &&
        result.products?.length === 1 &&
        result.query_gtin === line.gtin.padStart(14, '0') &&
        sku.gtin === result.query_gtin &&
        sku.id === line.product_id &&
        sku.weighted === false &&
        (!sku.store_id || sku.store_id === store),
      'ambiguous_package'
    );
  }
  const members = sample.clubs.filter((c) => c.eligible).map((c) => ({ storeId: store, clubId: c.id }));
  const offers = checkoutOffers(plan, basket, members);
  const targets = [];
  const items = plan.lines.map((line, i) => {
    const offer = offers[i][0],
      cell = basket.lines.find((row) => row.product_id === line.product_id).stores[store];
    check(
      !offer.reason && cell.source?.store_id === store && offer.bundleShelfValidThrough >= time,
      'missing_or_stale_price'
    );
    const target = inspectOffers(
      cell,
      sample,
      time,
      record.campaign_id,
      line.product_id,
      basket.shelf_fresh_hours
    );
    if (target) targets.push(target);
    return {
      storeId: store,
      productId: line.product_id,
      unit: line.unit,
      quantity: line.quantity,
      shelfCents: offer.shelf_cents,
      estimateCents: offer.estimate,
      promotionId: offer.promotion?.id ?? null
    };
  });
  const products = new Set(items.map((item) => item.productId));
  const applicable = relevantBasketRules(
    terms,
    [store],
    products,
    sample.at,
    terms.rules.map((rule) => ({ storeId: store, clubId: rule.club_id }))
  );
  for (const rule of applicable) {
    const club = sample.clubs.find((entry) => entry.id === rule.club_id);
    check(rule.club_id === '0' || club, 'unknown_membership');
    if (rule.id === record.campaign_id) {
      const detail = storeDiscounts(items, [rule], sample.at)[0];
      check(detail, 'unverified_terms');
      targets.push({
        key: 'basket:' + rule.proof_sha256,
        reason:
          club?.eligible === false
            ? 'club'
            : detail.shortfallCents > 0
              ? 'threshold'
              : detail.missingPackages?.length
                ? 'quantity'
                : null
      });
    }
  }
  check(targets.length === 1, 'absent_or_ambiguous_campaign');
  const rules = relevantBasketRules(terms, [store], products, sample.at, members);
  const best = storeDiscounts(items, rules, sample.at)[0];
  const basketWinner = best?.additionalDiscountCents > 0 ? best.id : null;
  const shelf = items.reduce((sum, item) => sum + item.shelfCents, 0);
  const estimate =
    items.reduce((sum, item) => sum + item.estimateCents, 0) - (best?.additionalDiscountCents ?? 0);
  // Exclusive store terms replace every item discount. The optimizer reports
  // only the incremental advantage over the competing per-item option.
  const basketDiscount = basketWinner ? shelf - estimate : 0;
  const applied = basketWinner
    ? basketWinner === record.campaign_id
    : items.some((item) => item.promotionId === record.campaign_id);
  check(applied || targets[0].reason, 'campaign_outcome_unverified');
  const result = {
    outcome: applied ? 'applied' : 'withheld',
    reason: targets[0].reason,
    shelf_cents: shelf,
    estimated_cents: estimate,
    paid_cents: null
  };
  if (record.mode === 'consented_pair') {
    const mismatches = [];
    for (const [index, item] of items.entries()) {
      const line = sample.lines[index];
      if (
        line.net_cents !== (basketWinner ? item.shelfCents : item.estimateCents) ||
        line.promotion_id !== (basketWinner ? null : item.promotionId)
      )
        mismatches.push(index);
    }
    Object.assign(result, {
      paid_cents: sample.paid_cents,
      delta_cents: sample.paid_cents - estimate,
      mismatched_line_indexes: mismatches,
      matched:
        mismatches.length === 0 &&
        sample.paid_cents === estimate &&
        sample.basket_promotion_id === basketWinner &&
        sample.basket_discount_cents === basketDiscount
    });
  }
  return { target: targets[0].key, result };
}

export async function checkReceiptPair(record, { field, readRelease, verifyProof, terms, now = Date.now() }) {
  const plans = inputs(record, field, now);
  check(
    terms?.state === 'not_supplied' || (terms?.state === 'loaded' && terms.kind === 'operator_verified'),
    'unverified_terms'
  );
  if (field) {
    for (const sample of record.cases)
      check(await verifyProof(sample.redacted_sha256), 'unverified_receipt_proof');
  }
  const results = [];
  for (const [i, plan] of plans.entries()) {
    const sample = record.cases[i],
      scope = { regions: plan.regions, store_ids: plan.store_ids };
    const requests = sample.lines.map((line) => ({
      operation: 'barcode',
      code: line.gtin,
      ...scope,
      limit: 2
    }));
    requests.push({
      operation: 'basket_for_checkout',
      release_id: plan.release_id,
      ...scope,
      lines: plan.lines
    });
    results.push(verifiedCase(record, sample, plan, await readRelease(sample.at, requests), terms));
  }
  check(
    results[0].target === results[1].target && results[0].result.outcome !== results[1].result.outcome,
    'missing_control'
  );
  const cases = results.map((entry) => entry.result);
  return {
    mode: record.mode,
    release_id: record.release_id,
    cases,
    result: !field
      ? 'feed_replay_only'
      : cases.every((row) => row.matched)
        ? 'matched_pending_manual_review'
        : 'discrepancy',
    release_authorized: false
  };
}
