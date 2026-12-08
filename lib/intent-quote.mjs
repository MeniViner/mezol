// A private list can keep its own need ID. Only commercial lookup and quantity
// fields cross the serving boundary. The catalog owns all prices and pack IDs.
import { catalogProfile } from "./catalog-profile.mjs";

const productId = /^[0-9a-f]{32}$/;
const releaseId = /^[0-9a-f]{64}$/;
const unknownValues = new Set(["", "לא ידוע", "לא ידועה", "לא צוין", "unknown"]);

function invalid() {
  throw Object.assign(new Error("Invalid intent resolution request"), { status: 400 });
}

function fields(value, allowed) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => !allowed.includes(key))) invalid();
}

function normalized(value) {
  return typeof value === "string"
    ? value.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ")
    : "";
}

function lookupRequest(lookup) {
  fields(lookup, ["text", "code"]);
  if (Object.keys(lookup).length !== 1) invalid();
  if ("code" in lookup) {
    if (typeof lookup.code !== "string" || !/^(?:\d{8}|\d{12,14})$/.test(lookup.code)) invalid();
    return { operation: "barcode", code: lookup.code, limit: 40 };
  }
  if (typeof lookup.text !== "string" || !lookup.text.trim() || lookup.text.length > 100) invalid();
  return { operation: "search", text: lookup.text.trim(), limit: 40 };
}

function validateRequirements(requirements) {
  fields(requirements, ["manufacturer", "package_count", "requires_dietary_proof"]);
  if ("manufacturer" in requirements &&
      (unknownValues.has(normalized(requirements.manufacturer)) || requirements.manufacturer.length > 120)) invalid();
  if ("package_count" in requirements &&
      (!Number.isSafeInteger(requirements.package_count) || requirements.package_count < 1)) invalid();
  if ("requires_dietary_proof" in requirements && typeof requirements.requires_dietary_proof !== "boolean") invalid();
}

function inspectProduct(product, requirements) {
  const missing = [], conflicts = [];
  if (requirements.manufacturer) {
    const source = normalized(product.manufacturer);
    if (unknownValues.has(source)) missing.push("manufacturer");
    else if (source !== normalized(requirements.manufacturer)) conflicts.push("manufacturer");
  }
  if (requirements.package_count) {
    const count = Number(product.quantity_in_package);
    if (product.quantity_in_package_raw || !Number.isSafeInteger(count) || count <= 0) missing.push("package_count");
    else if (count !== requirements.package_count) conflicts.push("package_count");
  }
  // The current publication has no verified dietary certification field.
  // A claim in a commercial product name cannot establish suitability.
  if (requirements.requires_dietary_proof) missing.push("dietary_proof");
  return { product, catalog_profile: catalogProfile(product), missing, conflicts, eligible_for_selection: !missing.length && !conflicts.length };
}

function validateQuote(quote) {
  fields(quote, ["regions", "store_ids", "unit", "quantity"]);
  for (const [values, max] of [[quote.regions, 8], [quote.store_ids, 64]]) {
    if (!Array.isArray(values) || !values.length || values.length > max || new Set(values).size !== values.length ||
        values.some(value => typeof value !== "string" || !value.trim() || value.length > 150)) invalid();
  }
  if (quote.unit === "package") {
    if (!Number.isSafeInteger(quote.quantity) || quote.quantity < 1 || quote.quantity > 100000000) invalid();
  } else if (quote.unit === "kg") {
    if (typeof quote.quantity !== "string" || !/^\d{1,9}(?:\.\d{1,12})?$/.test(quote.quantity) ||
        !(Number(quote.quantity) > 0 && Number(quote.quantity) <= 100000000)) invalid();
  } else invalid();
}

export async function resolveIntent(request, execute) {
  fields(request, ["operation", "lookup", "requirements", "approval", "quote"]);
  const lookup = lookupRequest(request.lookup);
  const requirements = request.requirements === undefined ? {} : request.requirements;
  validateRequirements(requirements);
  const approval = request.approval;
  if ("approval" in request) {
    fields(approval, ["product_id", "release_id"]);
    if (typeof approval.product_id !== "string" || !productId.test(approval.product_id) ||
        typeof approval.release_id !== "string" || !releaseId.test(approval.release_id)) invalid();
  }
  if ("quote" in request) {
    if (!approval) invalid();
    validateQuote(request.quote);
  }

  const result = await execute(lookup);
  if (result.status !== 200) return result;
  const source = result.data;
  const candidates = source.products.map(item => inspectProduct(item, requirements));
  const reply = {
    schema_version: source.schema_version, release_id: source.release_id, generated_at: source.generated_at,
    state: candidates.some(row => row.eligible_for_selection) ? "awaiting_choice" : "needs_clarification",
    candidates, has_more: source.has_more, selected_product_id: null, quote: null,
  };
  if (!approval) return { status: 200, data: reply };
  if (approval.release_id !== source.release_id) {
    return { status: 200, data: { ...reply, state: "review_release" } };
  }
  const selected = candidates.find(row => row.product.id === approval.product_id);
  if (!selected?.eligible_for_selection) {
    return { status: 200, data: { ...reply, state: "needs_clarification" } };
  }
  reply.state = "confirmed";
  reply.selected_product_id = approval.product_id;
  if (!request.quote) return { status: 200, data: reply };

  const { regions, store_ids, unit, quantity } = request.quote;
  const priced = await execute({ operation: "basket", regions, store_ids,
    lines: [{ product_id: approval.product_id, unit, quantity }] });
  if (priced.status !== 200) return priced;
  if (priced.data.release_id !== approval.release_id) {
    // The reader atomically changed between search and basket. No stale
    // candidates or new prices are returned as belonging to the old release.
    return { status: 200, data: { schema_version: priced.data.schema_version,
      release_id: priced.data.release_id, generated_at: priced.data.generated_at,
      state: "review_release", selected_product_id: null, candidates: [], has_more: false, quote: null } };
  }
  reply.quote = priced.data;
  return { status: 200, data: reply };
}
