import assert from "node:assert/strict";
import test from "node:test";
import { computeBasketPlan, planBasket } from "../lib/basket-plan.mjs";

const release = "f".repeat(64);
const at = "2026-12-08T00:35:00Z";
const sourceAt = "2026-12-07T23:00:00Z";
const id = index => (index + 1).toString(16).padStart(32, "0");
const fixture = [
  // Fixed December 8 Ashkelon source sample, prices in agorot in Rami Levi
  // 1/710 and Shufersal 2/14 respectively. F opaque IDs here are test IDs.
  ["7290001045688", 2, 990, 1520],
  ["7290116538686", 1, 2290, 1990],
  ["8076800195057", 1, 890, 790],
  ["7290004131074", 1, 735, 735],
];

function request(overrides = {}) {
  return {
    operation: "plan_basket", release_id: release, regions: ["ashkelon"], store_ids: ["rami", "shufersal"],
    lines: fixture.map(([, quantity], index) => ({ product_id: id(index), quantity, unit: "package" })),
    max_stops: 3, extra_stop_cost_cents: 200, ...overrides,
  };
}

const missing = () => ({ price_status: "missing", price_cents: null, line_total_cents: null });
function cell(price, lineTotal) {
  return {
    price_status: "listed", quantity_status: "supported",
    price_cents: price, line_total_cents: lineTotal,
    freshness: { status: "fresh", source_timestamp: sourceAt },
  };
}

function basket(req, prices = fixture.map(row => row.slice(2))) {
  return {
    schema_version: 1, release_id: req.release_id, currency: "ILS", generated_at: at, at,
    lines: req.lines.flatMap((line, i) => line.product_id === null ? [] : [{
      ...line, quantity: String(Number(line.quantity)),
      stores: Object.fromEntries(req.store_ids.map((store, j) => [store,
        prices[i][j] === null ? missing() : cell(prices[i][j], Math.round(prices[i][j] * Number(line.quantity)))])),
    }]),
  };
}

test("same real-price purchase switches winner between a 2 and a 5 shekel extra stop", () => {
  const cheap = request(), costly = request({ extra_stop_cost_cents: 500 });
  const source = basket(cheap);
  const split = computeBasketPlan(cheap, source), single = computeBasketPlan(costly, source);
  assert.equal(split.state, "complete");
  assert.equal(split.best_complete_single.shelf_total_cents, 5895);
  assert.equal(split.best_complete_split.shelf_total_cents, 5495);
  assert.deepEqual(split.recommended.store_ids, ["rami", "shufersal"]);
  assert.equal(split.recommended.effective_total_cents, 5695);
  assert.equal(split.recommended.additional_stop_cost_cents, 200);
  assert.deepEqual(split.savings, { baseline_store_id: "rami", shelf_cents: 400, net_cents: 200 });
  assert.deepEqual(split.recommended.assignments.map(row => [row.line_index, row.store_id]),
    [[0, "rami"], [1, "shufersal"], [2, "shufersal"], [3, "rami"]]);
  assert.equal(single.recommended.stop_count, 1);
  assert.equal(single.recommended.effective_total_cents, 5895);
  assert.equal(single.best_complete_split.effective_total_cents, 5995);
  assert.deepEqual(single.split_vs_single, { baseline_store_id: "rami", shelf_difference_cents: 400, net_difference_cents: -100 });
  assert.equal(single.savings.net_cents, 0);
  assert.deepEqual(computeBasketPlan(cheap, structuredClone(source)), split);
  assert.notEqual(single.snapshot_id, split.snapshot_id);
});

test("a complete three-row quote cannot stand in for four approved rows, or change units or quantities", () => {
  const req = request();
  for (const alter of [
    data => data.lines.pop(),
    data => data.lines.push(data.lines[0]),
    data => { data.lines[3] = data.lines[0]; },
    data => { data.lines[0].quantity = "1"; },
    data => { data.lines[0].unit = "kg"; },
    data => { data.lines[0].product_id = id(9); },
    data => { delete data.lines[2].stores.shufersal; },
    data => { data.currency = "USD"; },
    data => { data.generated_at = "2026-12-09T00:00:00Z"; },
  ]) {
    const data = basket(req);
    alter(data);
    assert.throws(() => computeBasketPlan(req, data), { status: 503 });
  }
  const data = basket(req);
  data.lines.reverse();
  assert.equal(computeBasketPlan(req, data).savings.shelf_cents, 400);
});

