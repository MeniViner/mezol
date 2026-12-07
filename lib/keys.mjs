// Price-IL access with fallbacks. Order for every request:
//   1. no key      — 20 requests/minute per server IP, does NOT count against any monthly quota
//   2. the signed-in user's own key (free plan: 5,000 requests/month per account)
//   3. shared keys from PRICEIL_API_KEYS, in order
// A source that is at its per-minute capacity, rate-limited (429) or rejected (401/403) is skipped.
const WINDOW = 60_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const mask = (k) => (k ? (k.length > 8 ? k.slice(0, 4) + '…' + k.slice(-3) : '…' + k.slice(-2)) : '');

class Slot {
  constructor(key, label, limit) { Object.assign(this, { key, label, limit, stamps: [], coolUntil: 0, strikes: 0, disabled: false, used: 0, lastError: null }); }
  trim(now) { while (this.stamps.length && now - this.stamps[0] > WINDOW) this.stamps.shift(); }
  /** ms until this slot can send (0 = now, Infinity = never) */
  waitMs(now) {
    if (this.disabled) return Infinity;
    this.trim(now);
    const cool = Math.max(0, this.coolUntil - now);
    const win = this.stamps.length < this.limit ? 0 : this.stamps[0] + WINDOW - now + 50;
    return Math.max(cool, win);
  }
}

export function createPool({ api, sharedKeys = [], userAgent, fetchImpl = fetch, anonLimit = 19, keyLimit = 100, maxWaitMs = 75_000 }) {
  const anon = new Slot('', 'ללא מפתח', anonLimit);
  const shared = sharedKeys.map((k, i) => new Slot(k, `מפתח משותף ${i + 1}`, keyLimit));
  const personal = new Map();
  const userSlot = (k) => { if (!personal.has(k)) personal.set(k, new Slot(k, 'המפתח שלך', keyLimit)); return personal.get(k); };
  let queued = 0;

  async function request(pathAndQuery, userKey) {
    const slots = [anon, ...(userKey ? [userSlot(userKey)] : []), ...shared.filter((s) => s.key !== userKey)];
    let lastErr = null, netFails = 0;
    queued++;
    try {
      for (;;) {
        const now = Date.now();
        const waits = slots.map((s) => s.waitMs(now));
        let i = waits.findIndex((w) => w === 0);
        if (i < 0) {
          const soonest = Math.min(...waits);
          if (soonest > maxWaitMs) throw Object.assign(new Error('מכסת הבקשות ל־Price-IL מוצתה כרגע. נסה שוב בעוד כמה דקות, או הוסף מפתח API באזור האישי.'), { status: 429 });
          await sleep(soonest);
          continue;
        }
        const slot = slots[i];
        slot.stamps.push(now); slot.used++;
        let res;
        try {
          res = await fetchImpl(api + pathAndQuery, { headers: { 'user-agent': userAgent, accept: 'application/json', ...(slot.key ? { 'x-api-key': slot.key } : {}) }, signal: AbortSignal.timeout(20_000) });
        } catch (e) {
          lastErr = e;
          if (++netFails >= 3) throw Object.assign(new Error('אין תשובה מ־Price-IL. נסה שוב בעוד רגע.'), { status: 502 });
          await sleep(800 * 2 ** netFails);
          continue;
        }
        if (slot.key && (res.status === 401 || res.status === 403)) { slot.disabled = true; slot.lastError = 'המפתח נדחה (401)'; continue; }
        if (res.status === 429) {                 // per-minute limit or monthly quota: back off this source, try the next
          slot.strikes++; slot.coolUntil = Date.now() + Math.min(60_000 * 2 ** (slot.strikes - 1), 30 * 60_000);
          slot.lastError = 'הגיע למכסה (429)';
          continue;
        }
        const body = await res.json().catch(() => ({}));
        if (res.status >= 500) {
          lastErr = new Error(body.message || `HTTP ${res.status}`);
          if (++netFails >= 3) throw Object.assign(lastErr, { status: 502 });
          await sleep(800 * 2 ** netFails);
          continue;
        }
        slot.strikes = 0; slot.lastError = null;
        for (const [h, v] of res.headers) if (/^x-ratelimit-limit/i.test(h) && +v > 1) slot.limit = +v - 1;   // learn the real per-minute limit
        if (!res.ok || body.success === false) throw Object.assign(new Error(body.message || `HTTP ${res.status}`), { status: res.status });
        return body.data;
      }
    } finally { queued--; }
  }

  function status(userKey) {
    const now = Date.now();
    const view = (s) => { s.trim(now); return { label: s.label, key: mask(s.key), usedInWindow: s.stamps.length, limit: s.limit, total: s.used,
      state: s.disabled ? 'disabled' : s.coolUntil > now ? 'cooling' : 'ok', coolSec: Math.max(0, Math.round((s.coolUntil - now) / 1000)), note: s.lastError }; };
    const slots = [anon, ...(userKey ? [userSlot(userKey)] : []), ...shared.filter((s) => s.key !== userKey)];
    return { queued, slots: slots.map(view) };
  }
  const forget = (k) => personal.delete(k);
  return { request, status, forget };
}
