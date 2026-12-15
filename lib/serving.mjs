import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { isAbsolute } from "node:path";
import { gzip, gzipSync } from "node:zlib";
import { promisify } from "node:util";
import { performance } from "node:perf_hooks";
import { resolveIntent } from "./intent-quote.mjs";
import { planBasket } from "./basket-plan.mjs";
import { discover } from "./discovery.mjs";
import { includesAttributeEvidence, withCatalogAttributes } from "./catalog-attributes.mjs";
import { catalogAlternatives } from "./catalog-alternatives.mjs";
import { dataRelease, isDataRelease, runtimeBuild } from "./runtime-provenance.mjs";

const zip = promisify(gzip);
const fastGzip = { level: 3 };
const inlineGzipLimit = 192 * 1024;
const script = fileURLToPath(new URL("../serving/bridge.py", import.meta.url));
const rejectRequest = (status) => Object.assign(new Error("Serving request rejected"), { status });
const quoteOperations = new Set(["basket", "plan_basket", "resolve_intent", "alternatives"]);

function validQuoteRelease(request, data) {
  const review = data?.state === "review_release";
  if (data?.schema_version !== 1 || (!isDataRelease(data.release_id) &&
      !(request.operation === "plan_basket" && review && data.release_id === null))) return false;
  const expected = request.operation === "resolve_intent" ? request.approval?.release_id : request.release_id;
  if (expected !== undefined && expected !== data.release_id && !review) return false;
  return request.operation !== "resolve_intent" || data.quote === null ||
    (!review && data.quote?.schema_version === 1 && data.quote.release_id === data.release_id);
}

