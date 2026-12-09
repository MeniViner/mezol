import { expect, test } from '@playwright/test';
import { fixtureFile, seedCanonicalBasket } from './fixture';

test('J11 names expired retailer coverage while keeping the available basket usable', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE, 'Requires the pinned basket fixture.');
  await seedCanonicalBasket(page, await fixtureFile());
  await page.route('**/api/serving/v1', async route => {
    if (route.request().postDataJSON().operation !== 'stores') return route.continue();
    const response = await route.fetch();
    const directory = await response.json();
    directory.scope_availability = [{ partition:'fixture-expired', region:directory.stores[0].region, status:'expired',
      price_baseline_at:'2026-12-04T08:00:00Z', shelf_expires_at:'2026-12-06T08:00:00Z' }];
    await route.fulfill({ response, json:directory });
  });
  await page.goto('/compare');
  await expect(page.getByText('מחירונים שפג תוקפם לא נכללו בהשוואה.')).toBeVisible();
  await expect(page.locator('.shopping-hero-money').first()).toHaveText('₪111');
  await page.goto('/');
  await expect(page.getByText('מחירונים שפג תוקפם לא נכללו בהשוואה.')).toBeVisible();
});

test('J11 the initial rate limit offers a controlled retry with the same selections', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE, 'Requires the pinned r7 fixture.');
  await seedCanonicalBasket(page, await fixtureFile());
  let plans = 0;
  let initialInput: object | undefined;
  await page.route('**/api/serving/v1', async route => {
    const input = route.request().postDataJSON();
    if (input.operation !== 'plan_basket') return route.continue();
    plans += 1;
    if (plans === 1) {
      initialInput = input;
      return route.fulfill({
        status: 429,
        headers: { 'Retry-After': '2' },
        json: { error: 'rate_limited', message: 'API request budget reached' },
      });
    }
    expect(input).toEqual(initialInput);
    return route.continue();
  });
  await page.goto('/compare');
  await expect(page.getByRole('alert').filter({ hasText: 'השירות עמוס כרגע' })).toBeVisible();
  const retry = page.getByRole('button', { name: 'רענון מחירים' });
  await expect(retry).toBeDisabled();
  await expect(retry).toBeEnabled({ timeout: 6000 });
  expect(plans).toBe(1);
  await retry.click();
  await expect(page.locator('.shopping-hero-money').first()).toHaveText('₪111');
  expect(plans).toBe(2);
});

test('J07 plan review shows comparable savings and expandable amounts per store', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE, 'Requires the pinned r7 fixture.');
  await seedCanonicalBasket(page, await fixtureFile());
  await page.goto('/compare');
  await page.getByRole('button', { name: /פיצול/ }).click();
  await expect(page.locator('.shopping-hero-money').first()).toHaveText('₪96');
  await page.getByRole('link', { name: 'לעריכת התוכנית' }).click();
  await page.getByRole('button', { name: 'לסקירת התוכנית', exact: true }).click();
  await expect(page.getByText(/חיסכון משוער.*₪15.*₪111/)).toBeVisible();
  await page.getByText('פירוט מוצרים וכמויות', { exact: true }).first().click();
  await expect(page.getByText('חלב 3% ליטר · 2 אריזות', { exact: true })).toBeVisible();
});

test('J05 Home uses the comparison scope and remembers the chosen stop settings', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE, 'Requires the pinned r7 fixture.');
  await seedCanonicalBasket(page, await fixtureFile());
  await page.goto('/compare');
  await page.getByRole('button', { name: /פיצול/ }).click();
  await expect(page.locator('.shopping-hero-money').first()).toHaveText('₪96');
  await page.getByRole('button', { name: 'בחירת סניפים' }).click();
  await page.getByLabel('מספר עצירות מרבי בפיצול').selectOption('3');
  await page.getByRole('button', { name: 'לבדיקת הסניפים' }).click();
  await expect(page.locator('.shopping-hero-money').first()).toHaveText('₪90');
  await page.getByRole('link', { name: 'בית', exact: true }).click();
  await expect(page.locator('.mz-price-display')).toHaveText('₪90');
});

test('J03 opening a verified family preserves the filter into product details and back', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE, 'Requires the pinned r7 fixture.');
  await page.goto('/search');
  await page.getByRole('searchbox', { name: 'חיפוש לפי שם המוצר' }).fill('חלב');
  await page.getByRole('button', { name: 'חיפוש', exact: true }).click();
  await page.getByRole('button', { name: 'חלב לשתייה', exact: true }).click();
  await expect(page).toHaveURL(/[?&]family=milk/);
  await expect(page.getByRole('button', { name: /הסרת המסנן/ })).toBeVisible();
  await page.getByRole('link', { name: 'בחירת חלב 3% ליטר', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'חלב 3% ליטר' })).toBeVisible();
  await page.getByRole('link', { name: 'חזרה', exact: true }).click();
  await expect(page).toHaveURL(/[?&]family=milk/);
  await expect(page.getByRole('searchbox', { name: 'חיפוש לפי שם המוצר' })).toHaveValue('חלב');
});

