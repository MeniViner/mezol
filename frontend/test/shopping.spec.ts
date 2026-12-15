import { expect, test } from '@playwright/test';
import { fixtureFile, seedCanonicalBasket } from './fixture';

test('J05 browser comparison displays a priced equivalent basket plus incomplete coverage', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE, 'Requires the pinned local fixture map.');
  const fixture = await fixtureFile();
  await seedCanonicalBasket(page, fixture);
  await page.goto('/compare');
  await expect(page.getByRole('heading', { name: 'השוואת הקנייה' })).toBeVisible();
  await expect(page.getByText('₪111', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'מחירים לחלק מהצרכים' })).toBeVisible();
  await page.getByRole('button', { name: /פיצול/ }).click();
  await expect(page.getByText('₪96', { exact: true }).first()).toBeVisible();
});

test('J01/J08/J10 guest can collect with no price, recover offline and close without a payment amount', async ({ page, context }) => {
  await page.goto('/');
  await page.getByRole('textbox', { name: /מה חסר/ }).fill('לחם ביתי');
  await page.getByRole('button', { name: 'הוספת מוצר', exact: true }).click();
  await page.getByRole('link', { name: 'השוואת הקנייה', exact: true }).click();
  await page.getByRole('button', { name: 'קנייה מהרשימה ללא מחירון' }).click();
  await expect(page.getByText('הכיסוי חלקי', { exact: true })).toBeVisible();
  await page.getByRole('checkbox', { name: 'להמשיך עם הצרכים הפתוחים' }).check();
  await page.getByRole('button', { name: 'אישור ותחילת קנייה' }).click();
  await expect(page).toHaveURL(/\/shop/);
  await page.getByRole('button', { name: 'סימון איסוף: לחם ביתי' }).click();
  await expect(page.getByRole('button', { name: 'החזרה למדף: לחם ביתי' })).toHaveAttribute('aria-pressed', 'true');
  await context.setOffline(true);
  await expect(page.getByText(/אין חיבור|ללא חיבור|לא מקוון|Offline/).first()).toBeVisible();
  await context.setOffline(false);
  await page.reload();
  await expect(page.getByRole('button', { name: 'החזרה למדף: לחם ביתי' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('link', { name: 'סיום בסניף', exact: true }).click();
  await page.getByRole('link', { name: /המשך לסיום ב/ }).click();
  await page.getByRole('button', { name: 'אישור סיום בסניף' }).click();
  await expect(page).toHaveURL(/\/summary/);
  await page.getByRole('button', { name: 'סיום קנייה ושמירה בהיסטוריה' }).click();
  await expect(page.getByRole('link', { name: 'להיסטוריית הקניות' })).toBeVisible();
  await expect(page.getByText('₪0', { exact: true })).toHaveCount(0);
});

test('J07 a release switch invalidates a reviewed quote before guest confirmation', async ({ page }) => {
  const revised = process.env.MEZOL_E2E_REVISED_ORIGIN;
  test.skip(!revised || !process.env.MEZOL_E2E_FIXTURE_FILE, 'Requires spare r8 and pinned r7 fixture environments.');
  await seedCanonicalBasket(page, await fixtureFile());
  await page.goto('/compare');
  await expect(page.getByText('₪111', { exact: true }).first()).toBeVisible();
  await page.getByRole('link', { name: 'לעריכת התוכנית' }).click();
  await page.getByRole('button', { name: 'לסקירת התוכנית', exact: true }).click();
  await expect(page.getByRole('button', { name: 'אישור ותחילת קנייה' })).toBeEnabled();
  await page.route('**/api/serving/v1', async route => {
    const origin = new URL(revised!);
    const response = await page.request.post(new URL('/api/serving/v1', origin).href, { data: route.request().postDataJSON() });
    await route.fulfill({ response });
  });
  await page.getByRole('button', { name: 'אישור ותחילת קנייה' }).click();
  await expect(page.getByRole('alert').first()).toBeVisible();
  await expect(page).toHaveURL(/\/review/);
  await page.goto('/');
  await expect(page.getByText('בקנייה עכשיו', { exact: true })).toHaveCount(0);
});

test('J06 moving milk to an explicit store changes the estimate to ₪98 and undo restores ₪96', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE, 'Requires the canonical r7 fixture.');
  await seedCanonicalBasket(page, await fixtureFile());
  await page.goto('/compare');
  await page.getByRole('button', { name: /פיצול/ }).click();
  await page.getByRole('link', { name: 'לעריכת התוכנית' }).click();
  const estimate = page.locator('.shopping-hero-money').first();
  await expect(estimate).toHaveText('₪96');
  await page.getByRole('button', { name: 'שינוי שיוך של חלב 3% ליטר' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'סניף ב׳', exact: true }).click();
  await expect(estimate).toHaveText('₪98');
  await page.getByRole('button', { name: 'ביטול השיוך האחרון' }).click();
  await expect(estimate).toHaveText('₪96');
});

test('J10 two completed visits show ₪99 of reported payments separately from the ₪96 quote', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE, 'Requires the canonical r7 fixture.');
  await seedCanonicalBasket(page, await fixtureFile());
  await page.goto('/compare');
  await page.getByRole('button', { name: /פיצול/ }).click();
  await page.getByRole('link', { name: 'לעריכת התוכנית' }).click();
  await expect(page.locator('.shopping-hero-money').first()).toHaveText('₪96');
  await page.getByRole('button', { name: 'לסקירת התוכנית', exact: true }).click();
  await page.getByRole('button', { name: 'אישור ותחילת קנייה' }).click();

  for (const [amount, branch] of [['68', 'א׳'], ['31', 'ב׳']]) {
    const picks = page.getByRole('button', { name: /סימון איסוף:/ });
    for (let remaining = 3; remaining > 0; remaining--) {
      const pick = picks.first();
      const name = await pick.getAttribute('aria-label');
      await pick.click();
      if (name?.includes('עוף') || name?.includes('עגבניות')) {
        await page.getByRole('dialog').getByRole('button', { name: 'שמירת הכמות' }).click();
      }
      await expect(picks).toHaveCount(remaining - 1);
    }
    await page.getByRole('link', { name: 'סיום בסניף', exact: true }).click();
    await page.getByRole('link', { name: /המשך לסיום ב/ }).click();
    await page.getByPlaceholder('הסכום הכולל בקופה ₪').fill(amount);
    await page.getByRole('button', { name: 'אישור סיום בסניף' }).click();
    if (branch === 'א׳') await page.getByRole('button', { name: 'פתיחת סניף ב׳' }).click();
  }

  await page.getByRole('button', { name: 'סיום קנייה ושמירה בהיסטוריה' }).click();
  await page.getByRole('link', { name: 'להיסטוריית הקניות' }).click();
  await expect(page.getByRole('heading', { name: 'קנייה שהושלמה' })).toBeVisible();
  await expect(page.getByText('₪99', { exact: true })).toBeVisible();
  await expect(page.getByText('₪96', { exact: true })).toBeVisible();
  await page.context().setOffline(true);
  await page.reload();
  await expect(page.getByText('סניף א׳', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('סניף ב׳', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('₪99', { exact: true })).toBeVisible();
});

test('J10 offline carryover keeps the reported payment scope and only reopens unpaid items', async ({ page, context }) => {
  await page.goto('/');
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  for (const item of ['לחם ביתי', 'חלב טרי']) {
    await page.getByRole('textbox', { name: /מה חסר/ }).fill(item);
    await page.getByRole('button', { name: 'הוספת מוצר', exact: true }).click();
    await expect(page.getByRole('textbox', { name: /מה חסר/ })).toHaveValue('');
  }
  await page.getByRole('link', { name: 'השוואת הקנייה', exact: true }).click();
  await page.getByRole('button', { name: 'קנייה מהרשימה ללא מחירון' }).click();
  await page.getByRole('checkbox', { name: 'להמשיך עם הצרכים הפתוחים' }).check();
  await page.getByRole('button', { name: 'אישור ותחילת קנייה' }).click();
  await page.getByRole('button', { name: 'סימון איסוף: לחם ביתי' }).click();
  await expect(page.getByRole('button', { name: 'החזרה למדף: לחם ביתי' })).toBeVisible();
  await context.setOffline(true);
  await page.getByRole('link', { name: 'סיום בסניף', exact: true }).click();
  await page.getByRole('link', { name: /המשך לסיום ב/ }).click();
  await page.getByPlaceholder(/הסכום הכולל/).fill('24');
  await page.getByLabel('מה כלל התשלום?').selectOption('includes_other_items');
  await page.getByRole('button', { name: 'אישור סיום בסניף' }).click();
  await page.getByRole('button', { name: 'להעביר לקנייה הבאה' }).click();
  await page.getByRole('button', { name: 'סיום קנייה ושמירה בהיסטוריה' }).click();
  await page.getByRole('link', { name: 'להיסטוריית הקניות' }).click();
  await expect(page).toHaveURL(/history/);
  await page.reload();
  await expect(page.getByText('כלל מוצרים אחרים')).toBeVisible();
  await expect(page.locator('.shopping-hero-money')).toHaveText('₪24');
  await page.getByRole('link', { name: 'פתיחת הקנייה הבאה' }).click();
  await expect(page.getByRole('button', { name: 'סימון איסוף: חלב טרי' })).toBeVisible();
  await expect(page.getByText('לחם ביתי')).toHaveCount(0);
});

test('SH-03/04/06 partial picks survive reload and hiding collected rows never removes the quantity', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE, 'Requires the canonical r7 fixture.');
  await seedCanonicalBasket(page, await fixtureFile());
  await page.goto('/compare');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.getByRole('button', { name: /פיצול/ }).click();
  await page.getByRole('link', { name: 'לעריכת התוכנית' }).click();
  await button('לסקירת התוכנית').click();
  await button('אישור ותחילת קנייה').click();
  const progress = page.locator('.shopping-progress');
  const check = async (count: number, amount: number) => {
    await expect(progress).toContainText('נאספו ' + count + ' מתוך 3');
    await expect(progress.locator('.shopping-green-text')).toHaveText('בעגלה ₪' + amount);
  };
  const change = async (name: string, quantity: number) => {
    await button('פעולות עבור ' + name).click();
    await button('עדכון כמות').click();
    await page.getByRole('spinbutton', { name: /כמה נאסף/ }).fill(String(quantity));
    await button('שמירת הכמות').click();
  };
  await change('חלב 3% ליטר', 1);
  await check(0, 7);
  await change('חלב 3% ליטר', 1);
  await check(0, 7);
  await page.reload();
  await check(0, 7);
  await button('סימון איסוף: חלב 3% ליטר').click();
  await check(1, 14);
  await button('סימון איסוף: 12 גלילים').click();
  await change('עוף', 750);
  await check(2, 59);
  await expect(page.getByText(/היתרה פתוחה · 250 גרם/)).toBeVisible();
  await button('אפשרויות קנייה').click();
  await button('הסתרת פריטים שנאספו').click();
  await expect(button('החזרה למדף: 12 גלילים')).toHaveCount(0);
  await check(2, 59);
  await button('אפשרויות קנייה').click();
  await button('הצגת פריטים שנאספו').click();
  await button('החזרה למדף: 12 גלילים').click();
  await check(1, 35);
  await button('סימון איסוף: 12 גלילים').click();
  await change('עוף', 1000);
  await check(3, 66);
  await page.getByRole('link', { name: 'סיום בסניף', exact: true }).click();
  await page.getByRole('link', { name: /המשך לסיום ב/ }).click();
  await page.getByPlaceholder('הסכום הכולל בקופה ₪').fill('66');
  await button('אישור סיום בסניף').click();
  await button('פתיחת סניף ב׳').click();
  await button('סימון איסוף: עגבניות').click();
  await page.getByRole('spinbutton', { name: /כמה נאסף/ }).fill('1200');
  await page.getByRole('checkbox', { name: /אישור עודף המשקל/ }).check();
  await button('שמירת הכמות').click();
  await expect(progress.locator('.shopping-green-text')).toHaveText(/₪9\.60?$/);
  await expect(page.getByText(/עודף 200 גרם/)).toBeVisible();
  await expect(page.getByText(/הפרש מול אומדן לסל שקול/)).toHaveCount(0);
});
