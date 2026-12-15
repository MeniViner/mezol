import assert from 'node:assert/strict';
import test from 'node:test';
import { catalogProfile } from '../lib/catalog-profile.mjs';
import { inspectProduct, resolveIntent } from '../lib/intent-quote.mjs';
import { packageCoverage } from '../lib/package-quantities.mjs';

test('the Hebrew reference samples keep commercial identity and suggest a shopping family', () => {
  const samples = [
    ['מיץ תפוזים פרימור 40','juice'],
    ['קורנפלקס דבש תלמה 44','breakfast_cereal'],
    ['ברילה ספגטי מס 5 500','pasta'],
    ['חלב תנובה 3% שומן 1','milk'],
    ["ג'ילט - בלו 2 פלוס סכיני גילוח חד פעמי חמישייה",'shaving'],
  ];
  for (const [name, family] of samples) {
    const profile = catalogProfile({name});
    assert.equal(profile.suggested_family.family_id, family);
    assert.equal(profile.suggested_family.evidence, 'product_name');
    assert.equal(profile.brand, null);
    assert.equal(profile.dietary_certification, null);
  }
  for (const name of ['חלב גוף','חלב סויה','שוקולד חלב','תחליף קקאו','סבון עם חלב עיזים']) {
    assert.equal(catalogProfile({name}).suggested_family, null);
  }
});

test('source fields and labelled claims remain independent from a private shopping category', async () => {
  const item = Object.freeze({id:'a'.repeat(32), name:'חלב תנובה 1.5% שומן', manufacturer:'תנובה',
    quantity:1,quantity_unit:'לא ידוע',quantity_in_package:null});
  const source = {status:200,data:{schema_version:1,release_id:'b'.repeat(64),products:[item],has_more:false}};
  const response = await resolveIntent({lookup:{text:'חלב'},requirements:{requires_dietary_proof:true}}, async()=>source);
  const candidate = response.data.candidates[0];
  assert.equal(candidate.product, item);
  assert.equal(candidate.catalog_profile.fat_percent_from_title, 1.5);
  assert.equal(candidate.catalog_profile.declared_pack, null);
  assert.equal(candidate.catalog_profile.manufacturer, 'תנובה');
  assert.equal(candidate.catalog_profile.brand, null);
  assert.equal(candidate.eligible_for_selection, false);
  assert.equal(catalogProfile({name:'שוקולד 3% שומן'}).fat_percent_from_title,null);
  assert.deepEqual(catalogProfile({name:'מיץ תפוזים',quantity:400,quantity_unit:'מיליליטר'}).declared_pack,
    {quantity:400,unit:'מיליליטר'});
});

test('regulatory labels, absent counts and ambiguous multipacks cannot satisfy commercial constraints', () => {
  const product = Object.freeze({ name: 'חלב 3% בקרטון', gtin: '07290004131074', manufacturer: 'הפריט בפיקוח',
    weighted: false, quantity: '1', quantity_unit: 'ליטר', quantity_in_package: '0' });
  const pack_content = { quantity: 1000, unit: 'ml' };
  const check = inspectProduct(product, { brand: 'תנובה', manufacturer: 'תנובה', package_count: 1, pack_content });
  assert.deepEqual(check.missing, ['manufacturer', 'package_count', 'brand', 'pack_content']);
  assert.equal(check.product, product);
  assert.equal(check.catalog_profile.manufacturer, null);
  assert.equal(check.catalog_profile.brand, null);
  assert.equal(check.catalog_profile.dietary_certification, null);
  assert.deepEqual(check.catalog_profile.declared_pack, { quantity: 1, unit: 'ליטר' });
  for (const count of [0, null, undefined, '4', 6, true, '1e0']) {
    const item = { ...product, quantity_in_package: count };
    assert.equal(inspectProduct(item, { pack_content }).eligible_for_selection, false);
    assert.equal(packageCoverage(item, pack_content), null);
  }
  const single = { ...product, quantity_in_package: '1.0', quantity_unit: 'מ״ל', quantity: '1000' };
  assert.equal(inspectProduct(single, { pack_content }).eligible_for_selection, true);
  assert.equal(packageCoverage(single, pack_content).packages, 1);
  assert.deepEqual(inspectProduct({ ...single, quantity: '500' }, { pack_content }).conflicts, ['pack_content']);
});

test('declared units normalize exactly without changing the requested amount or authorizing excess', () => {
  const target = { quantity: 1000, unit: 'g' };
  const item = { name: 'אורז', weighted: false, quantity: '0.4', quantity_unit: 'ק"ג', quantity_in_package: '1' };
  const small = packageCoverage(item, target);
  const large = packageCoverage({ ...item, quantity: '500', quantity_unit: 'גרם' }, target);
  assert.deepEqual([small.packages, small.excess, small.packages * 440], [3, 200, 1320]);
  assert.deepEqual([large.packages, large.excess, large.packages * 600], [2, 0, 1200]);
  assert.equal(target.quantity, 1000);
  assert.equal(packageCoverage({ ...item, quantity_unit: 'לא ידוע' }, target), null);
  assert.equal(packageCoverage({ ...item, quantity: '0.400000000001' }, target), null);
  assert.equal(packageCoverage({ ...item, quantity_unit: 'ליטר' }, target), null);
  assert.equal(packageCoverage({ ...item, name: 'אורז 500 גרם' }, target), null);
});

test('Hebrew milk lookup preserves fat and pack constraints independently', async () => {
  const item = { name:'חָלָב 3% בקרטון', quantity:'1', quantity_unit:'ליטר', weighted:false, quantity_in_package:'1' };
  const requirements = {family_id:'milk', fat_percent:3, pack_content:{unit:'ml',quantity:1000}};
  assert.equal(inspectProduct(item, requirements).eligible_for_selection, true);
  for (const suffix of ['(500 מ״ל)', 'רביעייה', '4 איקס 250']) {
    assert.deepEqual(inspectProduct({...item,name:item.name+' '+suffix}, requirements).missing, ['pack_content']);
  }
  assert.deepEqual(inspectProduct({...item,name:'חלב 1,5% בקרטון'},requirements).conflicts,['fat_percent']);
  assert.deepEqual(inspectProduct({...item,name:'חלב 3% 1% שומן'},requirements).missing,['fat_percent']);
});
