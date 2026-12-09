import { createHash } from 'node:crypto';
import { verifiedShelfCells } from './basket-plan.mjs';
import { inspectProduct, validateRequirements } from './intent-quote.mjs';
import { verifiedPromotion } from './offer-eligibility.mjs';
import { packageCoverage } from './package-quantities.mjs';
import { measureIn, packageInfo, sizeOf } from '../household/measure.js';

const productId = /^[a-f0-9]{32}$/;
const releaseId = /^[a-f0-9]{64}$/;
const pageLimit = 20;
const mixLimit = { products: 10, counts: 128 };

function fail(status = 400) {
  throw Object.assign(
    new Error(status === 400 ? 'Invalid alternative request' : 'Invalid catalog evidence'),
    { status }
  );
}
function keys(value, allowed) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !allowed.includes(key))
  )
    fail();
}
function ids(value, max, valid, empty = false) {
  if (
    !Array.isArray(value) ||
    (!empty && !value.length) ||
    value.length > max ||
    new Set(value).size !== value.length ||
    !value.every((id) => typeof id === 'string' && valid(id))
  )
    fail();
  return [...value].sort();
}
function inputs(body) {
  keys(body, [
    'operation',
    'release_id',
    'source_product_id',
    'text',
    'requirements',
    'mode',
    'approved_product_ids',
    'approved_release_id',
    'target',
    'regions',
    'store_ids',
    'price_basis',
    'cursor',
    'limit'
  ]);
  const {
    release_id,
    source_product_id = null,
    mode = 'suggest',
    target,
    requirements = {},
    price_basis = 'shelf',
    limit = 12
  } = body;
  validateRequirements(requirements);
  keys(target, ['unit', 'quantity', 'allow_excess']);
  if (
    body.operation !== 'alternatives' ||
    typeof release_id !== 'string' ||
    !releaseId.test(release_id) ||
    (source_product_id !== null &&
      (typeof source_product_id !== 'string' || !productId.test(source_product_id))) ||
    (!source_product_id && !requirements.family_id) ||
    (mode === 'exact' && !source_product_id) ||
    !['exact', 'suggest', 'approved_only'].includes(mode) ||
    !['shelf', 'public_promotions'].includes(price_basis) ||
    ((mode !== 'exact' || 'text' in body) &&
      (typeof body.text !== 'string' || !body.text.trim() || body.text.length > 100)) ||
    !['g', 'ml', 'piece', 'package'].includes(target.unit) ||
    (target.unit === 'package' && !source_product_id) ||
    !Number.isSafeInteger(target.quantity) ||
    target.quantity < 1 ||
    target.quantity > 999999 ||
    ('allow_excess' in target && typeof target.allow_excess !== 'boolean') ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > pageLimit ||
    (('approved_product_ids' in body || 'approved_release_id' in body) && mode !== 'approved_only') ||
    (mode === 'approved_only' &&
      (typeof body.approved_release_id !== 'string' || !releaseId.test(body.approved_release_id)))
  )
    fail();
  const location = (id) => id.trim().length > 0 && id.length <= 150;
  const query = {
    release_id,
    source_product_id,
    text: body.text?.trim() ?? '',
    mode,
    requirements,
    prior_approval_release: body.approved_release_id ?? null,
    target: { unit: target.unit, quantity: target.quantity, allow_excess: target.allow_excess ?? false },
    regions: ids(body.regions, 8, location),
    store_ids: ids(body.store_ids, 12, location),
    price_basis,
    approved_product_ids: ids(body.approved_product_ids ?? [], 40, (id) => productId.test(id), true)
  };
  const stable = (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]])
        )
      : value;
  const prefix = createHash('sha256').update(JSON.stringify(query, stable)).digest('hex').slice(0, 24) + ':';
  if (
    'cursor' in body &&
    (typeof body.cursor !== 'string' ||
      !body.cursor.startsWith(prefix) ||
      !/^[a-f0-9]{24}\.[1-9]\d{0,8}$/.test(body.cursor.slice(prefix.length)))
  )
    fail();
  return { ...query, limit, prefix, cursor: body.cursor?.slice(prefix.length) };
}

function quantityFor(product, target) {
  if (product.weighted === true && target.unit === 'g') {
    const unit = sizeOf(1, product.quantity_unit);
    if (unit?.kind !== 'mass' || Number(product.quantity) * unit.amount !== 1000) return null;
    const quantity = (target.quantity / 1000).toFixed(3).replace(/\.?0+$/, '');
    return {
      requested: target.quantity,
      unit: 'g',
      provided: target.quantity,
      excess: 0,
      commercial_unit: 'kg',
      commercial_quantity: quantity,
      per_package: null
    };
  }
  const pack = packageCoverage(product, target);
  if (!pack) return null;
  // A title can contradict the structured evidence. It cannot establish a
  // conversion by itself. In particular, "4 × 500 g" can mean a different total.
  if (packageInfo({ name: product.name }).multi) return null;
  const printed = measureIn(product.name);
  const kind = { g: 'mass', ml: 'volume', piece: 'count' }[pack.unit];
  if (printed && (printed.kind !== kind || printed.amount !== pack.perPackage)) return null;
  return {
    requested: pack.requested,
    unit: pack.unit,
    provided: pack.provided,
    excess: pack.excess,
    commercial_unit: 'package',
    commercial_quantity: pack.packages,
    per_package: pack.perPackage
  };
}

