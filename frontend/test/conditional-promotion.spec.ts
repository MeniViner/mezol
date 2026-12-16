import { expect, test } from '@playwright/test';

test('PE-T19 conditional cola stays outside shopping until the shopper confirms a change', async ({page}) => {
  const button = (name:string) => page.getByRole('button',{name,exact:true});
  await page.goto('/add');
  await page.getByRole('textbox',{name:'מה צריך לקנות?'}).fill('לחם ביתי, קולה אם יש מבצע');
  await button('סקירת רשימת המוצרים').click();
  await expect(page.getByText('רק אם יש מבצע מתאים')).toBeVisible();
  await button('הוספת 2 פריטים לרשימה').click();
  await expect(button('עריכת כמות קולה')).toBeVisible();
  await page.goto('/compare');
  await expect(page.getByText(/צרכים מותנים מחוץ לתוכנית · קולה/)).toBeVisible();
  await expect(page.getByText(/· 1 צרכים/)).toBeVisible();
  await page.getByRole('link',{name:'בדיקת התנאים'}).click();
  await expect(page.getByText(/הצורך מותנה/)).toBeVisible();
  await button('התנאי לא מתקיים').click();
  await expect(page.getByText(/התנאי נדחה או אינו מתקיים/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/התנאי נדחה או אינו מתקיים/)).toBeVisible();
  await button('בדקתי שהתנאי מתקיים').click();
  await button('ביטול').click();
  await expect(page.getByText(/התנאי נדחה או אינו מתקיים/)).toBeVisible();
  await button('בדקתי שהתנאי מתקיים').click();
  await button('אישור הסרת התנאי').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.goto('/compare');
  await expect(page.getByText(/· 2 צרכים/)).toBeVisible();
  await expect(page.getByText(/צרכים מותנים מחוץ לתוכנית/)).toHaveCount(0);
});

test('unverified promotion never becomes a mandatory pick in an offline list-only visit', async ({page,context}) => {
  const button = (name:string) => page.getByRole('button',{name,exact:true});
  await page.goto('/add');
  await page.getByRole('textbox',{name:'מה צריך לקנות?'}).fill('לחם ביתי, קולה אם יש מבצע');
  await button('סקירת רשימת המוצרים').click();
  await button('הוספת 2 פריטים לרשימה').click();
  await expect(button('עריכת כמות קולה')).toBeVisible();
  await page.goto('/');
  await expect(page.getByRole('link',{name:/צרכים מותנים מחוץ לתוכנית/})).toBeVisible();
  await page.goto('/compare');
  await button('קנייה מהרשימה ללא מחירון').click();
  await page.getByRole('checkbox',{name:'להמשיך עם הצרכים הפתוחים'}).check();
  await button('אישור ותחילת קנייה').click();
  await expect(button('סימון איסוף: לחם ביתי')).toBeVisible();
  await context.setOffline(true);
  await page.reload();
  await expect(button('סימון איסוף: לחם ביתי')).toBeVisible();
  await expect(button('סימון איסוף: קולה')).toHaveCount(0);
  await expect(page.locator('.shopping-progress')).toContainText('נאספו 0 מתוך 1');
});

test('conditional product checks each branch without accepting an unknown club or applying a discount', async ({page}) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE);
  const click = (name:string) => page.getByRole('button',{name,exact:true}).click();
  await page.route('**/api/serving/v1',async route=>{
    if (route.request().postDataJSON().operation !== 'basket') return route.continue();
    const response=await route.fetch(), data=await response.json();
    data.at = new Date(Date.now()-1000).toISOString();
    for (const [index,cell] of Object.values(data.lines[0].stores).entries()) {
      const promo = {id:'fixture', starts_at:new Date(Date.now()-60000).toISOString(),
        ends_at:new Date(Date.now()+60000).toISOString(), club_id:index===1?'club-9':'0',
        eligibility:index===1?'club_quote':'eligible', offer_total_cents:500};
      Object.assign(cell as object,{promotion_freshness:{status:'fresh'},
        promotion_status:index===2?'no_linked_offers':'offers_present',promotions:index===2?[]:[promo]});
    }
    await route.fulfill({response,json:data});
  });
  await page.goto('/add');
  await page.getByRole('textbox',{name:'מה צריך לקנות?'}).fill('חלב אם יש מבצע');
  await click('סקירת רשימת המוצרים');
  await page.getByRole('button',{name:/הוספת 1/}).click();
  await page.getByRole('link',{name:'לבחירה'}).click();
  await page.getByRole('link',{name:'בדיקת מבצעים בסניפים'}).click();
  await page.getByRole('link',{name:'בחירת חלב 3% ליטר'}).click();
  for (const name of ['התנאי מתקיים לכמות שנבחרה','אין מבצע מתאים לכמות שנבחרה','אין אימות לתנאי המבצע'])
    await expect(page.getByText(name,{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:/בחירת המוצר וכמות/})).toBeDisabled();
  await page.getByRole('link',{name:'חזרה לבדיקת התנאי'}).click();
  await expect(page.getByText(/הצורך מותנה/)).toBeVisible();
});
