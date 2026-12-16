// Run after building the frontend. Pass a verified regional release directory
// with manifest.json and its partition ZIPs. All requests use loopback.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { preview } from 'vite';
import { chromium } from 'playwright';
import { regionalRetailerRelease } from '../../lib/regional-retailer-release.mjs';
import { servingRoute } from '../../lib/serving.mjs';
import { comparableContent } from '../../sdk/catalog-requirements.mjs';
import { parseShoppingText } from '../../sdk/shopping-intent.mjs';
import { proposeDraft } from '../src/lists/resolve-draft.mjs';
const dataset = process.argv[2];
assert(dataset && process.env.MEZOL_SERVING_ROOT, 'Supply a local publisher directory and pinned reader');
const gate = createServer(async (req, res) => {
  try {
    const file = req.url.split('/').pop();
    assert(/^[a-z0-9-]+$/.test(file));
    const bytes = await readFile(dataset + '/' + file + (file === 'manifest' ? '.json' : '.zip'));
    res.writeHead(200, {
      'content-length': bytes.length,
      etag: '"' + createHash('sha256').update(bytes).digest('hex') + '"',
    });
    res.end(bytes);
  } catch {
    res.writeHead(404);
    res.end();
  }
});
const listen = async (server) => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return 'http://127.0.0.1:' + server.address().port;
};
const origin = await listen(gate);
const rt = regionalRetailerRelease(
  {
    PATH: process.env.PATH,
    MEZOL_SERVING_ROOT: process.env.MEZOL_SERVING_ROOT,
    MEZOL_SERVING_PYTHON: process.env.MEZOL_SERVING_PYTHON,
    MEZOL_NATIONAL_SHOPPING: '1',
    MEZOL_SERVING_DATA_KIND: 'retailer_snapshot',
  },
  { url: origin + '/v2/manifest', key: 'a'.repeat(64) },
);
const reader = rt.execute;
const bench = JSON.parse(await readFile(new URL('../test/hebrew-household.json', import.meta.url)));
const srv = createServer(servingRoute({ MEZOL_SERVING_DATA_KIND: 'retailer_snapshot' }, reader));
const api = await listen(srv);
let browser, web, base, release;
function verifyLabel(product, expected) {
  const words = (product.name + ' ' + product.manufacturer).replace(/[׳״"']/gu, '').replace(/-/gu, ' ');
  assert(words.includes(expected.family), expected.text + ' ' + words);
  for (const term of expected.required) {
    const amount = term.match(/^(\d+)(g|ml)$/);
    if (amount) assert.deepEqual(comparableContent(product), { quantity: Number(amount[1]), unit: amount[2] });
    else assert(words.includes(term), expected.text + ' ' + words);
  }
  assert(!/בטעם|למאור|פורצלן|להדלקת/u.test(product.name));
}
async function compareReviewed() {
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  const click = name => page.getByRole('button', { name, exact: typeof name === 'string' }).click();
  const ids = [];
  let comparison, request;
  await page.route('**/api/serving/v1', async route => {
    const data = route.request().postDataJSON();
    const response = await page.request.post(api, {data});
    if (response.ok() && data.operation === 'barcode') {
      const products = (await response.json()).products;
      const exact = products.filter(p => p.identity_confidence === 'gtin_package_reported');
      assert.equal(exact.length, 1);
      ids.push(exact[0].id);
    }
    if (response.ok() && data.operation === 'plan_basket') {
      request = data;
      comparison = await response.json();
    }
    await route.fulfill({response});
  });
  try {
    for (const [code, variant] of [['7290012227912','מעודן'], ['7290109581101','פפרוני']]) {
      await page.goto(base + '/scan');
      await page.getByRole('textbox',{name:'הזנת מספר ברקוד'}).fill(code);
      await click('בדיקת הקוד');
      await page.getByRole('radio',{name:new RegExp(variant+' 135 גרם')}).check();
      await click('בדיקת האריזה שנבחרה');
      await click(/בחירת סניפים/);
      const boxes = page.getByRole('dialog').getByRole('checkbox');
      await boxes.nth(5).waitFor();
      for (const box of await boxes.all()) await box.check();
      await click('החלת בחירת הסניפים');
      await page.getByText('כיסוי 3 מתוך 6',{exact:true}).waitFor();
      await click(/הוספה לרשימה \(/);
      await page.getByRole('dialog').getByRole('button',{name:'הוספה לרשימה',exact:true}).click();
      await page.getByRole('button',{name:/השוואת הקנייה/}).waitFor();
    }
    await click('השוואת הקנייה');
    await page.locator('.shopping-hero-money').first().waitFor();
    const complete = comparison.single_store_options.filter(r=>r.complete);
    console.log('REVIEWED', release, ids, complete.map(r=>[r.store_ids,r.product_estimate_cents]));
    assert.equal(new Set(ids).size,2);
    assert.equal(complete.length,3);
    assert.equal(new Set(complete.map(r=>r.store_ids[0].split(':')[3])).size,2);
    assert.equal(request.release_id,release);
    const expected = Math.min(...complete.map(row => row.product_estimate_cents));
    await page.locator('.shopping-hero-money').first().getByText('₪' + expected/100,{exact:true}).or(
      page.locator('.shopping-hero-money').first().filter({hasText:'₪' + expected/100})).first().waitFor();
    for (const route of complete) {
      assert.deepEqual(route.assignments.map(row=>request.lines[row.line_index].product_id).sort(), [...ids].sort());
      assert.equal(route.assignments.reduce((sum,row)=>sum+row.shelf_cents,0),route.product_estimate_cents);
    }
  } catch(error) {
    console.error((await page.locator('body').innerText()).slice(0,650));
    throw error;
  } finally { await page.close(); }
}
async function run(n, varieties = null, unresolved = [], basket = bench) {
  let plan, input;
  const approved = new Map();
  const page = await browser.newPage();
  page.setDefaultTimeout(45000);
  page.on('pageerror', (e) => console.log(e.message));
  await page.route('**/api/serving/v1', async (route) => {
    const q = route.request().postDataJSON();
    const reply = await page.request.post(api, { data: q });
    if (q.operation === 'resolve_intent' && reply.ok()) {
      const resolved = await reply.json();
      if (resolved.state === 'confirmed')
        approved.set(
          resolved.selected_product_id,
          resolved.candidates.find((c) => c.product.id === resolved.selected_product_id).product,
        );
    }
    if (!reply.ok()) console.log('error', q.operation, reply.status());
    if (q.operation === 'plan_basket' && reply.ok()) {
      input = q;
      plan = (await reply.json()).recommended;
      console.log('quote', plan?.covered_count, plan?.product_estimate_cents, plan?.stop_count);
    }
    await route.fulfill({ response: reply });
  });
  const btn = (name) => page.getByRole('button', { name, exact: typeof name === 'string' }).first();
  const link = (name) => page.getByRole('link', { name, exact: typeof name === 'string' }).first();
  const body = () => page.locator('body').innerText();
  try {
    await page.goto(base + '/add');
    await page.getByRole('textbox', { name: 'מה צריך לקנות?' }).fill(
      varieties ? varieties.join(', ') : basket
        .slice(0, n)
        .map((q) => q.text)
        .join(', '),
    );
    await btn('סקירת רשימת המוצרים').click();
    await btn('הוספת ' + n + ' פריטים לרשימה').waitFor();
    await page.getByRole('button', { name: 'המשך בלי התאמות' }).waitFor({state: 'hidden'});
    assert.equal(await page.getByRole('checkbox', { checked: true }).count(), n - unresolved.length);
    await btn('הוספת ' + n + ' פריטים לרשימה').click();
    await page.waitForURL(/\/(?:list|home|$)/, { timeout: 40000 });
    if (varieties) {
      assert.equal(approved.size, n - unresolved.length);
      const products = [...approved.values()].map(p => p.name.replace(/[׳״"']/gu, ''));
      for (const text of varieties) {
        const terms = text.replace('2 חלב 1 אחוז', 'חלב 1%').split(' ');
        const matching = products.filter(name => terms.every(term => name.includes(term)));
        if (unresolved.includes(text)) assert.equal(matching.length, 0);
        else assert(matching.length, text);
      }
      assert(!products.some(title => /גזר|ואדומה|אגוז|פיסטוק/u.test(title)));
      await page.goto(base + '/list');
      await page.reload();
      for (const pending of unresolved)
        await page.getByRole('button', { name: 'עריכת כמות ' + pending }).waitFor();
      console.log('VARIETIES', n, approved.size, 'open', n - approved.size);
      return;
    }
    await page.goto(base + '/compare');
    await btn(/פיצול/).click();
    await btn('בחירת סניפים').click();
    const branches = page.getByRole('dialog').getByRole('checkbox');
    await branches.nth(1).uncheck();
    await branches.nth(1).check();
    await page.getByLabel('מספר עצירות מרבי בפיצול').selectOption('3');
    await btn('לבדיקת הסניפים').click();
    await link('לעריכת התוכנית').click();
    await btn('לסקירת התוכנית').click();
    await btn('אישור ותחילת קנייה').waitFor();
    const partial = page.getByRole('checkbox', { name: 'להמשיך עם הצרכים הפתוחים' });
    if (await partial.count()) await partial.check();
    console.log('PLAN', n, release, plan.covered_count, plan.known_subtotal_cents, plan.stop_count);
    assert.equal(
      plan.assignments.reduce((sum, a) => sum + (a.shelf_cents ?? 0), 0),
      plan.known_subtotal_cents,
    );
    assert.equal(input.store_ids.length, 6);
    assert.equal(input.max_stops, 3);
    assert.equal(plan.covered_count, n);
    assert.equal(input.release_id, release);
    assert.equal(input.lines.length, n);
    input.lines.forEach((line, i) => {
      assert.equal(line.quantity, basket[i].quantity);
      verifyLabel(approved.get(line.product_id), basket[i]);
    });
    const quote = (
      await reader({
        operation: 'basket',
        regions: input.regions,
        store_ids: input.store_ids,
        lines: input.lines.map(({ product_id, quantity, unit }) => ({ product_id, quantity, unit })),
      })
    ).data;
    let expected = Infinity;
    for (let mask = 1; mask < 1 << input.store_ids.length; mask++) {
      const selected = input.store_ids.filter((_, i) => mask & (1 << i));
      if (selected.length > input.max_stops) continue;
      const cost = quote.lines.reduce(
        (sum, l) =>
          sum +
          Math.min(
            ...selected
              .map((id) => l.stores[id])
              .filter((c) => c.price_status === 'listed' && c.freshness.status === 'fresh' && !c.source?.retained)
              .map((c) => c.line_total_cents),
          ),
        0,
      );
      expected = Math.min(expected, cost + input.extra_stop_cost_cents * (selected.length - 1));
    }
    assert.equal(plan.effective_total_cents, expected);
    const stopCount = plan.stop_count;
    console.log('EXACT', n, expected);
    await btn('אישור ותחילת קנייה').click();
    const picks = page.getByRole('button', { name: /סימון איסוף:/ });
    let collected = 0,
      missing = false;
    for (let stop = 0; stop < 3; stop++) {
      await picks.first().waitFor();
      const count = await picks.count();
      const leave = !missing && count > 1 ? 1 : 0;
      for (let i = count; i > leave; i--) {
        await picks.first().click();
        await picks.nth(i - 1).waitFor({ state: 'detached' });
        collected++;
      }
      if (leave) {
        const name = (await picks.first().getAttribute('aria-label')).replace('סימון איסוף: ', '');
        await btn('פעולות עבור ' + name).click();
        await link('המוצר חסר').click();
        await page.getByRole('radio', { name: /להמשיך לסיום ולבחירת יתרה/ }).check();
        await btn('המשך').click();
        missing = true;
      } else await link('סיום בסניף').click();
      await link(/המשך לסיום ב/).click();
      await page.getByPlaceholder(/הסכום הכולל/).fill(String(20 + stop));
      await btn('אישור סיום בסניף').click();
      await page.waitForURL(/transition|summary/);
      await page
        .getByRole('button', { name: /פתיחת |להעביר לקנייה הבאה/ })
        .first()
        .waitFor();
      console.log('stop', stop, collected, page.url(), (await body()).slice(0, 160));
      if (page.url().includes('/summary')) break;
      await btn(/פתיחת /).click();
    }

    const total = await page.getByRole('button', { name: 'להעביר לקנייה הבאה', exact: true }).count();
    for (let i = 0; i < total; i++)
      await page.getByRole('button', { name: 'להעביר לקנייה הבאה', exact: true }).nth(i).click();
    await btn('סיום קנייה ושמירה בהיסטוריה').click();
    await link('להיסטוריית הקניות').click();
    await page.waitForURL(/history/);
    await page.context().setOffline(true);
    await page.reload();
    await link('פתיחת הקנייה הבאה').waitFor();
    console.log('HISTORY', n, collected, total, (await body()).slice(0, 200));
    assert(!(await body()).includes('סניף שנבחר'));
    assert((await body()).includes('₪' + [0, 20, 41, 63][stopCount]));
    await page.context().setOffline(false);
    await link('פתיחת הקנייה הבאה').click();
    await picks.first().waitFor();
    console.log('CARRY', n, await picks.count());
    assert.equal(total, 1);
    assert.equal(total + collected, n);
    assert.equal(await picks.count(), total);
  } finally {
    await page.close();
  }
}
try {
  const stores = await reader({ operation: 'stores', regions: ['ashkelon'], limit: 100 });
  assert.equal(stores.status, 200);
  release = rt.activeReleaseId();
  const controls = bench.filter(row => row.kind !== 'ordinary');
  assert.equal(controls.length, 7);
  const withheld = await proposeDraft(
    controls.map(q => parseShoppingText(q.text).rows[0]),
    async input => {
      const result = await fetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
      assert.equal(result.status, 200);
      return result.json();
    }, ['ashkelon'], [],
  );
  assert.equal(withheld.filter(Boolean).length, 0);
  console.log('WITHHELD', controls.length);
  process.env.MEZOL_FRONTEND_CONFIG = JSON.stringify({ regions: ['ashkelon'] });
  process.env.MEZOL_FRONTEND_MODE = 'online';
  delete process.env.MEZOL_API_UPSTREAM;
  web = await preview({
    root: fileURLToPath(new URL('../', import.meta.url)),
    preview: { port: 0, host: '127.0.0.1' },
  });
  base = 'http://127.0.0.1:' + web.httpServer.address().port;
  browser = await chromium.launch({ channel: process.env.MEZOL_E2E_BUNDLED_CHROMIUM ? undefined : 'chrome' });
  if (process.argv.includes('--reviewed')) await compareReviewed();
  else {
  const varieties = JSON.parse(await readFile(new URL('../test/household-varieties.json', import.meta.url)));
  await run(varieties.length, varieties, ['שוקולד חלב', 'קינואה לבנה']);
  const pantry = [
    'חלב ללא לקטוז', 'חומוס גרגרים', 'טחינה מלאה', 'פסטה פנה', 'קמח תופח',
    'אטריות אורז', 'רסק עגבניות', 'בצל סגול', 'מלפפון', 'גבינה לבנה 3%',
    'שיבולת שועל', 'חמאת בוטנים טבעית', 'שמן קנולה', 'קפה שחור', 'משחת שיניים',
  ];
  await run(pantry.length, pantry, [
    'חלב ללא לקטוז', 'חומוס גרגרים', 'בצל סגול', 'מלפפון', 'שיבולת שועל', 'חמאת בוטנים טבעית', 'משחת שיניים',
  ]);
  const restock = [
    ['3 פסטה פנה', 'פסטה', ['פנה'], 3],
    ['שמן קנולה', 'שמן', ['קנולה']],
    ['2 רסק עגבניות', 'רסק', ['עגבניות'], 2],
    ['מיץ תפוזים', 'מיץ', ['תפוזים']],
    ['חומץ תפוחים', 'חומץ', ['תפוחים']],
    ['קמח תופח', 'קמח', ['תופח']],
    ['2 טונה במים', 'טונה', ['במים'], 2],
    ['שמן חמניות', 'שמן', ['חמניות']],
    ['סוכר חום', 'סוכר', ['חום']],
    ['טחינה מלאה', 'טחינה', ['מלאה']],
    ['קפה שחור', 'קפה', ['שחור']],
  ].map(([text, family, required, quantity = 1]) => ({ text, family, required, quantity }));
  await run(restock.length, null, [], restock);
  for (const n of [6, 15, 30]) await run(n);
  }
} finally {
  await browser?.close();
  await web?.close();
  srv.close();
  gate.close();
  await rt.close();
}
