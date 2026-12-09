import { expect, test } from '@playwright/test';

test('first visit chooses an area and branch, then saves the first need', async ({ page }) => {
  await page.route('**/mezol-config.json', route => route.fulfill({
    contentType: 'application/json', body: JSON.stringify({ dataMode: 'online', regions: [] }),
  }));
  await page.route('**/api/serving/v1', async route => {
    const request = route.request().postDataJSON() as { operation: string };
    const common = { schema_version: 1, source_context: { kind: 'retailer_snapshot' }, release_id: 'a'.repeat(64) };
    const reply = request.operation === 'regions'
      ? { ...common, regions: [{ id: 'ashkelon', label: 'אשקלון' }], has_more: false, next_cursor: null }
      : request.operation === 'stores'
        ? { ...common, stores: [
            { id: 'mezol:store:v1:chain:1', name: 'סופר מרכז', address: 'רחוב ראשון', region: 'ashkelon' },
            { id: 'mezol:store:v1:chain:2', name: 'סופר דרום', address: 'רחוב שני', region: 'ashkelon' },
          ], next_cursor: null }
        : null;
    await route.fulfill(reply ? { contentType: 'application/json', body: JSON.stringify(reply) }
      : { status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'unavailable' }) });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'בואו נכין את הקנייה הראשונה' })).toBeVisible();
  await page.getByRole('combobox', { name: 'אזור קנייה' }).selectOption('ashkelon');
  const store = page.getByRole('checkbox', { name: /סופר מרכז/ });
  await expect(store).toBeVisible();
  await store.check();
  await expect(page.getByText('סניף אחד נבחר')).toBeVisible();
  if (process.env.MEZOL_ONBOARDING_SCREENSHOT) await page.screenshot({ path: process.env.MEZOL_ONBOARDING_SCREENSHOT, fullPage: true });
  await page.reload();
  await expect(page.getByRole('combobox', { name: 'אזור קנייה' })).toHaveValue('ashkelon');
  await expect(page.getByRole('checkbox', { name: /סופר מרכז/ })).toBeChecked();
  await page.getByRole('link', { name: 'חיפוש מוצר' }).click();
  await expect(page.getByRole('button', { name: 'סניף אחד' })).toBeVisible();
  await page.goto('/');
  await page.getByRole('button', { name: 'להקליד מוצר' }).click();
  await expect(page.getByRole('heading', { name: 'בואו נכין את הקנייה הראשונה' })).toHaveCount(0);
  const input = page.getByRole('textbox', { name: /מה חסר/ });
  await expect(input).toBeFocused();
  await input.fill('לחם טרי');
  await page.getByRole('button', { name: 'הוספת מוצר', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'קנייה שבועית' })).toBeVisible();
  await page.goto('/compare');
  await expect(page.getByText('סניף אחד נבחר')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
