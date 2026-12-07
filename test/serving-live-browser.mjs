// Consume a newly collected local release. All external browser traffic is blocked.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const sample = JSON.parse(await readFile(process.env.LIVE_CHAIN_RESULT, "utf8"));
const origin = process.env.BASE || "http://127.0.0.1:4495";
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
  const page = await context.newPage(), errors = [], sent = [];
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(e.message));
  await context.route("**/*", (route) => new URL(route.request().url()).origin === origin
    ? route.continue() : route.abort());
  page.on("request", (r) => { if (r.url().endsWith("/api/serving/v1")) sent.push(r.postDataJSON()); });
  const click = (action, value) => page.locator('button[data-a="' + action + '"]' +
    (value == null ? "" : '[data-v="' + value + '"]')).filter({ visible: true }).first().click();
  await page.goto(origin + "/?national-shopping=1#branches");
  await page.locator('[data-input="city"] option').filter({ hasText: sample.identity.city }).waitFor({ state: "attached" });
  await page.locator('[data-input="city"]').selectOption(sample.identity.city);
  await page.locator('.branch-line[data-v="' + sample.identity.canonical_id + '"]').click();
  await click("tab", "home");
  await click("catalog");
  await page.locator('[data-input="search"]').fill(sample.barcode);
  const id = "serving-" + sample.product_id;
  await page.locator('[data-a="found"][data-v="' + id + '"]').click();
  await click("qty", "up");
  await click("itemDone", id);
  await click("tab", "compare");
  const money = "₪" + new Intl.NumberFormat("he-IL", {
    minimumFractionDigits: sample.line_total_cents % 100 ? 2 : 0, maximumFractionDigits: 2,
  }).format(sample.line_total_cents / 100);
  await page.getByText(money, { exact: true }).filter({ visible: true }).first().waitFor();
  await click("plan");
  await click("start");
  await page.locator('#page[data-screen="shop"]').waitFor();
  const local = await page.evaluate(() => JSON.parse(localStorage.getItem("mezol:household:guest:v1")).local);
  assert.equal(local.active.rows[0].qty, sample.quantity);
  assert.equal(local.active.rows[0].sum, sample.line_total_cents);
  assert.equal(local.active.rows[0].each, sample.price_cents);
  assert.ok(sent.some((r) => r.lines?.some((l) => l.product_id === sample.product_id && l.quantity === 2)));
  assert.deepEqual(errors, []);
  if (process.env.SCREENSHOT) await page.screenshot({ path: process.env.SCREENSHOT });
  console.log(JSON.stringify({ liveSourceToShoppingScreen: true, release: sample.release_id,
    sourceKey: sample.source_key, quantity: sample.quantity, cents: local.active.rows[0].sum,
    requests: sent.length, externalTraffic: "blocked", browserErrors: errors }));
  await context.close();
} finally { await browser.close(); }
