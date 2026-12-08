import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile, unlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { catalogImagesPath, catalogImagesRoute } from "../lib/catalog-images.mjs";

const hash = value => createHash("sha256").update(value).digest("hex");
const id = "a".repeat(32);
const gtin = "07290001045688";
const query = catalogImagesPath + "?category=beverages&product_id=" + id + "&gtin=" + gtin.slice(1);
const fallback = { kind: "category", category: "beverages" };
const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNQWlX+HwAEeAJDj+9DaAAAAABJRU5ErkJggg==", "base64");
const proof = "Synthetic test review for a one-pixel fixture. No real product or supplier rights.";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "mezol-catalog-image-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await Promise.all(["entries", "proofs", "assets"].map(dir => mkdir(join(root, dir))));
  const entryPath = join(root, "entries", id + ".json");
  const assetPath = join(root, "assets", hash(bytes));
  const proofPath = join(root, "proofs", hash(proof));
  const record = {
    schema_version: 1, status: "approved", product_id: id, gtin, identity_confidence: "gtin_package_reported",
    catalog_release_id: "b".repeat(64), asset_sha256: hash(bytes), evidence_sha256: hash(proof),
    source_url: "https://catalog.example.invalid/test-pixel", source_revision: "fixture-1",
    reviewed_at: "2020-01-01T00:00:00Z",
    rights: { license: "Local fixture", license_url: null, attribution: "Test fixture",
      scope: "catalog_display_and_cache", valid_from: "2020-01-01T00:00:00Z", valid_until: "2099-01-01T00:00:00Z" },
  };
  const save = row => writeFile(entryPath, JSON.stringify(row));
  await Promise.all([save(record), writeFile(assetPath, bytes), writeFile(proofPath, proof)]);
  return { root, record, save, entryPath, assetPath, proofPath };
}

async function localRoute(t, root, clock = Date.now) {
  const route = catalogImagesRoute(root, clock);
  const server = createServer((req, res) => route(req, res, new URL(req.url, "http://localhost")));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const base = "http://127.0.0.1:" + server.address().port;
  return (path, options) => fetch(base + path, options);
}

test("generic needs and empty catalog return a category or neutral placeholder without external requests", async t => {
  const get = await localRoute(t);
  assert.deepEqual((await (await get(query)).json()).image, fallback);
  assert.deepEqual((await (await get(catalogImagesPath + "?category=produce")).json()).image, { kind: "category", category: "produce" });
  for (const params of ["", "?category=unmapped", "?gtin=12345", "?category=__proto__"]) {
    const response = await get(catalogImagesPath + params);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).image, { kind: "placeholder" });
  }
  assert.equal((await get(catalogImagesPath + "?category=produce&category=beverages")).status, 400);
  assert.equal((await get(catalogImagesPath + "?source_url=unused")).status, 400);
  assert.equal((await get(query, { method: "POST" })).status, 405);
});

test("an approved exact pack returns only the public credit and serves the verified image bytes", async t => {
  const { root, record } = await fixture(t);
  const get = await localRoute(t, root);
  const response = await get(query);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const data = await response.json();
  assert.equal(data.image.kind, "product");
  assert.equal(data.image.gtin, gtin);
  assert.equal(data.image.product_id, id);
  assert.deepEqual(data.fallback, fallback);
  for (const key of ["source_url", "source_revision", "reviewed_at", "catalog_release_id"]) assert.equal(data.image[key], record[key]);
  assert.equal(data.image.attribution, record.rights.attribution);
  assert.equal(data.image.license, record.rights.license);
  assert.equal(JSON.stringify(data).includes(record.evidence_sha256), false);
  const asset = await get(data.image.url);
  assert.equal(asset.status, 200);
  assert.equal(asset.headers.get("cache-control"), "no-store");
  assert.equal(asset.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await asset.arrayBuffer()), bytes);
  assert.equal((await get(data.image.url.replace(record.asset_sha256, "c".repeat(64)))).status, 404);
});

