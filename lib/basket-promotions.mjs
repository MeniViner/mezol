import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { createHash } from 'node:crypto';

// Verify the actual local proof bytes each time the operator file is admitted.
// Turning off a proof or replacing the terms between preview and confirmation
// must change the quote. Never fetch a URL supplied by a terms file.
async function readEvidence(path, maximum) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    const {size} = stat;
    if (!stat.isFile() || !size || size > maximum) throw new Error('Invalid evidence');
    const bytes = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const {bytesRead} = await handle.read(bytes,offset,bytes.length-offset,null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== size) throw new Error('Evidence changed');
    return bytes.subarray(0,offset);
  } finally {
    await handle.close();
  }
}

// A trusted operator attests to the interpretation and permitted use of the terms.
// Hash verification establishes integrity only. Synthetic rules remain opt-in.
export async function loadBasketTerms(releaseId, file = process.env.MEZOL_BASKET_TERMS_FILE) {
  if (!file) return {state:'not_supplied', rules:[]};
  const invalid = {state:'invalid_terms', rules:[]};
  if (!isAbsolute(file)) return invalid;
  try {
    const source = JSON.parse((await readEvidence(file,128_000)).toString('utf8'));
    if (source?.kind === 'synthetic_fixture' &&
        (process.env.NODE_ENV === 'production' || process.env.MEZOL_BASKET_TERMS_FIXTURES !== '1')) {
      return {state:'fixture_disabled',rules:[]};
    }
    const terms = verifiedBasketTerms(releaseId,source);
    if (terms.kind === 'operator_verified') {
      let remaining = 4_000_000;
      for (const hash of new Set(terms.rules.map(rule => rule.proof_sha256))) {
        const proof = await readEvidence(join(dirname(file),hash + '.proof'),Math.min(remaining,1_000_000));
        remaining -= proof.length;
        if (createHash('sha256').update(proof).digest('hex') !== hash) return invalid;
      }
    }
    return terms;
  } catch { return invalid; }
}

const isCents = value => Number.isSafeInteger(value) && value > 0 && value <= 1_000_000_000;
const validKey = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 150;
function validTime(value) {
  if (typeof value !== 'string' || value.length > 40 || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value) ||
      !Number.isFinite(Date.parse(value))) return false;
  const day = value.slice(0,10);
  return new Date(day + 'T00:00:00Z').toISOString().slice(0,10) === day;
}
const shape = (object,keys) => object && typeof object === 'object' && !Array.isArray(object) &&
  Object.keys(object).every(key => keys.includes(key));

const productId = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
const countIn = (value, max) => Number.isSafeInteger(value) && value > 0 && value <= max;
const common = ['id','store_id','club_id','method','qualifying_basis','stacking','uses_per_visit',
  'starts_at','ends_at','verified_at','proof_sha256','source_ref'];

function validRule(rule) {
  if (!rule || !validKey(rule.id) || !validKey(rule.store_id) || !validKey(rule.club_id) ||
      rule.qualifying_basis !== 'listed_before_discounts' || rule.stacking !== 'exclusive_in_store' ||
      !validKey(rule.source_ref) || typeof rule.proof_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(rule.proof_sha256) ||
      !validTime(rule.starts_at) || !validTime(rule.ends_at) || !validTime(rule.verified_at) ||
      Date.parse(rule.starts_at) >= Date.parse(rule.ends_at)) return false;
  if (rule.method === 'fixed_basket_discount') {
    return shape(rule,[...common,'eligible_products','minimum_cents','discount_cents']) &&
      rule.uses_per_visit === 1 && isCents(rule.minimum_cents) && isCents(rule.discount_cents) &&
      rule.discount_cents <= rule.minimum_cents && Array.isArray(rule.eligible_products) &&
      countIn(rule.eligible_products.length,100) && rule.eligible_products.every(productId) &&
      new Set(rule.eligible_products).size === rule.eligible_products.length;
  }
  if (!countIn(rule.uses_per_visit,100)) return false;
  if (rule.method === 'fixed_package_bundle') {
    if (!shape(rule,[...common,'components','group_price_cents']) || !(rule.group_price_cents === 0 || isCents(rule.group_price_cents)) ||
        !Array.isArray(rule.components) || !countIn(rule.components.length,50) ||
        !rule.components.every(c => shape(c,['product_id','packages']) && productId(c.product_id) && countIn(c.packages,999))) return false;
    return new Set(rule.components.map(c => c.product_id)).size === rule.components.length &&
      (rule.components.length > 1 || rule.components[0].packages >= 2);
  }
  return rule.method === 'second_package_percent' && shape(rule,[...common,'product_id','discount_bps','rounding']) &&
    productId(rule.product_id) && countIn(rule.discount_bps,10000) && rule.rounding === 'per_discounted_package_half_up';
}

