import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { packageCoverage } from './package-quantities.mjs';
import { measureIn, packageInfo, sizeOf } from '../household/measure.js';

// Only products read through the local evidence boundary can satisfy a hard claim.
const verified = new WeakMap();
const identityPattern = /^[0-9a-f]{32}$/;
const hashPattern = /^[0-9a-f]{64}$/;
const categories = new Set([
  'produce',
  'bakery',
  'dairy-eggs',
  'meat-fish',
  'pantry',
  'frozen',
  'snacks',
  'beverages',
  'cleaning',
  'personal-care',
  'household',
  'baby',
  'pets'
]);
const grantKinds = new Set(['operator_reviewed', 'synthetic_fixture']);
const text = (value, max = 120) =>
  typeof value === 'string' &&
  value.trim() === value &&
  value.length > 0 &&
  value.length <= max &&
  !/[\u0000-\u001f\u007f]/u.test(value);
const named = (value) => text(value, 100) && !/^(?:unknown|לא ידוע(?:ה)?|לא צוין)$/iu.test(value);
const digest = (data) => createHash('sha256').update(data).digest('hex');

function shape(value, keys, required = keys) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => keys.includes(key)) &&
    required.every((key) => Object.hasOwn(value, key))
  );
}

function instant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/u.test(value))
    return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value.slice(0, 19)
    ? time
    : NaN;
}

function publicLink(value) {
  if (!text(value, 500)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}

function exactPack(product) {
  if (
    product.identity_confidence !== 'gtin_package_reported' ||
    product.weighted !== false ||
    typeof product.gtin !== 'string' ||
    !/^\d{14}$/.test(product.gtin) ||
    /^0+$/.test(product.gtin) ||
    [...product.gtin].reduce((sum, digit, i) => sum + Number(digit) * (i % 2 ? 1 : 3), 0) % 10 !== 0 ||
    product.quantity_in_package_raw ||
    !identityPattern.test(product.id)
  )
    return null;
  const quantity = String(product.quantity),
    count = String(product.quantity_in_package);
  if (
    !/^\d{1,9}(?:\.\d{1,12})?$/.test(quantity) ||
    Number(quantity) <= 0 ||
    !text(product.quantity_unit, 50) ||
    !/^[1-9]\d{0,5}$/.test(count)
  )
    return null;
  if (count === '1') {
    if (packageInfo({ name: product.name }).multi) return null;
    const title = String(product.name ?? '').replace(/(^|\s)(?:מיליליטר|ml)(?=\s|$)/giu, '$1מ״ל');
    const printed = measureIn(title);
    const declared = sizeOf(quantity, product.quantity_unit);
    if (printed && (!declared || printed.kind !== declared.kind || printed.amount !== declared.amount))
      return null;
  }
  return { quantity, unit: product.quantity_unit, count: Number(count) };
}

function declaration(row) {
  if (!row || !named(row.name)) return false;
  if (row.kind === 'certification')
    return (
      shape(row, ['kind', 'name', 'issuer', 'domain']) &&
      named(row.issuer) &&
      ['dietary', 'other'].includes(row.domain)
    );
  return shape(row, ['kind', 'name']) && ['dietary_declaration', 'ingredient_declaration'].includes(row.kind);
}

function validClaims(claims, product) {
  if (!shape(claims, ['brand', 'family', 'net_content', 'declarations'], []) || !Object.keys(claims).length)
    return false;
  if ('brand' in claims && !named(claims.brand)) return false;
  if ('family' in claims) {
    const f = claims.family;
    if (
      !shape(f, ['family_id', 'family', 'department_id', 'department']) ||
      !categories.has(f.department_id) ||
      !text(f.family_id, 60) ||
      !/^[a-z][a-z0-9_-]*$/.test(f.family_id) ||
      !named(f.family) ||
      !named(f.department)
    )
      return false;
  }
  if ('net_content' in claims) {
    const size = claims.net_content;
    if (
      !shape(size, ['quantity', 'unit']) ||
      !Number.isSafeInteger(size.quantity) ||
      size.quantity < 1 ||
      size.quantity > 1_000_000 ||
      !['g', 'ml', 'piece'].includes(size.unit) ||
      packageCoverage(product, { unit: size.unit, quantity: 1 })?.perPackage !== size.quantity
    )
      return false;
  }
  if ('declarations' in claims) {
    const rows = claims.declarations;
    if (!Array.isArray(rows) || !rows.length || rows.length > 24 || !rows.every(declaration)) return false;
    const ids = rows.map((row) => JSON.stringify([row.kind, row.name.normalize('NFKC').toLowerCase()]));
    if (new Set(ids).size !== rows.length) return false;
  }
  return true;
}

function currentProof(proof, product, release, kind, hash, now) {
  if (
    !shape(proof, [
      'schema_version',
      'kind',
      'release_id',
      'product_id',
      'gtin',
      'pack',
      'source',
      'rights',
      'reviewed_at',
      'valid_until',
      'claims'
    ]) ||
    proof.schema_version !== 1 ||
    proof.kind !== kind ||
    !grantKinds.has(kind) ||
    typeof release !== 'string' ||
    !hashPattern.test(release) ||
    proof.release_id !== release ||
    proof.product_id !== product.id ||
    proof.gtin !== product.gtin
  )
    return null;
  const pack = exactPack(product);
  if (
    !pack ||
    !shape(proof.pack, ['quantity', 'unit', 'count']) ||
    Object.keys(pack).some((key) => pack[key] !== proof.pack[key])
  )
    return null;
  const { source, rights } = proof;
  if (
    !shape(source, ['url', 'revision']) ||
    !publicLink(source.url) ||
    !text(source.revision, 200) ||
    !shape(rights, ['scope', 'license', 'attribution', 'url', 'valid_from', 'valid_until']) ||
    rights.scope !== 'catalog_display_and_matching' ||
    !text(rights.license, 180) ||
    !text(rights.attribution, 300) ||
    !publicLink(rights.url) ||
    !validClaims(proof.claims, product)
  )
    return null;
  const reviewed = instant(proof.reviewed_at),
    ends = Math.min(instant(proof.valid_until), instant(rights.valid_until));
  if (!(reviewed <= now && instant(rights.valid_from) <= now && now < ends)) return null;
  return {
    kind,
    release_id: release,
    evidence_sha256: hash,
    source,
    rights,
    reviewed_at: proof.reviewed_at,
    valid_until: new Date(ends).toISOString(),
    claims: proof.claims,
    coverage: 'listed_declarations_only',
    consumer_note: 'ההצהרות המוצגות מתייחסות לאריזה ולמקור המצוינים. מידע חסר דורש בירור.'
  };
}

async function boundedFile(path, limit) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size < 1 || info.size > limit) return null;
    const bytes = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, null);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    return offset === info.size ? bytes.subarray(0, offset) : null;
  } finally {
    await handle.close();
  }
}

