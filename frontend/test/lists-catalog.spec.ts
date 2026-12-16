import { expect, test } from '@playwright/test';
import { fixtureFile } from './fixture';

test('J02 Hebrew import preserves quantities, unresolved condition, edit and undo (MZ-01-05/06/07/08/10)', async ({ page }) => {
  await page.goto('/add');
  const input = page.getByRole('textbox', { name: 'מה צריך לקנות?' });
  await input.fill('2 חלב 3 אחוז, 6 ביצים, קולה אם יש מבצע');
  await page.getByRole('button', { name: 'סקירת רשימת המוצרים' }).click();
  await expect(page.getByRole('heading', { name: 'טיוטת פענוח' })).toBeVisible();
  await expect(page.getByText('רק אם יש מבצע מתאים')).toBeVisible();
  await page.getByRole('button', { name: 'הוספת 3 פריטים לרשימה' }).click();
  await expect(page.getByRole('button', { name: 'עריכת כמות ביצים' })).toHaveText('6 יח׳');
  await page.getByRole('button', { name: 'עריכת כמות ביצים' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: 'כמות' }).fill('4');
  await dialog.getByRole('button', { name: 'שמירת הפריט' }).click();
  await expect(page.getByRole('button', { name: 'עריכת כמות ביצים' })).toHaveText('4 יח׳');
  await page.getByRole('button', { name: 'ביטול השינוי' }).click();
  await expect(page.getByRole('button', { name: 'עריכת כמות ביצים' })).toHaveText('6 יח׳');
  await page.reload();
  await expect(page.getByRole('button', { name: 'עריכת כמות ביצים' })).toHaveText('6 יח׳');
  await page.getByRole('link', { name: 'לבחירה' }).click();
  await expect(page.getByText('הצורך מותנה, ונדרש מידע על המבצע לפני השוואה.')).toBeVisible();
});

test('J03 manual barcode distinguishes invalid, unknown and approved package (MZ-02-01/10/11)', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE, 'Requires the pinned local fixture map.');
  const fixture = await fixtureFile();
  await page.goto('/scan');
  const input = page.getByRole('textbox', { name: 'הזנת מספר ברקוד' });
  const submit = page.getByRole('button', { name: 'בדיקת הקוד' });
  await input.fill('12');
  await submit.click();
  await expect(page.getByText('הקוד לא תקין. בדקו את הספרות ונסו שוב.')).toBeVisible();
  await input.fill('1234567890128');
  await submit.click();
  await expect(page.getByText('הקוד לא נמצא בקטלוג.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'שמירת הקוד לבירור' })).toBeVisible();
  await input.fill(fixture.products.milk.gtin!);
  await submit.click();
  await expect(page.getByText('זוהה מוצר מדויק.')).toBeVisible();
  await page.getByRole('link', { name: 'פרטים', exact: true }).click();
  await expect(page.getByRole('heading', { name: fixture.products.milk.name })).toBeVisible();
  await expect(page.getByText('כיסוי 3 מתוך 3')).toBeVisible();
  await page.getByRole('button', { name: 'הגדלת כמות' }).click();
  await expect(page.locator('.mz-price-display')).toHaveText('₪12');
  await page.getByRole('button', { name: 'הוספה לרשימה (2 אריזות)' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'הוספה לרשימה', exact: true }).click();
  await expect(page.getByRole('button', { name: 'עריכת כמות ' + fixture.products.milk.name })).toHaveText('2 מארז');
});

test('J03 closing the scanner during denied camera access preserves manual entry (MZ-02-10)', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: async () => { throw new DOMException('Camera access denied', 'NotAllowedError'); },
    });
  });
  await page.goto('/scan');
  await page.getByRole('button', { name: 'הפעלת מצלמה' }).click();
  await expect(page.getByRole('textbox', { name: 'הזנת מספר ברקוד' })).toBeFocused();
  await expect(page.getByRole('alert')).toContainText('לא הצלחנו לפתוח את המצלמה');
});

