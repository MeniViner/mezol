import test from "node:test";
import assert from "node:assert/strict";
import { nationalPlans } from "../household/serving-plan.js";

test("serving plans keep complete shelf and estimated checkout totals separate", () => {
  const prefs = { cost: 0, stops: 1, mode: "single" };
  const lines = [
    { id: "milk", qty: 2, cells: { a: { sum: 1500, shelfSum: 2000 } } },
    { id: "soap", qty: 1, cells: { a: { sum: 300, shelfSum: 300 } } },
  ];
  const plan = nationalPlans(lines, ["a"], prefs).choices.single;
  assert.equal(plan.total, 1800);
  assert.equal(plan.shelfTotal, 2300);
  assert.equal(plan.promotionSavings, 500);
  lines[1].cells = {};
  const partial = nationalPlans(lines, ["a"], prefs).choices.single;
  assert.equal(partial.total, 1500);
  assert.equal(partial.shelfTotal, null);
  assert.equal(partial.promotionSavings, null);
});
