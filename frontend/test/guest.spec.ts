import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test('J01 guest adds and reloads a manual shopping need (MZ-01-01, MZ-01-05)', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'מה צריך לקנות היום?' })).toBeVisible();
  await page.getByRole('textbox', { name: /מה חסר/ }).fill('לחם טרי');
  await page.getByRole('button', { name: 'הוספת מוצר', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'קנייה שבועית' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'קנייה שבועית' })).toBeVisible();
  await page.goto('/list');
  await expect(page.getByText('לחם טרי', { exact: true })).toBeVisible();
});

test('J11 storage denial prevents a false save (MZ-01-07)', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(window, 'indexedDB', { get: () => undefined }); });
  await page.goto('/');
  await expect(page.getByRole('alert').first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'מה צריך לקנות היום?' })).toBeVisible();
  await page.getByRole('textbox', { name: /מה חסר/ }).fill('לחם טרי');
  const save = page.getByRole('button', { name: 'הוספת מוצר', exact: true });
  if (await save.isEnabled()) await save.click();
  await expect(page.getByRole('alert').first()).toBeVisible();
  await expect(page.getByText('השינוי נשמר', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'מה צריך לקנות היום?' })).toBeVisible();
});

for (const width of [320, 360, 390, 430, 768, 1024, 1440]) {
  test(`J16 Home RTL stays within the viewport at ${width}px (MZ-01-01)`, async ({ page }) => {
    await page.setViewportSize({ width, height: width >= 768 ? 720 : 844 });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'מה צריך לקנות היום?' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await expect(page.getByRole('navigation', { name: 'ניווט ראשי' }).getByRole('link', { name: 'בית' })).toHaveAttribute('aria-current', 'page');
  });
}

test('J16 Home supports keyboard, doubled text and reduced motion in dark theme (MZ-01-01)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'מה צריך לקנות היום?' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'דילוג לתוכן' })).toBeFocused();
  await page.keyboard.press('Enter');
  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  expect(results.violations.map(violation => violation.id)).toEqual([]);
});

test('J11 an IndexedDB write failure retains the unsaved input (MZ-01-07)', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'מה צריך לקנות היום?' })).toBeVisible();
  await page.evaluate(() => {
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (stores, mode, options) {
      if (mode === 'readwrite' && this.name.endsWith(':guest-library')) {
        throw new DOMException('Simulated quota failure', 'QuotaExceededError');
      }
      return transaction.call(this, stores, mode, options);
    };
  });
  const input = page.getByRole('textbox', { name: /מה חסר/ });
  await input.fill('לחם טרי');
  await page.getByRole('button', { name: 'הוספת מוצר', exact: true }).click();
  await expect(page.getByRole('alert').last()).toBeVisible();
  await expect(input).toHaveValue('לחם טרי');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'מה צריך לקנות היום?' })).toBeVisible();
});
