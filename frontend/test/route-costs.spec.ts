import { expect, test } from '@playwright/test';
import { fixtureFile, seedCanonicalBasket } from './fixture';

test('PL-02/03 changing stop fees and removing a travel estimate keeps the shelf comparison', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE, 'Requires the pinned comparison fixture.');
  await seedCanonicalBasket(page, await fixtureFile());
  await page.goto('/compare');
  const button = (name: string | RegExp) => page.getByRole('button', {name});
  await button(/פיצול/).click();
  await button('בחירת סניפים').click();
  await page.getByLabel('מספר עצירות מרבי בפיצול').selectOption('3');
  await page.getByLabel(/תקציב למוצרים בלבד/).fill('95');
  await page.getByLabel(/שקלול טרחה לעצירה/).fill('10');
  await button('לבדיקת הסניפים').click();
  await expect(page.locator('.shopping-hero-money').first()).toHaveText('₪96');
  await expect(page.getByText(/חריגה מתקציב המוצרים/)).toContainText('₪1');
  await page.getByText('השוואה עם עלות נסיעה', {exact:true}).click();
  const costs = page.getByRole('textbox',{name:/נסיעה ל/});
  for (const [i, value] of ['0','4','7'].entries()) await costs.nth(i).fill(value);
  await expect(page.getByText(/עלות משוקללת/)).toHaveText([/₪111/,/₪110/,/₪117/]);
  const review = button(/לסקירת האפשרות הזולה עם נסיעה/);
  await expect(review).toBeEnabled();
  await costs.nth(1).clear();
  await expect(review).toHaveCount(0);
  await expect(page.getByText(/אין דירוג מלא/)).toBeVisible();
  await button('בחירת סניפים').click();
  await page.getByLabel(/שקלול טרחה לעצירה/).fill('20');
  await button('לבדיקת הסניפים').click();
  await expect(page.locator('.shopping-hero-money').first()).toHaveText('₪111');
  await expect(page.getByText(/חריגה מתקציב המוצרים/)).toContainText('₪16');
  await page.getByRole('link',{name:'בית',exact:true}).click();
  await expect(page.locator('.mz-price-display')).toHaveText('₪111');
  await expect(button(/פיצול/)).toHaveAttribute('aria-pressed','true');
});

test('a shopper can review the cheaper travel-adjusted route without adding trip costs to the purchase', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE, 'Requires the pinned comparison fixture.');
  await seedCanonicalBasket(page, await fixtureFile());
  await page.goto('/compare');
  await page.getByRole('button', { name: /פיצול/ }).click();
  await expect(page.locator('.shopping-hero-money').first()).toHaveText('₪96');
  await page.getByText('השוואה עם עלות נסיעה', { exact: true }).click();
  const costs = page.getByRole('textbox', { name: /נסיעה ל/ });
  await costs.nth(0).fill('2');
  await costs.nth(1).fill('20');
  await page.getByRole('button', { name: /לסקירת האפשרות הזולה עם נסיעה/ }).click();
  await expect(page.getByRole('button', { name: 'אישור ותחילת קנייה' })).toBeEnabled();
  await expect(page.locator('.shopping-hero-money').first()).toHaveText('₪111');
});

test('PL-05 removing a locked branch needs consent and releasing it keeps the product', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE, 'Requires the pinned comparison fixture.');
  const fixture = await fixtureFile();
  await seedCanonicalBasket(page, fixture);
  await page.goto('/compare');
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
  await button(/פיצול/).click();
  await page.getByRole('link', { name: 'לעריכת התוכנית' }).click();
  await button('שינוי שיוך של חלב 3% ליטר').click();
  await button('סניף א׳').click();
  await expect(page.locator('.shopping-hero-money').first()).toHaveText('₪96');
  await button(/עד 2 עצירות/).last().click();
  const branch = page.getByRole('checkbox', { name: /סניף א׳/ });
  await branch.click();
  await expect(page.getByText(/מתנגש עם השיוך של חלב/)).toBeVisible();
  await button('ביטול שינוי הסניפים').click();
  await expect(branch).toBeChecked();
  await branch.click();
  const request = page.waitForRequest(r => r.url().includes('/api/serving/v1') && r.postDataJSON()?.operation === 'plan_basket');
  await button('שחרור השיוך ושינוי הסניפים').click();
  const data = (await request).postDataJSON();
  expect(data.store_ids).not.toContain(fixture.stores['demo-a']);
  const milk = data.lines.find((line: {product_id:string}) => line.product_id === fixture.products.milk.product_id);
  expect(milk).toBeDefined();
  expect(milk.locked_store_id).toBeUndefined();
});

