const unknownValues = new Set(['', 'לא ידוע', 'לא ידועה', 'לא צוין', 'unknown']);

function invalid() {
  throw Object.assign(new Error('Invalid intent resolution request'), { status: 400 });
}

function validateFields(value, allowed) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !allowed.includes(key))
  )
    invalid();
}

function normalized(value) {
  return typeof value === 'string' ? value.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ') : '';
}

// Preserve the original product. Regulatory notices and missing markers are
// neither manufacturers nor brands, even when the source puts them in that field.
export function reportedManufacturer(value) {
  const name = normalized(value);
  return unknownValues.has(name) || name === 'ללא מידע' ||
    /^(?:(?:ה?פריט|ה?מוצר|ה?מחיר) )?בפיקוח(?: מחירים)?$/u.test(name) ? null : value.trim();
}

export function reportedCount(product) {
  const raw = product.quantity_in_package;
  if (product.quantity_in_package_raw || !['number', 'string'].includes(typeof raw) ||
      !/^\d{1,9}(?:\.0{1,12})?$/u.test(String(raw))) return null;
  const count = Number(raw);
  return count > 0 && count <= 100_000_000 ? count : null;
}

const reportedUnits = new Map([
  ...['מיליליטר', 'מל', 'ml'].map(key => [key, ['ml', 1]]),
  ...['ליטר', 'ליטרים', 'ל', 'l', 'liter'].map(key => [key, ['ml', 1000]]),
  ...['גרם', 'גרמים', 'גר', 'ג', 'g', 'gr', 'gram'].map(key => [key, ['g', 1]]),
  ...['קג', 'קילו', 'קילוגרם', 'kg', 'kilogram'].map(key => [key, ['g', 1000]]),
  ...['יחידה', 'יחידות', 'יח', 'יחי', 'unit', 'units'].map(key => [key, ['piece', 1]])
]);
const unitKey = unit => unit.replace(/["׳״']/gu, '');

export function reportedSize(product) {
  const unit = normalized(product.quantity_unit);
  const quantity = Number(product.quantity);
  const basis = reportedUnits.get(unitKey(unit));
  return basis && (basis[0] !== 'piece' || Number.isInteger(quantity)) && ['number', 'string'].includes(typeof product.quantity) &&
    /^\d{1,9}(?:\.\d{1,12})?$/u.test(String(product.quantity)) && quantity > 0 && quantity <= 100_000_000
    ? { quantity, unit } : null;
}

function baseSize(product) {
  const size = reportedSize(product);
  if (!size) return null;
  const [unit, multiplier] = reportedUnits.get(unitKey(size.unit));
  const [whole, fraction = ''] = String(product.quantity).split('.');
  const scale = 10n ** BigInt(fraction.length);
  const base = BigInt(whole + fraction) * BigInt(multiplier);
  return base % scale ? null : { unit, quantity: Number(base / scale) };
}

// Discovery can project only a declared size. For serving rows, ambiguous
// package metadata must never satisfy a hard net-content requirement.
export function comparableContent(product) {
  const content = baseSize(product);
  const scoped = 'weighted' in product || 'quantity_in_package' in product || 'identity_confidence' in product;
  const title = String(product.name ?? '');
  if (!content || product.quantity_in_package_raw ||
      (scoped && (reportedCount(product) !== 1 || product.weighted !== false)) ||
      /מארז|שישיי?ה|רביעיי?ה|שלישיי?ה|זוגייה|\d\s*(?:[x×*]|איקס)\s*\d/iu.test(title)) return null;
  // A title may contradict a declaration. It can never fill a missing unit.
  for (const match of title.matchAll(/(?:^|[\s(])(\d+(?:[.,]\d+)?)\s*([a-zא-ת"׳״']+)(?=[\s),;]|$)/giu)) {
    const printed = baseSize({ quantity: match[1].replace(',', '.'), quantity_unit: match[2] });
    if (printed && (printed.unit !== content.unit || printed.quantity !== content.quantity)) return null;
  }
  return content;
}

export function validateRequirements(requirements) {
  validateFields(requirements, [
    'manufacturer',
    'package_count',
    'requires_dietary_proof',
    'brand',
    'family_id',
    'fat_percent',
    'pack_content',
    'tuna_medium',
    'required_claims'
  ]);
  if (
    'manufacturer' in requirements &&
    (unknownValues.has(normalized(requirements.manufacturer)) || requirements.manufacturer.length > 120)
  )
    invalid();
  if (
    'package_count' in requirements &&
    (!Number.isSafeInteger(requirements.package_count) ||
      requirements.package_count < 1 ||
      requirements.package_count > 999999)
  )
    invalid();
  if ('required_claims' in requirements) {
    const claims = requirements.required_claims;
    if (!Array.isArray(claims) || !claims.length || claims.length > 8) invalid();
    const ids = new Set();
    for (const claim of claims) {
      validateFields(claim, ['kind', 'name']);
      if (
        !['certification', 'dietary_declaration', 'ingredient_declaration'].includes(claim.kind) ||
        typeof claim.name !== 'string' ||
        claim.name.length > 100 ||
        unknownValues.has(normalized(claim.name)) ||
        /[\u0000-\u001f\u007f]/u.test(claim.name)
      )
        invalid();
      const id = JSON.stringify([claim.kind, normalized(claim.name)]);
      if (ids.has(id)) invalid();
      ids.add(id);
    }
  }
  if ('requires_dietary_proof' in requirements && typeof requirements.requires_dietary_proof !== 'boolean')
    invalid();
  for (const key of ['brand', 'family_id']) {
    if (
      key in requirements &&
      (unknownValues.has(normalized(requirements[key])) || requirements[key].length > 120)
    )
      invalid();
  }
  if (
    'fat_percent' in requirements &&
    (!Number.isFinite(requirements.fat_percent) ||
      requirements.fat_percent < 0 ||
      requirements.fat_percent > 100)
  )
    invalid();
  if ('tuna_medium' in requirements && !['water', 'oil'].includes(requirements.tuna_medium)) invalid();
  if ('pack_content' in requirements) {
    validateFields(requirements.pack_content, ['quantity', 'unit']);
    if (
      !Number.isSafeInteger(requirements.pack_content.quantity) ||
      requirements.pack_content.quantity < 1 ||
      requirements.pack_content.quantity > 1_000_000 ||
      !['ml', 'g', 'piece'].includes(requirements.pack_content.unit)
    )
      invalid();
  }
}

export function normalizeSelectionLookup(lookup) {
  validateFields(lookup, ['text', 'code', 'product_id', 'regions']);
  const size = Object.keys(lookup).length;
  if (size === 1 && typeof lookup.text === 'string' && lookup.text.trim() && lookup.text.length <= 100)
    return { text: lookup.text.trim() };
  if (size === 1 && typeof lookup.code === 'string' && /^(?:\d{8}|\d{12,14})$/.test(lookup.code))
    return { code: lookup.code };
  const regions = lookup.regions;
  if (
    size === 2 &&
    typeof lookup.product_id === 'string' &&
    /^[a-f0-9]{32}$/.test(lookup.product_id) &&
    Array.isArray(regions) &&
    regions.length > 0 &&
    regions.length <= 8 &&
    regions.every((region) => typeof region === 'string' && region.trim() && region.length <= 150) &&
    new Set(regions).size === regions.length
  )
    return { product_id: lookup.product_id, regions: [...regions] };
  invalid();
}

export function normalizePercentText(text) {
  return text.replace(/(\d+(?:[.,]\d+)?)\s+אחוז(?:ים)?(?=\s|$)/gu, '$1%');
}
