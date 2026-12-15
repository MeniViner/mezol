import { normalizePercentText } from '../sdk/catalog-requirements.mjs';
import { inspectProduct, validateRequirements } from './intent-quote.mjs';

function invalid() {
  throw Object.assign(new TypeError('Invalid discovery request'), { status: 400 });
}

// A family and an open shopping need are useful even when there is no priced SKU.
// Only commercial search fields cross into the national reader.
export async function discover(input, execute) {
  const allowed = ['operation', 'text', 'regions', 'limit', 'cursor', 'requirements', 'query_version'];
  if (
    !input ||
    Object.keys(input).some((k) => !allowed.includes(k)) ||
    typeof input.text !== 'string' ||
    !input.text.trim() ||
    input.text.length > 100 ||
    !Number.isSafeInteger(input.query_version ?? 0) ||
    (input.query_version ?? 0) < 0
  )
    invalid();
  const requirements = input.requirements ?? {};
  validateRequirements(requirements);
  const search = { operation: 'search', text: normalizePercentText(input.text.trim()) };
  for (const key of ['regions', 'limit', 'cursor']) if (key in input) search[key] = input[key];
  const result = await execute(search);
  if (result.status !== 200) return result;
  const data = result.data;
  const candidates = data.products.map((row) => inspectProduct(row, requirements));
  // Preserve the source order within each tier and keep all package choices.
  const words = text => text.normalize('NFKC').toLowerCase().replace(/['׳’]/gu, '')
    .replace(/[^\p{L}\p{N}%]+/gu, ' ').trim();
  const query = words(search.text);
  const rank = candidate => {
    const name = words(candidate.product.name ?? '');
    if (!candidate.eligible_for_selection) return 6;
    // A product mentioning the ingredient may instead be flavored, an accessory,
    // or explicitly sold for a non-food use. Keep those reachable by full name.
    const incidental = /(?:^| )(?:בטעם|למאור|להדלקת|נרות|פורצלן|כף|כוסיות|מרכך|ללא|בתוספת)(?: |$)/u;
    if (!incidental.test(query) && incidental.test(name)) return 5;
    if (name === query) return 0;
    if (name.startsWith(query + ' ')) return 1;
    const index = name.indexOf(' ' + query + ' ');
    if (index >= 0 && /^\d/u.test(name.slice(index + query.length + 2))) return 2;
    return index >= 0 ? 3 : 4;
  };
  candidates.sort((a, b) => rank(a) - rank(b));
  const families = new Map();
  for (const candidate of candidates) {
    const family = candidate.catalog_profile.suggested_family;
    if (family && candidate.eligible_for_selection) families.set(family.family_id, family);
  }
  return {
    ...result,
    data: {
      schema_version: data.schema_version,
      release_id: data.release_id,
      generated_at: data.generated_at,
      query_version: input.query_version ?? 0,
      open_need: { name: input.text, product_id: null },
      families: [...families.values()],
      candidates,
      has_more: data.has_more,
      next_cursor: data.next_cursor ?? null,
      interpretation: data.interpretation ?? data.match_mode ?? null
    }
  };
}
