import { sizeLabel, sizeOf, weighted } from "./measure.js";
import { categoryFor } from "./prices.js";

const productPrefix = "serving-";
const safeId = /^[0-9a-f]{32}$/;
export const servingProduct = (x) => Boolean(x?.serving && safeId.test(x.serving.id));
export const releaseKey = (result) => result.release_id || result.generated_at;

export function productFromServing(row, release) {
  const count = row.quantity_in_package_raw ? null : Number(row.quantity_in_package);
  const units = Number.isSafeInteger(count) && count > 0 ? count : null;
  const size = row.weighted === false && units === 1 ? sizeOf(row.quantity, row.quantity_unit) : null;
  const pack = row.weighted === true ? "במשקל · מחיר לק״ג"
    : units > 1 ? "מארז · " + units + " יחידות" : sizeLabel(size);
  return {
    id: productPrefix + row.id, name: row.name, sku: row.name,
    cat: categoryFor(row.name), brand: row.manufacturer, prices: {},
    pack,
    qty: row.weighted === true ? 1000 : 1,
    ...(row.weighted === true ? { basis: 1000 } : {}),
    ...(size && { size }),
    serving: { id: row.id, release, gtin: row.gtin, retailer: row.retailer,
      localCode: row.local_code, weighted: row.weighted, units, storeId: row.store_id },
  };
}

export function requestLine(x, qty, release) {
  if (!servingProduct(x) || x.serving.release !== release ||
      !Number.isSafeInteger(qty) || qty <= 0 || qty > 999999) return null;
  return { product_id: x.serving.id, quantity: weighted(x) ? String(qty / 1000) : qty,
    unit: weighted(x) ? "kg" : "package" };
}

export function createServingClient(fetcher = fetch, now = Date.now) {
  const memo = new Map();
  const inFlight = new Map();
  const received = new WeakMap();
  let generation = 0;
  function read(request) {
    const key = JSON.stringify(request);
    const cached = memo.get(key);
    if (cached?.until > now()) return Promise.resolve(cached.data);
    if (inFlight.has(key)) return inFlight.get(key);
    const current = generation;
    const pending = (async () => {
      const response = await fetcher("/api/serving/v1", {
        method: "POST", mode: "same-origin", credentials: "omit",
        cache: "no-store", redirect: "error", referrerPolicy: "no-referrer",
        headers: { "content-type": "application/json" }, body: key,
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) throw Error("Serving unavailable");
      const data = await response.json();
      if (data.schema_version !== 1 || !Number.isFinite(Date.parse(data.generated_at))) {
        throw Error("Serving version mismatch");
      }
      received.set(data, now());
      if (current === generation) {
        if (memo.size >= 32) memo.delete(memo.keys().next().value);
        const ttl = request.operation === "basket" ? 60_000 : 300_000;
        // The nearest known expiry can invalidate a cached quote sooner.
        const at = Date.parse(data.at);
        const lifetime = (data.lines || []).reduce((earliest, line) =>
          Object.values(line.stores).reduce((bound, cell) =>
            cell.promotions.reduce((stop, promo) =>
              Math.min(stop, Date.parse(promo.ends_at) - at || Infinity), bound), earliest), ttl);
        memo.set(key, { data, until: now() + Math.max(0, lifetime) });
      }
      return data;
    })().finally(() => { if (inFlight.get(key) === pending) inFlight.delete(key); });
    inFlight.set(key, pending);
    return pending;
  }
  return {
    read,
    receivedAt: (data) => received.get(data),
    clear() { generation++; memo.clear(); inFlight.clear(); },
  };
}

export function checkoutCell(cell, clubIds = [], now = Date.now(), quotedAt, thresholds) {
  if (cell?.price_status !== "listed" ||
      !Number.isSafeInteger(cell.line_total_cents) || cell.line_total_cents < 0 ||
      !Number.isSafeInteger(cell.price_cents) || cell.price_cents <= 0) return null;
  const timestamp = Date.parse(cell.freshness?.source_timestamp);
  const age = (now - timestamp) / 3_600_000;
  const status = thresholds && Number.isFinite(age)
    ? age < -thresholds.future_tolerance_minutes / 60 ? "future"
      : age <= thresholds.fresh_hours ? "fresh"
      : age <= thresholds.stale_hours ? "aging" : "stale"
    : cell.freshness?.status;
  if (status === "future") return null;
  const promoAge = (now - Date.parse(cell.promotion_freshness?.source_timestamp)) / 3_600_000;
  const freshPromotion = !thresholds ||
    Number.isFinite(promoAge) && promoAge <= thresholds.fresh_hours && promoAge >= -thresholds.future_tolerance_minutes / 60;
  const promotion = status === "fresh" && freshPromotion && (cell.promotions || []).filter((o) =>
    !o.minimum_basket_cents &&
    (o.eligibility === "eligible" || o.eligibility === "club_quote" && clubIds.includes(o.club_id)) &&
    Number.isSafeInteger(o.offer_total_cents) && o.offer_total_cents >= 0 &&
    o.offer_total_cents < cell.line_total_cents &&
    (!quotedAt || now < Date.parse(o.ends_at))
  ).sort((a, b) => a.offer_total_cents - b.offer_total_cents)[0];
  return {
    each: cell.price_cents, sum: promotion?.offer_total_cents ?? cell.line_total_cents,
    shelfSum: cell.line_total_cents, promotion: promotion || null,
    freshness: status || "unknown", priceDate: cell.freshness?.source_timestamp || null,
  };
}
