import { expect, test, type Page } from '@playwright/test';

const requiresAuth = !process.env.MEZOL_E2E_AUTH;
const requiresBuild = !process.env.MEZOL_E2E_BUILD;

type Credentials = { email: string; password: string };

async function login(page: Page, prior?: Credentials) {
  const account = prior ?? { email: 'lists-' + crypto.randomUUID() + '@example.test', password: crypto.randomUUID() };
  await page.goto('/account/sign-in');
  if (!prior) await page.getByRole('button', {name:'יצירת חשבון חדש'}).click();
  await page.getByLabel('דוא״ל').fill(account.email);
  await page.getByLabel('סיסמה').fill(account.password);
  await page.getByRole('button',{name:prior ? 'התחברות' : 'יצירת חשבון',exact:true}).click();
  await expect(page).toHaveURL(/\/account(?:\/migrate.*)?$/);
  return account;
}

async function addFromHome(page: Page, text: string) {
  await page.goto('/');
  const input = page.getByRole('textbox', {name:/מה חסר/});
  await input.fill(text);
  await page.getByRole('button', {name:'הוספת מוצר',exact:true}).click();
  await expect(input).toHaveValue('');
}

test('account lists stay available and editable on offline reload and replay both writes', async ({page,context}) => {
  test.skip(requiresAuth || requiresBuild, 'Needs the built preview and isolated demo Firebase emulators.');
  await login(page);
  await addFromHome(page,'לחם אופליין');
  await expect(page.getByRole('heading',{name:'קנייה שבועית'})).toBeVisible();
  await page.goto('/list');
  await expect(page.getByText('לחם אופליין',{exact:true})).toBeVisible();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText('לחם אופליין',{exact:true})).toBeVisible();

  await addFromHome(page,'גבינה אופליין');
  await addFromHome(page,'יוגורט אופליין');
  await page.goto('/list');
  await expect(page.getByText('גבינה אופליין',{exact:true})).toBeVisible();
  await expect(page.getByText('יוגורט אופליין',{exact:true})).toBeVisible();
  await page.reload();
  await expect(page.getByText('יוגורט אופליין',{exact:true})).toBeVisible();
  const reopened = await context.newPage();
  try {
    await reopened.goto('/list');
    await expect(reopened.getByText('יוגורט אופליין',{exact:true})).toBeVisible();
  } finally { await reopened.close(); }

  const lastWrite = page.waitForResponse(response => response.url().endsWith('/api/lists/v1/save-draft') &&
    response.status() === 200 && (response.request().postData() ?? '').includes('יוגורט אופליין'));
  await context.setOffline(false);
  await lastWrite;
  await page.reload();
  for (const product of ['לחם אופליין','גבינה אופליין','יוגורט אופליין']) {
    await expect(page.getByText(product,{exact:true})).toHaveCount(1);
  }
});

test('lost draft acknowledgement replays the same persisted operation without duplicating the draft', async ({page, context}) => {
  test.skip(requiresAuth || requiresBuild, 'Needs the built preview and isolated demo Firebase emulators.');
  await login(page);
  const payloads: string[] = [];
  await page.route('**/api/lists/v1/save-draft', async route => {
    payloads.push(route.request().postData() ?? '');
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    if (payloads.length === 1) await route.abort('connectionclosed');
    else await route.fulfill({response});
  });
  await addFromHome(page,'חלב עם אישור חוזר');
  await expect(page.getByRole('heading',{name:'קנייה שבועית'})).toBeVisible();
  await expect.poll(() => payloads.length).toBe(1);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading',{name:'קנייה שבועית'})).toBeVisible();
  const acknowledgement = page.waitForResponse(response => response.url().endsWith('/api/lists/v1/save-draft') && response.status() === 200);
  await context.setOffline(false);
  const receipt = await (await acknowledgement).json();
  expect(receipt.data.replayed).toBe(true);
  expect(payloads).toHaveLength(2);
  expect(payloads[0]).toBe(payloads[1]);
  await page.goto('/list');
  await expect(page.getByText('חלב עם אישור חוזר',{exact:true})).toHaveCount(1);
});

