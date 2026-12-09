import assert from 'node:assert/strict';
import test from 'node:test';
import { catalogProfile } from '../lib/catalog-profile.mjs';
import { resolveIntent } from '../lib/intent-quote.mjs';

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
