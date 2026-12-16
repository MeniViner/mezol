import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const isolated = Boolean(process.env.MEZOL_E2E_AUTH);

async function register(page: Page, prefix: string) {
  await page.goto('/account/sign-in');
  await page.getByRole('button', { name: 'יצירת חשבון חדש' }).click();
  const email = `${prefix}-${crypto.randomUUID()}@example.test`;
  await page.getByLabel('דוא״ל').fill(email);
  await page.getByLabel('סיסמה').fill(crypto.randomUUID());
  await page.getByRole('button', { name: 'יצירת חשבון', exact: true }).click();
  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByText(email, { exact: true })).toBeVisible();
}

test('J13 learning consent turns off locally in an outage and safely reconciles (MZ-06-06, MZ-06-11)', async ({ page, context }) => {
  test.skip(!isolated, 'Requires the isolated Auth/Firestore emulator origin.');
  await register(page, 'learning');
  await page.getByRole('link', { name: /ייצוא וניהול מידע/ }).click();
  const toggle = page.getByRole('switch', { name: /למידה מתוך קניות/ });
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await context.setOffline(true);
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect(page.getByText('1 שינויים ממתינים לסנכרון.')).toBeVisible();
  await expect(page.getByText(/השינוי נשמר במכשיר/)).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByText(/שינויים ממתינים לסנכרון/)).toHaveCount(0);
  await page.reload();
  await expect(toggle).toBeVisible();
  await expect(toggle).not.toBeChecked();
});

test('J13 explicit product constraints persist without enabling learning (MZ-06-03, MZ-06-06)', async ({ page }) => {
  test.skip(!isolated, 'Requires the isolated Auth/Firestore emulator origin.');
  await register(page, 'explicit-preference');
  await page.getByRole('link', { name: /המוצרים שלי ואילוצים/ }).click();
  await page.getByRole('button', { name: 'הוספת מוצר', exact: true }).click();
  await page.getByLabel('מוצר', { exact: true }).fill('חלב');
  await page.getByRole('button', { name: 'חיפוש בקטלוג' }).click();
  await page.getByLabel('בחירת מוצר').selectOption({ index: 1 });
  await page.getByLabel('סוג העדפה').selectOption('required');
  await page.getByLabel('מאפיין').selectOption('variant');
  await page.getByLabel('ערך').fill('3% שומן');
  await page.getByRole('button', { name: 'שמירה', exact: true }).click();
  await expect(page.getByRole('button', { name: /3% שומן/ })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: /3% שומן/ })).toBeVisible();
  await page.getByRole('link', { name: /הצעות מקניות קודמות/ }).click();
  await expect(page.getByText(/הצעות מותאמות אינן זמינות/)).toBeVisible();
});

