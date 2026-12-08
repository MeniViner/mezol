import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { startOwnerServer } from "../admin/server.mjs";

// Use G's F/G fixture (test/serving-contract.py --fixture) and its fixed quote time.
const base = process.env.FIXTURE_BASE || "http://127.0.0.1:4398";
const sample = process.env.BASE || "http://127.0.0.1:4396";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : "playwright");
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH,
  args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"] });
const flag = "/?national-shopping=1&pilot-ui=1";
const milk = "serving-f68207607f075e7310a44758095f49c1";
const store = "mezol:store:v1:7290027600007:1:7";
const other = "mezol:store:v1:7290027600007:1:8";
const key = "mezol:household:guest:v1";
const errors = [];
const axe = process.env.AXE_PATH && await readFile(process.env.AXE_PATH, "utf8");
const scans = [];
let snapshotReads = 0;
const owner = await startOwnerServer({ read: async () => { snapshotReads++; throw Error("No live collector in this test"); } });

async function profile(width = 390, workers = "block") {
  const ctx = await browser.newContext({ locale: "he-IL", viewport: { width, height: 844 }, serviceWorkers: workers });
  await ctx.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/, (request) => request.abort());
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(e.message));
  return { ctx, page };
}
const action = (p, name, val) => p.locator('[data-a="' + name + '"]' +
  (val == null ? "" : '[data-v="' + val + '"]')).filter({ visible: true }).first().click();
