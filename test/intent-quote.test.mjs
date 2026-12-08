import test from "node:test";
import assert from "node:assert/strict";
import { resolveIntent } from "../lib/intent-quote.mjs";

const release = "a".repeat(64), later = "b".repeat(64);
const single = { id: "1".repeat(32), gtin: "07290000000000", name: "חלב",
  manufacturer: "מחלבה", quantity_in_package: "1" };
const pack = { ...single, id: "2".repeat(32), quantity_in_package: "2" };
const approval = { product_id: single.id, release_id: release };
const lookup = { code: "7290000000000" };
const quote = { quantity: 2, unit: "package", regions: ["south"], store_ids: ["one", "two"] };
function source(products, quotedRelease = release) {
  const requests = [];
  async function execute(request) {
    requests.push(request);
    const metadata = { schema_version: 1, generated_at: "2026-12-07T20:00:00Z" };
    if (request.operation !== "basket") {
      return { status: 200, data: { ...metadata, release_id: release, products, has_more: false } };
    }
    return { status: 200, data: { ...metadata, release_id: quotedRelease, lines: [{ ...request.lines[0],
      stores: { one: { price_status: "listed", line_total_cents: 1200 },
        two: { price_status: "missing", line_total_cents: null } } }] } };
  }
  return { requests, execute };
}

test("a lookup offers catalogued pack variants without approving or pricing a generic need", async () => {
  const { execute, requests } = source([single, pack]);
  const { data } = await resolveIntent({ lookup: { text: "חלב" } }, execute);
  assert.equal(data.state, "awaiting_choice");
  assert.equal(data.selected_product_id, null);
  assert.equal(data.quote, null);
  assert.deepEqual(data.candidates.map(row => row.product.id), [single.id, pack.id]);
  assert.deepEqual(requests, [{ operation: "search", text: "חלב", limit: 40 }]);
});

test("hard requirements separate contradictory, unknown and eligible product data", async () => {
  const unlabelled = { ...single, id: "3".repeat(32), manufacturer: "לא ידוע", quantity_in_package_raw: "מארז" };
  const { execute } = source([single, pack, unlabelled]);
  const { data } = await resolveIntent({ lookup, requirements: { manufacturer: "מחלבה", package_count: 1 } }, execute);
  assert.deepEqual(data.candidates.map(row => row.eligible_for_selection), [true, false, false]);
  assert.deepEqual(data.candidates[1].conflicts, ["package_count"]);
  assert.deepEqual(data.candidates[2].missing, ["manufacturer", "package_count"]);
});

test("an absent product, a conflicting pack or an unverified dietary claim cannot be priced", async () => {
  for (const [products, requirements] of [[[], {}], [[single], { package_count: 2 }],
    [[{ ...single, name: "מוצר כשר" }], { requires_dietary_proof: true }]]) {
    const { execute, requests } = source(products);
    const { data } = await resolveIntent({ lookup, requirements, approval, quote }, execute);
    assert.equal(data.state, "needs_clarification");
    assert.equal(data.quote, null);
    assert.equal(requests.length, 1);
  }
});

test("only the explicitly selected package reaches the price engine, and missing stays unknown", async () => {
  const { execute, requests } = source([pack, single]);
  const { data } = await resolveIntent({ lookup, approval, quote }, execute);
  assert.equal(data.selected_product_id, single.id);
  assert.equal(data.state, "confirmed");
  assert.deepEqual(requests[1].lines, [{ product_id: single.id, unit: "package", quantity: 2 }]);
  assert.equal(data.quote.lines[0].stores.two.line_total_cents, null);
  assert.equal(data.quote.lines[0].stores.one.line_total_cents, 1200);
});

test("releases changing before or during an approved lookup require a fresh selection", async () => {
  for (const [approved, quoted, queryCount] of [[later, release, 1], [release, later, 2]]) {
    const { execute, requests } = source([single], quoted);
    const { data } = await resolveIntent({ lookup, approval: { ...approval, release_id: approved }, quote }, execute);
    assert.equal(data.state, "review_release");
    assert.equal(data.quote, null);
    assert.equal(data.selected_product_id, null);
    assert.equal(requests.length, queryCount);
  }
});

test("invalid quantities, unapproved quotes, private fields and caller-supplied prices are rejected", async () => {
  const { execute, requests } = source([]);
  for (const input of [{ lookup, quote }, { lookup, notes: "פרטי" }, { lookup, requirements: { allergies: ["private"] } },
    { lookup, approval, quote: { ...quote, quantity: 0 } }, { lookup, approval, quote: { ...quote, price: 2 } },
    { lookup, approval, quote: { ...quote, unit: "kg", quantity: ".0" } }, { lookup: { ...lookup, text: "חלב" } }]) {
    await assert.rejects(resolveIntent(input, execute), error => error.status === 400);
  }
  assert.equal(requests.length, 0);
});
