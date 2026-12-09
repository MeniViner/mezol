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