for (const bothOffline of [false,true]) {
test(bothOffline ? 'HH-T13 two offline shoppers resolve the actual quantity without automatic addition' : 'J14 shared shopping resolves an offline conflict, records payment and enforces revocation (MZ-06-08, MZ-06-09, MZ-06-12)', async ({ browser, page }) => {
  test.skip(!isolated, 'Requires the isolated Auth/Firestore emulator origin.');
  test.setTimeout(60_000);
  const member = await browser.newPage({ baseURL: process.env.MEZOL_E2E_URL });
  try {
    await Promise.all([register(page, 'home-owner'), register(member, 'home-member')]);
    await member.goto('/account/household');
    const uidLabel = member.locator('.ac-intro bdi');
    await expect(uidLabel).toBeVisible();
    const uid = await uidLabel.innerText();
    await page.goto('/account/household');
    await page.getByLabel('שם משק הבית').fill('משק בית לבדיקת שיתוף');
    await page.getByRole('button', { name: 'יצירת משק בית' }).click();
    await expect(page.getByRole('button', { name: 'משק בית לבדיקת שיתוף', exact: true })).toBeVisible();
    const share = page.url();
    await member.goto(share);
    await expect(member.getByRole('alert').getByText(/הפעולה דורשת גישה/)).toBeVisible();

    await page.getByRole('button', { name: 'הזמנת חבר למשק הבית' }).click();
    await page.getByLabel('מזהה חשבון להזמנה').fill(uid);
    await page.getByRole('button', { name: 'יצירת הזמנה' }).click();
    await expect(page.getByLabel('קישור להזמנה')).toHaveValue(share);
    await member.reload();
    await expect(member.getByRole('button', { name: 'אישור הצטרפות' })).toBeVisible();
    await expect(member.getByText('משק בית לבדיקת שיתוף')).toHaveCount(0);
    await member.getByRole('button', { name: 'ביטול', exact:true }).click();
    await member.goto(share);
    await member.getByRole('button', { name: 'אישור הצטרפות' }).click();
    await expect(member.getByRole('button', { name: 'משק בית לבדיקת שיתוף', exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'רשימה חדשה', exact: true }).click();
    await page.getByLabel('שם רשימה משותפת').fill('רשימת בית לבדיקה');
    await page.getByRole('button', { name: 'יצירת רשימה משותפת' }).click();
    await page.getByRole('button', { name: /רשימת בית לבדיקה/ }).click();
    await page.getByLabel('פריט חדש').fill('חלב משותף');
    if (bothOffline) await page.getByLabel('כמות', {exact: true}).fill('2');
    await page.getByRole('button', { name: 'הוספת פריט' }).click();
    await expect(page.getByRole('button', { name: /חלב משותף/ })).toBeVisible();

    await member.reload();
    await member.getByRole('button', { name: /רשימת בית לבדיקה/ }).click();
    await expect(member.getByRole('button', { name: /חלב משותף/ })).toBeVisible();
    const privateList = member.url();

    await page.getByRole('button', { name: 'התחלת קנייה משותפת' }).click();
    const branch = page.getByLabel('סניף לביקור');
    await expect(branch.locator('option')).not.toHaveCount(1);
    await branch.selectOption({ index: 1 });
    await page.getByRole('button', { name: 'פתיחת ביקור' }).click();
    await page.getByLabel('קונה משויך').selectOption(uid);
    await page.getByRole('button', { name: 'שיוך לביקור' }).click();
    await expect(page.getByText('הרשאת איסוף נשמרה.')).toBeVisible();

    const visit = page.url();
    await member.goto(visit);
    await member.getByRole('button', { name: /חלב משותף/ }).click();
    await member.context().setOffline(true);
    await member.getByLabel(/כמות שנאספה/).fill(bothOffline ? '2' : '0');
    await member.getByRole('button', { name: 'שמירת האיסוף' }).click();
    await expect(member.getByText(/1 פעולות ממתינות לסנכרון/)).toBeVisible();

    await page.getByRole('button', { name: /חלב משותף/ }).click();
    if (bothOffline) await page.context().setOffline(true);
    await page.getByLabel(/כמות שנאספה/).fill(bothOffline ? '2' : '1');
    await page.getByRole('button', { name: 'שמירת האיסוף' }).click();
    if (bothOffline) {
      await expect(page.getByText(/1 פעולות ממתינות לסנכרון/)).toBeVisible();
      await page.context().setOffline(false);
    }
    await expect(page.getByText(bothOffline ? 'נאסף 2 מתוך 2' : 'נאסף 1 מתוך 1')).toBeVisible();
    await expect(page.getByText(/פעולות ממתינות לסנכרון/)).toHaveCount(0);

    await member.context().setOffline(false);
    await expect(member.getByText(/יש שינוי נוסף בביקור/)).toBeVisible();
    await member.getByRole('button', { name: 'סקירת גרסת הביקור בחשבון' }).click();
    if (bothOffline) {
      await expect(member.getByText(/כמות במכשיר 2 · כמות בחשבון 2/)).toBeVisible();
      const actual = member.getByLabel(/כמות כוללת שנאספה בפועל/);
      await expect(actual).toHaveValue('');
      await actual.fill('4');
      const confirm = member.getByRole('button', {name:'אישור הכמות הכוללת'});
      await expect(confirm).toBeDisabled();
      await member.getByLabel(/הכמות הכוללת גבוהה/).check();
      await confirm.click();
      await expect(member.getByText(/פעולות ממתינות לסנכרון/)).toHaveCount(0);
      await member.reload();
      await expect(member.getByText('נאסף 4 מתוך 2')).toBeVisible();
      await page.reload();
      await expect(page.getByText('נאסף 4 מתוך 2')).toBeVisible();
      return;
    }
    await expect(member.getByText(/כמות במכשיר 0 · כמות בחשבון 1/)).toBeVisible();
    await member.getByRole('button', { name: 'שמירת הגרסה בחשבון' }).click();
    await expect(member.getByText('נאסף 1 מתוך 1')).toBeVisible();
    await expect(member.getByText(/פעולות ממתינות לסנכרון/)).toHaveCount(0);

    await page.getByLabel(/תשלום בפועל בשקלים/).fill('15');
    await page.getByRole('button', { name: 'סיום ביקור משותף' }).click();
    await expect(page.getByText('הביקור נסגר')).toBeVisible();
    await expect(page.getByText('₪15')).toBeVisible();

    await page.getByRole('button', { name: 'לרשימות משק הבית' }).click();
    await page.getByRole('button', { name: new RegExp(uid) }).click();
    await page.getByRole('button', { name: 'הסרת הגישה' }).click();
    await page.getByRole('button', { name: 'אישור', exact: true }).click();
    await expect(page.getByText('הגישה הוסרה.')).toBeVisible();
    await member.goto(privateList);
    await expect(member.getByRole('alert').getByText(/הפעולה דורשת גישה/)).toBeVisible();
    await expect(member.getByText('חלב משותף', { exact: true })).toHaveCount(0);
  } finally {
    await member.close();
  }
});

}

test('J16 account screens fit a narrow viewport, with keyboard focus and dark theme (MZ-06-02, MZ-06-11)', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  for (const route of ['/welcome', '/account', '/account/privacy', '/account/stores']) {
    await page.goto(route);
    await expect(page.locator('.ac-welcome, .ac-page')).toBeVisible();
    await page.addStyleTag({ content: 'html { font-size: 200%; }' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    const result = await new AxeBuilder({ page }).withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze();
    expect(result.violations.map(row => row.id)).toEqual([]);
  }
});

test('HH-T02/09 lost creation receipt retries one home and the last owner cannot abandon it', async ({page}) => {
  test.skip(!isolated, 'Requires Auth and Firestore emulators.');
  await register(page, 'home-retry');
  await page.addInitScript(() => {
    const original = window.fetch;
    let dropped = false;
    window.fetch = async (url, init) => {
      const result = await original(url, init);
      if (!dropped && String(url).endsWith(':commit') && result.ok && String(init?.body).includes('בית יחיד לבדיקת אישור')) {
        dropped = true;
        throw new TypeError('lost commit receipt');
      }
      return result;
    };
  });
  await page.goto('/account/household');
  const name = 'בית יחיד לבדיקת אישור';
  await page.getByLabel('שם משק הבית').fill(name);
  const create = page.getByRole('button', {name: 'יצירת משק בית'});
  await create.click();
  await expect(page.getByRole('alert')).toBeVisible();
  await create.click();
  await expect(page.getByRole('button', {name, exact:true})).toBeVisible();
  const url = page.url();
  await page.getByRole('button', {name:'יציאה ממשק הבית'}).click();
  await expect(page.getByText(/לפני היציאה יש להעביר/)).toBeVisible();
  await expect(page.getByRole('button', {name:'אישור יציאה'})).toHaveCount(0);
  await page.getByRole('button', {name:'בחירת משק בית'}).click();
  await expect(page.getByRole('heading', {name:'משקי הבית שלי'})).toBeVisible();
  const homes = page.getByRole('button', {name:new RegExp(name)});
  await expect(homes).toHaveCount(1);
  await homes.click();
  await expect(page).toHaveURL(url);
});
