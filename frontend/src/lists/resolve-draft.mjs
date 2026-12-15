import { comparableContent, reportedSize } from '../../../sdk/catalog-requirements.mjs';
import { chooseNeed } from '../../../sdk/shopping-choices.mjs';

const normalize = (value) =>
  String(value ?? '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[׳״"']|\p{M}/gu, '')
    .replace(/(\d)\s+%/gu, '$1%')
    .replace(/(\d),(?=\d)/gu, '$1.')
    .replace(/[^\p{L}\d%.]+/gu, ' ')
    .replace(/\.(?!\d)/gu, ' ')
    .trim();
const measurement = /(?:^|\s)(\d+(?:\.\d+)?)\s*(גרם|גר|ג|קילו|קג|ליטר|מל|ml|kg|g|l)(?=\s|$)/u;
const sensitive =
  /(?:^| )(?:ללא|בלי|דל|רגיש|אלרגיה|אלרגני|נטול|כשר|פרווה|בהכשר|טבעוני|גלוטן|לקטוז|מועדף|עד|במקום|אם|או|למעט|לא|משהו|כלשהו|הרגיל)(?: |$)/u;
const incidental =
  /(?:^| )(?:בטעם|למאור|נרות|להדלקה|פורצלן|מרכך|מתקן|מקציף|בתוספת|תחליף|מילוי|במילוי|ללא|ספריי|תרסיס|כוסיות|תחליב|שמפו|סבון|צעצוע|כף)(?: |$)/u;
const grocery =
  /(?:^| )(?:חלב|קוטג|גבינה|יוגורט|שמנת|חמאה|שמן|אורז|סוכר|מלח|פסטה|טחינה|טונה|קפה|במבה|ביסלי|קמח|תה|שוקולד|ממרח|דבש|מיונז|קטשופ|עדשים|רסק|פתיתים|קוסקוס|קורנפלקס|קוקה|מים|לחם|ביצים|חומוס|חומץ|מיץ|מקרוני|ספגטי|קינואה|שעועית|אפונה|שיבולת|קוואקר|קרקרים|שקדים|שמרים|שוקו|קקאו|ריבה|ריבת|קינמון|פלפל|תירס|סרדינים|פירורי|חטיף|קולה|מוצרלה|נייר|טיטולים|סבון|שמפו)(?: |$)/u;
const general = /^(גבינה|שמן|משהו|שתייה|קפה|תה|שוקולד|ממרח|מים|חטיף|נייר|חלב|לחם|ביצים)$/u;

function requestFor(need) {
  const measured = ['g', 'kg', 'l', 'ml'].includes(need.unit);
  const text =
    normalize(need.name).replace(/\s+של\s+/gu, ' ') + (measured ? ' ' + need.quantity + ' ' + need.unit : '');
  const intent = need.intent;
  if (
    intent?.action !== 'add' ||
    intent.status !== 'open' ||
    intent.condition ||
    intent.reference ||
    intent.approximate ||
    intent.packCount ||
    intent.requirements ||
    need.productId ||
    need.note ||
    need.requirements ||
    !(need.quantity > 0) ||
    (!measured && (!['piece', 'package'].includes(need.unit) || !Number.isSafeInteger(need.quantity))) ||
    !grocery.test(text) ||
    general.test(text) ||
    sensitive.test(text) ||
    text.length > 80 ||
    /[@:;/+]|\d{6}/u.test(need.name)
  )
    return null;
  const size = text.match(measurement);
  const query = text.replace(measurement, '').trim();
  if (!query || (measured && !size) || /(?:^| )\d+(?:\.\d+)?(?: |$)/u.test(query)) return null;
  const content = size && comparableContent({ quantity: size[1], quantity_unit: size[2] });
  if (size && !content) return null;
  return { text: measured ? query : text, tokens: query.split(' '), size: content, measured };
}

function packages(request, product) {
  if (!request.size) return 1;
  const content = comparableContent(product);
  if (!content || content.unit !== request.size.unit) return 0;
  const count = request.size.quantity / content.quantity;
  return Number.isSafeInteger(count) && count > 0 && count <= (request.measured ? 12 : 1) ? count : 0;
}

