import { expect, test } from '@playwright/test';

test('Hebrew percent words find the labeled milk package and preserve the typed need', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE, 'Requires the pinned r7 fixture.');
  await page.goto('/search');
  const box = page.getByRole('searchbox', { name: 'חיפוש לפי שם המוצר' });
  await box.fill('חלב 3 אחוז');
  await page.getByRole('button', { name: 'חיפוש', exact: true }).click();
  await expect(page.getByRole('link', { name: 'בחירת חלב 3% ליטר', exact: true })).toBeVisible();
  await expect(box).toHaveValue('חלב 3 אחוז');
});
