import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFile } from "node:fs/promises";
import {
  analyticsLink,
  budgetView,
  checkedSource,
  googleReader,
  period,
  requireOwner,
  seriesView,
  screenReport,
  SourceError,
  summarizeCatalog,
  visitorReport,
} from "./data.js";
import { branchRows, draw, nav, pages, sections } from "./view.js";
import { cachedCollector, startOwnerServer } from "./server.mjs";
import { readServers, renderReview, runtimeTelemetry } from "./servers.mjs";

const now = new Date("2026-11-27T20:00:00Z"), range = period(7, now);
const blank = () => ({
  schema: 1,
  project: "me-zol",
  range,
  collectedAt: now.toISOString(),
  results: {},
});
const catalog = {
  stores: [{
    id: 7,
    name: "סניף א",
    parent: "א",
    verifiedAt: "2026-11-26",
    checkedAt: "2026-11-27T10:00:00Z",
  }, { id: 9, name: "סניף ב", unavailable: "מזהה חסר" }],
  rows: [["a", "מוצר", 1, "יחידה", "מותג", [[7, 225], [9, 0], [19, 250]]]],
  weights: [["w", "מוצר במשקל", 1, "קג", "", [[7, 450]]]],
};
test("price coverage preserves source dates, independent weight counts and missing branches", () => {
  const live = summarizeCatalog(catalog, "אשקלון", "daily", +now);
  assert.deepEqual(
    live.stores.map((s) => [s.id, s.status, s.offers, s.weighted]),
    [["7", "verified", 1, 1], ["9", "missing", 0, 0]],
  );
  assert.equal(
    summarizeCatalog(catalog, "אשקלון", "bundled", +now).stores[0].status,
    "stale",
  );
  const old = summarizeCatalog(
    {
      stores: [{ id: 1, name: "ארכיון" }],
      capturedOn: "2026-11-20",
      products: [],
      prices: {},
    },
    "ירושלים",
    "archive",
    +now,
  );
  assert.equal(old.stores[0].status, "dated");
  assert.equal(old.stores[0].published, "2026-11-20");
  const d = blank();
  d.results.ash = { ok: true, value: live };
  assert.deepEqual(
    branchRows(d, { status: "issues", q: "9" }).rows.map((s) => s.id),
    ["9"],
  );
  assert.equal(
    branchRows(d, { status: "verified", city: "ירושלים" }).rows.length,
    0,
  );
});
test("complete UTC days preserve missing points, measured zero and the end boundary", () => {
  assert.equal(range.end, "2026-11-27T00:00:00.000Z");
  assert.equal(range.start, "2026-11-20T00:00:00.000Z");
  const mk = (t, v) => ({
    interval: { endTime: t },
    value: { int64Value: String(v) },
  });
  const v = seriesView(
    [
      {
        points: [mk("2026-11-26T00:00:00Z", 0), mk("2026-11-27T00:00:00Z", 4)],
      },
      { points: [mk("2026-11-27T00:00:00Z", 3)] },
    ],
    range,
    "sum",
  );
  assert.deepEqual(v.points.slice(-3).map((i) => i.value), [null, 0, 7]);
  assert.equal(v.value, 7);
  assert.equal(seriesView([], range, "sum").value, null);
  const distribution = seriesView(
    [{
      points: [{
        interval: { endTime: range.end },
        value: { distributionValue: { count: "4", mean: 572 } },
      }],
    }],
    range,
    "distribution",
  );
  assert.equal(distribution.value, 4);
});
test("shared quota is a maximum, while distinct traffic series sum", () => {
  const p = (x) => ({
    points: [{
      interval: { endTime: now.toISOString() },
      value: { int64Value: String(x) },
    }],
  });
  assert.equal(seriesView([p(10), p(10)], range, "limit").value, 10);
  assert.equal(seriesView([p(10), p(5)], range, "gauge").value, 15);
});
test("expired AI windows are separate from a present measurement and from unavailable data", () => {
  const f = {
    minuteStart: { timestampValue: "2026-11-27T19:55:00Z" },
    dayStart: { timestampValue: "2026-11-27T18:00:00Z" },
    minuteCount: { integerValue: "1" },
    dayCount: { integerValue: "7" },
  };
  const b = budgetView(f, +now);
  assert.equal(b.minute.used, 0);
  assert.equal(b.day.used, 7);
  assert.throws(() => budgetView({}, +now), SourceError);
});
test("project ownership and credential destinations are checked before a data request", async () => {
  await requireOwner(async (u, b) => ({ permissions: b.permissions }));
  await assert.rejects(
    requireOwner(async () => ({ permissions: [] })),
    (e) => e.code === "owner",
  );
  let reads = 0;
  await assert.rejects(
    googleReader(() => {
      reads++;
    })("https://example.invalid/"),
    (e) => e.code === "invalid",
  );
  assert.equal(reads, 0);
});
test("an authorized desktop session is single-launch and logging out ends the session", async (t) => {
  const app = await startOwnerServer({
    read: async (days) => ({ checked: days }),
    readLive: async () => ({ total: { activeUsers: 2, screenPageViews: 4 } }),
  });
  t.after(() => app.server.close());
  const get = (u, opts = {}) =>
    fetch(app.origin + u, { redirect: "manual", ...opts });
  assert.equal((await get("/admin/api/snapshot")).status, 401);
  assert.equal((await get("/admin/api/visitors-now")).status, 401);
  const entry = await fetch(app.entry, { redirect: "manual" });
  assert.equal(entry.status, 303);
  assert.equal(entry.headers.get("location"), "/admin/");
  const cookie = entry.headers.get("set-cookie").split(";")[0];
  assert.match(entry.headers.get("set-cookie"), /HttpOnly/);
  const recent = await (await get("/admin/api/visitors-now", { headers: { cookie } })).json();
  assert.equal(recent.value.total.activeUsers, 2);
  assert.ok(Number.isFinite(Date.parse(recent.checkedAt)));
  assert.equal((await fetch(app.entry, { redirect: "manual" })).status, 403);
  assert.deepEqual(
    await (await get("/admin/api/snapshot?days=30", { headers: { cookie } }))
      .json(),
    { checked: 30 },
  );
  assert.equal(
    (await get("/admin/api/snapshot?days=8", { headers: { cookie } })).status,
    400,
  );
  assert.equal(
    (await get("/admin/api/logout", {
      method: "POST",
      headers: { cookie, origin: app.origin },
    })).status,
    200,
  );
  assert.equal(
    (await get("/admin/api/snapshot", { headers: { cookie } })).status,
    401,
  );
});
test("concurrent reads are joined by period and a failing refresh can retry", async () => {
  let reads = 0;
  const getter = cachedCollector(async (days) => {
    reads++;
    if (reads === 1) throw new Error("temporary");
    return days;
  });
  await assert.rejects(getter(7));
  const v = await Promise.all([getter(7), getter(7, true), getter(30)]);
  assert.deepEqual(v, [7, 7, 30]);
  assert.equal(reads, 3);
});
test("optional servers return operational totals without local paths or pool keys", async (t) => {
  const tel = runtimeTelemetry(
    {
      status: () => ({
        queued: 1,
        slots: [{ state: "ok", total: 7, key: "sensitive" }],
      }),
    },
    { kind: "file (/private/owner/local.json)" },
    () => 3,
  );
  tel.observe(204);
  tel.observe(503);
  const metric = tel.snapshot();
  assert.deepEqual(metric.requests, {
    total: 2,
    serverErrors: 1,
    clientErrors: 0,
  });
  assert.equal(metric.store, "file");
  const srv = http.createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/healthz") res.end(JSON.stringify({ data: { ok: true } }));
    else if (req.headers.authorization === "Bearer local-test") {
      res.end(JSON.stringify(metric));
    } else {
      res.writeHead(403);
      res.end("{}");
    }
  });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  t.after(() => srv.close());
  const result = await readServers({
    MEZOL_SERVERS: JSON.stringify([{
      name: "מקומי",
      url: "http://127.0.0.1:" + srv.address().port,
      tokenEnv: "MEZOL_MONITOR_TEST",
    }]),
    MEZOL_MONITOR_TEST: "local-test",
  });
  assert.equal(result[0].metrics.sharedPriceCalls, 7);
  assert.doesNotMatch(
    JSON.stringify(result),
    /sensitive|private\/owner|local-test/,
  );
  assert.deepEqual(await readServers({}), []);
});
test("every page renders an explanatory snapshot when providers are unavailable", () => {
  const d = blank();
  for (const key of Object.keys(pages)) {
    const html = draw(key, d);
    assert.match(html, /data-od-id="page-snapshot"/);
    assert.match(html, /<h1/);
    assert.match(html, /<details class="reading-guide"><summary>/);
    assert.doesNotMatch(html, /NaN|undefined/);
  }
  d.results.households = { ok: true, value: 0 };
  d.results.trips = { ok: true, value: 0 };
  assert.match(draw("people", d), /0 משקי בית/);
});
test("Hosting only includes the console shell and excludes it from the shopper worker", async () => {
  const build = await readFile(
    new URL("../hosting/build.mjs", import.meta.url),
    "utf8",
  );
  assert.ok(
    build.indexOf('await asset("admin/" + name)') >
      build.indexOf("JSON.stringify([...assets.keys()]"),
  );
  assert.doesNotMatch(build, /asset\("admin\/handoff/);
});

test("the category menu covers every route once and keeps the original links", () => {
  const keys = sections.flatMap((s) => s.items);
  assert.equal(new Set(keys).size, 15);
  assert.equal(keys.length, Object.keys(pages).length);
  for (
    const page of [
      "overview",
      "services",
      "prices",
      "updates",
      "people",
      "visitors",
      "usage",
    ]
  ) assert.ok(keys.includes(page));
  for (const current of keys) {
    const html = nav(current);
    assert.equal((html.match(/aria-current="page"/g) || []).length, 1);
    assert.match(
      html,
      new RegExp('href="#' + current + '"[^>]*aria-current="page"'),
    );
    assert.equal((html.match(/class="navgroup"/g) || []).length, 4);
  }
});
test("a chain drilldown matches the exact chain and an issue opens the branch explanation", () => {
  const d = blank();
  const live = summarizeCatalog(catalog, "אשקלון", "daily", +now);
  live.stores[1].chain = "א וב";
  d.results.ash = { ok: true, value: { ...live, live: true } };
  assert.deepEqual(
    branchRows(d, { city: "אשקלון", chain: "א" }).rows.map((r) => r.id),
    ["7"],
  );
  const issues = branchRows(d, { q: "9", status: "issues" });
  assert.match(issues.html, /<details class="branch-item" open>/);
  assert.match(issues.summary, /מזהה חסר/);
  assert.match(draw("attention", d), /prices\?status=issues&amp;q=9/);
  assert.match(draw("coverage", d), /chain=/);
});
test("missing samples, empty inventories and exhausted quotas have distinct states", () => {
  const d = blank();
  d.results.buckets = { ok: true, value: [] };
  d.results.servers = { ok: true, value: [] };
  d.results.delivery = {
    ok: true,
    value: { value: null, points: [], at: null },
  };
  d.results.reads = {
    ok: true,
    value: { value: 0, points: [{ day: "2026-11-26", value: 0 }], at: null },
  };
  d.results.hostingSize = {
    ok: true,
    value: { value: 24, points: [], at: null },
  };
  d.results.hostingLimit = {
    ok: true,
    value: { value: null, points: [], at: null },
  };
  const gaps = draw("sources", d, { show: "gaps" });
  assert.match(gaps, /אין דגימות/);
  assert.match(gaps, /טרם חובר/);
  assert.doesNotMatch(gaps, /<strong>קריאות מסמכים<|<strong>אחסון קבצים</);
  assert.match(draw("capacity", d), /אין מספיק נתונים לחישוב/);
  assert.doesNotMatch(draw("attention", d), /מכסת אחסון האתר נוצלה/);
  d.results.hostingLimit.value.value = 24;
  assert.match(draw("attention", d), /מכסת אחסון האתר נוצלה/);
  d.results.runs = {
    ok: true,
    value: [{ state: "in_progress", outcome: null }],
  };
  assert.doesNotMatch(
    draw("attention", d),
    /עדכון המחירים האחרון הסתיים ללא הצלחה/,
  );
});
test("the catalog switches between independent sources and recognition separates a missing quota from zero left", () => {
  const d = blank();
  d.results.jerusalem = {
    ok: true,
    value: {
      stores: [],
      products: 86,
      weights: 19,
      offers: 12,
      weightedOffers: 8,
    },
  };
  const catalogPage = draw("catalog", d, { source: "jerusalem" });
  assert.match(catalogPage, /86 מוצרים ארוזים/);
  assert.match(catalogPage, /<bdi>19<\/bdi>/);
  assert.match(draw("recognition", d), /יתרת זיהוי הרשימות אינה זמינה/);
  d.results.budget = {
    ok: true,
    value: { minute: { used: 0, limit: 15 }, day: { used: 500, limit: 500 } },
  };
  assert.match(draw("recognition", d), /נותרו 0 בקשות/);
  assert.match(draw("attention", d), /מכסת זיהוי הרשימות נוצלה/);
});

const web = { linked: true, id: "565869064", streamId: "16414473083" };
const header = (body) => body.metrics.map(({ name }) => ({ name, type: "TYPE_INTEGER" }));
const metricValues = (...values) => values.map((value) => ({ value: String(value) }));

test("all visit requests select the shopping website even when the Android stream is listed first", async () => {
  const link = analyticsLink({
    analyticsProperty: { id: web.id },
    streamMappings: [
      { app: "projects/me-zol/androidApps/other", streamId: "16414621124" },
      {
        app: "projects/me-zol/webApps/1:408930452054:web:db279fef271459cdbc31f7",
        streamId: web.streamId,
        measurementId: "G-GFBJXQ6C4T",
      },
    ],
  });
  assert.equal(link.streamId, web.streamId);
  const run = async (url, body) => {
    const [stream, labels] = body.dimensionFilter.andGroup.expressions;
    assert.equal(stream.filter.fieldName, "streamId");
    assert.deepEqual(stream.filter.stringFilter, { matchType: "EXACT", value: web.streamId });
    assert.equal(labels.filter.inListFilter.values.includes("MeZol"), false);
    if (url.endsWith(":runRealtimeReport")) {
      assert.deepEqual(body.minuteRanges, [{ startMinutesAgo: 29, endMinutesAgo: 0 }]);
      return { metricHeaders: header(body), rows: [{ metricValues: metricValues(2, 5) }] };
    }
    assert.deepEqual(body.dateRanges, [{ startDate: "7daysAgo", endDate: "yesterday" }]);
    const entries = body.dimensions
      ? ["20261125", "20261126"].map((date) => ({
        dimensionValues: [{ value: date }],
        metricValues: metricValues(2, 3, 4),
      }))
      : [{ metricValues: metricValues(3, 6, 8) }];
    return { metricHeaders: header(body), rows: entries, metadata: { timeZone: "Asia/Jerusalem" } };
  };
  const periodReport = await visitorReport(run, link, 7, false, new Date("2026-11-26T23:15:00Z"));
  assert.equal(periodReport.startDay, "2026-11-20");
  assert.equal(periodReport.endDay, "2026-11-26");
  assert.equal(periodReport.total.activeUsers, 3);
  assert.equal(periodReport.days.length, 2);
  assert.equal((await visitorReport(run, link, 7, true)).total.screenPageViews, 5);
  await assert.rejects(
    visitorReport(run, { ...link, streamId: null }, 7),
    (error) => error.code === "stream",
  );
});

test("empty GA responses, suppressed data, invalid payloads and denied access stay distinguishable", async () => {
  const empty = async (url, body) => ({
    kind: url.endsWith(":runReport")
      ? "analyticsData#runReport"
      : "analyticsData#runRealtimeReport",
    ...(body.dimensions ? { metricHeaders: header(body) } : {}),
    metadata: { timeZone: "Etc/GMT-2" },
  });
  assert.equal((await visitorReport(empty, web, 7, true)).total.activeUsers, 0);
  assert.equal((await visitorReport(empty, web, 30)).total.sessions, 0);
  assert.equal(
    (await visitorReport(
      async (_url, body) => ({
        metricHeaders: header(body),
        metadata: { subjectToThresholding: true },
      }),
      web,
      7,
      true,
    )).total,
    null,
  );
  await assert.rejects(
    visitorReport(async () => ({}), web, 7),
    (error) => error.code === "invalid",
  );
  const denied = await checkedSource(() =>
    visitorReport(
      async () => {
        throw new SourceError("permission");
      },
      web,
      7,
    )
  );
  assert.equal(denied.ok, false);
  assert.equal(denied.code, "permission");
  assert.ok(Number.isFinite(Date.parse(denied.checkedAt)));
});

test("the console labels web-only counts, source dates and unconfigured Render separately", () => {
  const report = blank();
  const at = "2026-11-27T19:42:00Z";
  const source = (value) => ({ ok: true, value, checkedAt: at });
  report.results.gaProperty = source(web);
  report.results.visitorsNow = source({
    streamId: web.streamId,
    total: { activeUsers: 3, screenPageViews: 8 },
  });
  report.results.visitors = source({
    streamId: web.streamId,
    total: { activeUsers: 13, sessions: 18, screenPageViews: 22 },
    days: [],
  });
  report.results.nationalFeed = source({
    records: 98,
    day: "2026-11-24",
    publishedAt: "2026-11-25T09:00:00Z",
  });
  report.results.servers = source([]);
  assert.match(draw("visitors", report), /<bdi>3<\/bdi>/);
  assert.match(draw("visitors", report), /<bdi>13<\/bdi>/);
  assert.match(draw("sources", report), /21:42/);
  const servicePage = draw("services", report);
  for (const expected of ["Render", "98", "24.11.2026", "25.11.2026", "21:42"]) {
    assert.ok(servicePage.includes(expected));
  }
  delete report.results.visitors.value.streamId;
  assert.doesNotMatch(draw("visitors", report), /<bdi>13<\/bdi>/);
});

test("Render inventory keeps its review time and yields to an answering configured service", () => {
  const report = blank();
  report.finishedAt = "2026-11-29T13:20:00Z";
  const server = { name: "another-service", ok: true, ms: 80, checkedAt: report.finishedAt };
  report.results.servers = { ok: true, value: [server], checkedAt: report.finishedAt };
  assert.match(draw("services", report), /אין בדיקת חשבון שמורה/);
  report.renderReview = renderReview;
  const page = draw("services", report);
  assert.ok(page.includes('<time datetime="' + renderReview.reviewedAt + '">'));
  assert.match(page, /לא נמצא בסביבת העבודה שנבדקה/);
  report.results.servers.value.push({ ...server, name: renderReview.service, ok: false, code: "connection" });
  assert.match(draw("services", report), /החיבור שהוגדר דורש בדיקה/);
  report.results.servers.value[1].ok = true;
  assert.doesNotMatch(draw("services", report), /השרת לא נמצא בסביבת העבודה שנבדקה/);
  assert.match(draw("services", report), /השרת ענה/);
});

test("screen reports accept only public shopper labels and rank repeat views independently of people", async () => {
  const query = async (_url, body) => {
    const filters = body.dimensionFilter.andGroup.expressions;
    assert.equal(filters[0].filter.stringFilter.value, web.streamId);
    assert.ok(filters[1].filter.inListFilter.values.includes("MeZol · מזווה"));
    const row = (name, views, users) => ({
      dimensionValues: [{ value: name }],
      metricValues: metricValues(views, users),
    });
    return {
      dimensionHeaders: body.dimensions,
      metricHeaders: header(body),
      rows: [row("MeZol · בית", 1, 1), row("MeZol · מזווה", 3, 1)],
    };
  };
  const rank = await screenReport(query, web, 7, true);
  assert.deepEqual(rank.items.map((x) => [x.name, x.users]), [["מזווה", 1], ["בית", 1]]);
  await assert.rejects(
    screenReport(
      async (...args) => {
        const v = await query(...args);
        v.rows[0].dimensionValues[0].value = "unlisted";
        return v;
      },
      web,
      30,
    ),
    (e) => e.code === "invalid",
  );
});