export function verifiedBasketTerms(releaseId, source) {
  const invalid = {state:'invalid_terms',rules:[]};
  if (!shape(source,['schema_version','release_id','kind','currency','rules']) || source.schema_version !== 1 ||
      source.currency !== 'ILS' || !['operator_verified','synthetic_fixture'].includes(source.kind) ||
      typeof source.release_id !== 'string' || !/^[a-f0-9]{64}$/.test(source.release_id)) return invalid;
  if (source.release_id !== releaseId) return {state:'other_release',rules:[]};
  if (!Array.isArray(source.rules) || source.rules.length > 64) return invalid;
  const ids = new Set();
  for (const rule of source.rules) {
    if (!validRule(rule)) return invalid;
    const key = JSON.stringify([rule.store_id,rule.id]);
    if (ids.has(key)) return invalid;
    ids.add(key);
  }
  return {state:'loaded',kind:source.kind,rules:source.rules};
}

function involves(rule, products) {
  if (rule.method === 'fixed_basket_discount') return rule.eligible_products.some(id => products.has(id));
  if (rule.method === 'fixed_package_bundle') return rule.components.some(c => products.has(c.product_id));
  return products.has(rule.product_id);
}

function inWindow(rule, time) {
  return Date.parse(rule.verified_at) <= time && Date.parse(rule.starts_at) <= time && time < Date.parse(rule.ends_at);
}

export function hasShelfFreshnessPolicy(basket) {
  return Number.isFinite(basket.shelf_fresh_hours) && basket.shelf_fresh_hours > 0 &&
    Number.isSafeInteger(Math.floor(basket.shelf_fresh_hours * 3_600_000));
}

export function relevantBasketRules(terms, stores, products, at, memberships = [], packagePolicyKnown = true) {
  const time = Date.parse(at);
  return terms.rules.filter(rule => (rule.method === 'fixed_basket_discount' || packagePolicyKnown) && stores.includes(rule.store_id) && involves(rule,products) && inWindow(rule,time) &&
    (rule.club_id === '0' || memberships.some(member => member.storeId === rule.store_id && member.clubId === rule.club_id)));
}

function thresholdTerms(rule, stop) {
  if (stop.some(row => rule.eligible_products.includes(row.productId) && row.thresholdStale)) return null;
  const qualifyingCents = stop.reduce((sum,row) => sum +
    (rule.eligible_products.includes(row.productId) ? row.shelfCents : 0),0);
  const shortfallCents = Math.max(0,rule.minimum_cents - qualifyingCents);
  return {discount:shortfallCents ? 0 : rule.discount_cents,detail:{
    qualifyingCents, thresholdCents:rule.minimum_cents, shortfallCents}};
}

// All components are exact commercial packages at the same store. Two source needs
// for a single SKU can qualify together only on a consistent regular per-pack price.
function packageTerms(rule, stop) {
  const second = rule.method === 'second_package_percent';
  const components = second ? [{product_id:rule.product_id,packages:2}] : rule.components;
  const amounts = new Map(components.map(c => [c.product_id,{quantity:0,unitCents:null}]));
  for (const row of stop) {
    const amount = amounts.get(row.productId);
    if (!amount) continue;
    if (row.bundleStale || row.unit !== 'package' || !countIn(row.quantity,100_000_000) || row.shelfCents <= 0 ||
        row.shelfCents % row.quantity !== 0) return null;
    const unit = row.shelfCents / row.quantity;
    if (amount.unitCents !== null && unit !== amount.unitCents) return null;
    amount.unitCents = unit;
    amount.quantity += row.quantity;
  }
  const missingPackages = [];
  let redemptions = rule.uses_per_visit, groupShelf = 0n;
  for (const component of components) {
    const {quantity,unitCents} = amounts.get(component.product_id);
    if (quantity < component.packages) missingPackages.push({productId:component.product_id,packages:component.packages-quantity});
    redemptions = Math.min(redemptions,Math.floor(quantity / component.packages));
    groupShelf += BigInt(unitCents ?? 0) * BigInt(component.packages);
  }
  let discount = 0n;
  if (redemptions) {
    // The verified rule specifies how to round each discounted unit before summing.
    const perGroup = second ? (groupShelf / 2n * BigInt(rule.discount_bps) + 5000n) / 10000n :
      groupShelf - BigInt(rule.group_price_cents);
    if (perGroup > 0n) discount = perGroup * BigInt(redemptions);
  }
  return {discount:Number(discount),detail:{method:rule.method,qualifyingGroups:redemptions,
    redemptionLimit:rule.uses_per_visit,missingPackages}};
}

