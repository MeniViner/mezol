export const units = {
  piece: 'יח׳', package: 'מארז', kg: 'ק״ג', g: 'גרם', l: 'ליטר', ml: 'מ״ל',
} as const;

export const categories = [
  { id: 'dairy-eggs', name: 'מוצרי חלב וביצים', icon: 'egg', words: /חלב|גבינ|יוגורט|ביצ|שמנת|מעדן|קוטג/u },
  { id: 'produce', name: 'ירקות ופירות', icon: 'nutrition', words: /עגבני|מלפפון|תפוח|ירקות|פירות|בננ|לימון|גזר|תות|בצל|אבוקדו/u },
  { id: 'meat-fish', name: 'בשר, עוף ודגים', icon: 'set_meal', words: /עוף|בשר|דג|שניצל|סלמון|סטייק/u },
  { id: 'bakery', name: 'לחם ומאפים', icon: 'bakery_dining', words: /לחם|חלה|לחמני|פית|קרואסון/u },
  { id: 'pantry', name: 'מזווה ושימורים', icon: 'shelves', words: /טונה|פסטה|קמח|אורז|שימור|קטניות|שמן|סוכר|מלח/u },
  { id: 'drinks', name: 'משקאות', icon: 'water_drop', words: /קולה|משקה|בקבוק|שישיות|מיץ|תה|קפה/u },
  { id: 'cleaning', name: 'ניקיון וטואלטיקה', icon: 'cleaning_services', words: /ניקוי|גלילים|ניקיון|טואלט|אבקה|סבון|שמפו|כביסה/u },
  { id: 'other', name: 'מוצרים נוספים', icon: 'grocery', words: /./u },
];

export function categoryFor(name: string, explicit?: string) {
  if (explicit) {
    return categories.find(category => category.id === explicit || category.name === explicit)
      ?? { id: explicit, name: explicit, icon: 'grocery' };
  }
  return categories.find(category => category.words.test(name)) ?? categories[categories.length - 1];
}

export const needStatuses = {
  open: 'צורך פתוח',
  flexible: 'גמיש',
  confirmed: 'מוצר מדויק',
  requires_review: 'נדרש בירור',
  conditional: 'מותנה',
  deferred: 'החלטה בהמשך',
} as const;

export function normalizeLabel(name: string) {
  return name.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('he');
}

export function readQuantity(text: string, unit: keyof typeof units) {
  const quantity = Number(text);
  const largeUnit = unit === 'kg' || unit === 'l';
  const valid = largeUnit ? /^\d+(?:\.\d{1,3})?$/u.test(text) : /^\d+$/u.test(text);
  return valid && Number.isFinite(quantity) && quantity > 0 &&
    (largeUnit ? Math.round(quantity * 1000) : quantity) <= 999_999 ? quantity : null;
}
