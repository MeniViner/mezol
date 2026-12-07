// Run against isolated local servers; no external provider calls.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import http from "node:http";

const base = process.env.BASE || "http://127.0.0.1:4496";
const off = process.env.OFF_BASE || "http://127.0.0.1:4499";
const fixture = process.env.FIXTURE_BASE || "http://127.0.0.1:4498";
const input = JSON.parse(await readFile(process.env.BASKET_REQUEST, "utf8"));
delete input.at;
delete input.eligibility;
const call = async (request, origin = base, headers = {}) => {
  const began = performance.now();
  const response = await fetch(origin + "/api/serving/v1", {
    method: "POST", headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(request), signal: AbortSignal.timeout(10000),
  });
  const data = await response.json();
  return { status: response.status, data, ms: performance.now() - began,
    encodedBytes: Number(response.headers.get("content-length")),
    storage: response.headers.get("server-timing") };
};
assert.equal((await call(input, off)).status, 404);
assert.equal((await call(input, base, { "sec-fetch-site": "cross-site" })).status, 403);
assert.equal((await call(input, base, { "content-type": "text/plain" })).status, 415);
assert.equal((await call({ text: "x".repeat(12000) })).status, 413);
const cold = await call(input);
assert.equal(cold.status, 200);
assert.equal(cold.data.lines.length, 20);
const cells = cold.data.lines.flatMap((line) => Object.values(line.stores));
assert.equal(cells.length, 80);
assert.equal(cells.filter((cell) => cell.price_status === "listed").length, 52);
assert.ok(cells.filter((cell) => cell.price_status === "missing")
  .every((cell) => cell.price_cents === null && cell.line_total_cents === null));
for (const invalid of [null, [], { operation: "unknown" },
  { ...input, identity: "private-account" }, { ...input, lines: Array(51).fill(input.lines[0]) },
  { ...input, regions: ["../private"] }, { ...input, lines: [input.lines[0], input.lines[0]] }]) {
  assert.equal((await call(invalid)).status, 400);
}
const chunked = await new Promise((resolve, reject) => {
  const req = http.request(base + "/api/serving/v1", { method: "POST",
    headers: { "content-type": "application/json", "transfer-encoding": "chunked" } },
    (res) => { res.resume(); res.on("end", () => resolve(res.statusCode)); });
  req.on("error", reject);
  req.end(JSON.stringify(input));
});
assert.equal(chunked, 413);
const warm = [];
for (let i = 0; i < 30; i++) {
  const next = await call(input);
  assert.equal(next.status, 200);
  assert.deepEqual(next.data, cold.data);
  warm.push(next.ms);
}
warm.sort((a, b) => a - b);
const burst = await Promise.all(Array.from({ length: 64 }, () => call(input)));
assert.ok(burst.every((r) => [200, 503].includes(r.status)));
assert.ok(burst.some((r) => r.status === 200));
assert.ok(burst.some((r) => r.status === 503));
assert.equal((await call(input)).status, 200);
const milk = { product_id: "f68207607f075e7310a44758095f49c1", quantity: 2 };
const club = await call({ operation: "basket", regions: ["south"],
  store_ids: ["mezol:store:v1:7290027600007:1:7"], lines: [milk] }, fixture);
assert.equal(club.status, 200);
const quoted = Object.values(club.data.lines[0].stores)[0];
assert.equal(quoted.line_total_cents, 1800);
assert.equal(quoted.promotions[0].offer_total_cents, 1250);
assert.equal(quoted.promotions[0].eligibility, "club_quote");
console.log(JSON.stringify({ checks: "flag, HTTP boundaries, duplicate promotion, source matrix, load recovery",
  lines: 20, cells: 80, listed: 52, missing: 28, requestBytes: Buffer.byteLength(JSON.stringify(input)),
  cold: { ms: cold.ms, encodedBytes: cold.encodedBytes, storage: cold.storage },
  warm: { samples: warm.length, medianMs: warm[15], p95Ms: warm[28] },
  burst: { requests: burst.length, accepted: burst.filter((r) => r.status === 200).length,
    refused: burst.filter((r) => r.status === 503).length,
    maxMs: Math.max(...burst.map((r) => r.ms)), recovered: true } }));
