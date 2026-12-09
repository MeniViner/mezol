import { expect, test } from '@playwright/test';
import { spec } from './fixture';

test('J03–J10 selects all six packages in the UI and reconciles estimates with payment', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE, 'Requires the paired catalog.');
  test.setTimeout(75_000);

  for (const need of spec.lines) {
    await page.goto('/search');
    await page.getByRole('searchbox', { name: 'חיפוש לפי שם המוצר' }).fill(need.name);
    await page.getByRole('button', { name: 'חיפוש', exact: true }).click();
    await page.getByRole('link', { name: 'בחירת ' + need.name, exact: true }).click();
    const quantity = need.unit === 'g' ? need.quantity / 1000 : need.quantity;
    const field = page.getByRole('textbox', { name: 'כמות להשוואה' });
    if (quantity !== 1) await field.fill(String(quantity));
    await expect(field).toHaveValue(String(quantity));
    await page.getByRole('button', { name: /הוספה לרשימה \(/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'הוספה לרשימה', exact: true }).click();
    await expect(page).toHaveURL(/\/list(?:\?|$)/);
    await expect(page.getByRole('button', { name: 'עריכת כמות ' + need.name })).toBeVisible();
  }

  await page.getByRole('button', { name: 'השוואת הקנייה' }).click();
  const estimate = page.locator('.shopping-hero-money').first();
  await expect(estimate).toHaveText('₪111');
  await expect(page.getByRole('heading', { name: 'מחירים לחלק מהצרכים' })).toBeVisible();
  await page.getByRole('button', { name: /פיצול/ }).click();
  await expect(estimate).toHaveText('₪96');
  for (const [stops, price] of [['3', '₪90'], ['2', '₪96']]) {
    await page.getByRole('button', { name: 'בחירת סניפים' }).click();
    const panel = page.getByRole('dialog');
    await panel.getByLabel('מספר עצירות מרבי בפיצול').selectOption(stops);
    await panel.getByRole('button', { name: 'לבדיקת הסניפים' }).click();
    await expect(estimate).toHaveText(price);
  }
  await page.getByRole('link', { name: 'לעריכת התוכנית' }).click();
  await page.getByRole('button', { name: 'לסקירת התוכנית', exact: true }).click();
  await page.getByRole('button', { name: 'אישור ותחילת קנייה' }).click();

  for (const [amount, first] of [['68', true], ['31', false]] as const) {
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
    if (first) await page.getByRole('button', { name: 'פתיחת סניף ב׳' }).click();
  }
  await page.getByRole('button', { name: 'סיום קנייה ושמירה בהיסטוריה' }).click();
  await page.getByRole('link', { name: 'להיסטוריית הקניות' }).click();
  await expect(page.getByRole('heading', { name: 'קנייה שהושלמה' })).toBeVisible();
  await expect(page.getByText('₪99', { exact: true })).toBeVisible();
  await expect(page.getByText('₪96', { exact: true })).toBeVisible();
});

test('J02 previews thirty text rows and defers one of eight separate conditions', async ({ page }) => {
  await page.goto('/add');
  const ordinary = Array.from({ length: 22 }, (_, index) => '2 מוצר בדיקה ' + (index + 100));
  const conditional = ['קפה', 'קולה', 'שוקולד', 'גבינה', 'קרקרים', 'פסטרמה', 'מיונז', 'טחינה']
    .map(name => name + ' רק אם במבצע');
  const text = [...ordinary, ...conditional].join('\n');
  const input = page.getByRole('textbox', { name: 'מה צריך לקנות?' });
  await input.fill(text);
  await page.getByRole('button', { name: 'סקירת רשימת המוצרים' }).click();
  const preview = page.locator('section').filter({ has: page.getByRole('heading', { name: 'טיוטת פענוח' }) });
  const reviews = page.locator('section').filter({ has: page.getByRole('heading', { name: 'בירורים מרוכזים' }) });
  await expect(preview.locator('.mz-preview-row')).toHaveCount(30);
  await expect(reviews.getByRole('button', { name: 'אחליט בהמשך' })).toHaveCount(8);
  await reviews.getByRole('button', { name: 'אחליט בהמשך' }).first().click();
  await expect(reviews.getByRole('button', { name: 'אחליט בהמשך' })).toHaveCount(7);
  await expect(input).toHaveValue(text);
  await page.getByRole('button', { name: 'הוספת 30 פריטים לרשימה' }).click();
  await expect(page.locator('.mz-item-row')).toHaveCount(30);
  await page.reload();
  await expect(page.locator('.mz-item-row')).toHaveCount(30);
});
