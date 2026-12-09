import { expect, test, type Page } from '@playwright/test';

async function catalog(page: Page) {
  await page.route('**/mezol-config.json', route => route.fulfill({
    contentType: 'application/json', body: JSON.stringify({ dataMode: 'online', regions: [] }),
  }));
  await page.route('**/api/serving/v1', async route => {
    const request = route.request().postDataJSON() as { operation: string };
    const common = { schema_version: 1, source_context: { kind: 'retailer_snapshot' }, release_id: 'a'.repeat(64) };
    const reply = request.operation === 'regions'
      ? { ...common, regions: [{ id: 'ashkelon', label: 'אשקלון', resolved_stores: 2 }], has_more: false, next_cursor: null }
      : request.operation === 'stores'
        ? { ...common, stores: [
            { id: 'mezol:store:v1:chain:1', name: 'סופר מרכז', address: 'רחוב ראשון', region: 'ashkelon' },
            { id: 'mezol:store:v1:chain:2', name: 'סופר דרום', address: 'רחוב שני', region: 'ashkelon' },
          ], next_cursor: null }
        : null;
    await route.fulfill(reply ? { contentType: 'application/json', body: JSON.stringify(reply) }
      : { status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'unavailable' }) });
  });
}

test('first visit selects a nearby area, saves a branch and adds the first need', async ({ page, context }) => {
  await catalog(page);
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 31.67, longitude: 34.57, accuracy: 35 });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const areaButton = page.getByRole('button', { name: /סופרים באזור שלי/ });
  const input = page.getByRole('textbox', { name: /מה חסר/ });
  await expect(input).toBeInViewport();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await areaButton.click();
  const city = page.getByRole('combobox', { name: 'אזור קנייה' });
  await expect(city).toHaveValue('');
  await page.getByRole('button', { name: 'זיהוי לפי המיקום שלי' }).click();
  const suggestion = page.getByRole('button', { name: 'בחירה באשקלון' });
  await expect(suggestion).toBeVisible();
  await expect(city).toHaveValue('');
  await suggestion.click();
  const store = page.getByRole('checkbox', { name: /סופר מרכז/ });
  await store.check();
  await expect(page.getByText('סניף אחד נבחר')).toBeVisible();
  await page.getByRole('button', { name: 'חזרה לרשימה' }).click();
  await page.reload();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await areaButton.click();
  await expect(city).toHaveValue('ashkelon');
  await expect(store).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(areaButton).toBeFocused();
  await page.getByRole('link', { name: 'חיפוש בקטלוג' }).click();
  await expect(page.getByRole('button', { name: 'סניף אחד' })).toBeVisible();
  await page.goto('/');
  await input.fill('לחם טרי');
  await page.getByRole('button', { name: 'הוספת מוצר', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'קנייה שבועית' })).toBeVisible();
  await page.goto('/compare');
  await expect(page.getByText('סניף אחד נבחר')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('a location outside current coverage keeps city selection manual', async ({ page, context }) => {
  await catalog(page);
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 32.8, longitude: 34.99, accuracy: 20 });
  await page.goto('/');
  await page.getByRole('button', { name: /סופרים באזור שלי/ }).click();
  await page.getByRole('button', { name: 'זיהוי לפי המיקום שלי' }).click();
  await expect(page.getByText(/לא מצאנו אזור קנייה עם מחירונים/)).toBeVisible();
  const city = page.getByRole('combobox', { name: 'אזור קנייה' });
  await expect(city).toHaveValue('');
  await city.selectOption('ashkelon');
  await expect(page.getByRole('checkbox', { name: /סופר מרכז/ })).toBeVisible();
});
