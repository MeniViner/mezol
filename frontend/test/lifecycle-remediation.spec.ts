import { expect, test, type Page } from '@playwright/test';
import { fixtureFile, seedCanonicalBasket } from './fixture';

async function addNeed(page: Page, name: string) {
  await page.getByRole('textbox', { name: /מה חסר/ }).fill(name);
  await page.getByRole('button', { name: 'הוספת מוצר', exact: true }).click();
}

async function startManual(page: Page) {
  await page.getByRole('button', { name: 'קנייה מהרשימה ללא מחירון' }).click();
  await page.getByRole('checkbox', { name: 'להמשיך עם הצרכים הפתוחים' }).check();
  await page.getByRole('button', { name: 'אישור ותחילת קנייה' }).click();
  await expect(page).toHaveURL(/\/shop\?session=/);
  const id = new URL(page.url()).searchParams.get('session');
  expect(id).toBeTruthy();
  return id!;
}

async function createAccount(page: Page) {
  await page.goto('/account/sign-in');
  await page.getByRole('button', { name: 'יצירת חשבון חדש' }).click();
  await page.getByLabel('דוא״ל').fill('lifecycle-' + crypto.randomUUID() + '@example.test');
  await page.getByLabel('סיסמה').fill(crypto.randomUUID());
  await page.getByRole('button', { name: 'יצירת חשבון', exact: true }).click();
  await expect(page).toHaveURL(/\/account$/);
}

test('existing cart survives Home remainder and direct planning, with explicit switch between open purchases', async ({ page }) => {
  await page.goto('/');
  await addNeed(page, 'לחם ביתי');
  await page.getByRole('link', { name: 'השוואת הקנייה', exact: true }).click();
  const first = await startManual(page);
  await page.getByRole('button', { name: 'סימון איסוף: לחם ביתי' }).click();
  await expect(page.getByRole('button', { name: 'החזרה למדף: לחם ביתי' })).toBeVisible();

  await page.goto('/');
  await page.getByRole('link', { name: 'מעבר לתכנון היתרה' }).click();
  await expect(page).toHaveURL(new RegExp('session=' + first));
  await expect(page).toHaveURL(/replan=1/);
  const plan = page.getByRole('button', { name: 'קנייה מהרשימה ללא מחירון' });
  await expect(plan).toBeVisible();
  await plan.click();
  await expect(page.getByRole('button', { name: 'אישור ותחילת קנייה' })).toHaveCount(0);

  await page.goto('/compare');
  await expect(page.getByRole('button', { name: 'קנייה מהרשימה ללא מחירון' })).toHaveCount(0);
  await page.getByRole('link', { name: 'פתיחת קנייה נפרדת' }).click();
  const second = await startManual(page);
  expect(second).not.toBe(first);
  await expect(page.getByRole('button', { name: 'סימון איסוף: לחם ביתי' })).toBeVisible();
  await page.goto('/');
  await page.getByRole('link', { name: /המשך קנייה ·/ }).click();
  await expect(page).toHaveURL(new RegExp('session=' + first));
  await page.reload();
  await expect(page.getByRole('button', { name: 'החזרה למדף: לחם ביתי' })).toBeVisible();
});

test('active named visit survives reload and offline, and skip requires each remaining allocation', async ({ page, context }) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE || !process.env.MEZOL_E2E_BUILD, 'Requires an installed shell and pinned basket fixture.');
  await seedCanonicalBasket(page, await fixtureFile());
  await page.goto('/compare');
  await page.getByRole('button', { name: /פיצול/ }).click();
  await page.getByRole('link', { name: 'לעריכת התוכנית' }).click();
  await page.getByRole('button', { name: 'לסקירת התוכנית', exact: true }).click();
  await page.getByRole('button', { name: 'אישור ותחילת קנייה' }).click();
  await page.getByRole('button', { name: 'אפשרויות קנייה' }).click();
  await page.getByRole('link', { name: 'סניפים ויתרה' }).click();
  await page.getByRole('button', { name: 'שינוי או דילוג' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'סניף ב׳', exact: true }).click();
  await page.getByRole('button', { name: 'פתיחת סניף ב׳' }).click();
  await expect(page.getByText('סניף ב׳', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText('סניף ב׳', { exact: true })).toBeVisible();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText('סניף ב׳', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'אפשרויות קנייה' }).click();
  await page.getByRole('link', { name: 'סניפים ויתרה' }).click();
  await page.getByRole('button', { name: 'שינוי או דילוג' }).click();
  await page.getByRole('button', { name: 'דילוג על סניף ב׳' }).click();
  const dialog = page.getByRole('dialog');
  const allocations = dialog.getByRole('checkbox', { name: /להשאיר ביתרה/ });
  await expect(allocations).toHaveCount(3);
  const confirm = dialog.getByRole('button', { name: 'אישור דילוג ושמירת היתרה' });
  await expect(confirm).toBeDisabled();
  for (const allocation of await allocations.all()) await allocation.check();
  await confirm.click();
  await expect(page.getByRole('button', { name: 'פתיחת סניף א׳' })).toBeVisible();
  await expect(page.getByText(/3 צרכים נותרו ללא סניף או מחיר/)).toBeVisible();
});

