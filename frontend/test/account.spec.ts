import { expect, test, type Page } from '@playwright/test';

async function createAccount(page: Page, prefix: string) {
  await page.goto('/account/sign-in');
  await page.getByRole('button', { name: 'יצירת חשבון חדש' }).click();
  const email = `${prefix}-${crypto.randomUUID()}@example.test`;
  await page.getByLabel('דוא״ל').fill(email);
  await page.getByLabel('סיסמה').fill(crypto.randomUUID());
  await page.getByRole('button', { name: 'יצירת חשבון', exact: true }).click();
  return email;
}

test('J12 verified emulator identity imports selected guest items to the signed-in library', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_AUTH, 'Requires the isolated Auth/Firestore emulator origin.');
  await page.goto('/');
  await page.getByRole('textbox', { name: /מה חסר/ }).fill('לחם להעברה');
  await page.getByRole('button', { name: 'הוספת מוצר', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'קנייה שבועית' })).toBeVisible();
  const email = await createAccount(page, 'migration');
  await expect(page).toHaveURL(/\/account\/migrate/);
  await expect(page.getByText(email, { exact: true })).toBeVisible();
  await page.getByRole('checkbox', { name: /קנייה שבועית/ }).check();
  await page.getByRole('checkbox', { name: /להפעיל בחשבון את הטיוטה/ }).check();
  await page.getByRole('button', { name: 'סקירת העברה' }).click();
  await page.getByRole('button', { name: 'שמירה בחשבון', exact: true }).click();
  await expect(page.getByText(/הנתונים שנבחרו נשמרו בחשבון/)).toBeVisible();
  await page.goto('/list');
  await expect(page.getByText('לחם להעברה', { exact: true })).toBeVisible();
});

test('J14 new emulator identity can open household and has no prior shopper data', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_AUTH, 'Requires the isolated Auth/Firestore emulator origin.');
  await createAccount(page, 'household');
  await expect(page).toHaveURL(/\/account$/);
  await page.getByRole('link', { name: /משק בית וסנכרון/ }).click();
  await expect(page).toHaveURL(/\/account\/household/);
  await expect(page.getByText('לחם להעברה', { exact: true })).toHaveCount(0);
});

test('J02 signed-in composer persists a new active draft across reload (MZ-01-05, MZ-01-06)', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_AUTH, 'Requires the isolated Auth/Firestore emulator origin.');
  await createAccount(page, 'composer');
  await expect(page).toHaveURL(/\/account$/);
  await page.goto('/add');
  await page.getByRole('textbox', { name: 'מה צריך לקנות?' }).fill('2 חלות\n6 ביצים');
  await page.getByRole('button', { name: 'סקירת רשימת המוצרים' }).click();
  await page.getByRole('button', { name: 'הוספת 2 פריטים לרשימה' }).click();
  await expect(page.getByRole('button', { name: 'עריכת כמות חלות' })).toHaveText('2 יח׳');
  await page.reload();
  await expect(page.getByRole('button', { name: 'עריכת כמות ביצים' })).toHaveText('6 יח׳');
});
