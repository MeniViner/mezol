import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLine, buildTable, optimize, rankCandidates, basketSaving, shortlist, haversine } from '../public/optimizer.js';

test('parseLine', () => {
  assert.deepEqual(parseLine('2 חלב 3%'), { qty: 2, name: 'חלב 3%' });
  assert.deepEqual(parseLine('2 לחם'), { qty: 2, name: 'לחם' });
  assert.deepEqual(parseLine('3% חלב'), { qty: 1, name: '3% חלב' });
  assert.deepEqual(parseLine('2 ליטר חלב'), { qty: 1, name: '2 ליטר חלב' });
  assert.deepEqual(parseLine('500 גרם בשר טחון'), { qty: 1, name: '500 גרם בשר טחון' });
  assert.deepEqual(parseLine('אורז בסמטי x2'), { qty: 2, name: 'אורז בסמטי' });
  assert.deepEqual(parseLine('- קוטג'), { qty: 1, name: 'קוטג' });
  assert.deepEqual(parseLine('1. ביצים'), { qty: 1, name: 'ביצים' });
  assert.deepEqual(parseLine('• 3 יח יוגורט'), { qty: 3, name: 'יוגורט' });
});

const now = Date.parse('2026-11-19');
const P = (storeId, price, date = '2026-11-01') => ({ storeId, price, date });

test('split beats single store only when it pays for the extra stop', () => {
  const items = [{ name: 'a', qty: 1, barcodes: ['a'] }, { name: 'b', qty: 2, barcodes: ['b'] }];
  const prices = { a: [P(1, 10), P(2, 30)], b: [P(1, 20), P(2, 5)] };
  const table = buildTable(items, prices, [1, 2], 0, now);
  let r = optimize(items, table, [1, 2], 3, 15);
  assert.equal(r.singleBest.total, 40);            // store 2: 30 + 2*5
  assert.equal(r.plans[1].total, 20);              // a@1 + b@2
  assert.equal(r.recommended.n, 2);                // saves 20 > 15
  r = optimize(items, table, [1, 2], 3, 25);
  assert.equal(r.recommended.n, 1);                // saving 20 < 25
});

test('fewer missing items wins over price; stale prices are dropped', () => {
  const items = [{ name: 'a', qty: 1, barcodes: ['a'] }, { name: 'b', qty: 1, barcodes: ['b1', 'b2'] }];
  const prices = { a: [P(1, 1)], b1: [P(2, 9)], b2: [P(2, 7), P(1, 2, '2024-01-01')] };
  const table = buildTable(items, prices, [1, 2], 240, now);
  assert.equal(table[1][1], undefined);            // 2024 price filtered
  assert.equal(table[1][2].barcode, 'b2');         // cheapest equivalent barcode
  const r = optimize(items, table, [1, 2], 2, 100);
  assert.equal(r.recommended.n, 2);
  assert.equal(r.recommended.missing, 0);
  assert.equal(buildTable(items, prices, [1, 2], 0, now)[1][1].unit, 2); // no limit keeps it
});

test('shortlist keeps the optimum with many stores and stays fast', () => {
  const ids = Array.from({ length: 90 }, (_, i) => i + 1);
  const items = Array.from({ length: 25 }, (_, i) => ({ name: 'i' + i, qty: 1, barcodes: ['i' + i] }));
  const prices = {};
  items.forEach((it, i) => (prices[it.barcodes[0]] = ids.map((s) => P(s, 10 + ((s * 7 + i * 13) % 17)))));
  prices.i0.find((p) => p.storeId === 77).price = 1; prices.i1.find((p) => p.storeId === 5).price = 1;
  const table = buildTable(items, prices, ids, 0, now);
  assert.ok(shortlist(table, ids).length <= 22);
  const t = Date.now();
  const r = optimize(items, table, ids, 4, 0);
  assert.ok(Date.now() - t < 3000);
  assert.ok(r.plans[3].total <= r.plans[0].total);
  assert.ok(r.plans.at(-1).usedStores.includes(77) || r.plans.at(-1).usedStores.includes(5));
});

test('rankCandidates prefers the product itself', () => {
  const eggs = rankCandidates('ביצים', [{ name: 'אטריות ביצים 454 גרם', local: true }, { name: '12 ביצים L', local: false }, { name: '12 ביצים + מתנה', local: false }]);
  assert.equal(eggs[0].name, '12 ביצים L');
  const milk = rankCandidates('חלב 3%', [{ name: 'שוקולד חלב' }, { name: 'חלב 3% בקרטון 1 ליטר' }, { name: 'חלב 1% בקרטון' }]);
  assert.equal(milk[0].name, 'חלב 3% בקרטון 1 ליטר');
});

test('haversine', () => {
  const d = haversine({ lat: 31.778, lon: 35.235 }, { lat: 32.085, lon: 34.781 }); // Jerusalem–Tel Aviv
  assert.ok(d > 50 && d < 60);
});

test('savings require the same barcodes on every requested line', () => {
  const single = { total: 40, assign: [{ barcode: 'milk-1L' }, { barcode: 'bread' }] };
  const split = { ...single, total: 36.5 };
  assert.equal(basketSaving(single, split, 2), 3.5);
  assert.equal(basketSaving(single, split, 3), null); // unmatched input line
  assert.equal(basketSaving(single, { ...split, assign: [{ barcode: 'milk-2L' }, { barcode: 'bread' }] }, 2), null);
  assert.equal(basketSaving({ ...single, assign: [null, single.assign[1]] },
    { ...split, assign: [single.assign[0], null] }, 2), null);
});

test('a recent full price file confirms a price even if it last changed last year', () => {
  const rows = [{ ...P(1, 9, '2025-01-01'), verifiedAt: '2026-11-18' }, P(2, 7, '2025-01-01')];
  const [row] = buildTable([{ qty: 2, barcodes: ['a'] }], { a: rows }, [1, 2], 30, now);
  assert.equal(row[1].cost, 18);
  assert.equal(row[1].verifiedAt, '2026-11-18');
  assert.equal(row[2], undefined);
});
