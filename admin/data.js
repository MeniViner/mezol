// Values returned here are aggregates. No user documents or account records are read.
export const PROJECT = "me-zol";
export const SITE = "https://me-zol.web.app";
export const FEED = "https://meniviner.github.io/mezol-ashkelon-feed/";
export const RUNS = "https://github.com/MeniViner/mezol-ashkelon-feed/actions";
const RUN_API =
  "https://api.github.com/repos/MeniViner/mezol-ashkelon-feed/actions/workflows/prices.yml/runs";
const DAY = 86400000;
const googleHosts = new Set([
  "firebase.googleapis.com",
  "firebasehosting.googleapis.com",
  "identitytoolkit.googleapis.com",
  "firestore.googleapis.com",
  "firebasedatabase.googleapis.com",
  "storage.googleapis.com",
  "cloudbilling.googleapis.com",
  "firebaseappcheck.googleapis.com",
  "monitoring.googleapis.com",
  "analyticsdata.googleapis.com",
  "cloudresourcemanager.googleapis.com",
  "serviceusage.googleapis.com",
  "sqladmin.googleapis.com",
  "cloudasset.googleapis.com",
]);

export class SourceError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
function errorCode(status, body) {
  const detail = JSON.stringify(body || {});
  if (
    detail.includes("ACCESS_TOKEN_SCOPE_INSUFFICIENT") ||
    /insufficient authentication scopes/i.test(detail)
  ) return "scope";
  if (/billing to be enabled|BILLING_DISABLED/i.test(detail)) return "billing";
  if (
    /SERVICE_DISABLED|has not been used.*before or it is disabled/i.test(detail)
  ) return "disabled";
  if (status === 401) return "auth";
  if (status === 429 || /rate limit/i.test(detail)) return "quota";
  if (status === 403) return "permission";
  if (status === 404) return "missing";
  return "upstream";
}
async function response(url, options = {}) {
  for (let attempt = 0; attempt < 3; attempt++) {
    let res;
    try {
      res = await fetch(url, {
        cache: "no-store",
        referrerPolicy: "no-referrer",
        redirect: "error",
        signal: AbortSignal.timeout(18000),
        ...options,
      });
    } catch {
      if (attempt === 2) throw new SourceError("connection");
    }
    if (res?.ok) return res;
    if (res && (attempt === 2 || ![502, 503, 504].includes(res.status))) {
      throw new SourceError(
        errorCode(res.status, await res.json().catch(() => null)),
      );
    }
    await res?.body?.cancel();
    await new Promise((resolve) => setTimeout(resolve, 350 * (attempt + 1)));
  }
}
async function json(url, options) {
  return (await response(url, options)).json();
}

export function googleReader(getToken) {
  return async (url, body) => {
    const host = new URL(url);
    if (
      host.protocol !== "https:" || host.username || host.password ||
      host.port || !googleHosts.has(host.hostname)
    ) throw new SourceError("invalid");
    const token = await getToken(host.hostname);
    if (!token) throw new SourceError("auth");
    const headers = { Authorization: "Bearer " + token };
    // Monitoring reads use the monitored project's default attribution. Explicit quota
    // attribution on this Spark project incorrectly requires a linked billing account.
    if (
      ![
        "monitoring.googleapis.com",
        "cloudbilling.googleapis.com",
        "analyticsdata.googleapis.com",
      ].includes(host.hostname)
    ) headers["x-goog-user-project"] = PROJECT;
    const options = { headers, credentials: "omit" };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      options.method = "POST";
      options.body = JSON.stringify(body);
    }
    return json(url, options);
  };
}
export async function requireOwner(google) {
  const p = "resourcemanager.projects.setIamPolicy";
  const result = await google(
    "https://cloudresourcemanager.googleapis.com/v1/projects/me-zol:testIamPermissions",
    { permissions: [p] },
  );
  if (!result.permissions?.includes(p)) throw new SourceError("owner");
}
export const asNumber = (v) =>
  (v == null || v === "" || !Number.isFinite(Number(v))) ? null : Number(v);
