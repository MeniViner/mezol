import { expect, test, type Page } from '@playwright/test';

async function setup(page: Page) {
  test.skip(!process.env.MEZOL_E2E_AUTH, 'Requires Firebase emulators');
  await page.goto('/account/sign-in');
  await page.getByRole('button', { name: 'יצירת חשבון חדש' }).click();
  await page.getByLabel('דוא״ל').fill('recurring-' + crypto.randomUUID() + '@example.test');
  await page.getByLabel('סיסמה').fill(crypto.randomUUID());
  await page.getByRole('button', { name: 'יצירת חשבון', exact: true }).click();
  await expect(page).toHaveURL(/\/account$/);
  await page.getByRole('link', { name: /ייצוא וניהול מידע/ }).click();
  for (const name of [/למידה מתוך קניות/, /התאמה אישית/]) {
    const toggle = page.getByRole('switch', { name });
    await toggle.click();
    await expect(toggle).toBeChecked();
  }
}

test('AC-160 favorite requests need explicit action and reject invented history', async ({ page }) => {
  await setup(page);
  // Supply only the recurring item. The endpoint supplies the real identity and consent revisions.
  const suggestionId = 'repeat-' + 'b'.repeat(64);
  await page.route('**/api/account/v1/suggestions*', async route => {
    const response = await route.fetch();
    const json = await response.json();
    json.data.suggestions = [{ suggestionId, productId: 'a'.repeat(32), name: 'חלב', unit: 'package',
      observedPurchases: 3, alreadyPresent: null, quantity: 2, response: null }];
    await route.fulfill({ response, json });
  });
  await page.getByRole('link', { name: /מוצרים שחוזרים בקניות/ }).click();
  await page.getByRole('button', { name: 'ניהול הצעות' }).click();
  await expect(page.getByRole('checkbox', {name:'בחירת חלב'})).toHaveCount(0);
  const rejected = page.waitForResponse('**/api/account/v1/feedback');
  const sent = page.waitForRequest('**/api/account/v1/feedback');
  await page.getByRole('button', { name: 'שמירה כמוצר מועדף' }).click();
  expect((await sent).postDataJSON()).toMatchObject({ suggestionId, response: 'accept', rememberAsFavorite: true });
  expect((await rejected).status()).toBe(409);
});

test('AC-412 disabling learning in another tab discards an in-flight suggestion', async ({page,context}) => {
  await setup(page);
  const privacy = await context.newPage();
  await privacy.goto('/account/privacy');
  const learning = privacy.getByRole('switch', {name: /למידה מתוך קניות/});
  await expect(learning).toBeChecked();
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  let ready!: () => void;
  const captured = new Promise<void>(resolve => { ready = resolve; });
  await page.route('**/api/account/v1/suggestions*', async route => {
    const response = await route.fetch();
    const json = await response.json();
    json.data.suggestions = [{ suggestionId: 'repeat-' + 'b'.repeat(64), productId: 'a'.repeat(32),
      name: 'הצעה מאוחרת', unit: 'package', observedPurchases: 3, alreadyPresent: null, quantity: 2, response: null }];
    ready();
    await hold;
    await route.fulfill({ response, json });
  });
  await page.getByRole('link', {name: /מוצרים שחוזרים בקניות/}).click();
  await captured;
  const reply = page.waitForResponse('**/api/account/v1/suggestions*');
  try {
    await learning.click();
    await expect(learning).not.toBeChecked();
  } finally { release(); }
  await reply;
  await expect(page.getByText(/הרשאות הלמידה השתנו/)).toBeVisible();
  await expect(page.getByText('הצעה מאוחרת')).toHaveCount(0);
  await page.reload();
  await expect(page.getByText(/הצעות מותאמות אינן זמינות/)).toBeVisible();
});

test('completed shopping feeds an opt-in favorite without adding anything to a list', async ({page}) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE, 'Requires the isolated shopping fixture.');
  test.setTimeout(65000);
  await setup(page);
  const button = (name: string | RegExp) => page.getByRole('button', {name, exact: typeof name === 'string'});
  const link = (name: string | RegExp) => page.getByRole('link', {name, exact: typeof name === 'string'});
  const product = 'חלב 3% ליטר';
  await page.goto('/search');
  const input = page.getByRole('searchbox', {name: 'חיפוש לפי שם המוצר'});
  await input.fill(product);
  await button('חיפוש').click();
  await link('בחירת ' + product).click();
  await button(/הוספה לרשימה \(/).click();
  await page.getByRole('dialog').getByRole('button', {name:'הוספה לרשימה',exact:true}).click();
  for (let trip=0; trip<2; trip++) {
    await expect(button('עריכת כמות ' + product)).toBeVisible();
    await button('השוואת הקנייה').click();
    await link('לעריכת התוכנית').click();
    await button('לסקירת התוכנית').click();
    await button('אישור ותחילת קנייה').click();
    await button('סימון איסוף: ' + product).click();
    await expect(button('החזרה למדף: ' + product)).toBeVisible();
    await link('סיום בסניף').click();
    await link(/המשך לסיום ב/).click();
    await button('אישור סיום בסניף').click();
    await button('סיום קנייה ושמירה בהיסטוריה').click();
    await expect(link('להיסטוריית הקניות')).toBeVisible();
    await page.goto('/account/suggestions');
    if (!trip) {
      await expect(page.getByText('אין הצעות להצגה')).toBeVisible();
      await page.goto('/list');
    }
  }
  await expect(page.getByText('נקנה ב־2 קניות')).toBeVisible();
  await button('ניהול הצעות').click();
  const saved = page.waitForResponse('**/api/account/v1/feedback');
  await button('שמירה כמוצר מועדף').click();
  expect((await saved).ok()).toBe(true);
  await expect(button('שמירה כמוצר מועדף')).toHaveCount(0);
  await page.goto('/list');
  await expect(button('עריכת כמות ' + product)).toHaveCount(1);
  await page.goto('/account/products');
  await expect(button('מועדף (1)')).toBeVisible();
  await expect(button('מחייב (0)')).toBeVisible();
  await button(/חלב.*מועדף/).click();
  await expect(page.getByLabel('סוג העדפה')).toHaveValue('preferred');
  await page.getByLabel('ערך').fill('3% שומן');
  await button('שמירה').click();
  await expect(button(/3% שומן/)).toBeVisible();
  await page.reload();
  await button(/3% שומן/).click();
  await button('הסרת העדפה').click();
  await button('הסרה').click();
  await expect(page.getByText('טרם נשמרו העדפות')).toBeVisible();
});