function matches(request, product) {
  const title = normalize(product.name);
  if (
    product.weighted !== false ||
    !title ||
    (incidental.test(title) && !incidental.test(request.text)) ||
    /\d\s*[x×*]\s*\d|מארז|שישיי?ה/u.test(product.name)
  )
    return false;
  const words = title.split(' ');
  const maker = normalize(product.manufacturer).split(' ');
  if (!request.tokens.every((token) => words.includes(token) || (!grocery.test(token) && maker.includes(token))))
    return false;
  const first = request.tokens.find((t) => grocery.test(t));
  if (
    !first ||
    words.indexOf(first) > 1 ||
    (words[0] !== first && !maker.includes(words[0]) && !request.tokens.includes(words[0]))
  )
    return false;
  if (request.tokens.some((t) => t.endsWith('%')) && words.filter((t) => t.endsWith('%')).length !== 1)
    return false;
  if (!request.tokens.includes('מיקס') && words.includes('מיקס')) return false;
  // Retailers use the same words for whole chickpeas and prepared hummus.
  // A short title or a misspelled dip label cannot establish which one it is.
  if (first === 'חומוס' && request.tokens.some(t => /^גרגי?רים$/u.test(t)) &&
      !request.tokens.some(t => /^(?:בטבילה|לטבילה|מטבל|ממרח|סלט)$/u.test(t)) &&
      !words.some(t => /^(?:יבש|יבשים|מבושלים|קפואים|בשימורים)$/u.test(t))) return false;
  // Added ingredients and mixed varieties need explicit shopper intent.
  const extras = /^ו?(?:אדומה|שחורה|גזר|תפוח|אננס|מנגו|אגו(?:ז.*)?|שקד(?:ים)?|בוטנים|קרמל|עוגיות|פיס(?:ט.*)?|צימוקים|תערובת|מעורב|משולב|נטול|(?:בת?|ל)טבילה.*|מטבל|ממרח|סלט)$/u;
  if (words.some(word => extras.test(word) && !request.tokens.includes(word) && !request.tokens.includes(word.replace(/^ו/u, "")))) return false;
  return packages(request, product) > 0;
}

async function bounded(rows, fn) {
  const result = [];
  for (let start = 0; start < rows.length; start += 2)
    result.push(...(await Promise.all(rows.slice(start, start + 2).map(fn))));
  return result;
}