test("replay of a frozen choice retains its old amounts after a new price publication", () => {
  const req = request();
  const source = basket(req);
  const frozen = JSON.parse(JSON.stringify(computeBasketPlan(req, source)));
  const selected = frozen.recommended;
  const subtotal = selected.assignments.reduce((total, placed) => total + placed.shelf_cents, 0);
  assert.equal(subtotal, selected.shelf_total_cents);
  assert.equal(subtotal + (selected.stop_count - 1) * frozen.inputs.extra_stop_cost_cents, selected.effective_total_cents);
  const replacement = { ...source, release_id: "a".repeat(64) };
  replacement.lines[0].stores.rami = cell(700, 1400);
  assert.equal(computeBasketPlan(req, replacement).state, "review_release");
  const refreshed = computeBasketPlan({ ...req, release_id: replacement.release_id }, replacement);
  assert.notEqual(refreshed.snapshot_id, frozen.snapshot_id);
  assert.equal(selected.shelf_total_cents, 5495);
  assert.equal(refreshed.recommended.shelf_total_cents, 4915);
});

test("a store lock constrains every candidate and the pricing source never receives the private lock", async () => {
  const req = request();
  req.lines[0].locked_store_id = "shufersal";
  const source = basket(req);
  const result = await planBasket(req, async query => {
    assert.ok(query.lines.every(line => !("locked_store_id" in line)));
    return { status: 200, data: source };
  });
  const plan = result.data;
  assert.deepEqual(plan.single_store_options[0].missing, [{ line_index: 0, reasons: ["locked_to_other_store"] }]);
  assert.deepEqual(plan.recommended.store_ids, ["shufersal"]);
  assert.equal(plan.recommended.assignments[0].store_id, "shufersal");
  assert.equal(plan.recommended.distance_meters, null);
  assert.equal(plan.recommended.estimated_travel_cost_cents, null);
  req.lines[0].locked_store_id = "outside-selected-stores";
  assert.throws(() => computeBasketPlan(req, source), { status: 400 });
});

test("club, basket and per-SKU promotion claims cannot affect a shelf-price estimate", () => {
  const req = request(), source = basket(req);
  const ordinary = computeBasketPlan(req, source);
  for (const row of source.lines) {
    for (const entry of Object.values(row.stores)) {
      entry.promotions = [{ id: "same-rule", eligibility: "club_quote", offer_total_cents: 0 }];
      entry.checkout_estimate_cents = 0;
    }
  }
  assert.deepEqual(computeBasketPlan(req, source), ordinary);
});

test("a lower partial subtotal cannot win or set the baseline for a complete split", () => {
  const req = request();
  const data = basket(req);
  data.lines[2].stores.rami = missing();
  data.lines[0].stores.shufersal = missing();
  const result = computeBasketPlan(req, data);
  assert.equal(result.recommended.shelf_total_cents, 5495);
  assert.equal(result.best_complete_single, null);
  assert.equal(result.savings, null);
  assert.equal(result.split_vs_single, null);
  for (const option of result.single_store_options) {
    assert.equal(option.covered_count, 3);
    assert.equal(option.complete, false);
    assert.equal(option.shelf_total_cents, null);
    assert.equal(option.effective_total_cents, null);
    assert.equal(option.missing[0].reasons[0], "missing_price");
  }
});

test("equally sized partial purchases with different missing goods never produce a saving", () => {
  const req = request({ max_stops: 1 });
  const data = basket(req);
  data.lines[3].stores.rami = missing();
  data.lines[0].stores.shufersal = missing();
  const plan = computeBasketPlan(req, data);
  assert.equal(plan.state, "partial");
  assert.equal(plan.recommended.covered_count, 3);
  assert.deepEqual(plan.recommended.missing, [{ line_index: 3, reasons: ["missing_price"] }]);
  assert.equal(plan.savings, null);
  assert.equal(plan.recommended.shelf_total_cents, null);
});

test("aging, stale, future, unknown freshness, unsupported unit and unverified amounts stay unpriced", () => {
  const req = request({ store_ids: ["a"], lines: Array.from({ length: 8 }, (_, i) =>
    ({ product_id: id(i), unit: "package", quantity: 1 })) });
  const data = basket(req, req.lines.map(() => [90]));
  for (const [i, status] of ["aging", "stale", "future", "unknown"].entries()) data.lines[i].stores.a.freshness.status = status;
  data.lines[4].stores.a.quantity_status = "basis_unverified_or_mismatched";
  data.lines[5].stores.a.line_total_cents = 0;
  data.lines[6].stores.a.freshness.source_timestamp = null;
  data.lines[7].stores.a = missing();
  const plan = computeBasketPlan(req, data);
  assert.equal(plan.state, "unpriced");
  assert.equal(plan.recommended, null);
  const option = plan.single_store_options[0];
  assert.equal(option.known_subtotal_cents, null);
  assert.equal(option.stop_count, 0);
  assert.deepEqual(option.missing.map(row => row.reasons[0]),
    ["aging", "stale", "future", "unknown_freshness", "unsupported_unit", "unverified_amount", "unknown_freshness", "missing_price"]);
});