test('conflicting account offline edits keep the local projection until the user chooses the server', async ({page,context,browser,baseURL}) => {
  test.skip(requiresAuth || requiresBuild, 'Needs the built preview and isolated demo Firebase emulators.');
  const account = await login(page);
  await addFromHome(page,'לימון בסיס');
  await expect(page.getByRole('heading',{name:'קנייה שבועית'})).toBeVisible();
  const second = await browser.newContext({baseURL});
  try {
    const other = await second.newPage();
    await login(other,account);
    await context.setOffline(true);
    await addFromHome(page,'לימון נשמר מקומית');
    await page.goto('/list');
    await expect(page.getByText('לימון נשמר מקומית',{exact:true})).toBeVisible();

    const accepted = other.waitForResponse(response => response.url().endsWith('/api/lists/v1/save-draft') && response.status() === 200);
    await addFromHome(other,'לימון הגיע מהשרת');
    await accepted;
    await context.setOffline(false);
    await expect(page.getByRole('button',{name:'שימוש בגרסת השרת'})).toBeVisible();
    await expect(page.getByText('לימון נשמר מקומית',{exact:true})).toBeVisible();
    await page.getByRole('button',{name:'שימוש בגרסת השרת'}).click();
    await page.getByRole('button',{name:'החלפת הגרסה המקומית'}).click();
    await expect(page.getByText('לימון הגיע מהשרת',{exact:true})).toBeVisible();
    await expect(page.getByText('לימון נשמר מקומית',{exact:true})).toHaveCount(0);
  } finally { await second.close(); }
});

test('switching an account never renders another account snapshot or queued edit', async ({page, context}) => {
  test.skip(requiresAuth || requiresBuild, 'Needs the built preview and isolated demo Firebase emulators.');
  const owner = await login(page);
  await addFromHome(page,'לחם של החשבון הראשון');
  await expect(page.getByRole('heading',{name:'קנייה שבועית'})).toBeVisible();
  await context.setOffline(true);
  await addFromHome(page,'נשמר רק לחשבון הראשון');
  await page.goto('/list');
  await expect(page.getByText('נשמר רק לחשבון הראשון',{exact:true})).toBeVisible();
  await page.goto('/account');
  await page.getByRole('button',{name:'יציאה מהחשבון'}).click();
  await expect(page.getByRole('button',{name:'יציאה מהחשבון'})).toHaveCount(0);
  await page.goto('/list');
  await expect(page.getByText('נשמר רק לחשבון הראשון',{exact:true})).toHaveCount(0);
  await context.setOffline(false);
  await login(page);
  await page.goto('/list');
  await expect(page.getByText('נשמר רק לחשבון הראשון',{exact:true})).toHaveCount(0);
  await page.goto('/account');
  await page.getByRole('button',{name:'יציאה מהחשבון'}).click();
  await expect(page.getByRole('button',{name:'יציאה מהחשבון'})).toHaveCount(0);
  await login(page,owner);
  await page.goto('/list');
  await expect(page.getByText('נשמר רק לחשבון הראשון',{exact:true})).toHaveCount(1);
});

test('creating and naming a secondary account draft keeps the first draft active after reload', async ({page}) => {
  test.skip(requiresAuth, 'Needs isolated demo Firebase emulators.');
  await login(page);
  await addFromHome(page,'לחם ברשימה המקורית');
  await expect(page.getByRole('heading',{name:'קנייה שבועית'})).toBeVisible();
  await page.goto('/lists');
  await page.getByRole('button',{name:'טיוטה חדשה',exact:true}).click();
  await expect(page).toHaveURL(/target=/);
  const secondary = page.url();
  await page.goto('/list');
  await expect(page.getByText('לחם ברשימה המקורית',{exact:true})).toBeVisible();
  await page.goto(secondary);
  await page.getByRole('button',{name:'ניהול רשימה'}).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('שם הרשימה').fill('טיוטת ביקור שני');
  await dialog.getByRole('button',{name:'שמירה',exact:true}).click();
  await expect(page.getByText('טיוטת ביקור שני',{exact:true})).toBeVisible();
  await page.reload();
  await expect(page.getByText('טיוטת ביקור שני',{exact:true})).toBeVisible();
  await page.goto('/list');
  await expect(page.getByText('לחם ברשימה המקורית',{exact:true})).toBeVisible();
  await page.goto(secondary);
  await expect(page.getByText('טיוטת ביקור שני',{exact:true})).toBeVisible();
  await expect(page.getByText('לחם ברשימה המקורית',{exact:true})).toHaveCount(0);
});