test('offline checkout acknowledges one saved payment and restores continuation after reconnect', async ({ page, context }) => {
  test.skip(!process.env.MEZOL_E2E_AUTH || !process.env.MEZOL_E2E_BUILD, 'Requires Firebase emulators and the installed application shell.');
  await createAccount(page);
  await page.goto('/');
  await addNeed(page, 'לחם לקופה');
  await page.getByRole('link', { name: 'השוואת הקנייה', exact: true }).click();
  const id = await startManual(page);
  await page.getByRole('button', { name: 'סימון איסוף: לחם לקופה' }).click();
  await expect(page.getByRole('button', { name: 'החזרה למדף: לחם לקופה' })).toBeVisible();
  await page.getByRole('link', { name: 'סיום בסניף', exact: true }).click();
  await page.getByRole('link', { name: /המשך לסיום ב/ }).click();
  const oldCheckout = page.url();
  await page.getByPlaceholder('הסכום הכולל בקופה ₪').fill('15');
  await context.setOffline(true);
  await page.getByRole('button', { name: 'אישור סיום בסניף' }).click();
  await expect(page.getByText('הפעולה נשמרה במכשיר וממתינה לסנכרון.')).toBeVisible();
  await page.reload();
  await expect(page.getByText('הפעולה נשמרה במכשיר וממתינה לסנכרון.')).toBeVisible();
  const ack = page.waitForResponse(response => response.url().endsWith('/api/purchases/v1/close-stop') && response.status() === 200);
  await context.setOffline(false);
  const { data } = await (await ack).json();
  expect(data.session.receipts).toHaveLength(1);
  expect(data.session.totals.actualPaidCents).toBe(1500);
  await expect(page).toHaveURL(new RegExp('/summary\\?session=' + id));
  await page.goto(oldCheckout);
  await expect(page).toHaveURL(new RegExp('/summary\\?session=' + id));
  await expect(page.getByRole('button', { name: 'אישור סיום בסניף' })).toHaveCount(0);
});

test('completed summary, history and Home resume the same carried remainder after reload', async ({ page }) => {
  await page.goto('/');
  await addNeed(page, 'לחם לקופה');
  await expect(page.getByRole('heading', { name: 'קנייה שבועית' })).toBeVisible();
  await addNeed(page, 'גבינה לקנייה הבאה');
  await expect(page.getByText('2 צרכים', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'השוואת הקנייה', exact: true }).click();
  const completedId = await startManual(page);
  await page.getByRole('button', { name: 'סימון איסוף: לחם לקופה' }).click();
  await expect(page.getByRole('button', { name: 'החזרה למדף: לחם לקופה' })).toBeVisible();
  await page.getByRole('link', { name: 'סיום בסניף', exact: true }).click();
  await page.getByRole('link', { name: /המשך לסיום ב/ }).click();
  await page.getByRole('button', { name: 'אישור סיום בסניף' }).click();
  await page.getByRole('button', { name: 'להעביר לקנייה הבאה' }).click();
  await page.getByRole('button', { name: 'סיום קנייה ושמירה בהיסטוריה' }).click();
  const remainderLink = page.getByRole('link', { name: 'פתיחת הקנייה הבאה' });
  await expect(remainderLink).toBeVisible();
  const link = await remainderLink.getAttribute('href');
  expect(link).not.toContain(completedId);
  await page.reload();
  await expect(remainderLink).toHaveAttribute('href', link!);
  await page.goto('/history');
  await expect(remainderLink).toHaveAttribute('href', link!);
  await page.goto('/');
  await expect(page.getByRole('link', { name: /המשך יתרה ·/ })).toHaveAttribute('href', link!);
  await page.getByRole('link', { name: /המשך יתרה ·/ }).click();
  await expect(page.getByRole('button', { name: 'סימון איסוף: גבינה לקנייה הבאה' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'סימון איסוף: לחם לקופה' })).toHaveCount(0);
});

