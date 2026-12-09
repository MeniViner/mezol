import { sizeOf } from '../household/measure.js';

export function packageCoverage(product, target) {
  // The serving contract does not establish whether a multipack's Quantity
  // describes the whole pack or each subunit. Only a verified single package
  // can use those fields as its commercial content.
  if (product.weighted !== false || Number(product.quantity_in_package) !== 1 || product.quantity_in_package_raw) return null;
  const quantity = String(product.quantity);
  if (!/^\d{1,9}(?:\.\d{1,12})?$/.test(quantity)) return null;
  const measure = sizeOf(1,product.quantity_unit);
  if (!measure || {mass:'g',volume:'ml',count:'piece'}[measure.kind] !== target.unit) return null;
  const [whole,frac=''] = quantity.split('.');
  const divisor = 10n ** BigInt(frac.length);
  const scaled = BigInt(whole + frac) * BigInt(measure.amount);
  if (scaled === 0n || scaled % divisor || scaled / divisor > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  const perPackage = Number(scaled / divisor);
  const packages = Math.ceil(target.quantity / perPackage);
  const provided = packages * perPackage;
  if (!Number.isSafeInteger(provided)) return null;
  return {unit:target.unit,requested:target.quantity,perPackage,packages,provided,excess:provided-target.quantity};
}
