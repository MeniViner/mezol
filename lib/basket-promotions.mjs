import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

// An operator can mount release-specific terms after verifying the retailer's
// qualifying items, price basis, validity, redemption limit and stacking rules.
// Ordinary price-feed terms with an unexplained minimum never enter this path.
export async function loadBasketTerms(releaseId, file = process.env.MEZOL_BASKET_TERMS_FILE) {
  if (!file) return {state:'not_supplied', rules:[]};
  if (!isAbsolute(file)) return {state:'invalid_terms', rules:[]};
  let handle;
  try {
    handle = await open(file,constants.O_RDONLY | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 128_000) throw new Error('Oversized terms');
    const bytes = Buffer.alloc(128_001);
    let offset = 0;
    while (offset < bytes.length) {
      const {bytesRead} = await handle.read(bytes,offset,bytes.length-offset,null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > 128_000) throw new Error('Oversized terms');
    const source = JSON.parse(bytes.subarray(0,offset).toString('utf8'));
    if (source?.kind === 'synthetic_fixture' &&
        (process.env.NODE_ENV === 'production' || process.env.MEZOL_BASKET_TERMS_FIXTURES !== '1')) {
      return {state:'fixture_disabled',rules:[]};
    }
    return verifiedBasketTerms(releaseId, source);
  } catch { return {state:'invalid_terms', rules:[]}; }
  finally { if (handle) await handle.close(); }
}

const isCents = value => Number.isSafeInteger(value) && value > 0 && value <= 1_000_000_000;
const validKey = value => typeof value === 'string' && value.length > 0 && value.length <= 150;
const validTime = value => typeof value === 'string' && value.length <= 40 &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
const shape = (object,keys) => object && typeof object === 'object' && !Array.isArray(object) &&
  Object.keys(object).every(key => keys.includes(key));

export function verifiedBasketTerms(releaseId, source) {
  const invalid = {state:'invalid_terms',rules:[]};
  if (!shape(source,['schema_version','release_id','kind','currency','rules']) || source.schema_version !== 1 ||
      source.currency !== 'ILS' || !['operator_verified','synthetic_fixture'].includes(source.kind) ||
      !/^[a-f0-9]{64}$/.test(source.release_id)) return invalid;
  if (source.release_id !== releaseId) return {state:'other_release',rules:[]};
  if (!Array.isArray(source.rules) || source.rules.length > 64) return invalid;
  const ids = new Set();
  for (const rule of source.rules) {
    if (!shape(rule,['id','store_id','club_id','method','qualifying_basis','eligible_products','minimum_cents',
      'discount_cents','stacking','uses_per_visit','starts_at','ends_at','verified_at','proof_sha256','source_ref']) ||
        !validKey(rule.id) || !validKey(rule.store_id) || !validKey(rule.club_id) ||
        rule.method !== 'fixed_basket_discount' || rule.qualifying_basis !== 'listed_before_discounts' ||
        rule.stacking !== 'exclusive_in_store' || rule.uses_per_visit !== 1 || !isCents(rule.minimum_cents) ||
        !isCents(rule.discount_cents) || rule.discount_cents > rule.minimum_cents ||
        !Array.isArray(rule.eligible_products) || !rule.eligible_products.length || rule.eligible_products.length > 100 ||
        new Set(rule.eligible_products).size !== rule.eligible_products.length ||
        rule.eligible_products.some(value => typeof value !== 'string' || !/^[a-f0-9]{32}$/.test(value)) ||
        !validKey(rule.source_ref) || !validTime(rule.starts_at) || !validTime(rule.ends_at) || !validTime(rule.verified_at) ||
        Date.parse(rule.starts_at) >= Date.parse(rule.ends_at) || !/^[a-f0-9]{64}$/.test(rule.proof_sha256)) return invalid;
    const key = JSON.stringify([rule.store_id,rule.id]);
    if (ids.has(key)) return invalid;
    ids.add(key);
  }
  return {state:'loaded',kind:source.kind,rules:source.rules};
}

export function relevantBasketRules(terms, stores, products, at, memberships = []) {
  const time = Date.parse(at);
  return terms.rules.filter(rule => stores.includes(rule.store_id) && rule.eligible_products.some(id => products.has(id)) &&
    Date.parse(rule.verified_at) <= time && Date.parse(rule.starts_at) <= time && time < Date.parse(rule.ends_at) &&
    (rule.club_id === '0' || memberships.some(member => member.storeId === rule.store_id && member.clubId === rule.club_id)));
}

// The item estimates already include eligible line discounts. Choose either
// those discounts or one verified store-wide discount. No double counting and
// no invented allocation of a receipt-level amount across individual items.
export function storeDiscounts(items, rules, at) {
  if (!rules?.length) return [];
  const time = Date.parse(at);
  const byStore = new Map();
  for (const rule of rules) {
    if (!(Date.parse(rule.verified_at) <= time && Date.parse(rule.starts_at) <= time && time < Date.parse(rule.ends_at))) continue;
    const stop = items.filter(row => row.storeId === rule.store_id);
    if (!stop.length || stop.some(row => row.observed || !Number.isSafeInteger(row.shelfCents) || !Number.isSafeInteger(row.estimateCents))) continue;
    const shelf = stop.reduce((sum,row) => sum + row.shelfCents,0);
    const lineTotal = stop.reduce((sum,row) => sum + row.estimateCents,0);
    const qualifying = stop.reduce((sum,row) => sum + (rule.eligible_products.includes(row.productId) ? row.shelfCents : 0),0);
    if (![shelf,lineTotal,qualifying].every(Number.isSafeInteger)) continue;
    const shortfall = Math.max(0,rule.minimum_cents - qualifying);
    const compared = shelf - rule.discount_cents;
    const additional = !shortfall ? Math.max(0,lineTotal - compared) : 0;
    const detail = {id:rule.id,storeId:rule.store_id,proofSha256:rule.proof_sha256,sourceRef:rule.source_ref,qualifyingCents:qualifying,
      thresholdCents:rule.minimum_cents,shortfallCents:shortfall,additionalDiscountCents:additional};
    const previous = byStore.get(rule.store_id);
    if (!previous || additional > previous.additionalDiscountCents ||
        (additional === previous.additionalDiscountCents && (shortfall < previous.shortfallCents ||
          (shortfall === previous.shortfallCents && rule.id < previous.id)))) byStore.set(rule.store_id,detail);
  }
  return [...byStore.values()].sort((a,b) => a.storeId < b.storeId ? -1 : a.storeId > b.storeId ? 1 : 0);
}

function priceAssignment(base, assignments, input, rules, at) {
  const items = assignments.map(entry => ({storeId:entry.store_id,productId:input.lines[entry.line_index].product_id,
    shelfCents:entry.shelf_cents,estimateCents:entry.estimate_cents ?? entry.shelf_cents}));
  const adjustments = storeDiscounts(items,rules,at);
  const shelf = items.reduce((sum,row) => sum + row.shelfCents,0);
  const product = items.reduce((sum,row) => sum + row.estimateCents,0) -
    adjustments.reduce((sum,rule) => sum + rule.additionalDiscountCents,0);
  return {...base,assignments,shelf_total_cents:shelf,known_subtotal_cents:shelf,product_estimate_cents:product,
    known_estimate_cents:product,effective_total_cents:product + base.additional_stop_cost_cents,promotion_adjustments:adjustments};
}

// For additive prices the DP result is exact. With a threshold discount the
// cheapest prefix for a store mask can miss a qualifying spend. Enumerate
// alternative assignments under a shared work budget or report best-found.
export function *priceBasketRoutes(routes, input, cells, rules, at, budget) {
  for (const base of routes) {
    if (!base.complete) { yield base; continue; }
    const products = new Set(input.lines.map(row => row.product_id));
    const eligible = rules.filter(rule => base.store_ids.includes(rule.store_id) && rule.eligible_products.some(id => products.has(id)));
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
    const work = combinations * Math.max(1,eligible.length) * input.lines.length;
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
