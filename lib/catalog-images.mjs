import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

export const catalogImagesPath = "/api/catalog/v1/images";
const productId = /^[a-f0-9]{32}$/;
const sha256 = /^[a-f0-9]{64}$/;
const categoryKeys = new Set(["produce", "bakery", "dairy-eggs", "meat-fish", "pantry",
  "frozen", "snacks", "beverages", "cleaning", "personal-care", "household", "baby", "pets"]);
const allowedQuery = new Set(["product_id", "gtin", "category"]);
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const nonempty = value => typeof value === "string" && value.trim().length > 0 && value.length <= 500;

// F emits the zero-padded form. The pack-specific F ID is a second, mandatory key.
function canonicalGtin(value) {
  if (typeof value !== "string" || !/^(?:\d{8}|\d{12,14})$/.test(value) || /^0+$/.test(value)) return null;
  const normalized = value.padStart(14, "0");
  const sum = [...normalized].reduce((total, digit, i) => total + Number(digit) * (i % 2 ? 1 : 3), 0);
  return sum % 10 === 0 ? normalized : null;
}

function publicLink(value) {
  if (!nonempty(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch { return false; }
}

function instant(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value)) return NaN;
  const stamp = Date.parse(value);
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 19) === value.slice(0, 19) ? stamp : NaN;
}

async function boundedFile(path, maxBytes) {
  const handle = await open(path, "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size <= 0 || stat.size > maxBytes) return null;
    return await handle.readFile();
  } finally { await handle.close(); }
}

function rasterType(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "image/png";
  if (bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))) return "image/jpeg";
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}

function currentApproval(record, id, gtin, now) {
  if (record?.schema_version !== 1 || record.status !== "approved" || record.product_id !== id ||
      record.gtin !== gtin || record.identity_confidence !== "gtin_package_reported" ||
      !sha256.test(record.catalog_release_id || "") ||
      !sha256.test(record.asset_sha256 || "") || !sha256.test(record.evidence_sha256 || "") ||
      !publicLink(record.source_url) || !nonempty(record.source_revision) ||
      !nonempty(record.rights?.license) || !nonempty(record.rights.attribution) ||
      record.rights.scope !== "catalog_display_and_cache" ||
      (record.rights.license_url != null && !publicLink(record.rights.license_url))) return false;
  return instant(record.reviewed_at) <= now && instant(record.rights.valid_from) <= now &&
    (record.rights.valid_until === null || instant(record.rights.valid_until) > now);
}

function fallbackFor(category) {
  return categoryKeys.has(category) ? { kind: "category", category } : { kind: "placeholder" };
}

export function catalogImagesRoute(root, clock = Date.now) {
  if (root && !isAbsolute(root)) throw new Error("MEZOL_CATALOG_IMAGE_ROOT must be absolute");

  async function approved(id, gtin, expectedHash) {
    if (!root || !id || !productId.test(id) || !gtin) return null;
    try {
      const entry = await boundedFile(join(root, "entries", id + ".json"), 16 * 1024);
      if (!entry) return null;
      const record = JSON.parse(entry);
      if (!currentApproval(record, id, gtin, clock()) ||
          (expectedHash !== undefined && expectedHash !== record.asset_sha256)) return null;
      const [proof, bytes] = await Promise.all([
        boundedFile(join(root, "proofs", record.evidence_sha256), 2 * 1024 * 1024),
        boundedFile(join(root, "assets", record.asset_sha256), 2 * 1024 * 1024),
      ]);
      if (!proof || digest(proof) !== record.evidence_sha256 ||
          !bytes || digest(bytes) !== record.asset_sha256) return null;
      const type = rasterType(bytes);
      if (!type || !currentApproval(record, id, gtin, clock())) return null;
      return { record, bytes, type };
    } catch {
      // A missing publication, withdrawal or corrupt cache cannot stop list rendering.
      return null;
    }
  }

  return async function handleCatalogImage(req, res, url) {
    const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
    function json(status, data) {
      res.writeHead(status, { ...headers, "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(data));
    }
    if (req.method !== "GET") {
      res.setHeader("allow", "GET");
      return json(405, { error: "method_not_allowed" });
    }
    if (url.pathname !== catalogImagesPath) {
      const parts = url.pathname.slice(catalogImagesPath.length + 1).split("/");
      const [id, gtin, hash] = parts;
      if (parts.length !== 3 || !sha256.test(hash) || url.search || canonicalGtin(gtin) !== gtin) {
        return json(404, { error: "image_unavailable" });
      }
      const hit = await approved(id, gtin, hash);
      if (!hit) return json(404, { error: "image_unavailable" });
      res.writeHead(200, { ...headers, "content-type": hit.type, "content-length": hit.bytes.length });
      return res.end(hit.bytes);
    }
    const params = url.searchParams;
    if ([...params.keys()].some(key => !allowedQuery.has(key) || params.getAll(key).length !== 1)) {
      return json(400, { error: "invalid_request" });
    }
    const fallback = fallbackFor(params.get("category"));
    const id = params.get("product_id"), gtin = canonicalGtin(params.get("gtin"));
    const hit = await approved(id, gtin);
    if (!hit) return json(200, { schema_version: 1, image: fallback, fallback });
    const { record } = hit;
    const image = {
      kind: "product", product_id: id, gtin,
      url: [catalogImagesPath, id, gtin, record.asset_sha256].join("/"),
      content_type: hit.type, catalog_release_id: record.catalog_release_id,
      source_url: record.source_url, source_revision: record.source_revision, reviewed_at: record.reviewed_at,
      license: record.rights.license, license_url: record.rights.license_url || null,
      attribution: record.rights.attribution, valid_until: record.rights.valid_until,
    };
    return json(200, { schema_version: 1, image, fallback });
  };
}
