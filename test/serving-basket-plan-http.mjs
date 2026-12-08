// Run against F's Ashkelon sample via its D store with the published sample
// clock. See docs/basket-plans.md. Only reads the local opt-in HTTP adapter.
import assert from "node:assert/strict";

const base = new URL(process.env.BASE || "http://127.0.0.1:4396");
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(base.hostname), "Expected a local serving process");
const endpoint = new URL("/api/serving/v1", base);
async function post(request, expectedStatus = 200) {
  const response = await fetch(endpoint, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, expectedStatus);
  assert.equal(response.headers.get("cache-control"), "no-store");
  return response.json();
}

const stores = ["mezol:store:v1:7290696200003:1:41", "mezol:store:v1:7290696200003:1:52"];
const products = [
  ["07290019603566", "1088a3bf61b3337eac5c4dc28e9bd92e"],
  ["07290104965760", "e7a4fca65963ad42b1c3dc40817cb4b0"],
];
const directory = await post({ operation: "directory" });
const release = directory.release_id;
assert.match(release, /^[0-9a-f]{64}$/);
assert.equal(directory.generated_at, "2026-12-07T21:46:00.000000+00:00", "Use the documented Ashkelon F data");
for (const store of stores) assert.equal(directory.stores[store].region, "ashkelon");
for (const [code, product_id] of products) {
  const chosen = await post({ operation: "resolve_intent", lookup: { code }, approval: { product_id, release_id: release } });
  assert.equal(chosen.state, "confirmed");
  assert.equal(chosen.selected_product_id, product_id);
}
const lines = products.map(([, product_id]) => ({ product_id, quantity: 1, unit: "package" }));
const scope = { regions: ["ashkelon"], store_ids: stores, lines };
const raw = await post({ operation: "basket", ...scope });
assert.equal(raw.release_id, release);
assert.deepEqual(raw.lines.map(row => stores.map(store => row.stores[store].line_total_cents)), [[1990, 2290], [1590, 1190]]);
const request = { operation: "plan_basket", ...scope, release_id: release, max_stops: 3, extra_stop_cost_cents: 200 };
const cheap = await post(request);
assert.equal(cheap.state, "complete");
assert.equal(cheap.best_complete_single.shelf_total_cents, 3480);
assert.equal(cheap.recommended.shelf_total_cents, 3180);
assert.equal(cheap.recommended.effective_total_cents, 3380);
assert.deepEqual(cheap.recommended.assignments.map(row => row.store_id), stores);
assert.deepEqual(cheap.savings, { baseline_store_id: stores[1], shelf_cents: 300, net_cents: 100 });
const costly = await post({ ...request, extra_stop_cost_cents: 500 });
assert.deepEqual(costly.recommended.store_ids, [stores[1]]);
assert.equal(costly.recommended.effective_total_cents, 3480);
assert.equal(costly.split_vs_single.net_difference_cents, -200);
assert.equal((await post(request)).snapshot_id, cheap.snapshot_id);
assert.notEqual(costly.snapshot_id, cheap.snapshot_id);

const unresolved = { product_id: null, quantity: 1, unit: "package" };
const partial = await post({ ...request, lines: [...lines, unresolved] });
assert.equal(partial.state, "partial");
assert.equal(partial.savings, null);
assert.equal(partial.recommended.shelf_total_cents, null);
assert.deepEqual(partial.recommended.missing, [{ line_index: 2, reasons: ["unresolved_product"] }]);
const none = await post({ ...request, lines: [unresolved] });
assert.equal(none.state, "unpriced");
assert.equal(none.recommended, null);
const wrongUnit = await post({ ...request, lines: [{ ...lines[0], unit: "kg", quantity: "0.5" }] });
assert.equal(wrongUnit.state, "unpriced");
assert.deepEqual(wrongUnit.single_store_options[0].missing[0].reasons, ["unsupported_unit"]);
const changed = await post({ ...request, release_id: "0".repeat(64), store_ids: ["store-from-retired-release"] });
assert.equal(changed.state, "review_release");
assert.equal(changed.release_id, release);
assert.equal(changed.recommended, null);
await post({ ...request, lines: [...lines, lines[0]] }, 400);
await post({ ...request, client_prices: [0] }, 400);
await post({ ...scope, operation: "basket_for_plan", release_id: release }, 400);
console.log(JSON.stringify({ release, single_cents: 3480, split_shelf_cents: 3180, split_effective_cents: 3380,
  net_savings_cents: 100, local_as_of: cheap.as_of, release_rollover: changed.state, unavailable_basis: wrongUnit.state }));
