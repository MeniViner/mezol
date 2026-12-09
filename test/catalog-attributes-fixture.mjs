import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export function syntheticProof(product, release, now = Date.now()) {
  const date = (offset) => new Date(now + offset).toISOString();
  return {
    schema_version: 1,
    kind: 'synthetic_fixture',
    release_id: release,
    product_id: product.id,
    gtin: product.gtin,
    pack: {
      quantity: String(product.quantity),
      unit: product.quantity_unit,
      count: Number(product.quantity_in_package)
    },
    source: { url: 'https://catalog.example.invalid/fixture', revision: 'generated-test-1' },
    rights: {
      scope: 'catalog_display_and_matching',
      license: 'Local synthetic test',
      attribution: 'Synthetic fixture',
      url: 'https://catalog.example.invalid/test-permission',
      valid_from: date(-86_400_000),
      valid_until: date(86_400_000)
    },
    reviewed_at: date(-60_000),
    valid_until: date(3_600_000),
    claims: {
      brand: 'מותג בדיקה',
      family: {
        family_id: 'milk',
        family: 'חלב לשתייה',
        department_id: 'dairy-eggs',
        department: 'מוצרי חלב'
      },
      net_content: { quantity: 1000, unit: 'ml' },
      declarations: [
        { kind: 'dietary_declaration', name: 'הצהרת בדיקה' },
        { kind: 'certification', name: 'אישור בדיקה', issuer: 'גוף בדיקה', domain: 'dietary' },
        { kind: 'ingredient_declaration', name: 'רכיב בדיקה' }
      ]
    }
  };
}

export async function installProof(root, proof, id = proof.product_id) {
  const bytes = Buffer.from(JSON.stringify(proof)),
    hash = createHash('sha256').update(bytes).digest('hex');
  await Promise.all(['entries', 'proofs'].map((folder) => mkdir(join(root, folder), { recursive: true })));
  const path = join(root, 'proofs', hash + '.json'),
    entry = join(root, 'entries', id + '.json');
  await writeFile(path, bytes);
  await writeFile(entry, JSON.stringify({ schema_version: 1, status: 'approved', evidence_sha256: hash }));
  return { path, entry, hash };
}