for (const shelf of [false, true]) test(shelf ? 'EX-05/06 store-specific milk price follows only the collected carton' : 'moving a partial need keeps its collected quantity at the original visit', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE, 'Requires the pinned price fixture.');
  await seedCanonicalBasket(page, await fixtureFile());
  await page.goto('/compare');
  await page.getByRole('button', { name: /פיצול/ }).click();
  await page.getByRole('link', { name: 'לעריכת התוכנית' }).click();
  await page.getByRole('button', { name: 'לסקירת התוכנית', exact: true }).click();
  await page.getByRole('button', { name: 'אישור ותחילת קנייה' }).click();
  if (shelf) {
    await page.getByRole('button', { name: 'פעולות עבור חלב 3% ליטר' }).click();
    await page.getByRole('link', { name: 'עדכון מחיר מדף' }).click();
    const price = page.getByPlaceholder('0.00 ₪');
    await price.fill('0');
    await page.getByRole('button', {name: 'שמירת מחיר מדף לקנייה זו'}).click();
    await expect(page.getByText(/יש להזין מחיר חיובי/)).toBeVisible();
    await price.fill('8.90');
    for (const amount of ['17.8', '3.8', '99.8'])
      await expect(page.getByText(new RegExp('₪' + amount.replace('.', '\\.') + '0?$'))).toBeVisible();
    await page.getByRole('button', {name: 'שמירת מחיר מדף לקנייה זו'}).click();
    await expect(page.locator('.shopping-progress')).toContainText('אומדן לסניף ₪69.8');
    await page.reload();
  }
  await page.getByRole('button', { name: 'פעולות עבור חלב 3% ליטר' }).click();
  await page.getByRole('button', { name: 'עדכון כמות' }).click();
  await page.getByRole('spinbutton', { name: /כמה נאסף/ }).fill('1');
  await page.getByRole('button', { name: 'שמירת הכמות' }).click();
  await expect(page.getByText(/נאספו, היתרה פתוחה/)).toBeVisible();
  await page.getByRole('button', { name: 'פעולות עבור חלב 3% ליטר' }).click();
  await page.getByRole('link', { name: 'המוצר חסר' }).click();
  await page.getByRole('radio', { name: /להעביר לסניף ב׳/ }).check();
  await page.getByRole('button', { name: 'לסקירת ההעברה' }).click();
  await expect(page.getByRole('dialog').getByText(shelf ? /₪98\.90?$/ : /^₪97$/)).toBeVisible();
  await page.getByRole('button', { name: 'אישור יתרת הקנייה' }).click();
  await expect(page.getByRole('button', { name: 'החזרה למדף: חלב 3% ליטר' })).toBeVisible();
  await expect(page.locator('.shopping-progress')).toContainText(shelf ? 'אומדן לסניף ₪60.9' : 'אומדן לסניף ₪59');
  await expect(page.locator('.shopping-progress')).toContainText(shelf ? 'בעגלה ₪8.9' : 'בעגלה ₪7');
  if (shelf) {
    await page.getByRole('button', {name: 'פעולות עבור חלב 3% ליטר'}).click();
    await page.getByRole('link', {name: 'עדכון מחיר מדף'}).click();
    await page.getByPlaceholder('0.00 ₪').clear();
    await page.getByRole('button', {name: 'הסרת תצפית מחיר המדף'}).click();
    await expect(page.locator('.shopping-progress')).toContainText('בעגלה ₪7');
    await expect(page.locator('.shopping-progress')).toContainText('אומדן לסניף ₪59');
  }
  await page.getByRole('button', { name: 'אפשרויות קנייה' }).click();
  await page.getByRole('link', { name: 'סניפים ויתרה' }).click();
  await page.getByRole('button', { name: 'שינוי או דילוג' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'סניף ב׳', exact: true }).click();
  await page.getByRole('button', { name: 'פתיחת סניף ב׳' }).click();
  await expect(page.getByRole('button', { name: 'סימון איסוף: חלב 3% ליטר' })).toBeVisible();
  await expect(page.locator('.shopping-progress')).toContainText('אומדן לסניף ₪38');
  await page.getByRole('button', { name: 'סימון איסוף: חלב 3% ליטר' }).click();
  await expect(page.locator('.shopping-progress')).toContainText('בעגלה ₪8');
});

