// Pure logic (no DOM) — runs in the browser and in Node tests.

/**
 * items: [{ name, qty, barcodes: string[] }]
 * pricesByBarcode: { [barcode]: [{ storeId:number, price:number, date:string }] }
 * Returns table[itemIndex] = { [storeId]: { unit, cost, barcode, date } }
 * maxAgeDays = 0 means "no age limit".
 */
export function buildTable(items, pricesByBarcode, storeIds, maxAgeDays = 0, now = Date.now()) {
  const allowed = new Set(storeIds.map(Number));
  const maxAgeMs = maxAgeDays > 0 ? maxAgeDays * 86400000 : Infinity;
  return items.map((it) => {
    const row = {};
    for (const bc of it.barcodes) {
      for (const p of pricesByBarcode[bc] || []) {
        const sid = Number(p.storeId);
        if (!allowed.has(sid)) continue;
        const t = Date.parse(p.verifiedAt || p.date);
        if (maxAgeDays > 0 && (!Number.isFinite(t) || now - t > maxAgeMs)) continue; // stale price
        if (!Number.isFinite(p.price) || p.price <= 0) continue;
        if (!row[sid] || p.price < row[sid].unit || (p.price === row[sid].unit && p.date > row[sid].date)) {
          row[sid] = { unit: p.price, cost: p.price * (it.qty || 1), barcode: bc, date: p.date, verifiedAt: p.verifiedAt };
        }
      }
    }
    return row;
  });
}

// Assignments refer to the same input rows and quantities in both plans.
export function basketSaving(single, plan, requestedCount) {
  if (plan.assign.length !== requestedCount || single.assign.length !== requestedCount) return null;
  const identical = plan.assign.every((item, index) => item && item.barcode === single.assign[index]?.barcode);
  return identical ? Math.round((single.total - plan.total) * 100) / 100 : null;
}

function* combos(arr, k, start = 0, cur = []) {
  if (cur.length === k) { yield cur.slice(); return; }
  for (let i = start; i < arr.length; i++) {
    cur.push(arr[i]);
    yield* combos(arr, k, i + 1, cur);
    cur.pop();
  }
}

function evaluate(table, subset) {
  const assign = [];
  let total = 0, missing = 0;
  const used = new Set();
  table.forEach((row, idx) => {
    let best = null, bestSid = null;
    for (const sid of subset) {
      const c = row[sid];
      if (c && (best === null || c.cost < best.cost - 1e-9 || (Math.abs(c.cost - best.cost) < 1e-9 && c.date > best.date))) { best = c; bestSid = sid; }
    }
    if (best) { assign[idx] = { storeId: bestSid, ...best }; total += best.cost; used.add(bestSid); }
    else { assign[idx] = null; missing++; }
  });
  return { subset, assign, total, missing, usedStores: [...used] };
}

const better = (a, b) => a.missing < b.missing || (a.missing === b.missing && a.total < b.total - 1e-9);

/**
 * With many stores the number of combinations explodes (C(80,4) ≈ 1.6M), so keep only stores
 * that can matter: the best all-round single stores and the cheapest few stores for each item.
 */
export function shortlist(table, ids, cap = 22) {
  if (ids.length <= cap) return ids;
  const score = new Map(ids.map((id) => [id, 0]));
  const idSet = new Set(ids);
  const singles = ids.map((sid) => evaluate(table, [sid])).sort((a, b) => (better(a, b) ? -1 : 1));
  singles.slice(0, 8).forEach((s, i) => score.set(s.subset[0], score.get(s.subset[0]) + 100 - i));
  for (const row of table) {
    Object.entries(row).filter(([sid]) => idSet.has(+sid)).sort((a, b) => a[1].cost - b[1].cost).slice(0, 3)
      .forEach(([sid], i) => score.set(+sid, score.get(+sid) + 3 - i));
  }
  return [...score].sort((a, b) => b[1] - a[1]).slice(0, cap).map(([id]) => id);
}