function describe(product, requirements, target, original) {
  const { catalog_profile, missing, conflicts } = inspectProduct(product, requirements);
  // A second canonical package on the same GTIN is not silently interchangeable.
  if (original?.gtin && original.id !== product.id && original.gtin === product.gtin)
    conflicts.push('conflicting_barcode_identity');
  const quantity = quantityFor(product, target);
  if (!quantity) missing.push('declared_quantity_basis');
  const decision = conflicts.length
    ? 'conflict'
    : missing.length
      ? 'needs_evidence'
      : quantity.excess && !target.allow_excess
        ? 'review_excess'
        : 'awaiting_choice';
  return { product, catalog_profile, missing, conflicts, quantity, decision, stores: [] };
}

const ineligible = new Set([
  'ineligible_item',
  'ineligible_quantity',
  'ineligible_store',
  'not_started',
  'expired',
  'no_savings'
]);
function quote(offer, cell, store, data, basis) {
  const source = cell.source;
  const result = {
    store_id: store,
    source: source ?? null,
    as_of: data.at,
    availability: 'unknown',
    shelf_unit_cents: null,
    shelf_total_cents: null,
    comparable_unit_price: null,
    estimate_cents: null,
    promotion_id: null,
    reason: null
  };
  const absent = (reason) => ({ ...result, reason });
  if (offer.reason) return absent(offer.reason);
  if (source?.store_id !== store || !source.source_key || source.retained !== false)
    return absent(source?.retained === true ? 'retained' : 'provenance_unverified');
  if (Date.parse(offer.source_timestamp) > Date.parse(data.at)) return absent('future');
  result.shelf_total_cents = offer.shelf_cents;
  result.shelf_unit_cents = offer.unit_price_cents;
  const per = cell.comparable_unit_price;
  if (
    per &&
    ['kg', 'l', 'unit'].includes(per.per) &&
    Number.isSafeInteger(per.price_cents) &&
    per.price_cents >= 0
  )
    result.comparable_unit_price = { per: per.per, price_cents: per.price_cents };
  if (basis === 'shelf') return { ...result, estimate_cents: offer.shelf_cents };
  const promoTime = Date.parse(cell.promotion_freshness?.source_timestamp);
  if (
    cell.promotion_freshness?.status !== 'fresh' ||
    !Number.isFinite(promoTime) ||
    promoTime > Date.parse(data.at) ||
    !Array.isArray(cell.promotions) ||
    !['offers_present', 'no_linked_offers'].includes(cell.promotion_status) ||
    (cell.promotions.length === 0) !== (cell.promotion_status === 'no_linked_offers')
  )
    return absent('promotion_coverage');
  // Individual loyalty memberships stay out of this public operation. Every
  // advertised public offer must be understood before comparing discount totals.
  const evaluated = [];
  for (const promo of cell.promotions) {
    if (!promo || typeof promo.club_id !== 'string' || !promo.club_id.trim())
      return absent('promotion_terms_unverified');
    if (promo.club_id !== '0' || ineligible.has(promo.eligibility)) continue;
    const reported = Date.parse(promo.source_timestamp);
    if (!Number.isFinite(reported) || reported > Date.parse(data.at))
      return absent('promotion_terms_unverified');
    const verified = verifiedPromotion({ ...cell, promotions: [promo] }, data.at);
    if (!verified) return absent('promotion_terms_unverified');
    evaluated.push(verified);
  }
  const best = verifiedPromotion({ ...cell, promotions: evaluated }, data.at);
  return {
    ...result,
    estimate_cents: best?.offer_total_cents ?? offer.shelf_cents,
    promotion_id: best?.id ?? null
  };
}

function compare(original, originalAmount, candidate, candidateAmount, allowed) {
  const delta = original != null && candidate != null ? candidate - original : null;
  const reason =
    delta === null
      ? 'missing_comparable_price'
      : !allowed
        ? 'approval_or_evidence_required'
        : originalAmount !== candidateAmount
          ? 'different_supplied_amount'
          : null;
  return {
    difference_cents: delta,
    saving_cents: !reason && delta <= 0 ? -delta || 0 : null,
    state: reason ?? (delta < 0 ? 'lower_price' : delta > 0 ? 'higher_price' : 'same_price')
  };
}

