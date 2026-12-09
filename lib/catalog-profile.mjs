import { verifiedAttributes } from './catalog-attributes.mjs';

// These are shopping departments and suggestions inferred from a commercial title.
// They never establish ingredient, allergen, dietary or certification facts.
const families = [
  ['produce', 'tomatoes', 'ירקות ופירות', 'עגבניות', /^עגבניות(?: (?:טריות|שרי|תמר|בתפזורת|שקיל|קילו|ק״ג))?$/u],
  ['produce', 'cucumbers', 'ירקות ופירות', 'מלפפונים', /^מלפפונים(?: (?:טריים|בתפזורת|שקיל|קילו|ק״ג))?$/u],
  ['bakery', 'bread', 'לחם ומאפים', 'לחם', /^לחם(?: |$)/u],
  ['meat-fish', 'chicken', 'בשר עוף ודגים', 'עוף', /^(?:חזה עוף|כרעיים עוף|עוף שלם)(?: |$)/u],
  ['dairy-eggs', 'eggs', 'חלב וביצים', 'ביצים', /^ביצים(?: |$)/u],
  ['pantry', 'tuna', 'מזווה', 'טונה', /^טונה (?:במים|בשמן)(?: |$)/u],
  ['pantry', 'rice', 'מזווה', 'אורז', /^אורז (?:לבן|מלא|עגול|בסמטי|פרסי|יסמין)(?: |$)/u],
  ['cleaning', 'dishwashing', 'ניקיון', 'שטיפת כלים', /^(?:נוזל|סבון|טבליות) (?:לכלים|כלים|למדיח)(?: |$)/u],
  ['household', 'toilet-paper', 'נייר וחד פעמי', 'נייר טואלט', /^נייר טואלט(?: |$)/u],
  ['baby', 'diapers', 'תינוקות וילדים', 'חיתולים', /^חיתולים(?: |$)/u],
  ['pets', 'pet-food', 'בעלי חיים', 'מזון לבעלי חיים', /^מזון ל(?:כלבים|חתולים)(?: |$)/u],
  ['frozen', 'ice-cream', 'קפואים', 'גלידה', /^גליד(?:ה|ת)(?: |$)/u],
  ['snacks', 'chocolate', 'חטיפים ומתוקים', 'שוקולד', /^שוקולד (?:מריר|לבן)(?: |$)/u],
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
  const title = (sourceText(name) || '').normalize('NFKD').replace(/\p{M}/gu, '').replace(/[-–—/]/gu, ' ').replace(/\s+/gu, ' ').trim();
  const matches = families.filter(row => row[4].test(title));
  if (matches.length !== 1) return null;
  const [departmentId, familyId, department, family] = matches[0];
  return {department_id:departmentId, family_id:familyId, department, family, evidence:'product_name'};
}

export function catalogProfile(product) {
  const inferred = familyOf(product.name);
  const claims = verifiedAttributes(product)?.claims;
  const reviewed = claims?.family;
  const familyConflict = Boolean(inferred && reviewed && inferred.family_id !== reviewed.family_id);
  const family = familyConflict ? null : reviewed ? {...reviewed,evidence:'reviewed_package'} : inferred;
  const certifications = claims?.declarations?.filter(row => row.kind === 'certification' && row.domain === 'dietary');
  const unit = sourceText(product.quantity_unit);
  const knownUnit = unit && contentUnits.has(unit.replace(/["״]/gu, '״')) ? unit : null;
  const quantity = Number(product.quantity);
  const titleFat = family?.family_id === 'milk'
    ? product.name.match(/(?:^|\s)(\d{1,2}(?:[.,]\d+)?)\s*%\s*שומן(?:\s|$)/u) : null;
  return {
    suggested_family: family,
    declared_pack: knownUnit && Number.isFinite(quantity) && quantity > 0 ? {quantity, unit:knownUnit} : null,
    manufacturer: sourceText(product.manufacturer),
    brand: claims?.brand ?? null,
    ...(familyConflict && {family_conflict: true}),
    ...(claims?.net_content && {verified_net_content:claims.net_content}),
    fat_percent_from_title: titleFat ? Number(titleFat[1].replace(',', '.')) : null,
    dietary_certification: certifications?.length ? certifications : null,
  };
}
