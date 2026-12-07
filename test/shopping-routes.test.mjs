import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { gunzipSync } from "node:zlib";
import { Model } from "../household/model.js";
import {
  amountLabel,
  inputQty,
  linePrice,
  looseType,
  measureIn,
  packageInfo,
  replacement,
  sizeLabel,
  sizeOf,
} from "../household/measure.js";
import {
  familyBranches,
  makeCatalog,
  parseRequest,
} from "../household/prices.js";
import { addText, blankState, hydrate, remember } from "../household/state.js";
const json = (n) =>
  JSON.parse(fs.readFileSync(new URL("../" + n, import.meta.url)));
const ash = JSON.parse(
  gunzipSync(
    fs.readFileSync(new URL("../hosting/ashkelon.json.gz", import.meta.url)),
  ),
);
const catalog = makeCatalog(
  ash,
  json("hosting/shufersal.json"),
  json("hosting/catalog.json"),
  json("household/family.json"),
);
const r = (id, prices) => ({ id, name: id, prices });
test("today's two modes price only chosen stores and charge for each extra stop", () => {
  const items = {
    x: r("x", { a: 100, b: 800, c: 800, outside: 1 }),
    y: r("y", { a: 800, b: 100, c: 800, outside: 1 }),
    z: r("z", { a: 800, b: 800, c: 100, outside: 1 }),
  };
  const ids = ["a", "b", "c"],
    o = Model.options(items, { x: 1, y: 1, z: 1 }, ids);
  const pick = (mode, cost) => Model.forBasket(o, mode, cost, ids).selected;
  assert.equal(pick("comfort", 0).total, 1700);
  assert.equal(o.two.total, 1000);
  assert.equal(pick("split", 100).total, 300);
  assert.deepEqual(o.three.used, ids);
  assert.equal(Model.stopCost(o.three, 100), 200);
  assert.equal(pick("split", 701), o.two);
  assert.equal(Model.forBasket(o, "split", 701, ids).best, o.one);
  assert.equal(
    Model.options(items, { x: 1, y: 1, z: 1 }, ["b", "c"]).three,
    undefined,
  );
  const t = {
    rows: o.three.rows.map((x) => ({ ...x, ref: 800 })),
    flags: { x: "yes", y: "yes", z: "yes" },
    cost: 100,
  };
  assert.equal(Model.receipt(t, { a: 100, b: 100, c: 100 }).net, 1900);
});
test("three stations can cover a list no one or two can cover", () => {
  const items = {
      x: r("x", { a: 100 }),
      y: r("y", { b: 200 }),
      z: r("z", { c: 300 }),
    },
    ids = ["a", "b", "c"];
  const o = Model.options(items, { x: 1, y: 1, z: 1 }, ids);
  assert.equal(o.one, undefined);
  assert.equal(o.two, undefined);
  assert.equal(o.three.total, 600);
  assert.equal(Model.forBasket(o, "split", 1000, ids).selected.complete, true);
  assert.equal(Model.forBasket(o, "comfort", 0, ids).single.complete, false);
});
test("partial plans with different products are not ranked on cheaper subtotal", () => {
  const items = {
    x: r("x", { a: 9000 }),
    y: r("y", { b: 10 }),
    unpriced: r("unpriced", {}),
  };
  const q = { x: 1, y: 2, unpriced: 3 },
    o = Model.options(items, q, ["a", "b"]);
  assert.equal(Model.forBasket(o, "comfort", 0, ["a", "b"]).single.ids[0], "a");
  const p = Model.forBasket(o, "split", 0, ["a", "b"]).selected;
  assert.equal(p.total, 9020);
  assert.deepEqual(p.missing, ["unpriced"]);
  const rows = Model.tripRows(p, items, q, "a"), last = rows.at(-1);
  assert.equal(last.sum, null);
  assert.equal(last.sid, null);
  const t = { rows, flags: { x: "yes" }, cost: 1500 };
  assert.deepEqual(Model.remaining(t).map((x) => [x.id, x.qty]), [["y", 2], [
    "unpriced",
    3,
  ]]);
  last.sid = "b";
  t.flags.unpriced = "yes";
  const receipt = Model.receipt(t, { a: 9000, b: 3500 });
  assert.equal(receipt.known, 12500);
  assert.equal(receipt.saved, null);
  assert.equal(receipt.bought.at(-1).sum, null);
});
test("an entirely unpriced list can carry into a real station with no fabricated prices", () => {
  const items = { u: r("u", {}) },
    qty = { u: 1 },
    ids = ["a"],
    o = Model.options(items, qty, ids);
  const p = Model.forBasket(o, "split", 0, ids).selected;
  assert.deepEqual(p.used, []);
  assert.equal(p.ids[0], "a");
  const [row] = Model.tripRows(p, items, qty, "a");
  assert.equal(row.each, null);
  const receipt = Model.receipt({
    rows: [{ ...row, sid: "a" }],
    flags: { u: "yes" },
    cost: 0,
  }, { a: 1290 });
  assert.equal(receipt.bought[0].sum, null);
  assert.equal(receipt.known, 1290);
  assert.equal(receipt.net, null);
});
test("real Jerusalem kilo quotes retain local shelf names and use exactly the requested mass", () => {
  const x = catalog.find("עגבניות");
  assert.equal(x.basis, 1000);
  assert.equal(x.prices["45"], 790);
  assert.ok(x.offers["45"].code);
  assert.equal(parseRequest("קילו וחצי עגבניות", catalog).qty, 1500);
  assert.equal(parseRequest("3/4 קילו מלפפון", catalog).qty, 750);
  assert.equal(parseRequest("2 עגבניות", catalog).id, null);
  assert.equal(looseType("עגבניות אורגניות"), undefined);
  assert.equal(looseType("עגבניות שרי"), undefined);
  const st = blankState();
  addText(st, "עגבניות 1.5 קילו", catalog, true);
  remember(st, catalog);
  assert.equal(st.known[x.id].basis, 1000);
  const p = Model.options(catalog.byId, st.today, ["45"]).one;
  assert.equal(p.total, 1185);
  const t = {
    rows: Model.tripRows(p, catalog.byId, st.today, "45"),
    taken: { [x.id]: 1234 },
    flags: { [x.id]: "yes" },
    cost: 0,
  };
  assert.equal(Model.collected(t)[0].sum, 975);
  assert.equal(Model.remaining(t)[0].qty, 266);
  assert.equal(Model.receipt(t, { "45": 975 }).net, 0);
  t.taken[x.id] = 1535;
  assert.equal(Model.collected(t)[0].sum, 1213);
  assert.deepEqual(Model.remaining(t), []);
  assert.equal(amountLabel(1250, x), "1.25 ק״ג");
  assert.equal(inputQty("0,125", x), 125);
  assert.equal(inputQty("1.0009", x), null);
  assert.equal(hydrate({ version: 1 }).tripMode, "comfort");
  assert.equal(linePrice(null, 3), null);
});
test("shelf labels distinguish single bottles and multipacks without inferring the total", () => {
  const describe = (name, pack = "לא ידוע", size) =>
    packageInfo({ name, pack, size, brand: "---" });
  assert.deepEqual(describe("קוקה קולה 1.5 ליטר"), {
    multi: false,
    detail: "1.5 ליטר",
    brand: "",
  });
  assert.equal(
    describe("קולה 1.75 ל", "1 יחידות", { kind: "count", amount: 1 }).detail,
    "1.75 ליטר",
  );
  assert.deepEqual(describe("קולה 6*1.5 ליטר", "9 ליטר"), {
    multi: true,
    detail: "9 ליטר",
    brand: "",
  });
  assert.deepEqual(describe("שישיית משקה 1.5 ליטר"), {
    multi: true,
    detail: "",
    brand: "",
  });
  assert.equal(sizeLabel({ kind: "mass", amount: 2400 }), "2.4 ק״ג");
  assert.equal(sizeLabel({ kind: "count", amount: 1 }), "יחידה אחת");
});
test("active basket pricing survives an emptied draft and discloses unpriced lines", () => {
  assert.deepEqual(
    Model.tripPricing({ rows: [{ sum: 1200 }, { sum: 5400 }] }),
    { count: 2, priced: 2, total: 6600 },
  );
  assert.deepEqual(
    Model.tripPricing({ rows: [{ sum: 1200 }, { sum: null }] }),
    { count: 2, priced: 1, total: 1200 },
  );
  assert.deepEqual(Model.tripPricing({ rows: [{ sum: null }] }), {
    count: 1,
    priced: 0,
    total: null,
  });
});
test("an alternative uses whole packs to cover the requested amount with disclosed surplus", () => {
  const old = { id: "old", size: sizeOf(.8, "קילוגרם") },
    next = { id: "new", size: sizeOf(600, "גרם") };
  assert.deepEqual(replacement(old, 2, next), {
    qty: 3,
    target: { kind: "mass", amount: 1600 },
    provided: { kind: "mass", amount: 1800 },
  });
  assert.equal(replacement({ name: "אפונה 800 גרם" }, 1, next).qty, 2);
  assert.equal(replacement(old, 1, { size: sizeOf(500, "מ״ל") }).qty, null);
  assert.equal(replacement({ name: "פסטה" }, 2, next).qty, null);
  assert.equal(replacement({ basis: 1000 }, 1500, next).qty, 3);
  assert.equal(measureIn("שני בקבוקים"), null);
});
test("all 76 historic family requests survive starting and completing a partial cart", () => {
  const q = Object.fromEntries(catalog.sample.map((x) => [x.id, x.qty]));
  const o = Model.options(catalog.byId, q, familyBranches);
  const p = Model.forBasket(o, "split", 1500, familyBranches).selected;
  assert.equal(p.rows.length, 54);
  assert.equal(p.missing.length, 22);
  const t = {
    rows: Model.tripRows(p, catalog.byId, q, "100398"),
    cost: 1500,
    flags: {},
  };
  assert.equal(t.rows.length, 76);
  assert.equal(Model.remaining(t).length, 76);
  t.flags[t.rows[0].id] = "yes";
  assert.equal(Model.remaining(t).length, 75);
});

test("a dated family basket can require all three real selected Ashkelon branches", () => {
  const known = catalog.sample.filter((x) => !x.id.startsWith("request-"));
  const q = Object.fromEntries(known.map((x) => [x.id, x.qty]));
  q["4015400563747"] = 1;
  const o = Model.options(catalog.byId, q, familyBranches);
  assert.equal(o.one, undefined);
  assert.equal(o.two, undefined);
  assert.equal(o.three.rows.length, 55);
  assert.deepEqual(new Set(o.three.used), new Set(familyBranches));
  assert.equal(
    Model.forBasket(o, "split", 1500, familyBranches).selected,
    o.three,
  );
});
