import { normalizePercentText, normalizeSelectionLookup, validateRequirements } from './catalog-requirements.mjs';

// Runs in a browser or Node. A preview never mutates a list or selects a SKU.
const numbers = new Map(
  Object.entries({
    אחד: 1,
    אחת: 1,
    שני: 2,
    שתי: 2,
    שניים: 2,
    שתיים: 2,
    שלוש: 3,
    שלושה: 3,
    ארבע: 4,
    ארבעה: 4,
    חמש: 5,
    חמישה: 5,
    שש: 6,
    שישה: 6,
    שבע: 7,
    שבעה: 7,
    שמונה: 8,
    תשע: 9,
    תשעה: 9,
    עשרה: 10,
    עשר: 10,
    חצי: 0.5,
    רבע: 0.25
  })
);
const units = new Map(
  Object.entries({
    קג: 'kg',
    קילו: 'kg',
    קילוגרם: 'kg',
    קילוגרמים: 'kg',
    kg: 'kg',
    גרם: 'g',
    גרמים: 'g',
    גר: 'g',
    g: 'g',
    מל: 'ml',
    מיליליטר: 'ml',
    ml: 'ml',
    ל: 'l',
    ליטר: 'l',
    ליטרים: 'l',
    l: 'l',
    יח: 'piece',
    יחידות: 'piece',
    יחידה: 'piece',
    קרטונים: 'package',
    קרטוני: 'package',
    קרטון: 'package',
    בקבוקי: 'package',
    בקבוקים: 'package',
    בקבוק: 'package',
    מארזים: 'package',
    מארז: 'package',
    חבילות: 'package',
    חבילת: 'package',
    חבילה: 'package',
    שישיות: 'package',
    שישיית: 'package',
    שישיה: 'package'
  })
);
const startsItem =
  /^(?:חלב|קולה|ביצים|עגבניות|לחם|תפוחים|תפוחי אדמה|בננות|מלפפונים|פסטה|טונה|גבינה|יוגורט|נייר טואלט|שישיות מים|מים|אורז|חמאה|קוטג[׳']?|שמן|קמח|שמנת|מלח|סוכר|טחינה|דבש|קפה|תה|שוקולד|גבינת|פתיתים|קוסקוס|במבה|ביסלי|רסק עגבניות|מיץ|קוקה|מיונז|קטשופ|קורנפלקס|עדשים)(?:\s|$)/u;
const reference =
  /(?:^|\s)(?:הרגיל(?:ה|ים|ות)?|כרגיל|כמו בפעם שעברה|שקניתי (?:בפעם|בשבוע|שבוע) שעבר[ה]?)(?=\s|$)/u;
function bad(message) {
  throw Object.assign(new TypeError(message), { status: 400 });
}
function word(text) {
  return text
    .normalize('NFKD')
    .replace(/\p{M}|["'׳״]/gu, '')
    .toLowerCase();
}
function amount(text) {
  if (numbers.has(text)) return numbers.get(text);
  if (text === '1/2') return 0.5;
  if (text === '3/4') return 0.75;
  if (text === '1/4') return 0.25;
  return /^\d+(?:[.,]\d{1,3})?$/u.test(text) ? Number(text.replace(',', '.')) : null;
}
function pieces(text) {
  const separated = text.split(/\r?\n|;|(?<!\d),|,(?!\d)/u);
  return separated
    .flatMap((part) => {
      const result = [];
      for (const clause of part.trim().split(/\s+(?=ו\S)/u)) {
        if (!result.length) result.push(clause);
        // In "קילו וחצי עגבניות" the conjunction belongs to the
        // measurement. Keep the original wording in intent.raw.
        else if (/^ו(?:חצי|רבע)\s/u.test(clause) &&
          /^(?:(?:\d+|שני|שתי|שלושה|שלוש)\s+)?(?:קילו|ק["״]?ג|ליטר|ליטרים)$/u.test(result.at(-1)))
          result[result.length - 1] += ' ' + clause;
        else if (startsItem.test(clause.slice(1).replace(/^(?:[0-9]+|שני|שתי|שניים|שתיים|שלוש|שלושה|ארבע|ארבעה|חצי)\s+(?:(?:ליטר|קילו|ק״ג|גרם|חבילות|בקבוקי|בקבוקים)\s+)?/u, ''))) result.push(clause.slice(1));
        else result[result.length - 1] += ' ' + clause;
      }
      return result;
    })
    .map((x) => x.trim())
    .filter(Boolean);
}

export function normalizeStoredIntent(value) {
  const keys = [
    'raw',
    'status',
    'action',
    'condition',
    'reference',
    'approximate',
    'packCount',
    'quantityExplicit',
    'approvedReleaseId',
    'approvalLookup',
    'requirements'
  ];
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !keys.includes(k)) ||
    typeof value.raw !== 'string' ||
    !value.raw.trim() ||
    value.raw.length > 400 ||
    !['open', 'flexible', 'conditional', 'requires_review', 'deferred', 'confirmed'].includes(value.status) ||
    !['add', 'remove', 'suggest'].includes(value.action) ||
    ![null, 'promotion', 'preference', 'other'].includes(value.condition ?? null) ||
    ![null, 'usual'].includes(value.reference ?? null) ||
    ['approximate', 'quantityExplicit'].some(
      (k) => value[k] !== undefined && typeof value[k] !== 'boolean'
    ) ||
    (value.approvedReleaseId != null &&
      (typeof value.approvedReleaseId !== 'string' || !/^[a-f0-9]{64}$/.test(value.approvedReleaseId))) ||
    (value.packCount != null &&
      (!Number.isSafeInteger(value.packCount) || value.packCount < 1 || value.packCount > 999))
  )
    bad('Invalid shopping intent');
  if (value.requirements !== undefined) validateRequirements(value.requirements);
  const lookup = value.approvalLookup == null ? undefined : normalizeSelectionLookup(value.approvalLookup);
  if (lookup && (!value.approvedReleaseId || value.status !== 'confirmed')) bad('Invalid stored approval');
  return {
    ...(lookup && { approvalLookup: lookup }),
    ...(value.requirements !== undefined && { requirements: structuredClone(value.requirements) }),
    raw: value.raw,
    status: value.status,
    action: value.action,
    condition: value.condition ?? null,
    reference: value.reference ?? null,
    approximate: value.approximate ?? false,
    packCount: value.packCount ?? null,
    quantityExplicit: value.quantityExplicit ?? false,
    ...(value.approvedReleaseId != null && { approvedReleaseId: value.approvedReleaseId })
  };
}

function parseLine(raw) {
  if (raw.length > 400) bad('Shopping line exceeds 400 characters');
  let name = normalizePercentText(raw.replace(/^\s*[-•]\s*/u, '')).trim();
  name = name.replace(/^(?:(?:אני |אנחנו )?(?:צריך|צריכה|צריכים|רוצה|רוצים|תביאי?|תקנה|תקני|תוסיף|תוסיפי|להוסיף)(?: לקנות)?|לקנות)(?: בבקשה)?\s+/u, '')
    .replace(/\s+בבקשה$/u, '')
    .replace(/^(\d+(?:[.,]\d+)?)(ק["״]?ג|גרם|מ["״]?ל|ליטר)\s+/u, '$1 $2 ');
  let action = 'add',
    status = 'open',
    condition = null,
    ref = null,
    approximate = false,
    packCount = null;
  if (
    /^(?:תוריד(?:י)?|להוריד|למחוק|להסיר|תסיר(?:י)?|תמחק(?:י)?)\s/u.test(name) ||
    /^בלי\s.+\sבסוף$/u.test(name)
  ) {
    name = name
      .replace(/^(?:תוריד(?:י)?|להוריד|למחוק|להסיר|תסיר(?:י)?|תמחק(?:י)?|בלי)\s+(?:את\s+)?/u, '')
      .replace(/\s+בסוף$/u, '');
    status = 'requires_review';
    action = 'remove';
  } else if (/^(?:משהו ל|תציע|רעיון ל)/u.test(name)) {
    action = 'suggest';
    status = 'requires_review';
  }
  const clause = name.match(/\s+(?:רק\s+)?אם\s+(.+)$/u);
  if (clause) {
    condition = /מבצע|הנחה/u.test(clause[1])
      ? 'promotion'
      : /מועדף|רגיל/u.test(clause[1])
        ? 'preference'
        : 'other';
    name = name.slice(0, clause.index).trim();
    status = 'conditional';
  }
  if (reference.test(name)) {
    ref = 'usual';
    if (!condition) status = 'requires_review';
  }
  if (/(?:^|\s)(?:בערך|כ[-־])(?=\s|\d)/u.test(name)) {
    approximate = true;
    name = name.replace(/(?:^|\s)בערך(?=\s|$)|(?:^|\s)כ[-־](?=\d)/u, ' ').trim();
  }
  name = name.replace(/^שלושת רבעי (?=קילו|ק["״]?ג|ליטר)/u, '3/4 ');
  const words = name.split(/\s+/u);
  let quantity = 1,
    unit = 'piece',
    explicit = false;
  const first = amount(word(words[0]));
  const firstUnit = units.get(word(words[0]));
  if (first !== null && words.length > 1) {
    quantity = first;
    explicit = true;
    words.shift();
    const unitName = word(words[0]);
    if (units.has(unitName)) {
      unit = units.get(unitName);
      if (/^שישי/u.test(unitName)) packCount = 6;
      if (words.length > 1) words.shift();
    }
  } else if (firstUnit && words.length > 1 && ['kg', 'g', 'l', 'ml'].includes(firstUnit)) {
    explicit = true;
    unit = firstUnit;
    words.shift();
  } else {
    const lastUnit = units.get(word(words.at(-1)));
    if (['kg', 'g', 'l', 'ml'].includes(lastUnit) && words.length > 1) {
      const n = amount(word(words.at(-2)));
      // A trailing pack label such as "חלב 3% 1 ליטר" may describe contents.
      // Keep the text for clarification unless this is a loose measurement.
      if (/^(?:עגבניות|מלפפונים|עוף|בשר|תפוחים|בננות|תפוחי אדמה)(?:\s|$)/u.test(name) || approximate) {
        unit = lastUnit;
        quantity = n ?? 1;
        explicit = true;
        words.pop();
        if (n !== null) words.pop();
      }
    }
  }
  if (['kg', 'l'].includes(unit) && words.length > 1 && Number.isInteger(quantity) &&
      ['וחצי', 'ורבע'].includes(words[0])) {
    quantity += words.shift() === 'וחצי' ? 0.5 : 0.25;
  }
  if (
    quantity <= 0 ||
    quantity > 999999 ||
    (['piece', 'package', 'ml', 'g'].includes(unit) && !Number.isInteger(quantity))
  )
    status = 'requires_review';
  name = words.join(' ').trim() || raw;
  return {
    name,
    quantity,
    unit,
    productId: null,
    intent: normalizeStoredIntent({
      raw,
      status,
      action,
      condition,
      reference: ref,
      approximate,
      packCount,
      quantityExplicit: explicit
    })
  };
}

export function parseShoppingText(text) {
  if (typeof text !== 'string' || text.length > 12000) bad('Expected at most 12,000 characters');
  const rows = pieces(text);
  if (rows.length > 100) bad('Use at most 100 lines per preview');
  return { schema_version: 1, source: 'deterministic_local', raw: text, rows: rows.map(parseLine) };
}

// Pass only references explicitly saved by the current shopper, such as
// "הגבינה הרגילה". Candidates still need a fresh catalog lookup and user choice.
export function referenceSuggestions(row, saved = []) {
  if (!row?.intent?.reference || !Array.isArray(saved)) return [];
  const key = word(row.name.trim()).replace(/\s+/gu, ' ');
  return saved
    .filter(
      (entry) =>
        typeof entry?.phrase === 'string' &&
        word(entry.phrase.trim()).replace(/\s+/gu, ' ') === key &&
        typeof entry.productId === 'string' &&
        /^[a-f0-9]{32}$/.test(entry.productId) &&
        typeof entry.releaseId === 'string' &&
        /^[a-f0-9]{64}$/.test(entry.releaseId)
    )
    .map(({ productId, releaseId }) => ({ productId, releaseId, requires_confirmation: true }));
}