test('lost checkout response retries the same operation without duplicating the payment', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_AUTH, 'Requires Firebase emulators.');
  await createAccount(page);
  await page.goto('/');
  await addNeed(page, 'לחם לתשלום');
  await page.getByRole('link', { name: 'השוואת הקנייה', exact: true }).click();
  const id = await startManual(page);
  await page.getByRole('button', { name: 'סימון איסוף: לחם לתשלום' }).click();
  await expect(page.getByRole('button', { name: 'החזרה למדף: לחם לתשלום' })).toBeVisible();
  await page.getByRole('link', { name: 'סיום בסניף', exact: true }).click();
  await page.getByRole('link', { name: /המשך לסיום ב/ }).click();
  await page.getByPlaceholder('הסכום הכולל בקופה ₪').fill('19');
  const ops: string[] = [];
  await page.route('**/api/purchases/v1/close-stop', async route => {
    ops.push(route.request().postDataJSON().operationId);
    const saved = await route.fetch();
    expect(saved.status()).toBe(200);
    if (ops.length === 1) await route.abort('connectionclosed');
    else await route.fulfill({ response: saved });
  });
  await page.getByRole('button', { name: 'אישור סיום בסניף' }).click();
  await expect(page.getByText(/הפעולה עדיין ממתינה לאישור מהשרת/)).toBeVisible();
  const replay = page.waitForResponse(response => response.url().endsWith('/api/purchases/v1/close-stop') && response.status() === 200);
  await page.getByRole('button', { name: 'ניסיון סנכרון חוזר' }).click();
  const { data } = await (await replay).json();
  expect(ops).toEqual([ops[0], ops[0]]);
  expect(data.replayed).toBe(true);
  expect(data.session.receipts).toHaveLength(1);
  expect(data.session.totals.actualPaidCents).toBe(1900);
  await expect(page).toHaveURL(new RegExp('/summary\\?session=' + id));
});

test('two tabs cannot both implicitly replace the active shopping context', async ({ page, context }) => {
  await page.goto('/');
  await addNeed(page, 'לחם לשתי לשוניות');
  await expect(page.getByRole('link', { name: 'השוואת הקנייה', exact: true })).toBeVisible();
  const other = await context.newPage();
  const prepare = async (tab: Page) => {
    await tab.goto('/compare');
    await tab.getByRole('button', { name: 'קנייה מהרשימה ללא מחירון' }).click();
    await tab.getByRole('checkbox', { name: 'להמשיך עם הצרכים הפתוחים' }).check();
  };
  const tabs = [page, other];
  await Promise.all(tabs.map(prepare));
  await Promise.all(tabs.map(tab => tab.getByRole('button', { name: 'אישור ותחילת קנייה' }).click()));
  await expect.poll(() => tabs.filter(tab => new URL(tab.url()).pathname === '/shop').length).toBe(1);
  const loser = tabs.find(tab => new URL(tab.url()).pathname !== '/shop')!;
  await expect(loser.getByRole('alert')).toContainText('כבר יש קנייה פעילה או בהכנה');
  await loser.goto('/');
  await expect(loser.getByText('בקנייה עכשיו', { exact: true })).toBeVisible();
  await expect(loser.getByRole('link', { name: /המשך קנייה ·/ })).toHaveCount(0);
});

