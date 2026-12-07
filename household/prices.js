import { looseType, measureIn, sizeOf, weighted } from "./measure.js";
import { parseLine, rankCandidates } from "../public/optimizer.js";
import { readDailyPrices } from "../hosting/daily-prices.js";

export const familyBranches = ["200004", "100181", "100398"];
const specimenBranches = {
  "200004": "קרפור היפר צפוני",
  "100181": "שופרסל דיל רמז",
  "100398": "שופרסל אקספרס אגמים",
};
export const normalize = (value) =>
  String(value || "").normalize("NFKC")
    .replace(/[\u0591-\u05c7"'׳״’]/gu, "").toLowerCase().replace(/\s+/g, " ")
    .trim();
function searchText(value) {
  return normalize(value).replace(
    /(\d+(?:[.,]\d+)?)\s*(?:אחוז(?:ים)?|%)/gu,
    "$1%",
  )
    .replace(/קילוגר(?:ם|מים)|קילו(?=\s|$)/gu, "קג").replace(/מיליליטר/gu, "מל")
    .replace(/(\d)(?=[א-ת])/gu, "$1 ").replace(/גרמים/gu, "גרם");
}
const getJSON = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw Error("catalog " + res.status);
  return res.json();
};
const departmentRules = [
  ["חלב וביצים", /^(חלב|גבינ|קוטג|ביצים|יוגורט|שמנת|חמאה|לבן |אשל|מעדן)/],
  ["בוקר ומאפים", /^(לחם|לחמני|פית[הו]|פיתה|חלה|קרואסון)/],
  ["חטיפים ומשקאות", /^(במבה|חטיף|ביסלי|שוקולד|מים מינרלי|משקה|מיץ|קולה|בירה)/],
  ["קפואים ובשר", /קפוא|שניצל|עוף|פילה סלמון|בשר טחון/],
  [
    "ניקיון וטיפוח",
    /כביסה|מדיח|אקונומיקה|נייר טואלט|נוזל כלים|טיפוח|סבון|שמפו|חיתול|משחת שיניים/,
  ],
  [
    "מזווה",
    /אורז|קמח|טחינ|פתיתים|ספגטי|קוסקוס|עדשים|חומוס|שימורים|שמן |קפה|סוכר|תבלין/,
  ],
  ["פירות וירקות", /^(עגבני|בננה|מלפפון|בצל|תפוח אדמה|אבוקדו|תפוז)/],
];
export function categoryFor(text) {
  return departmentRules.find(([, r]) => r.test(normalize(text)))?.[0] ||
    "יתר המוצרים";
}

export function makeCatalog(ash, jerusalem, legacy, sample, national = {}) {
  const byId = Object.create(null),
    branches = Object.create(null),
    samples = new Map(sample.map((x) => [x.id, x]));
  const products = [], exact = new Map(), numericAlias = new Map();
  function branch(raw, city) {
    const id = String(raw.id);
    branches[id] = {
      ...raw,
      id,
      city: raw.city || city,
      kind: raw.chain || "",
      name: specimenBranches[id] || raw.name,
      address: raw.address || "",
      date: raw.verifiedAt?.slice(0, 10) || null,
    };
  }
  function product(id, name, qty, unit, brand, cat) {
    if (byId[id]) return byId[id];
    const named = samples.get(id),
      x = {
        ...named,
        id,
        name: named?.name || name,
        sku: name,
        pack: qty && unit ? Number(qty) + " " + unit : unit || "",
        size: /\d\s*[x×*]\s*\d/i.test(name) ? null : sizeOf(qty, unit),
        brand: brand || "",
        cat: named?.cat || cat || categoryFor(name),
        qty: 1,
        prices: Object.create(null),
        reason: named?.reason || "",
      };
    if (x.size?.kind === "count" && !/\d\s*[x×*]\s*\d/i.test(name)) {
      const printed = measureIn(name);
      if (printed) x.size = { kind: printed.kind, amount: printed.amount };
    }
    x.terms = searchText([x.name, x.sku, x.brand, x.pack].join(" "));
    byId[id] = x;
    products.push(x);
    return x;
  }
  function addPrice(x, sid, cents) {
    const b = branches[sid];
    if (
      b && !b.unavailable && b.date && Number.isSafeInteger(cents) && cents > 0
    ) x.prices[sid] = cents;
  }
  for (const b of ash.stores) branch(b, "אשקלון");
  for (const b of jerusalem.stores) branch(b, "ירושלים");
  for (const b of legacy.stores) {
    branch(
      {
        ...b,
        priceSource: "snapshot",
        verifiedAt: b.verifiedAt || legacy.capturedOn,
      },
      legacy.city || "ירושלים",
    );
  }
  for (const [id, name, qty, unit, brand, quotes] of ash.rows) {
    const x = product(String(id), name, qty, unit, brand);
    if (id.startsWith("7290027600007-")) numericAlias.set(id.slice(14), id);
    for (const [sid, cents] of quotes) addPrice(x, String(sid), cents);
  }
  for (const dataset of [jerusalem, legacy]) {
    for (const p of dataset.products) {
      const id = numericAlias.get(p.barcode) || String(p.barcode);
      const x = product(
        id,
        p.name,
        p.quantity,
        p.unit,
        p.manufacturer,
        p.category,
      );
      for (const q of dataset.prices[p.barcode] || []) {
        addPrice(x, String(q.storeId), Math.round(q.price * 100));
      }
    }
  }
  for (const data of [ash, jerusalem]) {
    for (const [code, sourceName, , , brand, quotes] of data.weights || []) {
      for (const [sid, cents, , label = sourceName] of quotes) {
        const loose = looseType(label), id = loose?.id || "kg-" + code;
        const x = product(
          id,
          loose?.name || label,
          1,
          "קילוגרם",
          brand,
          loose ? "פירות וירקות" : categoryFor(label),
        );
        x.basis = 1000;
        x.qty = 1000;
        x.size = null;
        x.pack = "במשקל · מחיר לק״ג";
        x.offers ||= {};
        if (!x.offers[sid] || cents < x.offers[sid].cents) {
          addPrice(x, String(sid), cents);
          if (x.prices[sid] === cents) {
            x.offers[sid] = { code, name: label, cents };
          }
        }
        if (!x.terms.includes(searchText(label))) {
          x.terms += " " + searchText(label);
        }
      }
    }
  }
  // Keep existing branch IDs on devices that already saved the pilot.
  const official = new Map(), branchAliases = new Map();
  for (const b of Object.values(branches)) {
    const match = /^PriceFull(\d+)-(\d+)-(\d+)-/i.exec(b.file || "");
    if (match) official.set([match[1], Number(match[2]), Number(match[3])].join("|"), b);
  }
  for (const raw of national.directory || []) {
    const [, sub, number] = raw.key.split("|");
    let candidate = official.get([raw.gln, Number(sub), Number(number)].join("|"));
    // Early Ashkelon records with a rejected price file still have the importer's
    // retailer-prefixed ID. Require the official outlet name and address as well.
    if (!candidate && raw.uniqueStore && raw.gln === "7290055700007" && raw.city === "אשקלון") {
      const pilot = branches[String(200000 + Number(number))];
      if (pilot?.unavailable && normalize(pilot.name) === normalize(raw.label) &&
          normalize(pilot.address) === normalize(raw.address + ", " + raw.city)) candidate = pilot;
    }
    const existing = candidate?.city === raw.city ? candidate : null;
    const id = existing?.id || raw.id;
    if (existing) branchAliases.set(raw.id, id);
    for (const alternate of raw.alternateIds || []) branchAliases.set(alternate,id);
    const store = branches[id] || { ...raw, kind:raw.chain };
    Object.assign(store, {id, key:raw.key, gln:raw.gln, national:true, fileStamp:raw.fileStamp, uniqueStore:raw.uniqueStore, label:raw.label});
    branches[id] = store;
    const data = national.quotes?.get(raw.key);
    if (!data || (existing && (data.partial || data.date < (existing.date || "")))) continue;
    if (existing) {
      for (const item of products) {
        delete item.prices[id];
        if (item.offers) delete item.offers[id];
      }
    }
    Object.assign(store, {date:data.date, quoteSource:data.source, quoteStamp:data.stamp,
      fullBackup:data.fullBackup, quoteRows:data.rows.length, partial:data.partial, offline:data.offline, quoteChecked:data.checkedAt,
      changeOnly:data.changeOnly, unavailable:false});
    for (const [code, label, qty, unit, maker, cents, weight] of data.rows) {
      const loose = weight && looseType(label);
      const x = product(weight ? loose?.id || "kg-" + code : code,
        loose?.name || label, qty, unit, maker, loose ? "פירות וירקות" : null);
      // Chains can publish different Hebrew names for the same package.
      const alias = normalize(label), terms = searchText(label), prior = exact.get(alias);
      exact.set(alias, prior === undefined || prior === x.id ? x.id : null);
      if (!x.terms.includes(terms)) x.terms += " " + terms;
      if (weight) {
        x.basis = x.qty = 1000;
        x.size = null;
        x.pack = "במשקל · מחיר לק״ג";
        x.offers ||= {};
        if (x.offers[id]?.cents <= cents) continue;
        x.offers[id] = {code, name:label, cents};
      }
      addPrice(x, id, cents);
    }
  }
  for (const x of sample) {
    if (!byId[x.id]) {
      byId[x.id] = {
        ...x,
        sku: "",
        pack: "",
        prices: {},
        terms: normalize(x.name),
      };
    }
  }
  for (const x of Object.values(byId)) {
    if (x.id.startsWith("request-")) continue;
    for (
      const k of new Set([normalize(x.name), normalize(x.sku)].filter(Boolean))
    ) {
      const previous = exact.get(k);
      exact.set(k, previous === undefined || previous === x.id ? x.id : null);
    }
  }
  function find(query) {
    const v = String(query).trim();
    return byId[v] || byId[looseType(v)?.id] || byId[numericAlias.get(v)] ||
      byId[exact.get(normalize(v))] || null;
  }
  function search(query, selected = [], exclusive = false) {
    const q = searchText(query), words = q.split(" ").filter(Boolean);
    const direct = find(query);
    const available = (x) =>
      selected.some((id) => Number.isInteger(x.prices[id]));
    if (direct && /^[\d-]+$/.test(q)) {
      return !exclusive || available(direct) ? [direct] : [];
    }
    let candidates = products.filter((x) =>
      (!exclusive || available(x)) && words.every((s) => x.terms.includes(s))
    );
    if (!words.length) {
      return (selected.length ? candidates.filter(available) : candidates)
        .slice(0, 12);
    }
    if (!candidates.length && words.length > 2) {
      const minimum = Math.max(2, Math.ceil(words.length * 0.65));
      candidates = products.filter((x) =>
        (!exclusive || available(x)) && x.terms.includes(words[0]) &&
        words.filter((w) => x.terms.includes(w)).length >= minimum
      );
    }
    const ranked = rankCandidates(
      query,
      candidates.map((x) => ({ item: x, name: x.name, local: available(x) })),
    ).slice(0, 32).map((c) => c.item);
    return direct && (!exclusive || available(direct))
      ? [direct, ...ranked.filter((x) => x.id !== direct.id)]
      : ranked;
  }
  return {
    byId,
    branches: Object.values(branches),
    stores: branches,
    products,
    branchAliases,
    sample: sample.map((x) => ({
      ...byId[x.id],
      qty: x.qty,
      common: x.common,
    })),
    find,
    search,
    numericAlias,
  };
}
export async function openCatalog() {
  const [bundled, jerusalem, legacy, sample] = await Promise.all([
    getJSON("/ashkelon.json"),
    getJSON("/shufersal.json"),
    getJSON("/catalog.json"),
    getJSON("/household/family.json"),
  ]);
  let ash = bundled;
  const build = national => makeCatalog(ash, jerusalem, legacy, sample, national);
  const initial = build();
  return {
    initial,
    build,
    refresh: async () => {
      ash = await readDailyPrices(() => Promise.resolve(bundled));
    },
  };
}
export function parseRequest(raw, catalog, custom = {}, aliases = {}) {
  const text = String(raw).trim();
  const measure = measureIn(text),
    commodity = measure?.kind === "mass" && catalog.find(measure.name);
  if (weighted(commodity) && measure.amount <= 999999) {
    return {
      raw: text,
      name: measure.name,
      qty: measure.amount,
      basis: 1000,
      id: commodity.id,
      verified: true,
      cat: commodity.cat,
    };
  }
  const leading = text.match(/^(\d{1,3})\s*[×x]\s*(.+)$/ui);
  const parsed = leading
    ? { qty: Number(leading[1]), name: leading[2] }
    : parseLine(text);
  const name = parsed.name.trim(), q = Math.max(1, Math.min(999, parsed.qty));
  const confirmed = Object.hasOwn(aliases, normalize(name))
    ? catalog.byId[aliases[normalize(name)]]
    : null;
  const candidate = confirmed || catalog.find(name) ||
    Object.values(custom).find((x) => normalize(x.name) === normalize(name));
  const item = weighted(candidate) && !measure ? null : candidate;
  return {
    raw: text,
    name,
    qty: weighted(item) ? q * 1000 : q,
    ...(weighted(item) ? { basis: 1000 } : {}),
    id: item?.id || null,
    verified: !!item && Object.keys(item.prices || {}).length > 0,
    cat: item?.cat || categoryFor(name),
  };
}
export function priceWindow(stores) {
  const dates = [...new Set(stores.map((x) => x?.date).filter(Boolean))].sort();
  if (!dates.length) return "מועד מחירון לא ידוע";
  const format = (d) =>
    d.slice(8, 10) + "." + d.slice(5, 7) + "." + d.slice(0, 4);
  return dates.length === 1
    ? format(dates[0])
    : format(dates[0]) + " – " + format(dates.at(-1));
}
const photos = new Map();
export async function productPhoto(code) {
  if (!/^\d{8,14}$/.test(code)) return null;
  if (photos.has(code)) return photos.get(code);
  const task = (async () => {
    const r = await fetch(
      "https://world.openfoodfacts.org/api/v2/product/" + code +
        ".json?fields=code,image_front_small_url,image_small_url",
      {
        credentials: "omit",
        referrerPolicy: "no-referrer",
        signal: AbortSignal.timeout(4500),
      },
    );
    if (r.status === 404) return null;
    if (!r.ok) throw Error("photo");
    const data = await r.json(), p = data.product;
    if (String(p?.code) !== code) return null;
    const src = p.image_front_small_url || p.image_small_url;
    if (!src) return null;
    const url = new URL(src);
    return url.protocol === "https:" &&
        url.hostname === "images.openfoodfacts.org"
      ? url.href
      : null;
  })();
  photos.set(code, task);
  try {
    return await task;
  } catch {
    photos.delete(code);
    return null;
  }
}