function prefer(detail, previous) {
  if (!previous || detail.additionalDiscountCents !== previous.additionalDiscountCents)
    return !previous || detail.additionalDiscountCents > previous.additionalDiscountCents;
  const qualifies = row => row.shortfallCents === 0 || row.qualifyingGroups > 0;
  if (qualifies(detail) !== qualifies(previous)) return qualifies(detail);
  const kind = row => row.method ?? 'fixed_basket_discount';
  if (kind(detail) !== kind(previous)) return kind(detail) < kind(previous);
  if (detail.shortfallCents !== previous.shortfallCents) return detail.shortfallCents < previous.shortfallCents;
  return detail.id < previous.id;
}

export function storeDiscounts(items, rules, at) {
  if (!rules?.length) return [];
  const time = Date.parse(at), byStore = new Map();
  for (const rule of rules) {
    if (!inWindow(rule,time)) continue;
    const stop = items.filter(row => row.storeId === rule.store_id);
    if (!stop.length || stop.some(row => row.observed || row.retained ||
        !Number.isSafeInteger(row.shelfCents) || row.shelfCents < 0 ||
        !Number.isSafeInteger(row.estimateCents) || row.estimateCents < 0 || row.estimateCents > row.shelfCents)) continue;
    const shelf = stop.reduce((sum,row) => sum + row.shelfCents,0);
    const lineTotal = stop.reduce((sum,row) => sum + row.estimateCents,0);
    if (!Number.isSafeInteger(shelf)) continue;
    const terms = rule.method === 'fixed_basket_discount' ? thresholdTerms(rule,stop) : packageTerms(rule,stop);
    if (!terms) continue;
    // Store-wide exclusivity keeps every per-line discount OR one basket rule.
    const additionalDiscountCents = Math.max(0,lineTotal - (shelf - terms.discount));
    const detail = {id:rule.id,storeId:rule.store_id,proofSha256:rule.proof_sha256,sourceRef:rule.source_ref,
      ...terms.detail,additionalDiscountCents};
    if (prefer(detail,byStore.get(rule.store_id))) byStore.set(rule.store_id,detail);
  }
  return [...byStore.values()].sort((a,b) => a.storeId < b.storeId ? -1 : a.storeId > b.storeId ? 1 : 0);
}

function priceAssignment(base, assignments, input, rules, at) {
  const items = assignments.map(entry => {
    const line = input.lines[entry.line_index];
    return {storeId:entry.store_id,productId:line.product_id,unit:line.unit,quantity:line.quantity,
      retained:entry.retained_source === true,shelfCents:entry.shelf_cents,estimateCents:entry.estimate_cents ?? entry.shelf_cents};
  });
  const adjustments = storeDiscounts(items,rules,at);
  const shelf = items.reduce((sum,row) => sum + row.shelfCents,0);
  const product = items.reduce((sum,row) => sum + row.estimateCents,0) -
    adjustments.reduce((sum,rule) => sum + rule.additionalDiscountCents,0);
  return {...base,assignments,shelf_total_cents:shelf,known_subtotal_cents:shelf,product_estimate_cents:product,
    known_estimate_cents:product,effective_total_cents:product + base.additional_stop_cost_cents,promotion_adjustments:adjustments};
}

// For additive prices the DP result is exact. With a basket rule the
// cheapest prefix for a store mask can miss a qualifying group or spend. Enumerate
// alternative assignments under a shared work budget or report best-found.
export function *priceBasketRoutes(routes, input, cells, rules, at, budget) {
  for (const base of routes) {
    if (!base.complete) { yield base; continue; }
    const products = new Set(input.lines.map(row => row.product_id));
    const eligible = rules.filter(rule => base.store_ids.includes(rule.store_id) && involves(rule,products));
    if (!eligible.length) { yield base; continue; }
    let best = priceAssignment(base,base.assignments,input,eligible,at);
    if (base.stop_count === 1) { yield best; continue; }
    let combinations = 1;
    const choices = input.lines.map((_,index) => {
      const row = base.store_ids.flatMap((store, position) => {
        const cell = cells[index][input.store_ids.indexOf(store)];
        return cell.reason ? [] : [{position, entry:{line_index:index,store_id:store,...cell}}];
      });
      combinations *= row.length;
      return row;
    });
    const work = combinations * eligible.reduce((n,rule) => n + input.lines.length +
      (rule.method === 'fixed_package_bundle' ? rule.components.length : 0),0);
    if (work > budget.left) { budget.exact = false; yield best; continue; }
    budget.left -= work;
    const assignment = [];
    const allStores = (1 << base.stop_count) - 1;
    function visit(index, mask) {
      if (index === choices.length) {
        if (mask !== allStores) return;
        const candidate = priceAssignment(base,[...assignment],input,eligible,at);
        if (candidate.product_estimate_cents < best.product_estimate_cents) best = candidate;
        return;
      }
      for (const {position,entry} of choices[index]) {
        assignment[index] = entry;
        visit(index+1,mask | (1 << position));
      }
    }
    visit(0,0);
    yield best;
  }
}
