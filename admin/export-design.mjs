// Package the reviewed view with two explicitly exported owner snapshots for Open Design.
import { readFile, writeFile } from "node:fs/promises";
import { FEED, metricDefinitions, RUNS } from "./data.js";

function offline() {
  const reports = JSON.parse(document.getElementById("recorded").textContent);
  const el = (id) => document.getElementById(id);
  let days = 7, page, filters;
  document.body.dataset.recorded = "";
  bindNavigation();
  function update(filtersToAdd) {
    Object.assign(filters, filtersToAdd);
    const q = new URLSearchParams(
      Object.entries(filters).filter(([, v]) => v && v !== "all"),
    );
    history.replaceState(null, "", "#" + page + (q.toString() ? "?" + q : ""));
  }
  function paint(focus = false) {
    const [key, query] = location.hash.slice(1).split("?");
    page = Object.hasOwn(pages, key) ? key : "overview";
    filters = Object.fromEntries(new URLSearchParams(query || ""));
    renderNavigation(page);
    el("main").innerHTML = draw(page, reports[days], filters, false, true);
    // The native design is a dated local copy. Online actions belong to the live console.
    el("export-branches")?.remove();
    el("mode").textContent = "תמונת מצב שמורה";
    document.title = pages[page][0] + " · עיצוב MeZol";
    if (focus) el("main").querySelector("h1").focus({ preventScroll: true });
  }
  const filter = () => {
    update({
      q: el("branch-search").value,
      city: el("city").value,
      chain: el("chain").value,
      status: el("store-status").value,
    });
    const { html, rows, summary } = branchRows(reports[days], filters);
    el("branch-snapshot").innerHTML = summary;
    el("branch-results").innerHTML = html;
    el("announce").textContent = "סניפים בתצוגה · " + rows.length;
  };
  document.addEventListener("click", (e) => {
    const button = e.target.closest("button");
    if (!button) return;
    if (button.dataset.days) {
      days = Number(button.dataset.days);
      paint();
      el("main").querySelector('[data-days][aria-pressed="true"]')?.focus({
        preventScroll: true,
      });
      el("announce").textContent = "מוצגים נתונים עבור " + days + " ימים.";
    }
  });
  document.querySelector(".skip").addEventListener("click", (e) => {
    e.preventDefault();
    el("main").focus();
  });
  document.addEventListener("input", (e) => {
    if (e.target.id === "branch-search") filter();
  });
  document.addEventListener("change", (e) => {
    if (["city", "chain", "store-status"].includes(e.target.id)) filter();
    if (e.target.id === "metric-choice") {
      update({ metric: e.target.value });
      paint();
      el("metric-choice").focus();
    }
  });
  window.addEventListener("hashchange", () => {
    paint(true);
    window.scrollTo(0, 0);
  });
  paint();
}

const paths = process.argv.slice(2);
if (paths.length !== 2) {
  throw Error("Expected 7-day and 30-day aggregate JSON exports");
}
const data = {};
for (const [i, file] of paths.entries()) {
  const result = JSON.parse(await readFile(file, "utf8"));
  const days = [7, 30][i];
  if (
    result.project !== "me-zol" || result.schema !== 1 ||
    result.range?.days !== days || !result.results
  ) throw Error("Unexpected report");
  data[days] = result;
}
const base = new URL("./", import.meta.url);
const asset = async (file, type) =>
  "data:" + type + ";base64," +
  (await readFile(new URL(file, base))).toString("base64");
const [template, cssSource, viewSource, fruit, font] = await Promise.all([
  readFile(new URL("index.html", base), "utf8"),
  readFile(new URL("console.css", base), "utf8"),
  readFile(new URL("view.js", base), "utf8"),
  asset("../household/citrus.svg", "image/svg+xml"),
  asset("../household/frank-ruhl-libre.ttf", "font/ttf"),
]);
const css = cssSource.replace("/household/frank-ruhl-libre.ttf", font);
const view = viewSource.replace(/^import[^;]+;/, "").replace(/^export /gm, "")
  .replaceAll("/household/citrus.svg", fruit);
const encode = (value) => JSON.stringify(value).replaceAll("<", "\\u003c");
const code = "const FEED=" + encode(FEED) + ", RUNS=" + encode(RUNS) +
  ", metricDefinitions=" + encode(metricDefinitions) + ";\n" + view + "\n(" +
  offline.toString() + ")();";
const html = template.replaceAll("/household/citrus.svg", fruit).replace(
  /<link rel="stylesheet" href="\.\/console\.css">/,
  () => "<style>" + css + "</style>",
)
  .replace(
    /<script type="module" src="\.\/app\.js"><\/script>/,
    () =>
      '<script type="application/json" id="recorded">' + encode(data) +
      "</script>\n<script>" + code + "</script>",
  );
await writeFile(new URL("handoff/MeZol-Admin.html", base), html);