test('J04 identical titles keep pack choices distinct and missing counts stay unknown', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE, 'Requires the paired fixture reader.');
  const code = '07290004131074';
  await page.route('**/api/serving/v1', async route => {
    if (route.request().postDataJSON().operation !== 'barcode') return route.continue();
    const products = ['4', '6', '0'].map(count => ({
      name: 'חלב 3%', id: count.repeat(32), gtin: code, weighted: false, manufacturer: 'הפריט בפיקוח',
      quantity_in_package: count, quantity: '1', quantity_unit: 'ליטר', identity_confidence: 'store_scoped',
      retailer_gln: '9900000000004', store_id: 'mezol:store:v1:9900000000004:1:1' + count
    }));
    const response = await route.fetch();
    const reply = await response.json();
    expect(reply.query_gtin).toBe(code);
    return route.fulfill({ response, json: { ...reply, lookup_state: 'ambiguous', products } });
  });
  await page.goto('/scan');
  const input = page.getByRole('textbox', { name: 'הזנת מספר ברקוד' });
  await input.fill(code);
  await page.getByRole('button', { name: 'בדיקת הקוד' }).click();
  const choices = page.getByRole('dialog', { name: 'בחירת אריזה' });
  await expect(choices.getByRole('radio')).toHaveCount(3);
  await expect(choices.getByRole('radio', { name: /4 פריטים במארז/ })).toBeVisible();
  await expect(choices.getByRole('radio', { name: /6 פריטים במארז/ })).toBeVisible();
  await expect(choices.getByRole('radio', { name: /סניף 10.*מספר הפריטים במארז לא ידוע/ })).toBeVisible();
  await expect(choices).not.toContainText('0 פריטים במארז');
  await expect(choices).not.toContainText('הפריט בפיקוח');
  await expect(choices.getByRole('button', { name: 'בדיקת האריזה שנבחרה' })).toBeDisabled();
  await choices.getByRole('button', { name: 'חזרה לברקוד' }).click();
  await expect(input).toHaveValue(code);
});

test('J02 saving a fixed list and composing a new purchase leaves its source unchanged (MZ-01-03/04/09)', async ({ page }) => {
  await page.goto('/lists');
  await page.getByRole('button', { name: 'רשימה חדשה' }).click();
  await page.getByRole('dialog').getByRole('textbox', { name: 'שם הרשימה' }).fill('רשימת שבת');
  await page.getByRole('dialog').getByRole('button', { name: 'שמירה', exact: true }).click();
  await page.getByRole('textbox', { name: 'הוספת פריט לרשימת שבת' }).fill('2 חלות');
  await page.getByRole('button', { name: 'הוספת מוצר' }).click();
  await expect(page.getByRole('button', { name: 'עריכת כמות חלות' })).toHaveText('2 יח׳');
  await page.getByRole('checkbox', { name: 'בחירת חלות' }).check();
  await page.getByRole('button', { name: 'הכנת קנייה מ־1 פריטים' }).click();
  await expect(page.getByRole('button', { name: 'השוואת הקנייה' })).toBeVisible();
  await page.getByRole('button', { name: 'עריכת כמות חלות' }).click();
  await page.getByRole('dialog').getByRole('textbox', { name: 'כמות' }).fill('3');
  await page.getByRole('button', { name: 'שמירת הפריט' }).click();
  await page.goto('/lists');
  await page.getByRole('link', { name: /רשימת שבת/ }).click();
  await expect(page.getByRole('button', { name: 'עריכת כמות חלות' })).toHaveText('2 יח׳');
});

test('J03 API outage preserves typed search and allows guest need persistence (MZ-02-04/05, MZ-05-03)', async ({ page }) => {
  await page.route('**/api/serving/v1', route => route.abort());
  await page.goto('/search');
  const input = page.getByRole('searchbox', { name: 'חיפוש לפי שם המוצר' });
  await input.fill('טונה במים');
  await input.press('Enter');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(input).toHaveValue('טונה במים');
  await page.getByRole('button', { name: 'הוספת טונה במים כצורך כללי' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'הוספת הצורך' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.goto('/list');
  await expect(page.getByRole('button', { name: 'עריכת כמות טונה במים' })).toHaveText('1 יח׳');
});

test('J03 real ZXing decodes a simulated EAN-13 camera frame and releases the stream (MZ-02-10)', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE, 'Requires the pinned local fixture map.');
  const fixture = await fixtureFile();
  const ean = fixture.products.milk.gtin!.slice(-13);
  await page.addInitScript(code => {
    const left = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
    const parities = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
    const inverse = (value: string) => value.replace(/[01]/g, bit => bit === '0' ? '1' : '0');
    const lhs = [...code.slice(1, 7)].map((digit, index) => {
      const symbol = left[Number(digit)];
      return parities[Number(code[0])][index] === 'L' ? symbol : [...inverse(symbol)].reverse().join('');
    }).join('');
    const rhs = [...code.slice(7)].map(digit => inverse(left[Number(digit)])).join('');
    const bits = '101' + lhs + '01010' + rhs + '101';
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      async value() {
        const canvas = document.createElement('canvas');
        canvas.width = 632;
        canvas.height = 240;
        const context = canvas.getContext('2d')!;
        function render() {
          context.fillStyle = '#fff';
          context.fillRect(0, 0, 632, 240);
          context.fillStyle = '#000';
          [...bits].forEach((bit, index) => {
            if (bit === '1') context.fillRect(78 + 5 * index, 16, 5, 204);
          });
        }
        render();
        const stream = canvas.captureStream(10);
        const interval = setInterval(() => {
          if (stream.getTracks().every(track => track.readyState === 'ended')) clearInterval(interval);
          else render();
        }, 100);
        return stream;
      },
    });
  }, ean);
  await page.goto('/scan');
  await page.getByRole('button', { name: 'הפעלת מצלמה' }).click();
  await expect(page.getByText('זוהה מוצר מדויק.')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'הזנת מספר ברקוד' })).toHaveValue(ean);
  expect(await page.locator('video').evaluate(video => (video as HTMLVideoElement).srcObject)).toBeNull();
});