test("an unresolved need remains on every route, and can be the whole request", async () => {
  const req = request();
  req.lines.push({ product_id: null, quantity: 1, unit: "package" });
  const plan = await planBasket(req, async query => {
    assert.equal(query.lines.length, 4);
    return { status: 200, data: basket(req) };
  });
  assert.equal(plan.data.state, "partial");
  assert.equal(plan.data.savings, null);
  assert.deepEqual(plan.data.recommended.missing, [{ line_index: 4, reasons: ["unresolved_product"] }]);
  const all = request({ lines: [{ product_id: null, quantity: "0.250", unit: "kg" }] });
  const empty = await planBasket(all, async query => {
    assert.deepEqual(query.lines, []);
    return { status: 200, data: basket(all, []) };
  });
  assert.equal(empty.data.state, "unpriced");
  assert.equal(empty.data.inputs.lines[0].quantity, "0.25");
});

test("verified kilograms use F whole-line rounding; legitimate tiny amounts may round to zero", () => {
  const req = request({ store_ids: ["a"], lines: [
    { product_id: id(0), quantity: "00.2500", unit: "kg" },
    { product_id: id(1), quantity: "0.001", unit: "kg" },
  ] });
  const source = basket(req, [[502], [25]]);
  const plan = computeBasketPlan(req, source);
  assert.deepEqual(plan.recommended.assignments.map(row => row.shelf_cents), [126, 0]);
  assert.equal(plan.recommended.shelf_total_cents, 126);
  source.lines[0].stores.a.line_total_cents = 125;
  const partial = computeBasketPlan(req, source);
  assert.equal(partial.state, "partial");
  assert.equal(partial.recommended.known_subtotal_cents, 0);
  assert.equal(partial.recommended.shelf_total_cents, null);
  assert.equal(partial.savings, null);
});

test("F sees only the release, confirmed product quantities, stores and regions", async () => {
  const req = request();
  const result = await planBasket(req, async query => {
    assert.deepEqual(query, { operation: "basket_for_plan", release_id: release, lines: req.lines,
      store_ids: ["rami", "shufersal"], regions: ["ashkelon"] });
    return { status: 200, metrics: { ms: 1, bytes: 2, objects: 3 }, data: basket(req) };
  });
  assert.equal(result.data.recommended.effective_total_cents, 5695);
  assert.deepEqual(result.metrics, { ms: 1, bytes: 2, objects: 3 });
  for (const changed of [null, "a".repeat(64)]) {
    const stale = await planBasket(req, async () => ({ status: 200, data: { release_id: changed, state: "review_release" } }));
    assert.deepEqual(stale.data, { schema_version: 1, state: "review_release", release_id: changed,
      approved_release_id: release, recommended: null, savings: null });
  }
  assert.deepEqual(await planBasket(req, async () => ({ status: 503 })), { status: 503 });
});

test("stop ties choose fewer stops, then the canonical store ID; separate equal-cost alternatives use distinct stores", () => {
  const req = request({ store_ids: ["c", "b", "a"], extra_stop_cost_cents: 0 });
  const data = basket(req, req.lines.map(() => [100, 100, 100]));
  const plan = computeBasketPlan(req, data);
  assert.deepEqual(plan.recommended.store_ids, ["a"]);
  assert.deepEqual(plan.best_complete_split.store_ids, ["a", "b"]);
  assert.deepEqual(plan.best_complete_split.assignments.map(row => row.store_id), ["a", "a", "a", "b"]);
  assert.deepEqual(computeBasketPlan({ ...req, store_ids: ["b", "a", "c"] }, data), plan);
  const equal = computeBasketPlan(request({ extra_stop_cost_cents: 400 }), basket(request()));
  assert.equal(equal.recommended.stop_count, 1);
  assert.equal(equal.best_complete_split.effective_total_cents, equal.recommended.effective_total_cents);
});

