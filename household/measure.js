const strip = (text) =>
  String(text || "").normalize("NFKC").toLowerCase().replace(/["׳״'.]/g, "")
    .trim();
export const weighted = (x) => x?.basis === 1000;
export function sizeOf(q, unit) {
  const u = strip(unit), n = Number(q);
  if (!(n > 0) || !Number.isFinite(n)) return null;
  const units = [
    ["mass", 1000, /^(?:קג|קילוגרם|קילו|kg)$/],
    ["mass", 1, /^(?:ג|גר|גרם|גרמים|g)$/],
    ["volume", 1000, /^(?:ל|ליטר|ליטרים|l)$/],
    ["volume", 1, /^(?:מל|מיליליטר|ml)$/],
    ["count", 1, /^(?:יח|יחידה|יחידות|יחי)$/],
  ];
  const unitInfo = units.find(([, , pattern]) => pattern.test(u));
  if (!unitInfo) return null;
  const amount = Math.round(n * unitInfo[1]);
  return Number.isSafeInteger(amount) && amount > 0
    ? { kind: unitInfo[0], amount }
    : null;
}
const amounts =
  /(?:^|\s)(\d+\/\d+|\d+(?:[.,]\d+)?|חצי|רבע)?\s*(קילוגרמים|קילוגרם|קילו|ק["״']?ג|גרמים|גרם|גר[׳\x27]?|ליטרים|ליטר|מ["״']?ל)(?:\s+(וחצי|ורבע))?(?=\s|$)/u;
export function measureIn(text) {
  const raw = String(text || ""), m = raw.match(amounts);
  if (!m) return null;
  const n = m[1] === "חצי"
    ? .5
    : m[1] === "רבע"
    ? .25
    : m[1]?.includes("/")
    ? m[1].split("/").reduce((a, b) => Number(a) / Number(b))
    : Number((m[1] || "1").replace(",", "."));
  const amount = sizeOf(
    n + (m[3] === "וחצי" ? .5 : m[3] === "ורבע" ? .25 : 0),
    m[2],
  );
  return amount &&
    {
      ...amount,
      name: (raw.slice(0, m.index) + " " + raw.slice(m.index + m[0].length))
        .trim(),
    };
}
const produce = [
  ["tomato", "עגבניות", ["עגבניה", "עגבנייה", "עגבניות"]],
  ["cucumber", "מלפפונים", ["מלפפון", "מלפפונים"]],
  ["banana", "בננות", ["בננה", "בננות"]],
  ["onion", "בצל יבש", ["בצל יבש"]],
  ["carrot", "גזר", ["גזר"]],
  ["pink-lady", "תפוח פינק ליידי", ["תפוח פינק ליידי", "תפוח עץ פינק ליידי"]],
  ["white-potato", "תפוח אדמה לבן בתפזורת", [
    "תפוח אדמה לבן בתפזורת",
    "תפו״א לבן תפזורת",
  ]],
];
const byLabel = new Map(
  produce.flatMap(([id, name, aliases]) =>
    aliases.map((a) => [strip(a), { id: "loose-" + id, name }])
  ),
);
export const looseType = (text) =>
  byLabel.get(strip(text).replace(/\s+(?:בתפזורת|במשקל)$/u, "")) ||
  byLabel.get(strip(text));
export function linePrice(each, qty, basis = 1) {
  return Number.isSafeInteger(each) && each >= 0 && Number.isSafeInteger(qty) &&
      qty >= 0
    ? Math.round(each * qty / basis)
    : null;
}
export function amountLabel(qty, item) {
  return weighted(item)
    ? new Intl.NumberFormat("he-IL", { maximumFractionDigits: 3 }).format(
      qty / 1000,
    ) + " ק״ג"
    : qty === 1
    ? "אריזה אחת"
    : qty + " אריזות";
}
export function sizeLabel(size) {
  if (!size) return "";
  if (size.kind === "count" && size.amount === 1) return "יחידה אחת";
  const large = size.amount >= 1000 && size.kind !== "count";
  const number = new Intl.NumberFormat("he-IL", { maximumFractionDigits: 3 })
    .format(size.amount / (large ? 1000 : 1));
  const unit = size.kind === "mass"
    ? (large ? "ק״ג" : "גרם")
    : size.kind === "volume"
    ? (large ? "ליטר" : "מ״ל")
    : "יחידות";
  return number + " " + unit;
}
// Only use a package form or amount that is printed in the branch catalog.
export function packageInfo(item) {
  const print = [item.name, item.sku].filter(Boolean).join(" ").replace(
    /(\d)\s+ל[׳']?(?=\s|$)/gu,
    "$1 ליטר",
  );
  const multi = /שישיי|שישיה|מארז|\d\s*[x×*]\s*\d/i.test(print);
  const pack = item.pack || "";
  const measure = /לא ידוע|^[-\s]*$/.test(pack) ? null : measureIn(pack);
  let size = item.size;
  if (!size || size.kind === "count") {
    const fallback = size && (!multi || size.amount > 1) ? size : null;
    size = measure || (!multi ? measureIn(print) : null) || fallback;
  }
  const detail = size
    ? sizeLabel(size)
    : /לא ידוע|^[-\s]*$/.test(pack)
    ? ""
    : pack;
  const brand = /^(?:-+|כללי|לא ידוע)$/.test(item.brand || "")
    ? ""
    : item.brand || "";
  return { multi, detail, brand };
}
export function inputQty(value, item) {
  const raw = String(value ?? "").trim().replace(",", ".");
  if (!(weighted(item) ? /^\d{1,3}(?:\.\d{1,3})?$/ : /^\d{1,3}$/).test(raw)) {
    return null;
  }
  const n = Math.round(Number(raw) * (weighted(item) ? 1000 : 1));
  return n > 0 ? n : null;
}
export function replacement(old, qty, next) {
  if (old?.id && next?.id === old.id) return { qty };
  const first = weighted(old)
    ? { kind: "mass", amount: 1 }
    : old?.size || (!old?.sku && measureIn(old?.name || old?.raw));
  const second = weighted(next) ? { kind: "mass", amount: 1 } : next?.size;
  if (first && second && first.kind === second.kind) {
    const target = { kind: first.kind, amount: first.amount * qty };
    const q = Math.ceil(target.amount / second.amount);
    return {
      qty: q,
      target,
      provided: { kind: first.kind, amount: q * second.amount },
    };
  }
  return {
    qty: null,
    target: first && { kind: first.kind, amount: first.amount * qty },
  };
}