/**
 * Best plan for every number of stores 1..maxStores, plus a recommended one.
 * extraStoreCost = what an additional stop is worth to you (₪): the first store is free,
 * each additional store adds this penalty when choosing the recommended plan.
 */
export function optimize(items, table, storeIds, maxStores = 3, extraStoreCost = 15) {
  const withData = storeIds.map(Number).filter((sid) => table.some((r) => r[sid]));
  const ids = shortlist(table, withData);
  const k = Math.min(maxStores, ids.length);
  const plans = [];
  for (let n = 1; n <= k; n++) {
    let best = null;
    for (const subset of combos(ids, n)) {
      const ev = evaluate(table, subset);
      if (ev.usedStores.length !== n) continue;            // a real n-store plan
      if (!best || better(ev, best)) best = ev;
    }
    if (best) plans.push({ n, ...best, effective: best.total + extraStoreCost * (n - 1) });
  }
  if (!plans.length) return { plans: [], recommended: null, singleBest: null };
  const recommended = plans.reduce((a, b) =>
    b.missing < a.missing || (b.missing === a.missing && b.effective < a.effective - 1e-9) ? b : a);
  return { plans, recommended, singleBest: plans[0] };
}

const UNIT = String.raw`(?:%|(?:גר|גרם|ג'|ק"ג|ק״ג|קג|קילו|מ"ל|מ״ל|מל|ל'|ליטר)(?=\s|$))`;
const STARTS_WITH_SIZE = new RegExp(String.raw`^\d+(?:[.,]\d+)?\s*${UNIT}`, 'u');

/** "2 חלב 3%" / "חלב 3% x2" / "- לחם" / "1. ביצים" -> { qty, name } */
export function parseLine(line) {
  let s = String(line).trim().replace(/^(?:[-–•*·▪☐✓✔]|\[[ xX✓]?\]|\d+[.)])\s+/u, '').trim();
  let qty = 1;
  let m = s.match(/^(\d{1,3})\s*(?:[xX×]|יח['׳]?|יחידות)?\s+(.+)$/u);
  if (m && !STARTS_WITH_SIZE.test(s)) { qty = +m[1]; s = m[2]; }
  else {
    m = s.match(/^(.+?)\s*(?:[xX×*])\s*(\d{1,3})$/u);
    if (m) { s = m[1]; qty = +m[2]; }
  }
  return { qty: Math.max(1, qty), name: s.trim() };
}

const tokens = (s) => String(s || '').toLowerCase().replace(/["'׳״*.,()\[\]!]/g, ' ').split(/[\s/+\-]+/).filter(Boolean);

/**
 * Order search results so the thing the user most likely meant comes first.
 * "ביצים" should prefer "12 ביצים L" over "אטריות ביצים"; promo bundles sink.
 */
export function rankCandidates(query, cands) {
  const q = tokens(query);
  const scored = cands.map((c, i) => {
    const t = tokens(c.name);
    const words = t.filter((w) => !/^\d/.test(w));
    let s = 0;
    for (const w of q) s += t.some((x) => x === w) ? 100 : t.some((x) => x.includes(w)) ? 70 : 0;
    if (q[0] && words[0] && (words[0] === q[0] || words[0].startsWith(q[0]))) s += 60;   // it IS the thing, not "X made with it"
    if (c.local) s += 30;                                                             // sold in one of the user's stores
    if (/\+|מתנה|מארז|חינם/.test(c.name || '')) s -= 40;                              // promo bundles
    s -= 4 * Math.max(0, words.length - q.length);                                    // fewer extra words = closer match
    return { c, s, i };
  });
  return scored.sort((a, b) => b.s - a.s || a.i - b.i).map((x) => x.c);
}

/** Distance in km between {lat,lon} points. */
export function haversine(a, b) {
  const R = 6371, rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
