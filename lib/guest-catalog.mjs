import { requestBudget } from './request-budget.mjs';

export const guestCatalogOperations = new Set([
  'directory', 'regions', 'stores', 'product', 'search', 'discover', 'barcode', 'history',
  'basket', 'plan_basket', 'resolve_intent', 'alternatives',
]);

const computeHeavy = new Set(['directory', 'search', 'discover', 'history', 'basket', 'plan_basket', 'resolve_intent', 'alternatives']);

export function guestCatalogAdmission() {
  // The instance budget also bounds distributed traffic and avoids trusting client-supplied proxy IPs.
  const capacity = requestBudget(240, Date.now, 1);
  const expensive = requestBudget(120, Date.now, 1);
  return ({operation} = {}) => {
    if (!guestCatalogOperations.has(operation)) throw Object.assign(new Error('Unsupported public catalog operation'), {status: 400});
    if (!capacity('guest') || (computeHeavy.has(operation) && !expensive('guest')))
      throw Object.assign(new Error('Public catalog request budget reached'), {status: 429});
  };
}
