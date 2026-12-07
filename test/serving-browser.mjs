import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : "playwright");
const base = process.env.BASE || "http://127.0.0.1:4396";
const baseline = process.env.LEGACY_BASE || "http://127.0.0.1:4397";
const fixture = process.env.FIXTURE_BASE || "http://127.0.0.1:4398";
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH, headless: true,
});
const contexts = [];
const apiPath = "/api/serving/v1";
const id = (key) => '[data-a="found"][data-v="serving-' + key + '"]';
const view = (page, name) => page.locator('#page[data-screen="' + name + '"]');
const click = (page, action, value) => page.locator(
  'button[data-a="' + action + '"]' + (value === undefined ? "" : '[data-v="' + value + '"]')
).filter({ visible: true }).first().click();
const text = (page, text) => page.getByText(text, { exact: false }).filter({ visible: true }).first().waitFor();
const button = (page, name) => page.getByRole("button", { name, exact: true }).filter({ visible: true }).first().click();
const quote = (page, operation) => page.waitForResponse((r) =>
  r.url().endsWith(apiPath) && r.request().postDataJSON()?.operation === operation
);
const state = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("mezol:household:guest:v1")).local);

async function profile(origin) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 },
    serviceWorkers: "block", locale: "he-IL" });
  contexts.push(context);
  const requests = [], external = [], errors = [];
  await context.route("**/*", (route) => {
    const req = route.request();
    if (new URL(req.url()).origin === new URL(origin).origin) return route.continue();
    external.push({ url: req.url(), body: req.postData() });
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (request.url().endsWith(apiPath)) requests.push(request.postDataJSON());
  });
  return { page, requests, external, errors };
}
async function open(profile, origin, pilot, screen = "home") {
  const { page } = profile;
  await page.goto(origin + "/" + (pilot ? "?national-shopping=1" : "") + "#" + screen);
  await view(page, screen).waitFor();
}
async function selectCity(page, city, names) {
  const box = page.locator('[data-input="city"]');
  await box.locator("option").filter({ hasText: city }).waitFor({ state: "attached" });
  await box.selectOption(city);
  for (const name of names) {
    await page.locator(".branch-line").filter({ has: page.getByText(name, { exact: true }) }).click();
  }
}
async function enterCatalog(page) {
  await click(page, "tab", "home");
  await click(page, "catalog");
  await view(page, "catalog").waitFor();
}
async function add(page, query, product, { save = false, qty = 1, kg = null } = {}) {
  const wait = quote(page, /^\d+$/.test(query) ? "barcode" : "search");
  await page.locator('[data-input="search"]').fill(query);
  assert.equal((await wait).status(), 200);
  await page.locator(id(product)).click();
  if (save) await click(page, "saveToggle", "serving-" + product);
  if (kg != null) await page.locator('[data-input="weightQty"]').fill(String(kg));
  for (let i = 1; i < qty; i++) await click(page, "qty", "up");
  await click(page, "itemDone", "serving-" + product);
  await view(page, "catalog").waitFor();
}
async function timing(page) {
  return page.evaluate(() => {
    const wanted = /\/(?:ashkelon\.json|catalog\.json|shufersal\.json|national-directory\.json|household\/family\.json|api\/serving\/v1)$/;
    return performance.getEntriesByType("resource").filter((item) => wanted.test(item.name)).map((item) => ({
      path: new URL(item.name).pathname, payload: item.encodedBodySize, ms: +item.duration.toFixed(1),
      server: item.serverTiming.map((t) => [t.duration, t.description]),
    }));
  });
}
try {
  const original = await profile(baseline);
  await open(original, baseline, false);
  await original.page.waitForLoadState("networkidle");
  assert.equal(original.requests.length, 0);
  console.log("BASELINE", JSON.stringify(await timing(original.page)));
  const disabled = await profile(base);
  await open(disabled, base, false);
  await disabled.page.waitForLoadState("networkidle");
  assert.equal(disabled.requests.length, 0);
  assert.equal(await disabled.page.locator("html").getAttribute("dir"), "rtl");

  const sample = await profile(base);
  const { page } = sample;
  await open(sample, base, true, "branches");
  await selectCity(page, "אשקלון", ["ברנע", "אשקלון"]);
  await enterCatalog(page);
  const shawarma = "4d1eaf90e8ed43745e1bd9bb83cc1fb7", toffee = "1088a3bf61b3337eac5c4dc28e9bd92e";
  await add(page, "מינוט שווארמה", shawarma, { save: true });
  await add(page, "7290019603566", toffee);
  await click(page, "tab", "compare");
  await view(page, "compare").waitFor();
  await text(page, "הסל המפוצל");
  await text(page, "₪49.80");
  await button(page, "נוחות");
  await text(page, "₪51.80");
  await click(page, "go", "priority");
  await page.locator('[data-input="cost"]').fill("3");
  await click(page, "prefSave");
  await button(page, "הכי משתלם");
  await text(page, "₪51.80");
  await button(page, "פיצול");
  await text(page, "₪52.80");
  assert.equal((await state(page)).prefs.cost, 300);
  assert.equal((await state(page)).saved["serving-" + shawarma], 1);
  console.log("PILOT", JSON.stringify(await timing(page)));

  const existing = disabled.page, legacyId = "7290019603566";
  await existing.locator('[data-input="quickLine"]').fill(legacyId);
  await existing.locator("#quick-add").getByRole("button").click();
  await click(existing, "item", legacyId);
  await click(existing, "saveToggle", legacyId);
  assert.equal((await state(existing)).saved[legacyId], 1);
  await existing.goto(base + "/?national-shopping=1#today");
  await view(existing, "today").waitFor();
  await click(existing, "item", legacyId);
  await click(existing, "match", legacyId);
  await existing.locator('[data-input="alt"]').fill(legacyId);
  await existing.locator('[data-a="offer"][data-v="serving-' + toffee + '"]').click();
  await button(existing, "אישור התאמה לאותה אריזה");
  const linked = await state(existing);
  assert.equal(linked.today[legacyId], 1);
  assert.equal(linked.saved[legacyId], 1);
  assert.equal(linked.servingLinks[legacyId].id, toffee);

  const fallbackRequest = page.waitForRequest((r) => r.url().endsWith("/national-directory.json"));
  await click(page, "pilotSource", "legacy");
  await fallbackRequest;
  await text(page, "מוצגים הפידים הקיימים");
  assert.equal(Object.keys((await state(page)).today).length, 2);
  await page.goto(base + "/#pantry");
  await view(page, "pantry").waitFor();
  await text(page, "מינוט שווארמה פרגית");
  assert.equal((await state(page)).saved["serving-" + shawarma], 1);

  const tested = await profile(fixture), fp = tested.page;
  await open(tested, fixture, true, "branches");
  const store = "mezol:store:v1:7290027600007:1:7";
  const aged = "mezol:store:v1:7290027600007:1:8";
  await fp.locator('[data-input="city"] option').filter({ hasText: "עיר דוגמה" }).waitFor({ state: "attached" });
  await fp.locator('[data-input="city"]').selectOption("עיר דוגמה");
  await fp.locator('.branch-line[data-v="' + store + '"]').click();
  await fp.locator('.branch-line[data-v="' + aged + '"]').click();
  await enterCatalog(fp);
  const milk = "f68207607f075e7310a44758095f49c1";
  await add(fp, "7290000933184", milk, { qty: 2, save: true });
  const weighted = (await (await fetch(fixture + apiPath, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ operation: "search", text: "תוצרת מקומית" }),
  })).json()).products[0].id;
  await add(fp, "תוצרת מקומית", weighted, { kg: 0.5 });
  await click(fp, "tab", "compare");
  await text(fp, "הסל המפוצל");
  await text(fp, "₪21.40");
  await text(fp, "מועד מקור ישן או לא ידוע");
  assert.ok(tested.requests.some((request) => request.lines?.some(
    (row) => row.product_id === weighted && row.quantity === "0.5" && row.unit === "kg"
  )));
  await click(fp, "go", "clubs");
  await fp.locator('input[data-club="' + store + '"]').fill("999");
  await click(fp, "clubsSave");
  await text(fp, "₪15.90");
  assert.doesNotMatch(JSON.stringify(tested.requests), /"eligibility"|"club_ids"|"999"/);
  const afterClub = await state(fp);
  assert.equal(afterClub.today["serving-" + weighted], 500);
  assert.doesNotMatch(JSON.stringify(afterClub), /"999"/);
  await click(fp, "openMenu");
  await click(fp, "go", "today");
  await view(fp, "today").waitFor();
  await click(fp, "item", "serving-" + milk);
  await text(fp, "מבצע מועדון חושב");
  await text(fp, "המוצר חסר במחירון שפורסם");
  await click(fp, "pilotHistory");
  await text(fp, "ירידת מחיר");

  await click(fp, "match", "serving-" + milk);
  await fp.locator('[data-input="alt"]').fill("תוצרת מקומית");
  await fp.locator('[data-a="offer"][data-v="serving-' + weighted + '"]').click();
  await text(fp, "השינוי חל רק לאחר האישור");
  assert.equal((await state(fp)).today["serving-" + milk], 2);
  await text(fp, "2 ק״ג");
  await click(fp, "confirmMatch", "serving-" + weighted);
  await view(fp, "today").waitFor();
  const changed = await state(fp);
  assert.equal(changed.today["serving-" + weighted], 2500);
  assert.ok(changed.todaySubstitutes["serving-" + weighted].length);
  assert.equal(changed.today["serving-" + milk], undefined);
  assert.ok(changed.saved["serving-" + milk]);

  await fp.route("**/api/serving/v1", (route) => route.abort());
  await fp.goto(fixture + "/?national-shopping=1&failure=1#compare");
  await text(fp, "מנוע המחירים הארצי אינו זמין כרגע");
  assert.equal((await state(fp)).today["serving-" + weighted], 2500);
  await fp.unroute("**/api/serving/v1");
  await fp.goto(fixture + "/?national-shopping=1&recovered=1#compare");
  await text(fp, "₪16.98");
  await click(fp, "plan");
  await click(fp, "start");
  await view(fp, "shop").waitFor();
  const active = await state(fp);
  assert.equal(active.active.rows[0].qty, 2500);
  assert.equal(active.active.rows[0].sum, 1698);
  assert.equal(Object.keys(active.today).length, 0);
  assert.ok(!tested.external.some(({ body }) => body?.includes("999") || body?.includes(weighted)));
  for (const profile of [original, disabled, sample, tested]) assert.deepEqual(profile.errors, []);
  console.log("Browser verified original RTL screens, serving search, barcode, list, stores, complete/partial split, travel, club, kilograms, history, consent, and fallback.");
} finally {
  await Promise.all(contexts.map((context) => context.close()));
  await browser.close();
}