test('Product price ranking excludes stale and missing offers while approved image failure falls back (MZ-02-02/11, MZ-03-01/03)', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE, 'Requires the pinned local fixture map.');
  const fixture = await fixtureFile();
  const milk = fixture.products.milk;
  await page.route('**/api/serving/v1', async route => {
    if (route.request().postDataJSON().operation !== 'basket') return route.continue();
    const response = await route.fetch();
    const data = await response.json();
    const cells = data.lines[0].stores;
    cells[fixture.stores['demo-c']].freshness.status = 'stale';
    Object.assign(cells[fixture.stores['demo-b']], { price_status: 'missing', price_cents: null, line_total_cents: null, comparable_unit_price: null, promotions: [] });
    await route.fulfill({ response, json: data });
  });
  await page.route('**/api/catalog/v1/images?*', route => route.fulfill({ json: {
    schema_version: 1,
    image: {
      kind: 'product', product_id: milk.product_id, gtin: milk.gtin, catalog_release_id: fixture.release_id,
      url: '/api/catalog/v1/images/unavailable-fixture-art.jpg', content_type: 'image/jpeg', attribution: 'בדיקת קריסת תמונה',
    },
    fallback: { kind: 'category', category: 'dairy-eggs' },
  } }));
  let attempts = 0;
  await page.route('**/api/catalog/v1/images/unavailable-fixture-art.jpg', route => {
    attempts += 1;
    return route.abort();
  });
  await page.goto('/product/' + milk.product_id);
  await expect(page.getByText('כיסוי 1 מתוך 3')).toBeVisible();
  await expect(page.locator('.mz-price-display')).toHaveText('₪7');
  await expect(page.getByText('מחיר ישן', { exact: true })).toBeVisible();
  await expect(page.getByText('אין מחיר', { exact: true })).toBeVisible();
  await expect.poll(() => attempts).toBe(1);
  await expect(page.locator('.mz-product-hero-thumb .icon')).toBeVisible();
});

test('J03 repeated exact query uses an explicitly labeled release-matched cache (MZ-02-04, MZ-05-03)', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE, 'Requires the pinned local fixture map.');
  await page.goto('/search');
  const query = page.getByRole('searchbox', { name: 'חיפוש לפי שם המוצר' });
  await query.fill('חלב');
  await query.press('Enter');
  await expect(page.getByRole('heading', { name: 'תוצאות בקטלוג' })).toBeVisible();
  await page.route('**/api/serving/v1', route => route.abort());
  await query.press('Enter');
  await expect(page.getByText(/מוצגות תוצאות שמורות/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'תוצאות בקטלוג' })).toBeVisible();
});

test('J02 Sally Copy imports unchecked lines without reopening collected items (MZ-01-06)', async ({ page }) => {
  await page.goto('/add');
  await page.getByRole('textbox', { name: 'מה צריך לקנות?' }).fill('2 חלות\n~קוטג׳~\nמלפפונים');
  await page.getByRole('checkbox', { name: 'הטקסט הועתק מסאלי' }).check();
  await page.getByRole('button', { name: 'סקירת רשימת המוצרים' }).click();
  await page.getByRole('button', { name: 'הוספת 2 פריטים לרשימה' }).click();
  await expect(page.getByRole('button', { name: 'עריכת כמות חלות' })).toHaveText('2 יח׳');
  await expect(page.getByRole('button', { name: 'עריכת כמות מלפפונים' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'עריכת כמות קוטג׳' })).toHaveCount(0);
});

