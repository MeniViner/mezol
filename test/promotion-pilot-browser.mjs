// Verify the existing shopper UI against two local D releases. External traffic is blocked.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const fixture = JSON.parse(await readFile(process.env.PROMOTION_FIXTURE, "utf8"));
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
const itemId = "serving-" + fixture.discounted_id;
const removedId = "serving-" + fixture.removed_id;
const money = (cents) => "₪" + new Intl.NumberFormat("he-IL", {
  minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2,
}).format(cents / 100);

async function screen(origin, expired) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
  try {
    const page = await context.newPage(), errors = [], requests = [];
    page.setDefaultTimeout(8000);
    page.on("pageerror", (err) => errors.push(err.message));
    await context.route("**/*", (route) => new URL(route.request().url()).origin === origin
      ? route.continue() : route.abort());
    page.on("request", (request) => {
      if (request.url().endsWith("/api/serving/v1")) requests.push(request.postDataJSON());
    });
    const click = (action, value) => page.locator('button[data-a="' + action + '"]' +
      (value == null ? "" : '[data-v="' + value + '"]')).filter({ visible: true }).first().click();

    await page.goto(origin + "/?national-shopping=1#branches");
    await page.locator('[data-input="city"] option').filter({ hasText: fixture.city }).waitFor({ state: "attached" });
    await page.locator('[data-input="city"]').selectOption(fixture.city);
    await page.locator('.branch-line[data-v="' + fixture.store_id + '"]').click();
    await click("tab", "home");
    await click("catalog");
    const search = page.locator('[data-input="search"]');
    await search.fill(fixture.removed_barcode);
    if (expired) {
      await page.getByText("לא נמצאו התאמות בגרסת המחירונים הזו.", { exact: true }).waitFor();
      assert.equal(await page.locator('[data-a="found"][data-v="' + removedId + '"]').count(), 0);
    } else {
      await page.locator('[data-a="found"][data-v="' + removedId + '"]').waitFor();
    }

    await search.fill(fixture.discounted_barcode);
    await page.locator('[data-a="found"][data-v="' + itemId + '"]').click();
    await click("qty", "up");
    await click("itemDone", itemId);
    await click("tab", "compare");
    const expected = expired ? 2000 : 1500;
    await page.getByText(money(expected), { exact: true }).filter({ visible: true }).first().waitFor();
    await click("plan");
    await click("start");
    await page.locator('#page[data-screen="shop"]').waitFor();
    const local = await page.evaluate(() => JSON.parse(localStorage.getItem("mezol:household:guest:v1")).local);
    assert.equal(local.active.rows[0].each, 1000);
    assert.equal(local.active.rows[0].sum, expected);
    assert.ok(requests.some((entry) => entry.lines?.some((line) => line.product_id === fixture.discounted_id)));
    assert.doesNotMatch(JSON.stringify(requests), /"eligibility"|"club_ids"|"qualifying_basket_cents"/);
    assert.deepEqual(errors, []);
    return { shelfCents: 2000, shoppingCents: expected, deletedProductVisible: !expired, errors };
  } finally {
    await context.close();
  }
}

try {
  console.log(JSON.stringify({
    before: await screen(process.env.BEFORE_BASE, false),
    after: await screen(process.env.AFTER_BASE, true),
  }));
} finally {
  await browser.close();
}
