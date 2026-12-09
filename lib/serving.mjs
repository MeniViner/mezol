import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { isAbsolute } from "node:path";
import { gzip } from "node:zlib";
import { promisify } from "node:util";
import { resolveIntent } from "./intent-quote.mjs";
import { planBasket } from "./basket-plan.mjs";
import { discover } from "./discovery.mjs";
import { includesAttributeEvidence, withCatalogAttributes } from "./catalog-attributes.mjs";
import { catalogAlternatives } from "./catalog-alternatives.mjs";

const zip = promisify(gzip);
const script = fileURLToPath(new URL("../serving/bridge.py", import.meta.url));
const rejectRequest = (status) => Object.assign(new Error("Serving request rejected"), { status });

function engineProcess(env) {
  const root = env.MEZOL_SERVING_ROOT;
  const config = env.MEZOL_SERVING_STORAGE;
  const directory = env.MEZOL_SERVING_RELEASE;
  if (!root || !isAbsolute(root) || Boolean(config) === Boolean(directory) ||
      !isAbsolute(config || directory)) throw Error("Set absolute MeZol serving paths");
  const args = [script, config ? "--storage-config" : "--directory", config || directory];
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
        const result = JSON.parse(row);
        const request = pending.shift();
        if (!request) { fail(); return; }
        clearTimeout(request.timer);
        request.resolve(result);
      } catch { fail(); }
    });
    return fail;
  }
  let reset;
  return (request) => new Promise((resolve, reject) => {
    if (pending.length >= 8) { reject(rejectRequest(503)); return; }
    if (!process) reset = start();
    const timer = setTimeout(reset, 7000);
    pending.push({ resolve, reject, timer });
    process.stdin.write(JSON.stringify(request) + "\n");
  });
}

export function servingExecutor(env) {
  if (env.MEZOL_SERVING_STOP === "1") return async () => ({status:503});
  return env.MEZOL_NATIONAL_SHOPPING === "1" ? withCatalogAttributes(engineProcess(env),env) : null;
}

export function servingRoute(env, execute = servingExecutor(env)) {
  if (!execute) return null;
  return async (req, res) => {
    let status, data, metrics;
    try {
      if (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin") {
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
      let result;
      if (request?.operation === "plan_basket") result = await planBasket(request, execute);
      else if (request?.operation === "resolve_intent") result = await resolveIntent(request, execute);
      else if (request?.operation === "discover") result = await discover(request, execute);
      else if (request?.operation === "alternatives") result = await catalogAlternatives(request, execute);
      else if (["basket_for_plan", "basket_for_checkout"].includes(request?.operation)) throw rejectRequest(400);
      else result = await execute(request);
      ({ status, data, metrics } = result);
      if (status === 200) {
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
    const plain = Buffer.from(JSON.stringify(data));
    const compressed = plain.length > 512 && /\bgzip\b/.test(req.headers["accept-encoding"] || "");
    const body = compressed ? await zip(plain) : plain;
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "content-length": body.length,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      vary: "Accept-Encoding",
      ...(compressed && { "content-encoding": "gzip" }),
      ...(metrics && { "server-timing": `serving;dur=${metrics.ms};desc="${metrics.bytes} bytes / ${metrics.objects} objects"` }),
    });
    res.end(body);
  };
}