test('J04 an ambiguous server reply requires an explicit package and preserves the raw code', async ({ page, request }) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE, 'Requires the pinned r7 fixture.');
  const fixture = await fixtureFile();
  const milk = await request.post('/api/serving/v1', { data: { operation: 'barcode', code: fixture.products.milk.gtin, regions: [fixture.region], limit: 12 } });
  const eggs = await request.post('/api/serving/v1', { data: { operation: 'barcode', code: fixture.products.eggs.gtin, regions: [fixture.region], limit: 12 } });
  const first = await milk.json();
  const second = await eggs.json();
  expect(first.products).toHaveLength(1);
  expect(second.products).toHaveLength(1);
  const raw = '0000000000017';
  await page.route('**/api/serving/v1', async route => {
    const wire = route.request().postDataJSON();
    if (wire.operation !== 'barcode' || wire.code !== raw) return route.continue();
    return route.fulfill({ json: { ...first, lookup_state: 'ambiguous', products: [first.products[0], second.products[0]] } });
  });
  await page.goto('/scan');
  await page.getByRole('textbox', { name: 'הזנת מספר ברקוד' }).fill(raw);
  await page.getByRole('button', { name: 'בדיקת הקוד' }).click();
  const variants = page.getByRole('dialog', { name: 'בחירת אריזה' });
  const continueButton = variants.getByRole('button', { name: 'בדיקת האריזה שנבחרה' });
  await expect(variants.getByRole('radio')).toHaveCount(2);
  await expect(continueButton).toBeDisabled();
  await variants.getByRole('radio').last().check();
  await continueButton.click();
  await expect(page).toHaveURL(new RegExp('/product/' + fixture.products.eggs.product_id + '(?:\\?|$)'));
  await page.getByRole('link', { name: 'חזרה', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'הזנת מספר ברקוד' })).toHaveValue(raw);
});

test('J09 signed-in private remainder review protects the existing cart on the same purchase', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_AUTH || !process.env.MEZOL_E2E_FIXTURE_FILE, 'Requires the pinned fixture and Firebase emulators.');
  await page.goto('/account/sign-in');
  await page.getByRole('button', { name: 'יצירת חשבון חדש' }).click();
  await page.getByLabel('דוא״ל').fill('held-review-' + crypto.randomUUID() + '@example.test');
  await page.getByLabel('סיסמה').fill(crypto.randomUUID());
  await page.getByRole('button', { name: 'יצירת חשבון', exact: true }).click();
  await expect(page).toHaveURL(/\/account$/);

  const canonical = await fixtureFile();
  for (const item of [canonical.products.milk, canonical.products.eggs]) {
    await page.goto('/search');
    await page.getByRole('searchbox', { name: 'חיפוש לפי שם המוצר' }).fill(item.name);
    await page.getByRole('button', { name: 'חיפוש', exact: true }).click();
    await page.getByRole('link', { name: 'בחירת ' + item.name, exact: true }).click();
    await page.getByRole('button', { name: /הוספה לרשימה \(/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'הוספה לרשימה', exact: true }).click();
    await expect(page.getByRole('button', { name: 'עריכת כמות ' + item.name })).toBeVisible();
  }
  await page.goto('/compare');
  await page.getByRole('link', { name: 'לעריכת התוכנית' }).click();
  await page.getByRole('button', { name: 'לסקירת התוכנית', exact: true }).click();
  await page.getByRole('button', { name: 'אישור ותחילת קנייה' }).click();
  await expect(page).toHaveURL(/\/shop\?session=/);
  const sessionId = new URL(page.url()).searchParams.get('session');
  await page.getByRole('button', { name: 'סימון איסוף: ' + canonical.products.milk.name }).click();
  await expect(page.getByRole('button', { name: 'החזרה למדף: ' + canonical.products.milk.name })).toBeVisible();
  await page.goto('/');
  await page.getByRole('link', { name: 'מעבר לתכנון היתרה' }).click();
  const preview = page.waitForResponse(response => response.url().endsWith('/api/purchases/v1/preview') && response.status() === 200);
  await page.getByRole('button', { name: 'סקירת היתרה עם העגלה הקיימת' }).click();
  const { data: { plan } } = await (await preview).json();
  expect(plan.heldCart).toHaveLength(1);
  expect(plan.heldCart[0].quantity).toBe(1);
  const confirm = page.waitForResponse(response => response.url().endsWith('/api/purchases/v1/confirm') && response.status() === 200);
  await page.getByRole('button', { name: 'אישור ותחילת קנייה' }).click();
  const { data: { session } } = await (await confirm).json();
  expect(session.sessionId).toBe(sessionId);
  expect(session.cart).toHaveLength(1);
  expect(session.cart[0].quantity).toBe(1);
  expect(session.receipts).toHaveLength(0);
  await expect(page.getByRole('button', { name: 'החזרה למדף: ' + canonical.products.milk.name })).toBeVisible();
});