// Evaluate two package sizes at shelf prices for the same need and store.
// Once one quantity is fixed, buying more than the minimum of the other cannot lower a positive shelf total.
function mixedPackages(products, query, baseline) {
  if (query.price_basis !== 'shelf')
    return { state: 'requires_quantity_specific_promotion_quote', options: [] };
  const eligible = products.filter(
    (row) => row.quantity?.per_package && !row.conflicts.length && !row.missing.length
  );
  const considered = eligible.slice(0, mixLimit.products);
  let capped = eligible.length > considered.length;
  const best = new Map(),
    target = query.target.quantity;
  for (let i = 0; i < considered.length; i++) {
    for (const second of considered.slice(i + 1)) {
      let left = considered[i],
        right = second;
      if (left.quantity.per_package === right.quantity.per_package) continue;
      if (left.quantity.per_package < right.quantity.per_package) [left, right] = [right, left];
      const a = left.quantity.per_package,
        b = right.quantity.per_package;
      const maxA = Math.floor((target - 1) / a);
      capped ||= maxA > mixLimit.counts;
      for (let n = 1; n <= Math.min(maxA, mixLimit.counts); n++) {
        const m = Math.ceil((target - n * a) / b),
          provided = n * a + m * b;
        if (!Number.isSafeInteger(provided) || (provided !== target && !query.target.allow_excess)) continue;
        for (const [index, store] of query.store_ids.entries()) {
          const lp = left.stores[index]?.shelf_unit_cents,
            rp = right.stores[index]?.shelf_unit_cents;
          if (lp == null || rp == null) continue;
          const total = n * lp + m * rp;
          if (!Number.isSafeInteger(total)) continue;
          const previous = best.get(store);
          if (
            previous &&
            (previous.estimate_cents < total ||
              (previous.estimate_cents === total && previous.provided <= provided))
          )
            continue;
          best.set(store, {
            store_id: store,
            estimate_cents: total,
            unit: query.target.unit,
            provided,
            excess: provided - target,
            packages: [
              { product_id: left.product.id, quantity: n },
              { product_id: right.product.id, quantity: m }
            ],
            comparison: compare(
              baseline?.stores[index]?.estimate_cents,
              baseline?.quantity?.provided,
              total,
              provided,
              baseline?.decision === 'awaiting_choice'
            )
          });
        }
      }
    }
  }
  return {
    state: capped ? 'bounded_search' : 'minimum_cover_pairs_on_page',
    products_considered: considered.length,
    options: [...best.values()]
  };
}