function acceptsGzip(header) {
  return (header || "").split(",").some(value => {
    const token = /^\s*gzip\s*(?:;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/i.exec(value);
    return token && (token[1] === undefined || Number(token[1]) > 0);
  });
}

function engineProcess(env) {
  const root = env.MEZOL_SERVING_ROOT;
  const config = env.MEZOL_SERVING_STORAGE;
  const directory = env.MEZOL_SERVING_RELEASE;
  const manifest = env.MEZOL_SERVING_REGION_MANIFEST;
  const sources = [config, directory, manifest].filter(Boolean);
  if (!root || !isAbsolute(root) || sources.length !== 1 || !isAbsolute(sources[0]))
    throw Error("Set absolute MeZol serving paths");
  const args = [script, config ? "--storage-config" : manifest ? "--region-manifest" : "--directory", sources[0]];
  if ((directory || manifest) && env.MEZOL_REQUIRED_RELEASE) args.push("--release-id", env.MEZOL_REQUIRED_RELEASE);
  if (env.MEZOL_SERVING_AT) args.push("--at", env.MEZOL_SERVING_AT);
  let process, pending = [];
  function start() {
    // -P skips the adapter directory. The pinned F checkout supplies its packages.
    const child = spawn(env.MEZOL_SERVING_PYTHON || "python3", ["-P", ...args], {
      cwd: root, env: { PATH: env.PATH, PYTHONPATH: root, PYTHONUTF8: "1", PYTHONDONTWRITEBYTECODE: "1" },
      stdio: ["pipe", "pipe", "ignore"],
    });
    process = child;
    const fail = () => {
      if (process !== child) return;
      process = null;
      child.kill();
      for (const item of pending.splice(0)) {
        clearTimeout(item.timer);
        item.reject(rejectRequest(503));
      }
    };
    child.on("error", fail);
    child.on("exit", fail);
    child.stdin.on("error", fail);
    createInterface({ input: child.stdout }).on("line", (row) => {
      if (process !== child) return;
      try {
        const decodeStarted = performance.now();
        const result = JSON.parse(row);
        const decodedAt = performance.now();
        const request = pending[0];
        if (!request) { fail(); return; }
        if (env.MEZOL_REQUIRED_RELEASE && result.status === 200 && result.data?.release_id !== env.MEZOL_REQUIRED_RELEASE)
          request.reject(rejectRequest(503));
        else {
          if (result.metrics) {
            result.metrics.reader_ms = performance.now() - request.began;
            result.metrics.reader_decode_ms = decodedAt - decodeStarted;
            result.metrics.reader_overhead_ms = Math.max(0,
              result.metrics.reader_ms - result.metrics.ms - (result.metrics.encode_ms ?? 0));
          }
          request.resolve(result);
        }
        clearTimeout(request.timer);
        pending.shift();
      } catch { fail(); }
    });
    return fail;
  }
  let reset;
  const execute = (request, sources) => new Promise((resolve, reject) => {
    const began = performance.now();
    if (pending.length >= 8) { reject(rejectRequest(503)); return; }
    if (!process) reset = start();
    const timer = setTimeout(reset, 7000);
    pending.push({ resolve, reject, timer, began });
    process.stdin.write(JSON.stringify(manifest ? { request, sources } : request) + "\n");
  });
  execute.close = () => reset?.();
  return execute;
}

export function servingExecutor(env) {
  if (env.MEZOL_SERVING_STOP === "1") return async () => ({status:503});
  if (env.MEZOL_NATIONAL_SHOPPING !== "1") return null;
  const size = Number(env.MEZOL_READER_COUNT ?? 1);
  if (!Number.isInteger(size) || size < 1 || size > 4) throw Error("Invalid reader count");
  const readers = Array.from({length:size}, () => ({execute:engineProcess(env), active:0}));
  // Prefer a warm reader when idle. Each process has its own bounded queue,
  // but all share the SQLite budget, live pointer checks and emergency stop.
  const dispatch = async (request, sources) => {
    const worker = readers.reduce((a,b) => a.active <= b.active ? a : b);
    worker.active++;
    try { return await worker.execute(request, sources); }
    finally { worker.active--; }
  };
  const execute = withCatalogAttributes(dispatch, env);
  execute.close = () => readers.forEach(reader => reader.execute.close());
  return execute;
}

export function servingRoute(env, execute = servingExecutor(env), {
  build = runtimeBuild(env), allowValidatedOrigin = false, admit = null,
} = {}) {
  if (!execute) return null;
  return async (req, res) => {
    let status, data, metrics, applicationMs, bodyMs, provenanceTiming;
    const began = performance.now();
    try {
      if (!allowValidatedOrigin && req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin") {
        throw rejectRequest(403);
      }
      if (req.headers["content-type"]?.split(";")[0] !== "application/json") {
        throw rejectRequest(415);
      }
      const limit = 12000;
      // Require a bounded body before reading it and reject incomplete bodies.
      const length = Number(req.headers["content-length"]);
      if (!Number.isSafeInteger(length) || length <= 0 || length > limit) {
        res.setHeader("connection", "close");
        req.resume();
        throw rejectRequest(413);
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      let request;
      try { request = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
      catch { throw rejectRequest(400); }
      if (admit) admit(request ?? {});
      bodyMs = performance.now() - began;
      const run = reader => {
        if (request?.operation === "plan_basket") return planBasket(request, reader);
        if (request?.operation === "resolve_intent") return resolveIntent(request, reader);
        if (request?.operation === "discover") return discover(request, reader);
        if (request?.operation === "alternatives") return catalogAlternatives(request, reader);
        if (["basket_for_plan", "basket_for_checkout"].includes(request?.operation)) throw rejectRequest(400);
        return reader(request);
      };
      const result = await (execute.withSnapshot ? execute.withSnapshot(run) : run(execute));
      applicationMs = performance.now() - began - bodyMs;
      ({ status, data, metrics } = result);
      if (status === 200) {
        if (quoteOperations.has(request?.operation)) {
          if (!validQuoteRelease(request, data)) {
            provenanceTiming = "provenance_invalid";
            throw rejectRequest(503);
          }
          if (data.state === "review_release") provenanceTiming = "release_review";
          const { build_sha, image_digest, data_release, ...quote } = data;
          data = { ...quote, ...build, ...dataRelease(quote.release_id) };
        }
        const kind = ["retailer_snapshot", "synthetic_fixture"].includes(env.MEZOL_SERVING_DATA_KIND)
          ? env.MEZOL_SERVING_DATA_KIND : "unclassified";
        data = {...data, source_context:{kind, access:"published_release", evaluation_clock:env.MEZOL_SERVING_AT ? "replay" : "current",
          ...(includesAttributeEvidence(data) && {attribute_evidence:"online_required"})}};
      }
    } catch (err) {
      status = err.status || 503;
    }
    if (status !== 200) data = { error: ({400:"invalid_request",403:"cross_origin",404:"not_found",409:"release_changed",
      413:"request_too_large",415:"unsupported_media_type",429:"rate_limited"})[status] ?? "serving_unavailable" };
    const encodingStarted = performance.now();
    const plain = Buffer.from(JSON.stringify(data));
    const jsonEncoded = performance.now();
    const compressed = plain.length > 512 && acceptsGzip(req.headers["accept-encoding"]);
    let body = plain;
    if (compressed) {
      // A small response costs less to compress inline than to queue another
      // worker on a CPU-limited process. Larger responses yield the event loop.
      body = plain.length <= inlineGzipLimit ? gzipSync(plain, fastGzip) : await zip(plain, fastGzip);
    }
    const wireEncoded = performance.now();
    const duration = (name, ms) => `${name};dur=${ms.toFixed(2)}`;
    const timings = [
      ...(Number.isFinite(req.retailerAuthMs) ? [duration("auth", req.retailerAuthMs)] : []),
      ...(Number.isFinite(bodyMs) ? [duration("request", bodyMs)] : []),
      ...(Number.isFinite(applicationMs) ? [duration("application", applicationMs)] : []),
      ...(provenanceTiming ? [provenanceTiming] : []),
      ...(metrics ? [`serving;dur=${metrics.ms};desc="${metrics.bytes} bytes / ${metrics.objects} objects"`] : []),
      ...Object.entries(metrics ?? {}).filter(([name, value]) => name.endsWith("_ms") && Number.isFinite(value))
        .map(([name, value]) => duration(name.slice(0, -3), value)),
      duration("wire_json", jsonEncoded - encodingStarted),
      ...(compressed ? [duration("wire_gzip", wireEncoded - jsonEncoded)] : []),
      duration("wire_encode", wireEncoded - encodingStarted),
    ];
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "content-length": body.length,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      vary: [res.getHeader("vary"), "Accept-Encoding"].filter(Boolean).join(", "),
      ...(status === 503 && { "retry-after": "1" }),
      ...(status === 429 && { "retry-after": "60" }),
      ...(compressed && { "content-encoding": "gzip" }),
      "server-timing": timings.join(", "),
    });
    res.end(body);
  };
}