// Suggestions use a single release. They carry no approval until the shopper
// accepts the preview. A retailer's local identifier stays local to that store.
export async function proposeDraft(needs, catalog, regions, selected, signal, preferred = [], excluded = [], review) {
  const queries = needs.map(requestFor);
  if (!queries.some(Boolean) || !regions.length || needs.length > 50) return [];
  const get = async (input) => {
    signal?.throwIfAborted();
    const result = await catalog(input, { signal });
    if (result.delivery?.mode === 'cached') throw Error('cached');
    return result;
  };
  const directory = await get({ operation: 'stores', regions, limit: 100 });
  const release = directory.release_id;
  const stores = directory.stores
    .map((s) => s.id)
    .filter((id) => id && !excluded.includes(id) && (!selected.length || selected.includes(id)));
  if (!stores.length || stores.length > 12 || !release) return [];
  const scoped = async (input) => {
    const value = await get({ ...input, regions });
    if (value.release_id !== release) throw Error('release_changed');
    return value;
  };
  const unique = new Map(queries.filter(Boolean).map((q) => [JSON.stringify(q), q]));
  const lists = await bounded([...unique.values()], async (query) => {
    if (!query) return [];
    const result = await scoped({ operation: 'discover', text: query.text, limit: 60 });
    return result.candidates
      .filter(
        (c) =>
          c.eligible_for_selection &&
          matches(query, c.product) &&
          (!c.product.store_id || stores.includes(c.product.store_id)),
      )
      .map((c) => c.product)
      .sort((a, b) => Number(preferred.includes(b.id)) - Number(preferred.includes(a.id)))
      .slice(0, 12);
  });
  const byQuery = new Map([...unique.keys()].map((key, i) => [key, lists[i]]));
  let options = queries.map((query) => (query ? byQuery.get(JSON.stringify(query)) : []));
  const products = [...new Set(options.flat().map((p) => p.id))];
  const offers = new Map();
  const costs = new Map();
  for (let i = 0; i < products.length; i += 40) {
    const result = await scoped({
      operation: 'basket',
      store_ids: stores,
      lines: products.slice(i, i + 40).map((product_id) => ({ product_id, quantity: 1, unit: 'package' })),
    });
    for (const line of result.lines) {
      const fresh = stores.filter((id) => {
        const cell = line.stores[id];
        return (
          cell?.price_status === 'listed' &&
          cell.freshness?.status === 'fresh' &&
          !cell.source?.retained &&
          Number.isSafeInteger(cell.line_total_cents) &&
          cell.line_total_cents > 0
        );
      });
      if (fresh.length) {
        offers.set(line.product_id, fresh);
        costs.set(line.product_id, Math.min(...fresh.map(id => line.stores[id].line_total_cents)));
      }
    }
  }
  const constraints = needs.map(() => new Map());
  if (review) {
    const checks = options.flatMap((list, index) =>
      list.filter(p => offers.has(p.id)).map(product => ({ ...needs[index], productId: product.id, index })));
    if (checks.length) {
      const rows = await review(checks, release);
      signal?.throwIfAborted();
      checks.forEach(({ productId, index }, i) => {
        if (rows[i]?.productId === productId) constraints[index].set(productId, rows[i].requirements ?? {});
      });
    }
    options = options.map((list, i) => list.filter(p => constraints[i].has(p.id)));
  }
  const coverage = new Map(
    stores.map((id) => [id, options.filter((list) => list.some((p) => offers.get(p.id)?.includes(id))).length]),
  );
  return options.map((list, index) => {
    const score = (p) =>
      Math.max(...offers.get(p.id).map((id) => coverage.get(id))) +
      (preferred.includes(p.id) ? needs.length + 1 : 0);
    const quote = p => queries[index].measured ? costs.get(p.id) * packages(queries[index], p) : 0;
    const product = list.filter((p) => offers.has(p.id)).sort((a, b) =>
      score(b) - score(a) || quote(a) - quote(b))[0];
    if (!product) return null;
    const declared = reportedSize(product);
    const size = declared?.unit === 'יחידות' && measurement.test(normalize(product.name)) ? null : declared;
    const count = packages(queries[index], product);
    return {
      product,
      release,
      regions,
      requirements: constraints[index].get(product.id) ?? {},
      count,
      pricedStores: offers.get(product.id),
      label: [count > 1 ? count + ' × ' + product.name : product.name, size && size.quantity + ' ' + size.unit].filter(Boolean).join(' · '),
    };
  });
}

export async function approveDraft(needs, proposals, catalog, signal) {
  return bounded(needs, async (need) => {
    const proposal = proposals.get(need.id);
    if (!proposal) return need;
    const { product, release, regions } = proposal;
    const lookup = { product_id: product.id, regions };
    const result = await catalog(
      {
        operation: 'resolve_intent',
        lookup,
        requirements: proposal.requirements ?? {},
        approval: { product_id: product.id, release_id: release },
      },
      { signal },
    );
    if (
      result.release_id !== release ||
      result.selected_product_id !== product.id ||
      result.delivery?.mode === 'cached'
    )
      throw Error('release_changed');
    const request = requestFor(need);
    if (!request || !matches(request, product) || packages(request, product) !== proposal.count)
      throw Error('draft_changed');
    const quantity = request.measured ? proposal.count : need.quantity;
    const selected = chooseNeed({ ...need, name: product.name, quantity, unit: 'package' }, 'select', result);
    return { ...selected, approval: { lookup, releaseId: release }, requirements: selected.intent.requirements };
  });
}