test('branch price history pages stay within the selected release and stores', async ({ page }) => {
  test.skip(!process.env.MEZOL_E2E_FIXTURE_FILE, 'Requires the pinned local fixture map.');
  const fixture = await fixtureFile();
  let calls = 0;
  await page.route('**/api/serving/v1', async route => {
    const request = route.request().postDataJSON();
    if (request.operation !== 'history') return route.continue();
    const response = await route.fetch({ postData: { ...request, cursor: undefined } });
    const value = await response.json();
    calls++;
    expect(request.cursor).toBe(calls === 2 ? 'next' : undefined);
    await route.fulfill({ response, json: { ...value, history_input_loaded: calls !== 5, history_coverage: { [request.store_ids[0]]: calls === 5 ? 'not_loaded' : 'export_available' },
      release_id: calls === 3 ? 'a'.repeat(64) : value.release_id,
      has_more: calls === 1, next_cursor: calls === 1 ? 'next' : null,
      events: [{ store_id: calls === 4 ? 'outside' : request.store_ids[0], observed_at: calls === 2 ? '2026-12-08T12:00:00Z' : '2026-12-01T12:00:00Z',
        before_cents: 100, after_cents: 1100 + calls, same_basis: calls !== 2 }] } });
  });
  await page.goto('/scan');
  await page.getByRole('textbox', { name: 'הזנת מספר ברקוד' }).fill(fixture.products.milk.gtin!);
  await page.getByRole('button', { name: 'בדיקת הקוד' }).click();
  await page.getByRole('link', { name: 'פרטים', exact: true }).click();
  const history = page.getByRole('button', { name: 'היסטוריית מחיר' });
  await history.click();
  await page.getByRole('button', { name: 'טעינת מחירים נוספים' }).click();
  await expect(page.locator('.mz-hairline').getByText(/11\.01/)).toBeVisible();
  await expect(page.locator('.mz-hairline').getByText(/11\.02/)).toBeVisible();
  await expect(page.getByText(/עלייה של/)).toHaveCount(1);
  await expect(page.getByText(/עלייה של/)).toContainText('10.01');
  await expect(page.getByText('אין בסיס להשוואה לתצפית הקודמת')).toBeVisible();
  const graph = page.getByRole('img',{name:/תצפיות מחיר לפי זמן/});
  await expect(graph.locator('circle')).toHaveCount(2);
  await page.getByLabel('מתאריך',{exact:true}).fill('2026-12-05');
  await expect(graph.locator('circle')).toHaveCount(1);
  await expect(page.locator('.mz-hairline').getByText(/11\.01/)).toHaveCount(0);
  for (const rejected of [3, 4]) {
    await history.click();
    await expect(page.getByText('המחירון או הסניפים השתנו. רעננו את פרטי המוצר.')).toBeVisible();
    await expect(page.locator('.mz-hairline').getByText(/11\.0[1-4]/)).toHaveCount(0);
    expect(calls).toBe(rejected);
  }
  await history.click();
  await expect(page.getByText('היסטוריית המחירים אינה זמינה בתחום הזה.')).toBeVisible();
  await expect(graph).toHaveCount(0);
  await expect(history).toBeEnabled();
  await expect(page.locator('.mz-price-summary')).toBeVisible();
});

test('J02 a failed catalog lookup keeps unknown pasted needs and quantities after reload', async ({ page }) => {
  await page.route('**/api/serving/v1', route => route.abort());
  await page.goto('/add');
  const draft = '2 שמן זית, 3 תבלינזול';
  const input = page.getByRole('textbox', { name: 'מה צריך לקנות?' });
  await input.fill(draft);
  await page.getByRole('button', { name: 'סקירת רשימת המוצרים' }).click();
  await expect(input).toHaveValue(draft);
  await page.getByRole('button', { name: 'הוספת 2 פריטים לרשימה' }).click();
  await expect(page.getByRole('button', { name: 'עריכת כמות תבלינזול' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'עריכת כמות תבלינזול' })).toHaveText('3 יח׳');
  await expect(page.getByRole('button', { name: 'עריכת כמות שמן זית' })).toHaveText('2 יח׳');
});
