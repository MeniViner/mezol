import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { resolve, join } from "node:path";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : "playwright");
const artifact = process.argv[2];
if (!artifact) throw Error("Pass the exported index.html or its Open Design preview URL.");
const url = /^https?:/.test(artifact) ? artifact : pathToFileURL(resolve(artifact)).href;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const routes = ["split","match","version","club","coverage","offline","ops-overview","ops-feeds","ops-release","ops-gates"];
const axeOptions = { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] };
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: "he-IL" });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const go = async (route) => {
    await page.goto(url + "#" + route);
    await page.locator("h1").waitFor();
  };
  const click = (key) => page.locator('[data-action="' + key + '"]').click();
  const message = (text) => page.getByText(text, { exact: false }).filter({ visible: true }).first().waitFor();
  await go("split");
  await click("cost3");
  await message("₪52.80");
  await click("single");
  await message("₪51.80");
  await click("split");
  await click("cost0");
  await page.locator('a[href="#match"]').click();
  await page.getByRole("searchbox").fill("לא קיים בתרחיש");
  await message("לא נמצאה אריזה");
  await page.getByRole("searchbox").fill("3014260283254");
  await click("pick-blue2");
  await message("₪20.00");
  await click("confirm");
  await message("אריזה שנבחרה");
  await click("pick-blue3");
  await message("לאשר את התחליף?");
  await click("back-results");
  await message("אריזה שנבחרה · ג׳ילט בלו 2");
  await page.locator('a[href="#version"]').click();
  await click("change-version");
  await message("ממתינה לאישור מחדש");
  await click("rematch");
  assert.equal(await page.locator("#product-query").inputValue(),"3014260283254");
  await click("pick-blue2");
  await click("confirm");
  await message("שויכה לגרסה שנבדקה");
  await page.locator('a[href="#match"]').click();
  await click("pick-blue3");
  await click("confirm");
  await message("אושר תחליף עבור ג׳ילט בלו 2");
  await page.locator('a[href="#club"]').click();
  await page.getByRole("checkbox").press("Space");
  await page.getByRole("button",{ name:"שמירת הבחירה" }).press("Enter");
  await message("₪12.50");
  await page.locator('a[href="#coverage"]').click();
  await click("store8");
  await message("₪3.40");
  await message("מחיר חסר");
  await message("מחיר ישן");
  await page.locator('a[href="#offline"]').click();
  await page.locator("#draft-name").fill("לחם כפרי");
  await page.locator("#draft-name").press("Enter");
  await click("connection");
  await page.reload();
  await message("לחם כפרי");
  await message("החיבור חזר");
  await page.locator("#ops-role").click();
  await message("26 / 33");
  await page.locator('#rail-nav a[href="#ops-feeds"]').click();
  await page.getByText("חסרה הגדרת משקל · 3 מקורות").press("Enter");
  await message("וולט וסיטי מרקט");
  await page.locator('#rail-nav a[href="#ops-release"]').click();
  await page.getByRole("button",{name:"הצגת תגובת H לדוגמה"}).click();
  await message("86fd2b41ce77c109");
  let scans = 0;
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: width < 500 ? 844 : 900 });
    for (const route of routes) {
      await go(route);
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.locator("h1").count(), 1);
      assert.equal(await page.locator("#rail-nav [aria-current]").getAttribute("href"), "#" + route);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), width + " " + route);
      assert.equal(await page.locator("html").getAttribute("dir"), "rtl");
      if (process.env.AXE_PATH && [390, 1280].includes(width)) {
        await page.addScriptTag({ path:process.env.AXE_PATH });
        const violations = await page.evaluate(async (opts) => (await window.axe.run(document, opts))
          .violations.map((v) => [v.id, v.nodes.map((n) => n.target)]), axeOptions);
        assert.deepEqual(violations, [], width + " " + route + " " + JSON.stringify(violations));
        scans++;
      }
      if (process.env.SCREENSHOT_DIR && (width === 390 && route === "split" || width === 1280 && route === "ops-overview")) {
        await page.screenshot({ path:join(process.env.SCREENSHOT_DIR, width === 390 ? "shopper-phone.png" : "operator-desktop.png") });
      }
    }
  }
  await page.setViewportSize({ width:640, height:450 });
  await go("split");
  await page.addStyleTag({content:"html {font-size:200%}"});
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.setViewportSize({width:390,height:844});
  await page.locator("#mobile-route").selectOption("version");
  await page.getByRole("heading",{name:"המחירון התחלף"}).waitFor();
  assert.equal(await page.locator("h1").evaluate((el) => el === document.activeElement), true);
  assert.deepEqual(errors, []);
  console.log("Verified 10 screens at 4 widths, keyboard flows, reflow, and " + scans + " axe scans.");
} finally {
  await browser.close();
}
