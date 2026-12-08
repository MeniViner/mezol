// These are shopping departments and suggestions inferred from a commercial title.
// They never establish ingredient, allergen, dietary or certification facts.
const families = [
  ['personal-care', 'shaving', 'טיפוח', 'גילוח', /(?:^| )(?:סכיני גילוח|סכין גילוח|קצף גילוח)(?= |$)/u],
  ['beverages', 'juice', 'משקאות', 'מיצים', /^(?:מיץ|נקטר) (?:תפוזים|תפוחים|ענבים|אשכוליות|רימונים|לימונים)(?= |$)/u],
  ['pantry', 'pasta', 'מזווה', 'פסטה', /(?:^| )(?:ספגטי|פנה|פוזילי|מקרוני)(?= |$)|^פסטה(?: |$)/u],
  ['pantry', 'breakfast_cereal', 'מזווה', 'דגני בוקר', /^(?:קורנפלקס|דגני בוקר)(?= |$)/u],
  ['dairy-eggs', 'milk', 'מוצרי חלב', 'חלב לשתייה', /^חלב (?:פרה|עזים|עיזים|מלא|מפוסטר|דל שומן|תנובה|יטבתה|טרה|\d+(?:[.,]\d+)? *%)(?= |$)/u],
];

const unknownText = /^(?:לא ידוע(?:ה)?|לא צוין|ללא מידע|unknown)$/iu;
const contentUnits = new Set(['מיליליטר', 'מ״ל', 'ליטר', 'גרם', 'ק״ג', 'קילוגרם', 'יחידות', 'יחידה', 'ml', 'l', 'g', 'kg']);
function sourceText(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return text && !unknownText.test(text) ? text : null;
}
function familyOf(name) {
  const title = (sourceText(name) || '').normalize('NFKC').replace(/[-–—/]/gu, ' ').replace(/\s+/gu, ' ').trim();
  const matches = families.filter(row => row[4].test(title));
  if (matches.length !== 1) return null;
  const [departmentId, familyId, department, family] = matches[0];
  return {department_id:departmentId, family_id:familyId, department, family, evidence:'product_name'};
}

export function catalogProfile(product) {
  const family = familyOf(product.name);
  const unit = sourceText(product.quantity_unit);
  const knownUnit = unit && contentUnits.has(unit.replace(/["״]/gu, '״')) ? unit : null;
  const quantity = Number(product.quantity);
  const titleFat = family?.family_id === 'milk'
    ? product.name.match(/(?:^|\s)(\d{1,2}(?:[.,]\d+)?)\s*%\s*שומן(?:\s|$)/u) : null;
  return {
    suggested_family: family,
    declared_pack: knownUnit && Number.isFinite(quantity) && quantity > 0 ? {quantity, unit:knownUnit} : null,
    manufacturer: sourceText(product.manufacturer),
    brand: null,
    fat_percent_from_title: titleFat ? Number(titleFat[1].replace(',', '.')) : null,
    dietary_certification: null,
  };
}
