import { expect, test } from '@playwright/test';
import { fixtureFile, seedCanonicalBasket } from './fixture';

test('J02 Hebrew dictation returns editable text and requires preview before saving (MZ-07-07)', async ({ page }) => {
  await page.addInitScript(() => {
    class DemoRecognition {
      lang = '';
      onresult?: (event: unknown) => void;
      onend?: () => void;
      start() {
        const result = Object.assign([{ transcript: this.lang === 'he-IL' ? '2 ביצים' : 'wrong language' }], { isFinal: true });
        queueMicrotask(() => {
          this.onresult?.({ resultIndex: 0, results: [result] });
          this.onend?.();
        });
      }
      stop() { this.onend?.(); }
      abort() { this.onend?.(); }
    }
    Object.defineProperty(window, 'SpeechRecognition', { value: DemoRecognition });
  });
  await page.goto('/add');
  const field = page.getByRole('textbox', { name: 'מה צריך לקנות?' });
  await field.fill('1 לחם');
  await page.getByRole('button', { name: 'הכתבה' }).click();
  await expect(field).toHaveValue('1 לחם\n2 ביצים');
  await expect(page.getByRole('heading', { name: 'טיוטת פענוח' })).toHaveCount(0);
  await page.getByRole('button', { name: 'סקירת רשימת המוצרים' }).click();
  await expect(page.getByRole('heading', { name: 'טיוטת פענוח' })).toBeVisible();
  await page.getByRole('button', { name: 'הוספת 2 פריטים לרשימה' }).click();
  await expect(page.getByRole('button', { name: 'עריכת כמות ביצים' })).toHaveText('2 יח׳');
  await page.goto('/add');
  await page.getByRole('button', { name: 'הכתבה' }).click();
  await expect(field).toHaveValue('2 ביצים');
  await field.fill('3 ביצים');
  await page.getByRole('button', { name: 'סקירת רשימת המוצרים' }).click();
  await page.getByRole('button',{name:'הוספה לכמות הקיימת'}).click();
  await expect(page.getByText('2 + 3 = 5',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'הוספת 1 פריטים לרשימה'}).click();
  await expect(page.getByRole('button', { name: 'עריכת כמות ביצים' })).toHaveText('5 יח׳');
});

test('J02 dictation fallback leaves typed text in place when permission is denied', async ({ page }) => {
  await page.addInitScript(() => {
    class UnavailableRecognition {
      onerror?: (event: { error: string }) => void;
      start() { queueMicrotask(() => this.onerror?.({ error: 'not-allowed' })); }
      abort() {}
    }
    Object.defineProperty(window, 'SpeechRecognition', { value: UnavailableRecognition });
  });
  await page.goto('/add');
  const field = page.getByRole('textbox', { name: 'מה צריך לקנות?' });
  await field.fill('אורז');
  await page.getByRole('button', { name: 'הכתבה' }).click();
  await expect(page.getByRole('alert')).toContainText('אפשר להמשיך להקליד');
  await expect(field).toHaveValue('אורז');
  await expect(page.getByRole('button', { name: 'סקירת רשימת המוצרים' })).toBeEnabled();
});

test('J16 department controls fit RTL mobile at 200% and return focus from a modal', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE, 'Requires the pinned local fixture.');
  await page.setViewportSize({ width: 320, height: 568 });
  await seedCanonicalBasket(page, await fixtureFile());
  await page.goto('/compare');
  await expect(page.getByText('₪111', { exact: true }).first()).toBeVisible();
  await page.getByRole('link', { name: 'לעריכת התוכנית' }).click();
  await page.getByRole('button', { name: 'לסקירת התוכנית', exact: true }).click();
  await page.getByRole('button', { name: 'אישור ותחילת קנייה' }).click();
  const filters = page.getByRole('group', { name: 'סינון לפי מחלקה' });
  await expect(filters).toBeVisible();
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  const view = await filters.evaluate(node => ({ direction: getComputedStyle(node).direction, width: node.clientWidth, scroll: node.scrollWidth }));
  expect(view.direction).toBe('rtl');
  expect(view.scroll).toBeLessThanOrEqual(view.width);
  const close = page.getByRole('link', { name: 'סיום בסניף', exact: true });
  await expect(close.locator('..')).toHaveCSS('position', 'static');
  await close.scrollIntoViewIfNeeded();
  await expect(close).toBeInViewport({ ratio: 1 });
  const menu = page.getByRole('button', { name: 'אפשרויות קנייה' });
  await menu.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'אפשרויות בסניף' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
  await page.getByRole('button', { name: /פעולות עבור חלב/ }).click();
  await page.getByRole('link', { name: 'המוצר חסר' }).click();
  const product = page.getByRole('heading', { name: 'חלב 3% ליטר' });
  await expect(product).toBeVisible();
  const location = await product.boundingBox();
  expect(location?.y).toBeLessThan(180);
});

test('J15 browser notification choice is opt-in and disabling survives reload', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_AUTH, 'Requires the isolated Auth emulator.');
  await page.addInitScript(() => {
    // Headless Chromium has no device notification service. Model a browser that has already granted permission.
    Object.defineProperty(Notification, 'permission', { get: () => 'granted' });
    Object.defineProperty(Notification, 'requestPermission', { value: () => Promise.resolve('denied') });
  });
  await page.goto('/account/sign-in');
  await page.getByRole('button', { name: 'יצירת חשבון חדש' }).click();
  await page.getByLabel('דוא״ל').fill('device-notices-' + crypto.randomUUID() + '@example.test');
  await page.getByLabel('סיסמה').fill(crypto.randomUUID());
  await page.getByRole('button', { name: 'יצירת חשבון', exact: true }).click();
  await expect(page).toHaveURL(/\/account$/);
  await page.goto('/account/notifications');
  const enable = page.getByRole('button', { name: 'הפעלת התראות במכשיר' });
  const disable = page.getByRole('button', { name: 'כיבוי התראות במכשיר' });
  await expect(enable).toHaveAttribute('aria-pressed', 'false');
  await enable.click();
  await expect(disable).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(disable).toBeEnabled();
  await disable.click();
  await expect(enable).toBeEnabled();
  await page.reload();
  await expect(enable).toHaveAttribute('aria-pressed', 'false');
});
