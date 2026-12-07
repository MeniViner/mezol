import { readDailyPrices } from './daily-prices.js';
export { priceStatus, hasNewPrices, savedCopy } from './daily-prices.js';
import { rankCandidates } from './optimizer.js';

async function readCatalog(filename) {
  const res = await fetch(filename);
  if (!res.ok) throw new Error('טעינת המחירון נכשלה. אפשר לרענן ולנסות שוב.');
  return res.json();
}
const [official, legacy, ashkelon] = await Promise.all([
  readCatalog('./shufersal.json'), readCatalog('./catalog.json'), readDailyPrices(readCatalog)
]);
const demoStoreIds = official.stores.map(store => store.id);
for (const store of official.stores) store.city = 'ירושלים';
official.stores.push(...ashkelon.stores);
const existing = new Set(official.products.map(product => product.barcode));
const ashkelonKeys = new Set(ashkelon.rows.map(row => row[0]));
for (const [key, name, quantity, unit, manufacturer, quotes] of ashkelon.rows) {
  // Older Jerusalem baskets saved Shufersal's internal codes without a chain prefix.
  const localCode = key.startsWith('7290027600007-') ? key.slice(14) : null;
  const barcode = localCode && existing.has(localCode) && !ashkelonKeys.has(localCode) ? localCode : key;
  if (!existing.has(barcode)) official.products.push({ barcode, name, quantity, unit, manufacturer });
  const prices = official.prices[barcode] ||= [];
  for (const [storeId, agorot, date] of quotes) prices.push({ storeId, price: agorot / 100, date });
}
export const pilotDirectory = official.stores;
export let catalog = official;
export function useSource(source) {
  catalog = source === 'legacy' ? legacy : official;
}
export const isOfficial = () => catalog === official;
export const previousSelection = ids => ids.some(id => legacy.stores.some(s => s.id === id));
const normalize = value => value.toLowerCase().replace(/['"׳״’]/g, '').trim();
export function catalogQuery(path) {
  const { pathname, searchParams } = new URL(path, location.origin);
  if (pathname === '/api/stores') return catalog.stores;
  if (pathname === '/api/prices') {
    const rows = catalog.prices[searchParams.get('barcode')] || [];
    return { prices: rows.map(row => ({ ...row, verifiedAt: catalog.stores.find(s => s.id === row.storeId)?.verifiedAt })) };
  }
  if (pathname === '/api/search') {
    const query = normalize(searchParams.get('q') || '');
    const words = query.split(/\s+/).filter(Boolean);
    const selected = new Set((searchParams.get('storeIds') || '').split(',').filter(Boolean).map(Number));
    const found = catalog.products.filter(product => {
      const text = normalize([product.name, product.barcode, product.category, product.manufacturer, product.quantity, product.unit].join(' '));
      return words.length && words.every(word => text.includes(word))
        && (!selected.size || catalog.prices[product.barcode]?.some(r => selected.has(r.storeId)));
    });
    return rankCandidates(query, found).slice(0, 35);
  }
  throw new Error('הפעולה דורשת חיבור לשרת המלא.');
}
export function initialBasket() {
  const seeds = [
    ['חלב 3% ליטר', '7290004131074', 2], ['לחם אחיד פרוס 750 גרם', '7290000574035', 1],
    ['קוטג׳ 5% 250 גרם', '7290004127329', 1], ['טחינה גולמית 500 גרם', '7290001216040', 1]
  ];
  const items = seeds.flatMap(([name, barcode, qty]) => {
    const product = official.products.find(p => p.barcode === barcode);
    return product ? [{ name, qty, cands: [{ ...product, checked: true }], more: [] }] : [];
  });
  return {
    city: official.city, sel: demoStoreIds, items,
    list: items.map(it => (it.qty > 1 ? it.qty + ' ' : '') + it.name).join('\n')
  };
}
