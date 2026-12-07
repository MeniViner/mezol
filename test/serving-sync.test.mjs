import test from "node:test";
import assert from "node:assert/strict";
import { blankState, copy, hydrate, mergeStates } from "../household/state.js";
import { HouseholdCloud } from "../household/cloud.js";

test("pilot products, links, weighted quantities and receipts survive a two-device cloud roundtrip", async () => {
  const base = blankState(), local = copy(base), remote = copy(base);
  const id = "serving-" + "ab".repeat(16);
  const product = { id, name: "מוצר בדיקה", basis: 1000, prices: {},
    serving: { id: "ab".repeat(16), release: "release-one", weighted: true } };
  local.custom[id] = product;
  local.today[id] = 375;
  local.saved[id] = 1000;
  local.servingLinks.old = product.serving;
  remote.today.other = 2;
  remote.logs.push({ id: "trip-test", date: "2026-12-08", total: 1000 });
  const merged = mergeStates(base, local, remote);
  assert.deepEqual(merged.conflicts, []);
  let stored = { schema: 1, revision: 4, body: JSON.stringify(remote) };
  const receipt = remote.logs[0];
  const s = { auth: { currentUser: { uid: "test-account" } }, db: {}, dbApi: {
    doc: (...parts) => parts.join("/"), collection: (...parts) => parts.join("/"),
    getDocFromServer: async () => ({ exists: () => true, data: () => stored }),
    getDocsFromServer: async () => ({ docs: [{ data: () => ({ body: JSON.stringify(receipt) }) }] }),
    runTransaction: async (_, fn) => fn({ get: async () => ({ data: () => stored }),
      set: (_, doc) => { if (doc.revision) stored = doc; } }),
  } };
  const cloud = new HouseholdCloud(s, "test-account");
  assert.equal(await cloud.write(remote, merged.state, 4), 5);
  const fetched = await cloud.fetch();
  assert.equal(fetched.revision, 5);
  assert.deepEqual(fetched.state, hydrate(copy(merged.state)));
  assert.equal(fetched.state.today[id], 375);
  assert.equal(fetched.state.servingLinks.old.release, "release-one");
  assert.ok(!stored.body.includes("club_ids"));
  s.auth.currentUser = { uid: "different-account" };
  await assert.rejects(cloud.fetch(), /account-changed/);
  await assert.rejects(cloud.write(remote, merged.state, 5), /account-changed/);
});

test("concurrent edits of the same pilot quantity and release binding require a decision", () => {
  const base = blankState();
  base.today.pilot = 1000;
  base.servingLinks.pilot = { id: "ab".repeat(16), release: "r1" };
  const local = copy(base), remote = copy(base);
  local.today.pilot = 500;
  remote.today.pilot = 750;
  local.servingLinks.pilot.release = "r2";
  remote.servingLinks.pilot.release = "r3";
  const merged = mergeStates(base, local, remote);
  assert.deepEqual(merged.conflicts.sort(), ["servingLinks.pilot.release", "today.pilot"]);
  assert.equal(merged.state.today.pilot, 500);
});