function cleanProduct(product) {
  if (!product || !Object.hasOwn(product, 'verified_attributes')) return product;
  const { verified_attributes: ignored, ...clean } = product;
  return clean;
}

export function verifiedAttributes(product) {
  const record = verified.get(product);
  if (!record) return null;
  const now = record.clock();
  return record.starts <= now && now < record.expires ? record.attributes : null;
}

export function withCatalogAttributes(execute, env, clock = Date.now) {
  const root = env.MEZOL_CATALOG_ATTRIBUTE_ROOT;
  if (root && !isAbsolute(root)) throw new Error('MEZOL_CATALOG_ATTRIBUTE_ROOT must be absolute');
  const kind =
    env.MEZOL_SERVING_DATA_KIND === 'retailer_snapshot'
      ? 'operator_reviewed'
      : env.MEZOL_SERVING_DATA_KIND === 'synthetic_fixture' &&
          env.NODE_ENV !== 'production' &&
          env.MEZOL_CATALOG_ATTRIBUTE_FIXTURES === '1'
        ? 'synthetic_fixture'
        : null;

  async function attach(raw, release) {
    const product = cleanProduct(raw);
    if (!root || !kind || !product || !exactPack(product)) return product;
    const path = join(root, 'entries', product.id + '.json');
    try {
      const bytes = await boundedFile(path, 1024);
      if (!bytes) return product;
      const entry = JSON.parse(bytes);
      if (
        !shape(entry, ['schema_version', 'status', 'evidence_sha256']) ||
        entry.schema_version !== 1 ||
        entry.status !== 'approved' ||
        typeof entry.evidence_sha256 !== 'string' ||
        !hashPattern.test(entry.evidence_sha256)
      )
        return product;
      const proof = await boundedFile(join(root, 'proofs', entry.evidence_sha256 + '.json'), 16_384);
      if (!proof || digest(proof) !== entry.evidence_sha256) return product;
      const stillPublished = await boundedFile(path, 1024);
      if (!stillPublished?.equals(bytes)) return product;
      const attributes = currentProof(
        JSON.parse(proof),
        product,
        release,
        kind,
        entry.evidence_sha256,
        clock()
      );
      if (!attributes) return product;
      const enriched = { ...product, verified_attributes: attributes };
      verified.set(enriched, {
        attributes,
        clock,
        starts: Math.max(Date.parse(attributes.rights.valid_from), Date.parse(attributes.reviewed_at)),
        expires: Date.parse(attributes.valid_until)
      });
      return enriched;
    } catch {
      return product;
    }
  }

  return async function run(request, ...args) {
    const result = await execute(request, ...args);
    if (result.status !== 200 || !['product', 'search', 'barcode'].includes(request.operation)) return result;
    const { data } = result;
    if (request.operation === 'product') {
      if (!data.product) return result;
      return { ...result, data: { ...data, product: await attach(data.product, data.release_id) } };
    }
    if (!Array.isArray(data.products) || data.products.length > 100) return { status: 503 };
    if ((!root || !kind) && !data.products.some((row) => row && Object.hasOwn(row, 'verified_attributes')))
      return result;
    // A barcode with several identities must be resolved by a specific package lookup.
    if (request.operation === 'barcode' && data.lookup_state !== 'exact')
      return { ...result, data: { ...data, products: data.products.map(cleanProduct) } };
    const products = [];
    // Each page performs at most four parallel local reads, with no persistent rights cache.
    for (let i = 0; i < data.products.length; i += 4)
      products.push(
        ...(await Promise.all(data.products.slice(i, i + 4).map((row) => attach(row, data.release_id))))
      );
    return { ...result, data: { ...data, products } };
  };
}

export function includesAttributeEvidence(data) {
  return Boolean(
    data.product?.verified_attributes ||
      data.products?.some((row) => row.verified_attributes) ||
      data.baseline?.product?.verified_attributes ||
      data.candidates?.some((row) => row.product?.verified_attributes)
  );
}