test('AC-194/195 branch order learns only on request and can be reversed after reload', async ({page}) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE);
  await seedCanonicalBasket(page, await fixtureFile());
  await page.goto('/compare');
  const button = (name: string|RegExp) => page.getByRole('button',{name,exact:typeof name==='string'});
  await button(/פיצול/).click();
  await page.getByRole('link',{name:'לעריכת התוכנית'}).click();
  await button('לסקירת התוכנית').click();
  await button('אישור ותחילת קנייה').click();
  const order = async () => {
    await button('אפשרויות קנייה').click();
    await button('סדר מחלקות').click();
  };
  const filters = page.getByRole('group',{name:'סינון לפי מחלקה'}).getByRole('button');
  const first = await filters.nth(1).innerText();
  const consent = page.getByRole('checkbox',{name:/הצעת סדר לפי האיסוף/});
  await order();
  await expect(consent).not.toBeChecked();
  await consent.check();
  await button('שמירת הסדר').click();
  await button('סימון איסוף: 12 גלילים').click();
  await button('סימון איסוף: חלב 3% ליטר').click();
  await order();
  await button(/הצעת סדר לפי האיסוף · ניקיון וטואלטיקה ← מוצרי חלב/).click();
  await button('שמירת הסדר').click();
  await expect(filters.nth(1)).toHaveText('ניקיון וטואלטיקה');
  await page.reload();
  await order();
  await expect(consent).not.toBeChecked();
  await expect(button(/הצעת סדר לפי האיסוף/)).toHaveCount(0);
  await button('ביטול שינוי הסדר האחרון').click();
  await expect(filters.nth(1)).toHaveText(first);
});

test('AC-197 explicit zone compares verified round trips and rejects a changed origin',async ({page})=>{
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE);
  let wrong = false;
  const calls: string[] = [];
  await page.route('**/api/route/v1/estimate', async r=>{
    const input = r.request().postDataJSON();
    expect(Object.keys(input).sort()).toEqual(['origin_zone','store_ids']);
    calls.push(input.origin_zone);
    const split = input.store_ids.length>1;
    await r.fulfill({json:{...input, schema_version:1,origin_zone:wrong?'wrong':input.origin_zone,
      kind:'synthetic_fixture',state:'observed',journey:'return_to_origin',distance_m:split?10000:1000,
      duration_s:split?1800:300,observed_at:new Date(Date.now()-10000).toISOString(),
      valid_until:new Date(Date.now()+60000).toISOString(),source:{provider:'demo',revision:'r7',license:'test',attribution:'fixture'}}});
  });
  await seedCanonicalBasket(page,await fixtureFile());
  await page.goto('/compare');
  await page.getByRole('button',{name:/פיצול/}).click();
  await page.getByText('השוואה עם עלות נסיעה',{exact:true}).click();
  await page.getByText('בדיקת מרחק וזמן הלוך ושוב',{exact:true}).click();
  await page.getByLabel('קוד אזור מוצא ללא כתובת').fill('test-zone');
  await page.getByLabel(/עלות לק״מ/).fill('2');
  await page.getByLabel(/שווי שעת נסיעה/).fill('12');
  expect(calls).toEqual([]);
  const lookup = page.getByRole('button',{name:'בדיקת מסלולים'});
  await lookup.click();
  await expect(page.getByText(/שקלול מסלול/)).toHaveText([/₪114/,/₪122/]);
  wrong = true;
  await lookup.click();
  await expect(page.getByText(/אין השוואת מסלולים תקפה/)).toBeVisible();
  await expect(page.getByText(/שקלול מסלול/)).toHaveCount(0);
  await expect(page.getByRole('textbox',{name:/נסיעה ל/}).first()).toBeEditable();
});
