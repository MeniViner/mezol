// End-to-end check against the real API through a running server:
//   BASE=http://localhost:3000 INVITE=<code> npm run test:e2e
import { parseLine, buildTable, optimize, rankCandidates } from '../public/optimizer.js';
const S = process.env.BASE || 'http://localhost:3000';
let cookie = '';
const call = async (p, opts = {}) => {
  const res = await fetch(S + p, { ...opts, headers: { 'content-type': 'application/json', cookie } });
  const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
  const r = await res.json(); if (!r.success) throw new Error(`${p}: ${r.message}`); return r.data;
};
const j = (p) => call(p);
const creds = { username: 'e2e_' + Date.now().toString(36), password: 'e2e-secret', invite: process.env.INVITE || '' };
await call('/api/auth/register', { method: 'POST', body: JSON.stringify(creds) });

const stores = await j('/api/stores?city=' + encodeURIComponent(process.env.CITY || 'ירושלים'));
const ids = stores.map((s) => s.id);
console.log('stores', ids.length);
const anchors = [stores.find((s) => /דיל/.test(s.chain)), stores.find((s) => /מחסני/.test(s.chain))].filter(Boolean).map((s) => s.id);
const items = [], prices = {};
for (const line of ['2 חלב 3%', 'לחם אחיד פרוס', 'אורז בסמטי x2']) {
  const { qty, name } = parseLine(line);
  const pick = rankCandidates(name, await j(`/api/search?q=${encodeURIComponent(name)}&storeIds=${anchors}`)).slice(0, 2);
  items.push({ name, qty, barcodes: pick.map((c) => c.barcode) });
  for (const c of pick) prices[c.barcode] = (await j('/api/prices?barcode=' + c.barcode)).prices;
  console.log(qty, name, '→', pick.map((c) => c.name).join(' | '));
}
const r = optimize(items, buildTable(items, prices, ids, 240), ids, 3, 15);
if (!r.recommended) throw new Error('no plan found');
for (const p of r.plans) console.log(` ${p.n} store(s): ₪${p.total.toFixed(2)} missing ${p.missing}`);
console.log('sources:', (await j('/api/status')).slots.map((s) => `${s.label} ${s.total}`).join(', '));
await call('/api/me', { method: 'DELETE' });
console.log('ok');
