import test from "node:test";
import assert from "node:assert/strict";
import { checkoutCell, createServingClient, productFromServing, requestLine } from "../household/serving.js";
import { comparablePlans, nationalPlans } from "../household/serving-plan.js";
import { Model } from "../household/model.js";
import { hydrate } from "../household/state.js";

const quotedAt = "2026-12-07T10:00:00Z", now = Date.parse(quotedAt);
const offer = (sum, extra) => ({ each: sum, sum, freshness: "fresh", ...extra });

function enumerate(lines, stores, stopCost) {
  const best = [];
  const none = Symbol("missing");
  function visit(i, used, missed, total) {
    if (i === lines.length) {
      const k = used.size;
      const current = best[k];
      if (!current || missed < current.missed || missed === current.missed && total < current.total) {
        best[k] = { missed, total, effective: total + Math.max(0, k - 1) * stopCost, k };
      }
      return;
    }
    for (const store of [...stores, none]) {
      if (store === none) visit(i + 1, used, missed + 1, total);
      else if (lines[i].cells[store]) {
        visit(i + 1, new Set([...used, store]), missed, total + lines[i].cells[store].sum);
      }
    }
  }
  visit(0, new Set(), 0, 0);
  return best;
}
test("fixed-stop and travel-adjusted plans agree with exhaustive assignments for 180 small baskets", () => {
  let state = 442;
  const random = (limit) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 12) % limit;
  };
  for (let i = 0; i < 180; i++) {
    const stores = ["a", "b", "c", "d"].slice(0, 2 + random(3));
    const lines = Array.from({ length: 1 + random(5) }, (_, index) => ({
      id: String(index), qty: 1, cells: Object.fromEntries(
        stores.flatMap((store) => random(4) === 0 ? [] : [[store, offer(1 + random(12))]])
      ),
    }));
    const cost = random(10), stops = 1 + random(3);
    const { choices } = nationalPlans(lines, stores, { cost, stops, mode: "best" });
    const oracle = enumerate(lines, stores, cost);
    const candidates = [];
    for (let k = 1; k <= stops; k++) {
      const result = choices.options[k - 1];
      if (!oracle[k]) { assert.ok(!result?.used.length); continue; }
      assert.equal(result.missing.length, oracle[k].missed);
      assert.equal(result.total, oracle[k].total);
      assert.equal(result.used.length, k);
      candidates.push(oracle[k]);
    }
    const expected = candidates.sort((a, b) => a.missed - b.missed ||
      a.effective - b.effective || a.k - b.k)[0];
    if (expected) {
      assert.equal(choices.best.missing.length, expected.missed);
      assert.equal(choices.best.total + Model.stopCost(choices.best, cost), expected.effective);
    } else assert.equal(choices.best.rows.length, 0);
  }
});
test("an actual two-stop plan can require assigning a line away from its cheapest store", () => {
  const lines = [
    { id: "one", qty: 1, cells: { a: offer(1), b: offer(3) } },
    { id: "two", qty: 1, cells: { a: offer(2), b: offer(20) } },
  ];
  const { choices } = nationalPlans(lines, ["a", "b"], { cost: 8, stops: 2, mode: "split" });
  assert.equal(choices.selected.total, 5);
  assert.equal(choices.best.total, 3);
  assert.equal(Model.stopCost(choices.selected, 8), 8);
  assert.equal(comparablePlans(choices.selected, choices.best), true);
  choices.selected.rows[0].substitute = true;
  assert.equal(comparablePlans(choices.selected, choices.best), false);
});
test("listed price, discount, expiry, unknown, future and missing cells stay distinct", () => {
  const promo = { eligibility: "club_quote", club_id: "999", offer_total_cents: 1250,
    ends_at: "2026-12-07T11:00:00Z" };
  const cell = { price_status: "listed", price_cents: 900, line_total_cents: 1800,
    freshness: { status: "fresh" }, promotions: [promo, {
      ...promo, eligibility: "basket_requirement", offer_total_cents: 100, minimum_basket_cents: 15000
    }] };
  assert.equal(checkoutCell(cell, [], now, quotedAt).sum, 1800);
  assert.equal(checkoutCell(cell, ["999"], now, quotedAt).sum, 1250);
  assert.equal(checkoutCell(cell, ["999"], now + 3_600_000, quotedAt).sum, 1800);
  assert.equal(checkoutCell({ ...cell, freshness: { status: "stale" } }, ["999"], now, quotedAt).sum, 1800);
  assert.equal(checkoutCell({ ...cell, freshness: { status: "future" } }), null);
  assert.equal(checkoutCell({ ...cell, price_status: "missing", line_total_cents: null }), null);
  assert.equal(checkoutCell({ ...cell, line_total_cents: null }), null);
  const row = { id: "a", qty: 2, each: 900, sum: 1250, promotion: true };
  assert.equal(Model.collected({ rows: [row], flags: { a: "yes" } })[0].sum, 1250);
  assert.equal(Model.collected({ rows: [row], flags: { a: "yes" }, taken: { a: 1 } })[0].sum, 900);
});
test("weighted requests use decimal kilograms and old release IDs require confirmation", () => {
  const id = "ab".repeat(16);
  const product = productFromServing({ id, name: "עגבניות", weighted: true }, "r1");
  assert.deepEqual(requestLine(product, 375, "r1"), { product_id: id, quantity: "0.375", unit: "kg" });
  assert.equal(requestLine(product, 375, "r2"), null);
  assert.equal(requestLine(product, 0, "r1"), null);
  const old = hydrate({ version: 1, today: { [id]: 9 }, saved: { [id]: 13 } });
  assert.equal(old.today[id], 9);
  assert.equal(old.saved[id], 13);
  assert.deepEqual(old.servingLinks, {});
});
test("client memoizes bounded results transiently, omitting identity and credentials", async () => {
  let clock = now;
  let count = 0;
  const request = { operation: "basket", lines: [{ product_id: "ab".repeat(16), quantity: 2 }] };
  const client = createServingClient(async (path, init) => {
    count++;
    assert.equal(path, "/api/serving/v1");
    assert.equal(init.credentials, "omit");
    assert.equal(init.mode, "same-origin");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.equal(init.referrerPolicy, "no-referrer");
    assert.deepEqual(JSON.parse(init.body), request);
    return Response.json({ schema_version: 1, generated_at: quotedAt, at: quotedAt, lines: [] });
  }, () => clock);
  await Promise.all([client.read(request), client.read(request)]);
  await client.read(request);
  assert.equal(count, 1);
  clock += 60_001;
  await client.read(request);
  assert.equal(count, 2);
  client.clear();
  await client.read(request);
  assert.equal(count, 3);
});
