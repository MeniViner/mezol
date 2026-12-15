import { comparableContent } from '../sdk/catalog-requirements.mjs';

export function packageCoverage(product, target) {
  // The serving contract does not establish whether a multipack's Quantity
  // describes the whole pack or each subunit. Only a verified single package
  // can use those fields as its commercial content.
  if (product.weighted !== false) return null;
  const content = comparableContent(product);
  if (!content || content.unit !== target.unit) return null;
  const perPackage = content.quantity;
  const packages = Math.ceil(target.quantity / perPackage);
  const provided = packages * perPackage;
  if (!Number.isSafeInteger(provided)) return null;
  return {unit:target.unit,requested:target.quantity,perPackage,packages,provided,excess:provided-target.quantity};
}