const screen = (p, name) => p.locator('#page[data-screen="' + name + '"]').waitFor();
const seen = (p, name) => p.getByText(name, { exact: false }).filter({ visible: true }).first().waitFor();
const current = (p) => p.evaluate((k) => JSON.parse(localStorage.getItem(k)).local, key);
async function audit(page, label) {
  if (!axe) return;
  await page.evaluate(axe);
  const violations = await page.evaluate(async () => (await window.axe.run(document,
    { runOnly:["wcag2a","wcag2aa","wcag21a","wcag21aa"] })).violations.map((v) =>
    [v.id, v.nodes.map((n) => n.target)]));
  assert.deepEqual(violations, [], label + " " + JSON.stringify(violations));
  scans.push(label);
}
async function selectBranches(p, city, ids) {
  const field = p.locator('[data-input="city"]');
  await field.locator("option").filter({ hasText: city }).waitFor({ state: "attached" });
  await field.selectOption(city);
  for (const id of ids) await p.locator('.branch-line[data-v="' + id + '"]').click();
}
async function add(p, term, id, qty = 1) {
  await p.locator('[data-input="search"]').fill(term);
  await action(p, "found", id);
  for (let i = 1; i < qty; i++) await action(p, "qty", "up");
  await action(p, "itemDone", id);
  await screen(p, "catalog");
}
try {
  const { page } = await profile();
  const wire = [];
  page.on("request", (r) => { if (r.url().endsWith("/api/serving/v1")) wire.push(r.postDataJSON()); });
  await page.goto(base + flag + "#branches");
  await selectBranches(page, "עיר דוגמה", [store, other]);
  await action(page, "tab", "home");
  await action(page, "catalog");
  await add(page, "7290000933184", milk, 2);
  await action(page, "openMenu");
  await action(page, "go", "today");
  await action(page, "item", milk);
  await page.getByText("תנאי המבצע בסניף", { exact: true }).click();
  await seen(page, "מותנה בחברות במועדון");
  await seen(page, "תנאי ההצעה טרם אומתו");
  await seen(page, "המוצר חסר במחירון שפורסם");
  await audit(page, "product offer");
  await action(page, "go", "clubs");
  await audit(page, "membership");
  const member = page.getByRole("checkbox", { name: /999/ });
  await member.focus();
  await page.keyboard.press("Space");
  await page.locator('input[data-club="' + other + '"]').fill("???");
  await action(page, "clubsSave");
  await screen(page, "clubs");
  assert.equal(await page.evaluate(() => localStorage.getItem("mezol:serving-clubs:mezol:household:guest:v1")), null);
  await page.locator('input[data-club="' + other + '"]').fill("");
  await action(page, "clubsSave");
  await screen(page, "item");
  await seen(page, "₪12.50");
  assert.doesNotMatch(JSON.stringify(wire), /"999"|"club_ids"/);
  const before = await current(page);
  assert.equal(before.today[milk], 2);
  // A persisted row from a previous publication must require explicit confirmation.
  await page.evaluate(([k, id]) => {
    const box = JSON.parse(localStorage.getItem(k));
    box.local.known[id].serving.release = "1".repeat(64);
    box.local.servingLinks[id] = { ...box.local.known[id].serving };
    localStorage.setItem(k, JSON.stringify(box));
  }, [key, milk]);
  await page.goto(base + flag + "&test=old#today");
  await action(page, "go", "linkReview");
  await seen(page, "111111111111");
  await audit(page, "release review");
  await action(page, "match", milk);
  assert.equal(await page.locator('[data-input="alt"]').inputValue(), "07290000933184");
  const alternative = "serving-695fd6b915125870bb71a6c6240bcbd1";
  await action(page, "offer", alternative);
  await seen(page, "הרכב האריזה טרם אומת");
  await seen(page, "אישור התחליף והכמות");
  assert.equal(await page.getByRole("button", {name:"אישור התאמה לאותה אריזה"}).count(), 0);
  assert.equal((await current(page)).today[milk], 2);
  await page.goBack();
  await action(page, "pilotSearch", "match");
  await action(page, "offer", milk);
  await seen(page, "₪12.50");
  assert.equal((await current(page)).known[milk].serving.release, "1".repeat(64));
  await action(page, "confirmMatch", milk);
  await screen(page, "linkReview");
  await seen(page, "כל שורות הקנייה משויכות");
  const linked = await current(page);
  assert.equal(linked.today[milk], 2);
  assert.equal(linked.known[milk].serving.release, before.known[milk].serving.release);
  assert.equal(linked.servingLinks[milk].release, before.known[milk].serving.release);
  await action(page, "go", "today");
  assert.equal(await page.locator('[data-v="linkReview"]').count(), 0);

  const route = (await profile(1280)).page;
  await route.goto(sample + flag + "#branches");
  await route.locator('[data-input="city"] option').filter({ hasText: "אשקלון" }).waitFor({ state: "attached" });
  await route.locator('[data-input="city"]').selectOption("אשקלון");
  for (const name of ["ברנע","אשקלון"]) await route.locator(".branch-line").filter({
    has: route.getByText(name, { exact: true }),
  }).click();
  await action(route, "tab", "home");
  await action(route, "catalog");
  await add(route, "מינוט שווארמה", "serving-4d1eaf90e8ed43745e1bd9bb83cc1fb7");
  await add(route, "7290019603566", "serving-1088a3bf61b3337eac5c4dc28e9bd92e");
  await action(route, "tab", "compare");
  await seen(route, "₪49.80");
  await route.getByText("למה לפצל את הסל?", { exact: true }).press("Enter");
  await seen(route, "מוצרים שתומחרו בסניף אחד");
  await audit(route, "split explanation");
  await action(route, "go", "priority");
  await route.locator('[data-input="cost"]').fill("3");
  await action(route, "prefSave");
  await action(route, "tripMode", "split");
  await seen(route, "₪52.80");

  const offline = await profile(390, "allow");
  await offline.page.goto(base + flag + "#home");
  await screen(offline.page, "home");
  await offline.page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise((done) =>
      navigator.serviceWorker.addEventListener("controllerchange", done, { once: true }));
  });
  await offline.ctx.setOffline(true);
  await seen(offline.page, "עבודה ללא חיבור");
  await offline.page.locator('[data-input="quickLine"]').fill("לחם כפרי");
  await offline.page.locator("#quick-add button").click();
  await offline.page.reload();
  await seen(offline.page, "לחם כפרי");
  await action(offline.page, "tab", "compare");
  await seen(offline.page, "בדיקת המחירים ממתינה לחיבור");
  await audit(offline.page, "offline comparison");
  const draft = (await current(offline.page)).today;
  await offline.ctx.setOffline(false);
  await offline.page.locator(".pilot-offline").waitFor({ state: "detached" });
  assert.deepEqual((await current(offline.page)).today, draft);

  const admin = await profile(1280);
  await admin.page.goto(owner.origin + "/admin/?pilot-ui=1#pilot");
  await seen(admin.page, "פתיחה פרטית מהמחשב");
  assert.equal(await admin.page.locator("[data-pilot-report]").count(), 0);
  await admin.ctx.request.get(owner.entry, { maxRedirects: 0 });
  await admin.page.reload();
  await seen(admin.page, "26 / 33");
  await admin.page.getByRole("link", { name: "מקורות הדגימה", exact: true }).click();
  await admin.page.getByText("חסרה הגדרת משקל · 3 מקורות").press("Enter");
  await seen(admin.page, "וולט וסיטי מרקט");
  await admin.page.getByRole("link", { name: "גרסה ושחזור", exact: true }).click();
  await seen(admin.page, "50d1f4a27318");
  await admin.page.getByRole("button", {name:"בדיקת המדריך כעת"}).click();
  await seen(admin.page, "אין תשובת מדריך תקינה");
  // Private admin serves no engine. Use the real F directory as a same-origin local test response.
  await admin.page.route("**/api/serving/v1", async (route) => {
    assert.deepEqual(route.request().postDataJSON(), { operation:"directory" });
    assert.equal((await route.request().allHeaders()).cookie, undefined);
    const response = await fetch(sample + "/api/serving/v1", {
      method:"POST", headers:{ "content-type":"application/json" }, body:route.request().postData(),
    });
    assert.equal(response.status,200);
    await route.fulfill({ contentType:"application/json", body:await response.text() });
  });
  await admin.page.getByRole("button", {name:"בדיקת המדריך כעת"}).click();
  await seen(admin.page, "e277d796e4f7");
  await audit(admin.page, "operator directory");
  await admin.page.getByRole("link", { name: "תנאים לפתיחת הפיילוט", exact: true }).click();
  await seen(admin.page, "14 ימי צל");
  assert.equal(snapshotReads, 0);
  const sw = await (await fetch(base + "/sw.js")).text();
  assert.doesNotMatch(sw, /pilot-report\.(js|css)/);

  const off = (await profile()).page;
  await off.goto(base + "/?pilot-ui=1#linkReview");
  await screen(off, "home");
  await off.goto(owner.origin + "/admin/#pilot");
  assert.equal(await off.locator('a[href="#pilot"]').count(), 0);
  assert.deepEqual(errors, []);
  console.log("Verified release reconfirmation, promotion/club selection, split explanation, offline reload and recovery, authenticated local report and directory read, flag isolation. Axe scans: " + scans.length);
} finally {
  await browser.close();
  owner.server.closeAllConnections();
  await new Promise((done) => owner.server.close(done));
}
