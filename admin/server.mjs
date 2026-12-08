// Private desktop entry point. The shopper server never receives a workstation credential.
import http from "node:http";
import { randomBytes, timingSafeEqual, webcrypto } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkedSource, collect, googleReader, shopAnalytics, SourceError, visitorReport } from "./data.js";
import { readServers, renderReview } from "./servers.mjs";
const exec = promisify(execFile);
const base = new URL("./", import.meta.url),
  secret = () => randomBytes(32).toString("base64url");
const equal = (a, b) => {
  const x = Buffer.from(a || ""), y = Buffer.from(b || "");
  return x.length === y.length && timingSafeEqual(x, y);
};
const readerAccount = process.env.MEZOL_ANALYTICS_READER_ACCOUNT?.trim();
let googleSession, analyticsSession;
async function cloudCredential() {
  if (!googleSession || googleSession.until < Date.now()) {
    const entry = { until: Date.now() + 45 * 60000 };
    entry.promise = exec("gcloud", ["auth", "print-access-token", "--quiet"], {
      timeout: 18000,
      maxBuffer: 16384,
    })
      .then((r) => r.stdout.trim()).catch(() => {
        if (googleSession === entry) googleSession = null;
        throw new SourceError("auth");
      });
    googleSession = entry;
  }
  return googleSession.promise;
}
async function reportingCredential() {
  if (process.env.MEZOL_ANALYTICS_TOKEN) return process.env.MEZOL_ANALYTICS_TOKEN;
  if (!readerAccount) throw new SourceError("reader");
  if (!analyticsSession || analyticsSession.until < Date.now()) {
    const entry = { until: Date.now() + 25 * 60000 };
    entry.promise = (async () => {
      const url = "https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/" +
        readerAccount + ":generateAccessToken";
      const res = await fetch(url, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        headers: {
          "Authorization": "Bearer " + await cloudCredential(),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          scope: ["https://www.googleapis.com/auth/analytics.readonly"],
          lifetime: "1800s",
        }),
      });
      if (!res.ok) {
        throw new SourceError(
          res.status === 403 ? "reader" : res.status === 401 ? "auth" : "connection",
        );
      }
      const data = await res.json();
      if (typeof data.accessToken !== "string" || !data.accessToken) {
        throw new SourceError("invalid");
      }
      return data.accessToken;
    })().catch((error) => {
      if (analyticsSession === entry) analyticsSession = null;
      throw error instanceof SourceError ? error : new SourceError("connection");
    });
    analyticsSession = entry;
  }
  return analyticsSession.promise;
}
async function localGoogle(url, body) {
  const analytics = new URL(url).hostname === "analyticsdata.googleapis.com";
  const read = googleReader(analytics ? reportingCredential : cloudCredential);
  const previous = analytics ? analyticsSession : googleSession;
  try {
    return await read(url, body);
  } catch (error) {
    if (error.code !== "auth" || (analytics && process.env.MEZOL_ANALYTICS_TOKEN) || !previous) {
      throw error;
    }
    if (analytics && analyticsSession === previous) analyticsSession = null;
    if (!analytics && googleSession === previous) googleSession = null;
    return read(url, body);
  }
}
export function cachedCollector(read, ttl = 4 * 60000) {
  const cache = new Map();
  return (days, refresh = false) => {
    const k = cache.get(days), now = Date.now();
    if (
      k &&
      (k.pending || (!refresh && k.expires > now) || k.started + 12000 > now)
    ) return k.promise;
    const entry = { pending: true, started: now };
    entry.promise = Promise.resolve().then(() => read(days)).then((data) => {
      entry.pending = false;
      entry.expires = Date.now() + ttl;
      return data;
    })
      .catch((error) => {
        if (cache.get(days) === entry) cache.delete(days);
        throw error;
      });
    cache.set(days, entry);
    return entry.promise;
  };
}
const files = new Map([
  ["/admin/", ["index.html", "text/html; charset=utf-8"]],
  ["/admin/console.css", ["console.css", "text/css; charset=utf-8"]],
  ["/admin/pilot-report.css", ["pilot-report.css", "text/css; charset=utf-8"]],
  ...["app.js", "view.js", "data.js", "pilot-report.js"].map(
    (n) => ["/admin/" + n, [n, "text/javascript; charset=utf-8"]],
  ),
  ["/household/citrus.svg", ["../household/citrus.svg", "image/svg+xml"]],
  ["/household/frank-ruhl-libre.ttf", [
    "../household/frank-ruhl-libre.ttf",
    "font/ttf",
  ]],
]);
const localCSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
export async function startOwnerServer(
  {
    port = 0,
    readLive = async () => visitorReport(localGoogle, await shopAnalytics(localGoogle), 7, true),
    read = (days) =>
      collect({
        days,
        google: localGoogle,
        servers: readServers,
        renderReview,
        subtle: webcrypto.subtle,
      }),
  } = {},
) {
  let bootstrap = secret();
  const issued = Date.now(), sessions = new Set(), get = cachedCollector(read);
  const recent = cachedCollector(() => checkedSource(readLive), 25000);
  const cookieName = "mezol_owner_" + randomBytes(6).toString("hex");
  let origin;
  const server = http.createServer(async (req, res) => {
    res.setHeader("cache-control", "no-store");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("content-security-policy", localCSP);
    res.setHeader("x-content-type-options", "nosniff");
    const reply = (status, body, type = "application/json; charset=utf-8") => {
      res.writeHead(status, { "content-type": type });
      res.end(
        typeof body === "string" || Buffer.isBuffer(body)
          ? body
          : JSON.stringify(body),
      );
    };
    if (req.headers.host !== new URL(origin).host) {
      return reply(403, { error: "origin" });
    }
    const u = new URL(req.url, origin),
      key = (req.headers.cookie || "").split(/;\s*/).find((s) =>
        s.startsWith(cookieName + "=")
      )?.slice(cookieName.length + 1);
    const allowed = !!key && sessions.has(key);
    if (req.headers.origin && req.headers.origin !== origin) {
      return reply(403, { error: "origin" });
    }
    if (u.pathname.startsWith("/enter/") && req.method === "GET") {
      if (
        !bootstrap || Date.now() - issued > 10 * 60000 ||
        !equal(u.pathname.slice(7), bootstrap)
      ) return reply(403, { error: "expired" });
      bootstrap = null;
      const session = secret();
      sessions.add(session);
      res.writeHead(303, {
        "set-cookie": cookieName + "=" + session +
          "; HttpOnly; SameSite=Strict; Path=/admin/",
        "location": "/admin/",
      });
      return res.end();
    }
    if (
      req.headers["sec-fetch-site"] === "cross-site" &&
      u.pathname.startsWith("/admin/api/")
    ) return reply(403, { error: "origin" });
    if (u.pathname === "/admin/api/session" && req.method === "GET") {
      return reply(200, { local: true, authorized: allowed });
    }
    if (u.pathname === "/admin/api/logout" && req.method === "POST") {
      if (req.headers.origin !== origin) return reply(403, { error: "origin" });
      sessions.delete(key);
      return reply(200, { ok: true });
    }
    if (req.method !== "GET") return reply(405, { error: "method" });
    if (u.pathname === "/admin/api/visitors-now") {
      if (!allowed) return reply(401, { error: "auth" });
      return reply(200, await recent("live"));
    }
    if (u.pathname === "/admin/api/snapshot") {
      if (!allowed) return reply(401, { error: "auth" });
      const days = Number(u.searchParams.get("days") || 7);
      if (![7, 30].includes(days)) return reply(400, { error: "days" });
      try {
        return reply(
          200,
          await get(days, u.searchParams.get("refresh") === "1"),
        );
      } catch {
        return reply(503, { error: "source" });
      }
    }
    if (u.pathname === "/" || u.pathname === "/admin") {
      res.writeHead(302, { location: "/admin/" });
      return res.end();
    }
    const file = files.get(u.pathname);
    if (!file) return reply(404, { error: "missing" });
    try {
      return reply(200, await readFile(new URL(file[0], base)), file[1]);
    } catch {
      return reply(404, { error: "missing" });
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  origin = "http://127.0.0.1:" + server.address().port;
  return { server, origin, entry: origin + "/enter/" + bootstrap };
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const result = await startOwnerServer({
    port: Number(process.env.MEZOL_ADMIN_PORT || 0),
  });
  const dir = await mkdtemp(path.join(tmpdir(), "mezol-owner-"));
  const launch = path.join(dir, "open.url");
  await writeFile(launch, result.entry, { mode: 0o600 });
  console.log("מרכז הניהול של MeZol • " + result.origin + "/admin/");
  if (process.argv.includes("--headless")) {
    console.log("Private launch file: " + launch);
  } else {
    const cmd = process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
      ? "rundll32"
      : "xdg-open";
    const args = process.platform === "win32"
      ? ["url.dll,FileProtocolHandler", result.entry]
      : [result.entry];
    const opener = spawn(cmd, args, { stdio: "ignore" });
    opener.on(
      "error",
      () => console.log("קישור הפתיחה נמצא בקובץ הפרטי " + launch),
    );
  }
  const end = async () => {
    await rm(dir, { recursive: true, force: true });
    result.server.close();
    process.exit(0);
  };
  process.once("SIGINT", end);
  process.once("SIGTERM", end);
}