test('J08 visit preferences save department order and release an opted-in wake lock on exit', async ({ page }) => {
  await page.addInitScript(() => {
    const events: string[] = [];
    Object.assign(window, { visitDeviceEvents: events });
    Object.defineProperty(navigator, 'wakeLock', { value: { request: async () => {
      events.push('locked');
      return { release: async () => { events.push('released'); } };
    } } });
    Object.defineProperty(navigator, 'vibrate', { value: () => { events.push('vibrated'); return true; } });
  });
  const events = () => page.evaluate(() => (window as Window & { visitDeviceEvents?: string[] }).visitDeviceEvents);
  await page.goto('/add');
  await page.getByRole('textbox', { name: 'מה צריך לקנות?' }).fill('לחם ביתי\nגבינה לבנה');
  await page.getByRole('button', { name: 'סקירת רשימת המוצרים' }).click();
  await page.getByRole('button', { name: 'הוספת 2 פריטים לרשימה' }).click();
  await expect(page.locator('.mz-item-row')).toHaveCount(2);
  await page.goto('/compare');
  await startManual(page);
  const filters = page.getByRole('group', { name: 'סינון לפי מחלקה' }).getByRole('button');
  const first = (await filters.nth(1).innerText()).trim();
  const second = (await filters.nth(2).innerText()).trim();
  await page.getByRole('button', { name: 'אפשרויות קנייה' }).click();
  await page.getByRole('button', { name: 'סדר מחלקות' }).click();
  await page.getByRole('button', { name: 'מעלה · ' + second }).click();
  await page.getByRole('button', { name: 'שמירת הסדר' }).click();
  await expect(filters.nth(1)).toHaveText(second);
  await expect(page.getByRole('button', { name: 'אפשרויות קנייה' })).toBeFocused();
  await page.reload();
  await expect(filters.nth(1)).toHaveText(second);
  await expect(filters.nth(2)).toHaveText(first);

  const breadMenu = page.getByRole('button', { name: 'פעולות עבור לחם ביתי' });
  await breadMenu.click();
  await page.getByRole('button', { name: 'שינוי מחלקה' }).click();
  await page.getByLabel('מחלקה', { exact: true }).selectOption('טרם סווג');
  await page.getByRole('button', { name: 'שמירת המחלקה' }).click();
  const reclassified = page.locator('.shopping-department').filter({ has: page.getByRole('heading', { name: 'טרם סווג' }) });
  await expect(reclassified.getByText('לחם ביתי', { exact: true })).toBeVisible();
  await expect(breadMenu).toBeFocused();

  await page.getByRole('button', { name: 'אפשרויות קנייה' }).click();
  const menu = page.getByRole('dialog', { name: 'אפשרויות בסניף' });
  await expect.poll(events).toEqual([]);
  await menu.getByRole('button', { name: 'שמירת המסך דולק' }).click();
  await menu.getByRole('button', { name: 'רטט קצר אחרי איסוף' }).click();
  await expect.poll(events).toEqual(['locked']);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'סימון איסוף: לחם ביתי' }).click();
  await expect(page.getByRole('button', { name: 'החזרה למדף: לחם ביתי' })).toBeVisible();
  await expect.poll(events).toEqual(['locked', 'vibrated']);
  await page.getByRole('link', { name: 'סיום בסניף', exact: true }).click();
  await expect.poll(events).toEqual(['locked', 'vibrated', 'released']);
});

test('SH-07 unclassified item moves without drag and survives offline reload without device APIs', async ({ page, context }) => {
  await page.addInitScript(() => {
    for (const key of ['wakeLock','vibrate']) Object.defineProperty(navigator,key,{value:undefined});
  });
  const button = (name:string) => page.getByRole('button',{name,exact:true});
  await page.goto('/add');
  await page.getByRole('textbox',{name:'מה צריך לקנות?'}).fill('לחם ביתי\nמטליות מטבח');
  await button('סקירת רשימת המוצרים').click();
  await button('הוספת 2 פריטים לרשימה').click();
  await expect(page.locator('.mz-item-row')).toHaveCount(2);
  await page.goto('/compare');
  await startManual(page);
  await button('אפשרויות קנייה').click();
  await expect(button('שמירת המסך דולק')).toHaveCount(0);
  await expect(button('רטט קצר אחרי איסוף')).toHaveCount(0);
  await page.keyboard.press('Escape');
  const menu = button('פעולות עבור מטליות מטבח');
  const section = (name:string) => page.locator('.shopping-department').filter({has:page.getByRole('heading',{name})});
  await expect(section('טרם סווג').getByText('מטליות מטבח',{exact:true})).toBeVisible();
  await menu.click();
  await button('שינוי מחלקה').click();
  await page.getByLabel('מחלקה',{exact:true}).selectOption('ניקיון וטואלטיקה');
  await button('שמירת המחלקה').click();
  await expect(menu).toBeFocused();
  await context.setOffline(true);
  await page.reload();
  await expect(section('ניקיון וטואלטיקה').getByText('מטליות מטבח',{exact:true})).toBeVisible();
  await expect(button('סימון איסוף: לחם ביתי')).toBeVisible();
  await button('סימון איסוף: מטליות מטבח').click();
  await expect(button('החזרה למדף: מטליות מטבח')).toBeVisible();
});
