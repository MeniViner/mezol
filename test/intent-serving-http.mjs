// Point BASE at the local candidate with the December 8 Good Pharm opening
// release mounted through D. This read-only check makes no account requests.
import assert from "node:assert/strict";

const endpoint = new URL("/api/serving/v1", process.env.BASE || "http://127.0.0.1:4396");
const branch = "mezol:store:v1:7290058197699:0:970";
const release = "471dd901b35e27a4d30b667af62a6362072f6df1e0c7c3d40d4ce3ffda3021fc";
async function query(request) {
  const response = await fetch(endpoint, { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify(request) });
  assert.equal(response.status, 200);
  return response.json();
}
const find = { operation: "resolve_intent", lookup: { code: "3014260283254" } };
const search = await query(find);
assert.equal(search.release_id, release, "This reference test uses the fixed Good Pharm opening publication.");
assert.equal(search.state, "awaiting_choice");
assert.equal(search.quote, null);
assert.equal(search.candidates.length, 1);
assert.equal(search.candidates[0].catalog_profile.suggested_family.department_id, "personal-care");
assert.equal(search.candidates[0].catalog_profile.manufacturer, null);
assert.deepEqual(search.candidates[0].catalog_profile.declared_pack, {quantity:5, unit:"יחידות"});
const approval = { release_id: release, product_id: search.candidates[0].product.id };
const request = { ...find, approval, quote: { store_ids: [branch], regions: ["h-live"], quantity: 2, unit: "package" } };
const accepted = await query(request);
assert.equal(accepted.state, "confirmed");
const cell = accepted.quote.lines[0].stores[branch];
assert.equal(cell.price_status, "listed");
assert.equal(cell.price_cents, 1000);
assert.equal(cell.line_total_cents, 2000);
const dietary = await query({ ...request, requirements: { requires_dietary_proof: true } });
assert.equal(dietary.state, "needs_clarification");
assert.equal(dietary.quote, null);
const revised = await query({ ...request, approval: { ...approval, release_id: "0".repeat(64) } });
assert.equal(revised.state, "review_release");
assert.equal(revised.quote, null);
console.log("Good Pharm: approved quote matches the recorded 2,000 agorot; unknown and superseded approvals retain no quote.");