test("the optimizer honors the requested cap and can use three actual stops", () => {
  const req = request({ store_ids: ["a", "b", "c"], extra_stop_cost_cents: 10 });
  const data = basket(req, [[30, 100, null], [100, 20, null], [null, 100, 30], [10, 10, 10]]);
  const three = computeBasketPlan(req, data);
  assert.equal(three.recommended.stop_count, 3);
  assert.equal(three.recommended.shelf_total_cents, 120);
  assert.equal(three.recommended.effective_total_cents, 140);
  assert.equal(three.recommended.assignments.length, req.lines.length);
  const two = computeBasketPlan({ ...req, max_stops: 2 }, data);
  assert.equal(two.recommended.stop_count, 2);
  assert.ok(two.recommended.effective_total_cents > three.recommended.effective_total_cents);
  assert.equal(computeBasketPlan({ ...req, max_stops: 1 }, data).best_complete_split, null);
});

test("bounded requests reject repeated SKU, fake price inputs, unsupported and excess precision or quantities", async () => {
  for (const overrides of [
    { lines: [] }, { lines: Array.from({ length: 51 }, (_, i) => ({ product_id: id(i), quantity: 1, unit: "package" })) },
    { lines: [request().lines[0], request().lines[0]] }, { max_stops: 4 }, { max_stops: 0 },
    { release_id: "bad" }, { store_ids: [] }, { store_ids: ["a", "a"] }, { store_ids: Array.from({ length: 13 }, (_, i) => String(i)) },
    { regions: [] }, { extra_stop_cost_cents: -1 }, { extra_stop_cost_cents: 1.5 }, { extra_stop_cost_cents: 100000001 },
    { price_cents: 100 }, { at }, { lines: [{ product_id: undefined, quantity: 1, unit: "package" }] },
    { lines: [{ product_id: id(0), quantity: 1, unit: "package", price_cents: 100 }] },
    ...[["package", 1.1], ["package", "1"], ["kg", 0.25], ["kg", "0"], ["kg", "100000000.000000000001"],
      ["kg", ".5"], ["kg", "1.0000000000001"], ["lb", "1"]].map(([unit, quantity]) => ({ lines: [{ product_id: id(0), unit, quantity }] })),
  ]) {
    let contacted = false;
    await assert.rejects(() => planBasket(request(overrides), async () => { contacted = true; }), { status: 400 });
    assert.equal(contacted, false);
  }
  const req = request({ store_ids: ["a"], lines: [0, 1].map(i => ({ product_id: id(i), quantity: 1, unit: "package" })) });
  assert.throws(() => computeBasketPlan(req, basket(req, [[Number.MAX_SAFE_INTEGER], [20]])), { status: 503 });
});

// Independent exhaustive purchase enumeration. It assigns each line directly
// to a store (or leaves it uncovered) without enumerating store subsets or
// using used-store-mask dynamic programming as the production optimizer does.
test("exact costs agree with exhaustive assignments on mixed availability across four stores", () => {
  let seed = 93841;
  const random = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
  for (let run = 0; run < 70; run++) {
    const req = request({ store_ids: ["d", "c", "b", "a"], max_stops: random(3) + 1, extra_stop_cost_cents: random(219) });
    const prices = req.lines.map(() => req.store_ids.map(() => random(10) < 2 ? null : 10 + random(900)));
    const plan = computeBasketPlan(req, basket(req, prices));
    let optimal = Infinity, bestSingle = Infinity, bestSplit = Infinity, coverage = 0;
    function visit(index, stores, total, covered) {
      if (stores.size > req.max_stops) return;
      if (index === req.lines.length) {
        coverage = Math.max(coverage, covered);
        if (covered !== index) return;
        const cost = total + Math.max(0, stores.size - 1) * req.extra_stop_cost_cents;
        optimal = Math.min(optimal, cost);
        if (stores.size === 1) bestSingle = Math.min(bestSingle, cost);
        if (stores.size > 1) bestSplit = Math.min(bestSplit, cost);
        return;
      }
      visit(index + 1, stores, total, covered);
      prices[index].forEach((price, store) => {
        if (price !== null) visit(index + 1, new Set([...stores, store]), total + price * req.lines[index].quantity, covered + 1);
      });
    }
    visit(0, new Set(), 0, 0);
    assert.equal(plan.recommended?.covered_count ?? 0, coverage);
    assert.equal(plan.recommended?.effective_total_cents ?? Infinity, optimal);
    assert.equal(plan.best_complete_single?.effective_total_cents ?? Infinity, bestSingle);
    assert.equal(plan.best_complete_split?.effective_total_cents ?? Infinity, bestSplit);
    if (bestSingle === Infinity || optimal === Infinity) assert.equal(plan.savings, null);
    else assert.equal(plan.savings.net_cents, bestSingle - optimal);
  }
});
