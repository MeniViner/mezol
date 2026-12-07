import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { Model } from "../household/model.js";
import {
  familyBranches,
  makeCatalog,
  parseRequest,
} from "../household/prices.js";
import {
  addText,
  blankState,
  copy,
  hydrate,
  mergeStates,
  migratePrevious,
  remember,
} from "../household/state.js";
import { nextCount } from "../household/quota.js";
import { reviewSuggestions } from "../hosting/departments.js";
const file = (name) => readFileSync(new URL("../" + name, import.meta.url));
const json = (name) => JSON.parse(file(name));
const catalog = makeCatalog(
  JSON.parse(gunzipSync(file("hosting/ashkelon.json.gz"))),
  json("hosting/shufersal.json"),
  json("hosting/catalog.json"),
  json("household/family.json"),
);
const prefs = {
  stops: 2,
  mode: "balance",
  threshold: 0,
  cost: 1500,
  base: "100398",
};
function basket(list) {
  return Model.options(
    catalog.byId,
    Object.fromEntries(list.map((x) => [x.id, x.qty])),
    familyBranches,
  );
}
test("dated 29-product / 98-package family basket compares identical packs and accounts for the additional stop", () => {
  const family = catalog.sample.filter((x) => x.common), o = basket(family);
  assert.equal(family.reduce((n, x) => n + x.qty, 0), 98);
  assert.deepEqual(o.singles.map((x) => x.total), [129928, 140788, 159378]);
  assert.equal(o.two.total, 129208);
  assert.equal(Model.baseline(o, prefs).total - o.one.total, 29450);
  assert.equal(o.one.total - o.two.total, 720);
  assert.equal(Model.decide(o, prefs), o.one);
  assert.equal(Model.decide(o, { ...prefs, cost: 0 }), o.two);
  assert.equal(Model.decide(o, { ...prefs, cost: 0, threshold: 721 }), o.one);
});
test("54-product / 167-package basket is only complete as a split; 22 ambiguous lines prevent a savings claim for 76", () => {
  const identified = catalog.sample.filter((x) => !x.id.startsWith("request-"));
  assert.equal(identified.reduce((n, x) => n + x.qty, 0), 167);
  const o = basket(identified);
  assert.equal(o.one, undefined);
  assert.equal(o.two.total, 234800);
  assert.equal(Model.decide(o, { ...prefs, stops: 1 }), null);
  const all = basket(catalog.sample);
  assert.equal(all.bestCoverage.missing.length, 22);
  assert.equal(Model.decide(all, prefs), null);
  assert.equal(Model.baseline(all, prefs), undefined);
});
test("new households start empty, exact barcode discovery defaults to one, ambiguous pasted lines retain their quantities", () => {
  const s = blankState();
  assert.deepEqual(s.today, {});
  assert.deepEqual(s.saved, {});
  const id = catalog.sample[0].id;
  assert.equal(catalog.find(id).qty, 1);
  assert.equal(catalog.find("חלב"), null);
  assert.ok(
    catalog.search("חלב", ["200004"], true).every((x) =>
      Number.isInteger(x.prices["200004"])
    ),
  );
  addText(s, "3× " + id + "\n2 חלב\n~הושלם~\n2 חלב", catalog, true);
  assert.equal(s.today[id], 3);
  const custom = Object.keys(s.custom)[0];
  assert.equal(s.today[custom], 4);
  assert.equal(s.custom[custom].name, "חלב");
  assert.equal(parseRequest("500 גרם קמח", catalog).qty, 1);
  remember(s, catalog);
  assert.ok(s.known[id].name);
  assert.deepEqual(s.known[id].prices, {});
});
test("a prior device list is imported once and retains descriptions and saved lists", () => {
  const s = blankState(), id = catalog.sample[0].id;
  const legacy = {
    items: [{
      name: "חלב הבית",
      qty: 4,
      cands: [{ barcode: id, checked: true }],
    }],
    sel: [100181],
    extraCost: 15,
    lists: [{ name: "שבת", text: "2 חלות" }],
  };
  assert.equal(migratePrevious(s, legacy, catalog, "old"), true);
  assert.equal(migratePrevious(s, legacy, catalog, "old"), false);
  assert.equal(s.today[id], 4);
  assert.equal(s.saved[id], 4);
  assert.equal(s.prefs.cost, 1500);
  assert.deepEqual(s.prefs.branches, ["100181"]);
  assert.equal(s.imports[0].text, "2 חלות");
});
test("independent offline edits and receipts merge; different edits of the same quantity need a decision", () => {
  const b = blankState(), l = copy(b), r = copy(b);
  l.today.x = 2;
  r.today.y = 4;
  l.logs.push({ id: "a", date: "2026-11-01" });
  r.logs.push({ id: "b", date: "2026-11-02" });
  const first = mergeStates(b, l, r);
  assert.deepEqual(first.conflicts, []);
  assert.equal(first.state.today.y, 4);
  assert.equal(first.state.logs.length, 2);
  r.today.x = 3;
  assert.deepEqual(mergeStates(b, l, r).conflicts, ["today.x"]);
  assert.deepEqual(hydrate(null).logs, []);
});
test("only collected quantities and actual receipts enter savings, unbought units stay for next time", () => {
  const t = {
    flags: { a: "yes", b: "missing", c: "yes" },
    taken: { a: 2 },
    cost: 1500,
    rows: [{ id: "a", qty: 5, each: 1000, sum: 5000, ref: 1150, sid: "1" }, {
      id: "b",
      qty: 1,
      each: 800,
      sum: 800,
      ref: 900,
      sid: "2",
    }, { id: "c", qty: 1, each: 400, sum: 400, ref: 800, sid: "2" }],
  };
  assert.deepEqual(Model.remaining(t).map((x) => [x.id, x.qty]), [["a", 3], [
    "b",
    1,
  ]]);
  assert.equal(Model.collected(t)[0].sum, 2000);
  assert.equal(Model.receipt(t, { "1": 1900 }).net, null);
  assert.equal(Model.receipt(t, { "1": 1900, "2": 400 }).saved, 800);
  assert.equal(Model.receipt(t, { "1": 1900, "2": 400 }).net, -700);
  t.rows[0].ref = null;
  assert.equal(Model.receipt(t, { "1": 0, "2": 0 }).net, null);
});
test("cadence handles monthly month-end, weekly, fortnightly and inconsistent history", () => {
  assert.equal(Model.nextDate("2028-01-31", "month"), "2028-02-29");
  assert.equal(Model.nextDate("2026-11-26", "week"), "2026-12-03");
  assert.equal(Model.nextDate("2026-11-26", "fortnight"), "2026-12-10");
  assert.equal(Model.nextDate("2026-11-26", "flex"), null);
  assert.equal(
    Model.learnedCadence(["2026-10-29", "2026-11-12", "2026-11-26"]).cadence,
    "fortnight",
  );
  assert.equal(
    Model.learnedCadence(["2026-10-29", "2026-11-01", "2026-11-26"]),
    null,
  );
});
test("AI limits and catalog-constrained suggestions preserve the original line and reject invented or duplicate choices", () => {
  assert.deepEqual(nextCount(null, 0, 15, 60000, 0), { reset: true, count: 1 });
  assert.throws(() => nextCount(100, 15, 15, 60000, 60000), /quota/);
  assert.throws(() => nextCount(0, 500, 500, 86400000, 86399999), /quota/);
  assert.equal(nextCount(100, 15, 15, 60000, 60100).count, 1);
  const lines = ["2 חלב", "אורז", "קמח"],
    options = lines.map(() => [{ id: "sku" }]);
  const rows = reviewSuggestions(lines, [
    { id: 0, department: 3, candidate: 1 },
    { id: 1, department: 5, candidate: 5 },
    { id: 2, department: 5, candidate: 1 },
    { id: 2, department: 5, candidate: 1 },
  ], options);
  assert.deepEqual(rows.map((x) => x.text), lines);
  assert.deepEqual(rows.map((x) => x.suggestion), ["sku", null, null]);
});

test("spoken percentages and remembered user-approved matches work for another purchase", () => {
  const milk = "7290004131074";
  assert.ok(
    catalog.search("חלב תנובה 3 אחוז", familyBranches, true).some((x) =>
      x.id === milk
    ),
  );
  assert.equal(parseRequest("120 במבה", catalog).qty, 120);
  const previous = blankState();
  previous.aliases["החלב של הבית"] = milk;
  const result = parseRequest(
    "2 החלב של הבית",
    catalog,
    previous.custom,
    previous.aliases,
  );
  assert.equal(result.id, milk);
  assert.equal(result.qty, 2);
  assert.equal(result.verified, true);
  assert.equal(parseRequest("2 החלב של הבית", catalog).verified, false);
});