test("a shared barcode, mismatched pack or missing identity never substitutes another image", async t => {
  const { root, record, save } = await fixture(t);
  const get = await localRoute(t, root);
  for (const url of [query.replace(id, "c".repeat(32)), query.replace(gtin.slice(1), "3014260283254"),
    query.replace(gtin.slice(1), "7290001045680"), query.replace("&product_id=" + id, "")]) {
    assert.deepEqual((await (await get(url)).json()).image, fallback);
  }
  for (const edit of [{ product_id: "d".repeat(32) }, { gtin: "03014260283254" },
    { identity_confidence: "legacy_retailer_gtin" }, { catalog_release_id: null }]) {
    await save({ ...record, ...edit });
    assert.deepEqual((await (await get(query)).json()).image, fallback);
  }
});

test("revocation, removal or expiry blocks the next lookup and a previously returned asset URL", async t => {
  const { root, record, save, entryPath } = await fixture(t);
  let now = Date.parse("2026-12-08T00:00:00Z");
  const get = await localRoute(t, root, () => now);
  const { image } = await (await get(query)).json();
  async function unavailable() {
    assert.deepEqual((await (await get(query)).json()).image, fallback);
    assert.equal((await get(image.url)).status, 404);
  }
  await save({ ...record, status: "withdrawn" });
  await unavailable();
  await unlink(entryPath);
  await unavailable();
  await save(record);
  now = Date.parse(record.rights.valid_until);
  await unavailable();
});

test("incomplete or invalid permission, mismatched evidence and corrupt assets fall back", async t => {
  const { root, record, save, assetPath, proofPath } = await fixture(t);
  const get = await localRoute(t, root, () => Date.parse("2026-12-08T00:00:00Z"));
  const { image } = await (await get(query)).json();
  async function check() {
    assert.deepEqual((await (await get(query)).json()).image, fallback);
    assert.equal((await get(image.url)).status, 404);
  }
  for (const rights of [{ scope: "unreviewed" }, { license: "" }, { attribution: null },
    { valid_until: undefined }, { valid_until: "2026-02-30T12:00:00Z" },
    { valid_from: "2030-01-01T00:00:00Z" }]) {
    await save({ ...record, rights: { ...record.rights, ...rights } });
    await check();
  }
  for (const edit of [{ source_url: "file:///private/test" }, { source_revision: "" },
    { reviewed_at: "2030-01-01T00:00:00Z" }]) {
    await save({ ...record, ...edit });
    await check();
  }
  await save(record);
  await writeFile(proofPath, "changed evidence");
  await check();
  await unlink(proofPath);
  await check();
  await writeFile(proofPath, proof);
  await writeFile(assetPath, "changed bytes");
  await check();
  const text = Buffer.from("this file is not a raster image");
  await writeFile(join(root, "assets", hash(text)), text);
  await save({ ...record, asset_sha256: hash(text) });
  await check();
});

test("the normal Node HTTP entry point serves the curated fixture and honors withdrawal without restart", async t => {
  const { root, record, save } = await fixture(t);
  const probe = createServer();
  await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL("../", import.meta.url),
    env: { PATH: process.env.PATH, PORT: String(port), HOST: "127.0.0.1",
      DATA_DIR: join(root, "state"), SESSION_SECRET: "test-only", MEZOL_CATALOG_IMAGE_ROOT: root },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(child, "exit");
  t.after(async () => { child.kill(); await exited; });
  const stdout = createInterface({ input: child.stdout });
  const timeout = setTimeout(() => child.kill(), 8000);
  try {
    const [line] = await Promise.race([once(stdout, "line"), exited.then(() => { throw Error("server exited before startup"); })]);
    assert.match(line, /localhost/);
  } finally { clearTimeout(timeout); stdout.close(); }
  const base = "http://127.0.0.1:" + port;
  const get = url => fetch(base + url);
  const { image } = await (await get(query)).json();
  assert.equal(image.kind, "product");
  assert.equal((await get(image.url)).status, 200);
  await save({ ...record, status: "withdrawn" });
  assert.deepEqual((await (await get(query)).json()).image, fallback);
  assert.equal((await get(image.url)).status, 404);
});