function count(v) {
  const n = asNumber(v);
  if (!Number.isSafeInteger(n) || n < 0) throw new SourceError("invalid");
  return n;
}
export function period(days, now = new Date()) {
  if (![7, 30].includes(days)) throw new SourceError("invalid");
  const end = new Date(now);
  end.setUTCHours(0, 0, 0, 0);
  return {
    days,
    start: new Date(end.getTime() - days * DAY).toISOString(),
    end: end.toISOString(),
    runStart: new Date(+now - days * DAY).toISOString(),
  };
}
function shortDay(value) {
  return new Date(value).toISOString().slice(0, 10);
}
export function budgetView(fields, now) {
  function window(prefix, limit, length) {
    const start = fields[prefix + "Start"]?.timestampValue;
    const value = count(fields[prefix + "Count"]?.integerValue);
    if (!Number.isFinite(Date.parse(start)) || value > limit) {
      throw new SourceError("invalid");
    }
    const end = Date.parse(start) + length;
    return {
      used: now >= end ? 0 : value,
      limit,
      from: start,
      until: new Date(end).toISOString(),
      expired: now >= end,
    };
  }
  return { minute: window("minute", 15, 60000), day: window("day", 500, DAY) };
}
async function aggregation(google, name, allDescendants = false) {
  const r = await google(
    "https://firestore.googleapis.com/v1/projects/me-zol/databases/(default)/documents:runAggregationQuery",
    {
      structuredAggregationQuery: {
        structuredQuery: { from: [{ collectionId: name, allDescendants }] },
        aggregations: [{ count: {}, alias: "total" }],
      },
    },
  );
  const entry = r.find?.((item) => item.result?.aggregateFields?.total);
  return count(entry?.result.aggregateFields.total.integerValue);
}
export function summarizeCatalog(d, city, kind, now = Date.now()) {
  if (!Array.isArray(d.stores) || !d.stores.length) {
    throw new SourceError("invalid");
  }
  const daily = kind === "daily" || kind === "bundled";
  if (
    daily
      ? !Array.isArray(d.rows) || !d.rows.length
      : !Array.isArray(d.products) || !d.prices
  ) throw new SourceError("invalid");
  const stores = d.stores.map((s) => {
    const published = s.verifiedAt || (daily ? null : d.capturedOn);
    const checkedTime = Date.parse(s.checkedAt);
    const status = s.unavailable || !Number.isFinite(Date.parse(published))
      ? "missing"
      : !daily
      ? "dated"
      : kind === "bundled" || s.refreshWarning ||
          !Number.isFinite(checkedTime) ||
          now - checkedTime > 2 * DAY || checkedTime > now + 300000
      ? "stale"
      : "verified";
    return {
      id: String(s.id),
      name: s.name,
      chain: s.parent || s.chain || "",
      city,
      kind,
      status,
      published,
      checked: s.checkedAt || null,
      reason: s.unavailable || s.refreshWarning ||
        (status === "stale"
          ? (kind === "bundled"
            ? "מוצג העותק השמור באתר"
            : "ממתין לבדיקה יומית עדכנית")
          : ""),
      offers: 0,
      weighted: 0,
    };
  });
  const index = new Map(stores.map((s) => [s.id, s]));
  function add(id, price, field) {
    const s = index.get(String(id));
    if (s && Number.isFinite(price) && price > 0) s[field]++;
  }
  if (daily) {
    for (const row of d.rows) {
      for (const [id, cents] of row[5]) add(id, cents, "offers");
    }
  } else {
    for (const quotes of Object.values(d.prices)) {
      for (const q of quotes) add(q.storeId, q.price, "offers");
    }
  }
  for (const row of d.weights || []) {
    for (const [id, cents] of row[5]) add(id, cents, "weighted");
  }
  return {
    stores,
    products: daily ? d.rows.length : d.products.length,
    weights: (d.weights || []).length,
    offers: stores.reduce((n, s) => n + s.offers, 0),
    weightedOffers: stores.reduce((n, s) => n + s.weighted, 0),
  };
}
async function dailyCatalog(asset, now, subtle) {
  try {
    const m = await json(FEED + "latest.json");
    if (
      !/^[a-f0-9]{64}$/.test(m.sha256) ||
      !Number.isFinite(Date.parse(m.checkedAt))
    ) throw new SourceError("invalid");
    const raw = await (await response(FEED + "catalog-" + m.sha256 + ".json"))
      .arrayBuffer();
    const hash = Array.from(
      new Uint8Array(await subtle.digest("SHA-256", raw)),
      (n) => n.toString(16).padStart(2, "0"),
    ).join("");
    if (hash !== m.sha256) throw new SourceError("integrity");
    return {
      ...summarizeCatalog(
        JSON.parse(new TextDecoder().decode(raw)),
        "אשקלון",
        "daily",
        now,
      ),
      digest: hash,
      checked: m.checkedAt,
      live: true,
    };
  } catch (e) {
    const fallback = await asset("ashkelon.json");
    return {
      ...summarizeCatalog(fallback, "אשקלון", "bundled", now),
      live: false,
      reason: e.code || "upstream",
      digest: null,
      checked: null,
    };
  }
}
async function workflow(window) {
  const runs = [];
  let page = 1;
  while (true) {
    const u = new URL(RUN_API);
    u.search = new URLSearchParams({
      per_page: "100",
      page: String(page),
      created: ">=" + window.runStart.slice(0, 19) + "Z",
    });
    const data = await json(u);
    if (!Array.isArray(data.workflow_runs)) throw new SourceError("invalid");
    for (const r of data.workflow_runs) {
      if (r.created_at >= window.runStart.slice(0, 19) + "Z") {
        runs.push({
          id: r.id,
          event: r.event,
          state: r.status,
          outcome: r.conclusion,
          started: r.run_started_at || r.created_at,
          ended: r.status === "completed" ? r.updated_at : null,
          number: r.run_number,
        });
      }
    }
    if (
      page * 100 >= Number(data.total_count) || data.workflow_runs.length < 100
    ) break;
    if (page >= 10) throw new SourceError("limit");
    page++;
  }
  return runs;
}
// Provider pagination is completed or the individual source is marked incomplete.
async function listAll(google, url, field) {
  const rows = [];
  let cursor;
  for (let i = 0; i < 25; i++) {
    const u = new URL(url);
    if (cursor) u.searchParams.set("pageToken", cursor);
    const d = await google(u.href);
    rows.push(...(d[field] || []));
    cursor = d.nextPageToken;
    if (!cursor) return rows;
  }
  throw new SourceError("limit");
}
const M = "https://monitoring.googleapis.com/v3/projects/me-zol/timeSeries";
export const metricDefinitions = {
  delivery: [
    "firebasehosting.googleapis.com/network/sent_bytes_count",
    "sum",
    "תעבורת האתר",
    "bytes",
  ],
  reads: [
    "firestore.googleapis.com/document/read_count",
    "sum",
    "קריאות מסמכים",
    "number",
  ],
  writes: [
    "firestore.googleapis.com/document/write_count",
    "sum",
    "כתיבות מסמכים",
    "number",
  ],
  deletes: [
    "firestore.googleapis.com/document/delete_count",
    "sum",
    "מחיקות מסמכים",
    "number",
  ],
  api: [
    "serviceruntime.googleapis.com/api/request_count",
    "sum",
    "בקשות לממשקי Google",
    "number",
    'resource.type = "consumed_api"',
  ],
  errors: [
    "serviceruntime.googleapis.com/api/request_count",
    "sum",
    "תשובות שגיאה בממשקי Google",
    "number",
    'resource.type = "consumed_api" AND (metric.labels.response_code_class = "4xx" OR metric.labels.response_code_class = "5xx")',
  ],
  aiCalls: [
    "firebasevertexai.googleapis.com/model/gen_ai_client_operation_duration",
    "distribution",
    "פעולות זיהוי שנמדדו",
    "number",
  ],
  aiTokens: [
    "generativelanguage.googleapis.com/generate_content_usage_output_token_count",
    "sum",
    "אסימוני פלט של Gemini",
    "number",
  ],
  rtTraffic: [
    "firebasedatabase.googleapis.com/network/sent_bytes_count",
    "sum",
    "תעבורת מסד זמן־אמת",
    "bytes",
  ],
  dbSize: [
    "firestore.googleapis.com/storage/data_and_index_storage_bytes",
    "gauge",
    "נתונים ואינדקסים ב־Firestore",
    "bytes",
  ],
  hostingSize: [
    "firebasehosting.googleapis.com/storage/total_bytes",
    "gauge",
    "אחסון גרסאות האתר",
    "bytes",
    'resource.labels.domain_name = "me-zol"',
  ],
  hostingLimit: [
    "firebasehosting.googleapis.com/storage/limit",
    "limit",
    "מכסת אחסון האתר",
    "bytes",
    'resource.labels.domain_name = "me-zol"',
  ],
  monthlyTraffic: [
    "firebasehosting.googleapis.com/network/monthly_sent",
    "gauge",
    "תעבורה בחודש המכסה",
    "bytes",
  ],
  monthlyLimit: [
    "firebasehosting.googleapis.com/network/monthly_sent_limit",
    "limit",
    "מכסת תעבורה חודשית מדווחת",
    "bytes",
  ],
  rtSize: [
    "firebasedatabase.googleapis.com/storage/total_bytes",
    "gauge",
    "אחסון מסד זמן־אמת",
    "bytes",
  ],
  dbConnections: [
    "firestore.googleapis.com/network/active_connections",
    "gauge",
    "חיבורי Firestore",
    "number",
  ],
  rtConnections: [
    "firebasedatabase.googleapis.com/network/active_connections",
    "gauge",
    "חיבורי מסד זמן־אמת",
    "number",
  ],
};
export function seriesView(series, range, mode) {
  const days = new Map();
  for (const s of series) {
    for (const p of s.points || []) {
      const end = Date.parse(p.interval?.endTime);
      if (!Number.isFinite(end)) continue;
      const value = asNumber(
        mode === "distribution"
          ? p.value?.distributionValue?.count
          : p.value?.int64Value ?? p.value?.doubleValue,
      );
      if (value === null) continue;
      // Gauges use hourly alignment, deltas use complete UTC days.
      const key = new Date(end).toISOString();
      days.set(
        key,
        mode === "limit"
          ? Math.max(days.get(key) ?? 0, value)
          : (days.get(key) ?? 0) + value,
      );
    }
  }
  const gauge = mode === "gauge" || mode === "limit";
  const entries = [...days.entries()].sort(([a], [b]) => a.localeCompare(b));
  if (gauge) {
    return {
      value: entries.at(-1)?.[1] ?? null,
      at: entries.at(-1)?.[0] ?? null,
      points: [],
    };
  }
  const daily = new Map();
  for (const [at, value] of entries) {
    const day = shortDay(Date.parse(at) - 1);
    daily.set(day, (daily.get(day) || 0) + value);
  }
  const points = Array.from({ length: range.days }, (_, i) => {
    const day = shortDay(Date.parse(range.start) + i * DAY);
    return { day, value: daily.get(day) ?? null };
  });
  const values = points.filter((p) => p.value !== null);
  return {
    value: values.length ? values.reduce((n, p) => n + p.value, 0) : null,
    at: entries.at(-1)?.[0] ?? null,
    points,
  };
}
async function metric(google, key, range, now) {
  const [type, mode, , , extra] = metricDefinitions[key],
    gauge = mode === "gauge" || mode === "limit";
  const q = new URLSearchParams({
    filter: 'metric.type = "' + type + '"' + (extra ? " AND " + extra : ""),
    "interval.startTime": gauge
      ? new Date(+now - 3 * DAY).toISOString()
      : range.start,
    "interval.endTime": gauge ? now.toISOString() : range.end,
    "aggregation.alignmentPeriod": gauge ? "3600s" : "86400s",
    "aggregation.perSeriesAligner": gauge ? "ALIGN_NEXT_OLDER" : "ALIGN_SUM",
    "aggregation.crossSeriesReducer": mode === "limit"
      ? "REDUCE_MAX"
      : "REDUCE_SUM",
    pageSize: "1000",
  });
  return seriesView(
    await listAll(google, M + "?" + q, "timeSeries"),
    range,
    mode,
  );
}
async function apiBreakdown(google, range) {
  const q = new URLSearchParams({
    filter:
      'metric.type = "serviceruntime.googleapis.com/api/request_count" AND resource.type = "consumed_api"',
    "interval.startTime": range.start,
    "interval.endTime": range.end,
    "aggregation.alignmentPeriod": "86400s",
    "aggregation.perSeriesAligner": "ALIGN_SUM",
    "aggregation.crossSeriesReducer": "REDUCE_SUM",
    pageSize: "1000",
  });
  q.append("aggregation.groupByFields", "resource.labels.service");
  q.append("aggregation.groupByFields", "metric.labels.response_code_class");
  const rows = await listAll(google, M + "?" + q, "timeSeries"),
    totals = new Map();
  for (const s of rows) {
    const name = s.resource?.labels?.service;
    if (!name) continue;
    const entry = totals.get(name) || { name, total: 0, errors: 0 };
    const value = seriesView([s], range, "sum").value;
    if (value == null) continue;
    entry.total += value;
    if (["4xx", "5xx"].includes(s.metric?.labels?.response_code_class)) {
      entry.errors += value;
    }
    totals.set(name, entry);
  }
  return [...totals.values()].sort((a, b) => b.total - a.total);
}
const shopApp = "projects/me-zol/webApps/1:408930452054:web:db279fef271459cdbc31f7";
export function analyticsLink(details) {
  const id = details?.analyticsProperty?.id;
  const stream = details?.streamMappings?.find((row) => row.app === shopApp);
  const linked = /^\d+$/.test(id || "");
  return {
    linked,
    id: linked ? id : null,
    streamId: /^\d+$/.test(stream?.streamId || "") ? stream.streamId : null,
    measurementId: /^G-[A-Z0-9]+$/.test(stream?.measurementId || "") ? stream.measurementId : null,
  };
}
export async function shopAnalytics(google) {
  const details = await google(
    "https://firebase.googleapis.com/v1beta1/projects/me-zol/analyticsDetails?fields=analyticsProperty(id),streamMappings(app,streamId,measurementId)",
  );
  return analyticsLink(details);
}
function reportTarget(link, live) {
  if (!link.linked) throw new SourceError("unlinked");
  if (!/^\d+$/.test(link.id) || !/^\d+$/.test(link.streamId)) throw new SourceError("stream");
  return {
    endpoint: "https://analyticsdata.googleapis.com/v1beta/properties/" + link.id +
      (live ? ":runRealtimeReport" : ":runReport"),
    filter: {
      andGroup: {
        expressions: [
          {
            filter: {
              fieldName: "streamId",
              stringFilter: { matchType: "EXACT", value: link.streamId },
            },
          },
          {
            filter: {
              fieldName: "unifiedScreenName",
              inListFilter: {
                values: shopScreenNames.map((name) => shopScreenPrefix + name),
                caseSensitive: true,
              },
            },
          },
        ],
      },
    },
  };
}
const lastHalfHour = () => ({ minuteRanges: [{ startMinutesAgo: 29, endMinutesAgo: 0 }] });
export async function visitorReport(google, link, days, live = false, now = new Date()) {
  if (![7, 30].includes(days)) throw new SourceError("invalid");
  const { endpoint, filter } = reportTarget(link, live);
  const names = live
    ? ["activeUsers", "screenPageViews"]
    : ["activeUsers", "sessions", "screenPageViews"];
  const query = {
    ...(live
      ? lastHalfHour()
      : { dateRanges: [{ startDate: days + "daysAgo", endDate: "yesterday" }] }),
    metrics: names.map((name) => ({ name })),
    dimensionFilter: filter,
  };
  async function rowsFor(body) {
    const result = await google(endpoint, body);
    // GA can omit all headers on a successful empty aggregate for a new web stream.
    const emptyAggregate = !body.dimensions && result.metricHeaders === undefined &&
      result.kind === "analyticsData#" + (live ? "runRealtimeReport" : "runReport") &&
      !(result.rows?.length || result.rowCount);
    if (
      !emptyAggregate && (!Array.isArray(result.metricHeaders) ||
        names.some((name, i) => result.metricHeaders[i]?.name !== name))
    ) throw new SourceError("invalid");
    if (result.rows != null && !Array.isArray(result.rows)) throw new SourceError("invalid");
    return result;
  }
  const metrics = (r) =>
    Object.fromEntries(names.map((name, i) => [name, count(r.metricValues?.[i]?.value)]));
  const overall = await rowsFor(query);
  const restricted = !!overall.metadata?.subjectToThresholding;
  // These are reported counts. A successful, unthresholded empty aggregate has zero observed events.
  const total = overall.rows?.length
    ? metrics(overall.rows[0])
    : restricted
    ? null
    : Object.fromEntries(names.map((name) => [name, 0]));
  if (live) return { total, thresholded: restricted, minutes: 30, streamId: link.streamId };

  const daily = await rowsFor({
    ...query,
    dimensions: [{ name: "date" }],
    orderBys: [{ dimension: { dimensionName: "date" } }],
  });
  if (!overall.rows?.length && daily.rows?.length && !restricted) throw new SourceError("invalid");
  const rows = (daily.rows || []).map((row) => {
    const date = row.dimensionValues?.[0]?.value;
    if (!/^\d{8}$/.test(date)) throw new SourceError("invalid");
    return { date, ...metrics(row) };
  });
  const timezone = overall.metadata?.timeZone || daily.metadata?.timeZone || null;
  let startDay = null, endDay = null;
  if (timezone) {
    const parts = new Intl.DateTimeFormat("en", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(now);
    const local = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
    const midnight = Date.UTC(+local.year, +local.month - 1, +local.day);
    startDay = shortDay(midnight - days * DAY);
    endDay = shortDay(midnight - DAY);
  }
  return {
    total,
    days: rows,
    timezone,
    startDay,
    endDay,
    streamId: link.streamId,
    thresholded: restricted || !!daily.metadata?.subjectToThresholding,
  };
}
// Only published navigation labels can leave the provider as screen statistics.
const shopScreenPrefix = "MeZol · ";
const shopScreenNames = [
  "בית",
  "מזווה",
  "הרשימה שלי",
  "בניית רשימה",
  "קטלוג",
  "פרטי מוצר",
  "ייבוא",
  "בדיקת רשימה",
  "התאמת מוצר",
  "הצעה",
  "העדפות",
  "חשבון",
  "סניפים",
  "תדירות קנייה",
  "עדיפויות",
  "מקורות המחיר",
  "השוואה",
  "השפעה על המחיר",
  "תוכנית קנייה",
  "פערים",
  "קנייה",
  "מדף",
  "סיום קנייה",
  "היסטוריה",
  "קבלה",
  "עדכון קנייה",
  "ברוך הבא",
  "כניסה",
  "אימות",
];
export async function screenReport(google, link, days, live = false) {
  if (![7, 30].includes(days)) throw new SourceError("invalid");
  const { endpoint, filter } = reportTarget(link, live);
  const report = await google(endpoint, {
    ...(live
      ? lastHalfHour()
      : { dateRanges: [{ startDate: days + "daysAgo", endDate: "yesterday" }] }),
    dimensions: [{ name: "unifiedScreenName" }],
    metrics: [{ name: "screenPageViews" }, { name: "activeUsers" }],
    dimensionFilter: filter,
    limit: String(shopScreenNames.length),
  });
  if (
    report.dimensionHeaders?.[0]?.name !== "unifiedScreenName" ||
    report.metricHeaders?.[0]?.name !== "screenPageViews" ||
    report.metricHeaders?.[1]?.name !== "activeUsers"
  ) {
    throw new SourceError("invalid");
  }
  const items = (report.rows || []).map((row) => {
    const label = row.dimensionValues?.[0]?.value;
    const name = label?.startsWith(shopScreenPrefix) ? label.slice(shopScreenPrefix.length) : "";
    if (!shopScreenNames.includes(name)) throw new SourceError("invalid");
    return {
      name,
      views: count(row.metricValues?.[0]?.value),
      users: count(row.metricValues?.[1]?.value),
    };
  }).filter((item) => item.views > 0).sort((a, b) =>
    b.views - a.views || a.name.localeCompare(b.name, "he")
  );
  return { items, streamId: link.streamId, thresholded: !!report.metadata?.subjectToThresholding };
}
export async function checkedSource(read) {
  try {
    const value = await read();
    return { ok: true, value, checkedAt: new Date().toISOString() };
  } catch (error) {
    return {
      ok: false,
      code: error instanceof SourceError ? error.code : "invalid",
      checkedAt: new Date().toISOString(),
    };
  }
}
async function visitInstallation(measurementId) {
  const [meter, script, style] = await Promise.all(
    ["/visit-meter.html", "/visit-consent.js", "/visit-consent.css"].map(async (path) =>
      (await response(SITE + path)).text()
    ),
  );
  return {
    installed: !!measurementId && meter.includes('src="/visit-consent.js"') &&
      script.includes('"' + measurementId + '"') && style.includes(".visit-choice"),
  };
}
async function nationalPublication() {
  const r = await response(FEED + "national-directory.json");
  const modified = r.headers.get("last-modified");
  const file = await r.json();
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(file.day) || !file.stores || typeof file.stores !== "object" ||
    Array.isArray(file.stores)
  ) throw new SourceError("invalid");
  return {
    day: file.day,
    records: Object.keys(file.stores).length,
    publishedAt: Number.isFinite(Date.parse(modified)) ? new Date(modified).toISOString() : null,
  };
}
async function nationalSupplier() {
  const r = await json(
    "https://www.over.org.il/api/prices/table/prices_coverage?order=-snapshot_date&limit=1",
  );
  if (!Array.isArray(r.rows)) throw new SourceError("invalid");
  const stamp = r.rows[0]?.snapshot_date;
  return { day: /^\d{4}-\d{2}-\d{2}$/.test(stamp || "") ? stamp : null };
}
export async function collect(
  {
    google,
    days = 7,
    now = new Date(),
    asset = (name) => json(SITE + "/" + name),
    probeSite,
    servers = async () => [],
    renderReview,
    subtle = globalThis.crypto?.subtle,
  },
) {
  const range = period(days, now);
  let gaPromise, enabledPromise;
  const ga = () => gaPromise ??= shopAnalytics(google);
  const enabled = () =>
    enabledPromise ??= listAll(
      google,
      "https://serviceusage.googleapis.com/v1/projects/me-zol/services?filter=state%3AENABLED&pageSize=200&fields=services(config(name,title)),nextPageToken",
      "services",
    )
      .then((items) =>
        items.map((s) => ({ id: s.config.name, title: s.config.title })).sort((
          a,
          b,
        ) => a.id.localeCompare(b.id))
      );
  async function machines() {
    const list = await enabled();
    if (!list.some((s) => s.id === "cloudasset.googleapis.com")) {
      return { configured: false, items: [] };
    }
    const u = new URL(
      "https://cloudasset.googleapis.com/v1/projects/me-zol:searchAllResources",
    );
    u.searchParams.set("readMask", "assetType,displayName,location,state");
    u.searchParams.set("pageSize", "150");
    for (
      const t of [
        "compute.googleapis.com/Instance",
        "run.googleapis.com/Service",
        "cloudfunctions.googleapis.com/CloudFunction",
        "container.googleapis.com/Cluster",
        "sqladmin.googleapis.com/Instance",
      ]
    ) u.searchParams.append("assetTypes", t);
    return {
      configured: true,
      items: (await listAll(google, u.href, "results")).map((x) => ({
        type: x.assetType,
        name: x.displayName,
        region: x.location,
        state: x.state,
      })),
    };
  }
  const sources = {
    site: probeSite || (async () => {
      const t = Date.now();
      const res = await response(SITE + "/");
      const h = await res.text();
      const match = h.match(/<html[^>]*data-release="([a-f0-9]+)"/i);
      if (!match) throw new SourceError("invalid");
      return {release:match[1],status:res.status,ms:Date.now()-t,visitTag:/<script\b[^>]*\bdata-mezol-visits="opt-in-v1"[^>]*>/i.test(h)};
    }),
    ash: () => dailyCatalog(asset, +now, subtle),
    jerusalem: async () =>
      summarizeCatalog(
        await asset("shufersal.json"),
        "ירושלים",
        "shufersal",
        +now,
      ),
    legacyPrices: async () =>
      summarizeCatalog(await asset("catalog.json"), "ירושלים", "archive", +now),
    runs: () => workflow(range),
    nationalFeed: nationalPublication,
    nationalSupplier,
    accounts: async () =>
      count(
        (await google(
          "https://identitytoolkit.googleapis.com/v1/projects/me-zol:queryAccounts",
          { returnUserInfo: false },
        )).recordsCount,
      ),
    households: () => aggregation(google, "households"),
    trips: () => aggregation(google, "trips", true),
    legacyLists: () => aggregation(google, "sallyLists"),
    budget: async () => {
      try {
        const r = await google(
          "https://firestore.googleapis.com/v1/projects/me-zol/databases/(default)/documents/aiBudget/household",
        );
        return budgetView(r.fields, +now);
      } catch (e) {
        if (e.code !== "missing") throw e;
        return {
          minute: { used: 0, limit: 15 },
          day: { used: 0, limit: 500 },
          never: true,
        };
      }
    },
    releases: async () => {
      const d = await google(
        "https://firebasehosting.googleapis.com/v1beta1/sites/me-zol/releases?pageSize=15&fields=releases(type,releaseTime,version(name,fileCount,versionBytes))",
      );
      return (d.releases || []).map((r) => ({
        at: r.releaseTime,
        type: r.type,
        version: r.version?.name?.split("/").at(-1),
        files: asNumber(r.version?.fileCount),
        bytes: asNumber(r.version?.versionBytes),
      }));
    },
    databases: async () =>
      (await listAll(
        google,
        "https://firestore.googleapis.com/v1/projects/me-zol/databases?fields=databases(name,locationId,freeTier)",
        "databases",
      )).map((r) => ({
        name: r.name.split("/").at(-1),
        region: r.locationId,
        free: r.freeTier === true,
      })),
    realtime: async () =>
      (await listAll(
        google,
        "https://firebasedatabase.googleapis.com/v1beta/projects/me-zol/locations/-/instances?fields=instances(name,state),nextPageToken",
        "instances",
      )).map((r) => ({
        name: r.name.split("/").at(-1),
        region: r.name.split("/")[3],
        state: r.state,
      })),
    buckets: async () =>
      (await listAll(
        google,
        "https://storage.googleapis.com/storage/v1/b?project=me-zol&fields=items(name,location),nextPageToken",
        "items",
      )).map((r) => ({ name: r.name, region: r.location })),
    billing: async () => {
      const r = await google(
        "https://cloudbilling.googleapis.com/v1/projects/me-zol/billingInfo",
      );
      if (typeof r.billingEnabled !== "boolean") {
        throw new SourceError("invalid");
      }
      return r.billingEnabled;
    },
    appcheck: async () =>
      (await listAll(
        google,
        "https://firebaseappcheck.googleapis.com/v1/projects/me-zol/services",
        "services",
      )).map((s) => ({
        service: s.name.split("/").at(-1),
        mode: s.enforcementMode,
      })),
    gaProperty: ga,
    visitInstallation: async () => visitInstallation((await ga()).measurementId),
    visitors: async () => visitorReport(google, await ga(), days, false, now),
    visitorsNow: async () => visitorReport(google, await ga(), days, true),
    screensNow: async () => screenReport(google, await ga(), days, true),
    screensHistory: async () => screenReport(google, await ga(), days),
    enabled,
    machines,
    sql: async () =>
      (await listAll(
        google,
        "https://sqladmin.googleapis.com/sql/v1beta4/projects/me-zol/instances?fields=items(name,region,state),nextPageToken",
        "items",
      )).map((x) => ({ name: x.name, region: x.region, state: x.state })),
    apiBreakdown: () => apiBreakdown(google, range),
    servers,
  };
  for (const key of Object.keys(metricDefinitions)) {
    sources[key] = () => metric(google, key, range, now);
  }
  const results = {};
  // Start short queues concurrently without a burst of dozens of requests to a single provider.
  const queue = Object.entries(sources);
  async function take() {
    while (queue.length) {
      const [name, read] = queue.shift();
      results[name] = await checkedSource(read);
    }
  }
  await Promise.all(Array.from({ length: 7 }, take));
  return {
    schema: 1,
    project: PROJECT,
    collectedAt: now.toISOString(),
    finishedAt:new Date().toISOString(),
    ...(renderReview ? { renderReview } : {}),
    range,
    results,
  };
}
