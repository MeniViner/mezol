import { SourceError } from "./data.js";

// An owner checked Render's workspace inventory. Refreshing telemetry does not repeat this check.
export const renderReview = Object.freeze({
  service: "sal-mefutzal",
  reviewedAt: "2026-11-27T23:06:00Z",
  result: "absent",
  activeServices: 1,
  suspendedServices: 0,
  candidateRouting: "no-server",
});

export function runtimeTelemetry(pool, store, cacheEntries) {
  const requests = { total: 0, serverErrors: 0, clientErrors: 0 };
  const started = new Date().toISOString();
  return {
    observe(status) {
      requests.total++;
      if (status >= 500) requests.serverErrors++;
      else if (status >= 400) requests.clientErrors++;
    },
    snapshot() {
      const { rss, heapUsed } = process.memoryUsage(),
        cpu = process.cpuUsage(),
        poolState = pool.status();
      return {
        schema: 1,
        sampledAt:new Date().toISOString(),
        started,
        uptimeSeconds: Math.floor(process.uptime()),
        rss,
        heapUsed,
        cpuSeconds: Math.round((cpu.user + cpu.system) / 1e6),
        requests: { ...requests },
        store: store.kind === "upstash" ? "upstash" : "file",
        cacheEntries: cacheEntries(),
        sharedPriceCalls: poolState.slots.reduce((n, s) => n + s.total, 0),
        priceQueue: poolState.queued,
        unavailableSlots:
          poolState.slots.filter((s) => s.state !== "ok").length,
      };
    },
  };
}
function publicMetrics(value) {
  if (value?.schema !== 1) throw new SourceError("invalid");
  const number = (v) => Number.isFinite(v) && v >= 0 ? v : null;
  const data = {sampledAt:typeof value.sampledAt === 'string' && Number.isFinite(Date.parse(value.sampledAt)) ? value.sampledAt : null};
  for (
    const k of [
      "uptimeSeconds",
      "rss",
      "heapUsed",
      "cpuSeconds",
      "cacheEntries",
      "sharedPriceCalls",
      "priceQueue",
      "unavailableSlots",
    ]
  ) data[k] = number(value[k]);
  data.store = ["upstash", "file"].includes(value.store)
    ? value.store
    : "unknown";
  data.requests = {};
  for (const k of ["total", "serverErrors", "clientErrors"]) {
    data.requests[k] = number(value.requests?.[k]);
  }
  return data;
}
export async function readServers(env = process.env) {
  let items;
  try {
    items = JSON.parse(env.MEZOL_SERVERS || "[]");
  } catch {
    throw new SourceError("config");
  }
  if (!Array.isArray(items) || items.length > 50) {
    throw new SourceError("config");
  }
  return Promise.all(items.map(async (config) => {
    const name = String(config?.name || "שרת עצמאי").slice(0, 80);
    const start = Date.now();
    try {
      const url = new URL(config.url);
      if (
        url.username || url.password || url.search || url.hash ||
        url.pathname !== "/" ||
        !(url.protocol === "https:" ||
          (url.protocol === "http:" &&
            ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))
      ) throw new SourceError("config");
      const options = { redirect: "error", signal: AbortSignal.timeout(5500) };
      const r = await fetch(new URL("/healthz", url), options);
      const health = await r.json();
      if (!r.ok || !(health.ok === true || health.data?.ok === true)) {
        throw new SourceError("upstream");
      }
      const ms = Date.now() - start;
      let metrics = null, detail = "unconfigured";
      if (config.tokenEnv) {
        if (
          !/^MEZOL_MONITOR_[A-Z0-9_]+$/.test(config.tokenEnv) ||
          !env[config.tokenEnv]
        ) return { name, ok: true, ms, metrics, detail: "config", checkedAt:new Date().toISOString() };
        try {
          const m = await fetch(new URL("/api/admin/metrics", url), {
            redirect: "error",
            headers: { Authorization: "Bearer " + env[config.tokenEnv] },
            signal: AbortSignal.timeout(5500),
          });
          if (!m.ok) {
            throw new SourceError(
              m.status === 403 || m.status === 401 ? "permission" : "missing",
            );
          }
          metrics = publicMetrics(await m.json());
          detail = "ok";
        } catch (e) {
          detail = e.code || "connection";
        }
      }
      return { name, ok: true, ms, metrics, detail, checkedAt:new Date().toISOString() };
    } catch (e) {
      return {
        name,
        ok: false,
        checkedAt:new Date().toISOString(),
        code: e instanceof SourceError ? e.code : "connection",
      };
    }
  }));
}