export async function catalogAlternatives(body, execute) {
  const q = inputs(body);
  const pinned = {
    operation: 'basket_for_checkout',
    release_id: q.release_id,
    regions: q.regions,
    store_ids: q.store_ids,
    lines: []
  };
  const base = {
    schema_version: 1,
    release_id: q.release_id,
    approved_release_id: q.release_id,
    baseline: null,
    candidates: [],
    mixed_packages: { state: 'not_evaluated', options: [] },
    has_more: false,
    next_cursor: null
  };
  // A switch during scoped discovery can invalidate the old store IDs or cursor before search returns its release.
  const read = async (request) => {
    let response = await execute(request);
    if (response.status === 400 && request !== pinned) {
      const check = await execute(pinned);
      if (check.status !== 200 || check.data.release_id !== q.release_id) response = check;
    }
    if (response.status !== 200)
      throw Object.assign(new Error('Catalog unavailable'), { status: response.status });
    const data = response.data;
    if (data?.schema_version !== 1 || typeof data.release_id !== 'string' || !releaseId.test(data.release_id))
      fail(503);
    if (data.release_id !== q.release_id)
      throw Object.assign(new Error('Release changed'), { changed: data });
    return data;
  };
  try {
    const initial = await read(pinned);
    base.generated_at = initial.generated_at;
    if (q.prior_approval_release && q.prior_approval_release !== q.release_id)
      return {
        status: 200,
        data: { ...base, state: 'review_release', approved_release_id: q.prior_approval_release }
      };
    let original = null;
    if (q.source_product_id) {
      const details = await read({ operation: 'product', ident: q.source_product_id, regions: q.regions });
      original = details.product;
      if (!original) return { status: 200, data: { ...base, state: 'original_not_listed' } };
      if (original.id !== q.source_product_id) fail(503);
    }
    const requestedTarget = q.target;
    if (requestedTarget.unit === 'package') {
      const printedUnit = sizeOf(1, original.quantity_unit);
      const unit = { mass: 'g', volume: 'ml', count: 'piece' }[printedUnit?.kind];
      const content = unit && original.weighted === false && quantityFor(original, { unit, quantity: 1 });
      if (!content?.per_package)
        return {
          status: 200,
          data: { ...base, state: 'reference_pack_needs_evidence', source_product_id: original.id }
        };
      const quantity = requestedTarget.quantity * content.per_package;
      if (!Number.isSafeInteger(quantity) || quantity > 999999) fail();
      q.target = { ...requestedTarget, unit, quantity };
    }
    const family =
      q.requirements.family_id ??
      (original && inspectProduct(original, {}).catalog_profile.suggested_family?.family_id);
    if (!family && q.mode !== 'exact')
      return { status: 200, data: { ...base, state: 'family_needs_clarification' } };
    const hard = family ? { ...q.requirements, family_id: family } : q.requirements;
    const baseline = original && describe(original, hard, q.target, original);
    const result = {
      ...base,
      candidates: [],
      state: q.mode === 'exact' ? 'locked' : 'proposals',
      family_id: family ?? null,
      regions: q.regions,
      store_ids: q.store_ids,
      price_basis: q.price_basis,
      scope: 'one_need_same_store',
      requested_target: requestedTarget,
      comparison_target: q.target,
      basket_recalculation_required: true,
      baseline
    };
    const products = baseline ? [baseline] : [];
    if (q.mode !== 'exact') {
      const page = await read({
        operation: 'search',
        text: q.text,
        regions: q.regions,
        limit: q.limit,
        ...(q.cursor && { cursor: q.cursor })
      });
      if (
        !Array.isArray(page.products) ||
        page.products.length > q.limit ||
        typeof page.has_more !== 'boolean' ||
        page.has_more !== Boolean(page.next_cursor)
      )
        fail(503);
      result.has_more = page.has_more;
      result.next_cursor = page.next_cursor ? q.prefix + page.next_cursor : null;
      result.candidates_examined = page.products.length;
      for (const product of page.products) {
        if (!productId.test(product?.id)) fail(503);
        if (
          product.id === original?.id ||
          (q.mode === 'approved_only' && !q.approved_product_ids.includes(product.id))
        )
          continue;
        if (products.some((row) => row.product.id === product.id)) fail(503);
        const row = describe(product, hard, q.target, original);
        if (
          product.gtin &&
          !row.conflicts.includes('conflicting_barcode_identity') &&
          page.products.some((peer) => peer.id !== product.id && peer.gtin === product.gtin)
        ) {
          row.conflicts.push('conflicting_barcode_identity');
          row.decision = 'conflict';
        }
        result.candidates.push(row);
        products.push(row);
      }
    }
    const matched = products.filter((row) => row.quantity && !row.conflicts.length && !row.missing.length);
    if (matched.length) {
      const lines = matched.map((row) => ({
        product_id: row.product.id,
        unit: row.quantity.commercial_unit,
        quantity: row.quantity.commercial_quantity
      }));
      const data = await read({ ...pinned, lines });
      const cells = verifiedShelfCells(
        { lines, store_ids: q.store_ids, extra_stop_cost_cents: 0, max_stops: 1 },
        data
      );
      const linesById = new Map(data.lines.map((line) => [line.product_id, line]));
      for (const [index, row] of matched.entries()) {
        row.stores = q.store_ids.map((store, j) =>
          quote(cells[index][j], linesById.get(row.product.id).stores[store], store, data, q.price_basis)
        );
      }
    }
    for (const candidate of result.candidates) {
      if (candidate.decision === 'awaiting_choice') {
        candidate.approval_lookup = { product_id: candidate.product.id, regions: q.regions };
      }
      for (const [i, offer] of candidate.stores.entries()) {
        offer.comparison = compare(
          baseline?.stores[i]?.estimate_cents,
          baseline?.quantity?.provided,
          offer.estimate_cents,
          candidate.quantity.provided,
          baseline?.decision === 'awaiting_choice' && candidate.decision === 'awaiting_choice'
        );
      }
    }
    if (q.mode !== 'exact') {
      result.mixed_packages = mixedPackages(matched, q, baseline);
      // Rank only the positive, comparable estimates on this search page. A
      // different store, a smaller amount or a missing cell cannot win a tie.
      result.lower_prices_by_store = q.store_ids.map((store, index) => ({
        store_id: store,
        choices: result.candidates
          .flatMap((row) => {
            const saving = row.stores[index]?.comparison?.saving_cents;
            return saving > 0 ? [{ product_id: row.product.id, saving_cents: saving }] : [];
          })
          .sort((a, b) => b.saving_cents - a.saving_cents || a.product_id.localeCompare(b.product_id))
      }));
    }
    return { status: 200, data: result };
  } catch (error) {
    if (!error.changed) throw error;
    return {
      status: 200,
      data: {
        ...base,
        release_id: error.changed.release_id,
        generated_at: error.changed.generated_at,
        state: 'review_release'
      }
    };
  }
}
