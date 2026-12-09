import { expect, test } from '@playwright/test';

test('J08 a built app reloads a saved active guest visit while fully offline', async ({ page, context }) => {
  test.skip(!process.env.MEZOL_E2E_BUILD, 'Requires npm run build and the fixture-mode built preview.');
  await page.goto('/');
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.getByRole('textbox', { name: /מה חסר/ }).fill('לחם לנסיעה');
  await page.getByRole('button', { name: 'הוספת מוצר', exact: true }).click();
  await page.getByRole('link', { name: 'השוואת הקנייה', exact: true }).click();
  await page.getByRole('button', { name: 'קנייה מהרשימה ללא מחירון' }).click();
  await page.getByRole('checkbox', { name: 'להמשיך עם הצרכים הפתוחים' }).check();
  await page.getByRole('button', { name: 'אישור ותחילת קנייה' }).click();
  await page.getByRole('button', { name: 'סימון איסוף: לחם לנסיעה' }).click();
  await expect(page.getByRole('button', { name: 'החזרה למדף: לחם לנסיעה' })).toBeVisible();
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('button', { name: 'החזרה למדף: לחם לנסיעה' })).toHaveAttribute('aria-pressed', 'true');
  await page.goto('/');
  await expect(page.getByText('בקנייה עכשיו', { exact: true })).toBeVisible();
});

test('J08 signed-in shopping keeps verified scope across an offline reload and replays a pick', async ({ page, context }) => {
  test.skip(!process.env.MEZOL_E2E_BUILD || !process.env.MEZOL_E2E_AUTH, 'Requires the built preview and isolated Auth/Firestore emulators.');
  await page.goto('/account/sign-in');
  await page.getByRole('button', { name: 'יצירת חשבון חדש' }).click();
  await page.getByLabel('דוא״ל').fill('offline-' + crypto.randomUUID() + '@example.test');
  await page.getByLabel('סיסמה').fill(crypto.randomUUID());
  await page.getByRole('button', { name: 'יצירת חשבון', exact: true }).click();
  await expect(page).toHaveURL(/\/account$/);
  await page.goto('/');
  await page.getByRole('textbox', { name: /מה חסר/ }).fill('לחם בחשבון');
  await page.getByRole('button', { name: 'הוספת מוצר', exact: true }).click();
  await page.getByRole('link', { name: 'השוואת הקנייה', exact: true }).click();
  await page.getByRole('button', { name: 'קנייה מהרשימה ללא מחירון' }).click();
  await page.getByRole('checkbox', { name: 'להמשיך עם הצרכים הפתוחים' }).check();
  await page.getByRole('button', { name: 'אישור ותחילת קנייה' }).click();
  await expect(page.getByRole('button', { name: 'סימון איסוף: לחם בחשבון' })).toBeVisible();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await page.getByRole('button', { name: 'סימון איסוף: לחם בחשבון' }).click();
  await expect(page.getByRole('button', { name: 'החזרה למדף: לחם בחשבון' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'החזרה למדף: לחם בחשבון' })).toBeVisible();
  const acknowledgement = page.waitForResponse(response => response.url().endsWith('/api/purchases/v1/collect') && response.status() === 200);
  await context.setOffline(false);
  await acknowledgement;
  await expect(page.getByRole('button', { name: 'החזרה למדף: לחם בחשבון' })).toBeVisible();
});
