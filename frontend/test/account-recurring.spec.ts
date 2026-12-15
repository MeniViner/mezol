import { expect, test } from '@playwright/test';

test('AC-160 favorite requests need explicit action and reject invented history', async ({ page }) => {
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