test('account list read denied does not display an unverified empty list', async ({page}) => {
  test.skip(requiresAuth, 'Needs isolated demo Firebase emulators.');
  await page.route(/\/api\/lists\/v1\/index(?:\?.*)?$/, route => route.fulfill({status:503,json:{error:'fixture offline'}}));
  await login(page);
  await page.goto('/list');
  await expect(page.getByRole('status').filter({hasText:'אין עותק שמור של הרשימות במכשיר הזה.'})).toBeVisible();
  await expect(page.getByText('הרשימה עדיין ריקה. אפשר להוסיף פריט ראשון.',{exact:true})).toHaveCount(0);
});

test('known account revocation invalidates the private snapshot before an offline reload', async ({page, context}) => {
  test.skip(requiresAuth || requiresBuild, 'Needs the built preview and isolated demo Firebase emulators.');
  await login(page);
  await addFromHome(page,'מידע פרטי לאחר שלילה');
  await page.goto('/list');
  await expect(page.getByText('מידע פרטי לאחר שלילה',{exact:true})).toBeVisible();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.route(/\/api\/account\/v1\/profile(?:\?.*)?$/, route => route.fulfill({status:403,json:{error:'fixture permission denied'}}));
  await page.reload();
  await expect(page.getByRole('status').filter({hasText:'אין כרגע הרשאה להציג את הרשימות בחשבון הזה.'})).toBeVisible();
  await expect(page.getByText('מידע פרטי לאחר שלילה',{exact:true})).toHaveCount(0);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('status').filter({hasText:'אין עותק שמור של הרשימות במכשיר הזה.'})).toBeVisible();
  await expect(page.getByText('מידע פרטי לאחר שלילה',{exact:true})).toHaveCount(0);
});

test('MZ-01-03 a copy from the list menu supports independent edits', async ({ page }) => {
  await page.goto('/lists');
  await page.getByRole('button', { name: 'רשימה חדשה' }).click();
  await page.getByLabel('שם הרשימה').fill('שבת לבדיקה');
  await page.getByRole('dialog').getByRole('button', { name: 'שמירה', exact: true }).click();
  await expect(page).toHaveURL(/\/lists\//);
  const original = page.url();
  await page.getByRole('textbox', { name: 'הוספת פריט לשבת לבדיקה' }).fill('לחם');
  await page.getByRole('button', { name: 'הוספת מוצר', exact: true }).click();
  await expect(page.getByRole('button', { name: 'עריכת כמות לחם' })).toBeVisible();
  await page.getByRole('button', { name: 'ניהול רשימה' }).click();
  await page.getByRole('button', { name: 'שכפול הרשימה' }).click();
  await expect(page.getByText('עותק של שבת לבדיקה', { exact: true })).toBeVisible();
  expect(page.url()).not.toBe(original);
  await page.getByRole('button', { name: 'עריכת כמות לחם' }).click();
  await page.getByRole('textbox', { name: 'כמות', exact: true }).fill('3');
  await page.getByRole('button', { name: 'שמירת הפריט' }).click();
  await expect(page.getByRole('button', { name: 'עריכת כמות לחם' })).toHaveText('3 יח׳');
  await page.goto(original);
  await expect(page.getByRole('button', { name: 'עריכת כמות לחם' })).toHaveText('1 יח׳');
});
