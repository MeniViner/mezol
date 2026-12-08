// Read-only projection of the 8 December 2026 integration-h measurements and runbook.
// The sample and contract have distinct denominators. Neither is a current service reading.
const reportViews = {
  overview: "תמונת מצב",
  feeds: "מקורות הדגימה",
  release: "גרסה ושחזור",
  gates: "תנאים לפתיחת הפיילוט",
};

function reportRow(title, detail) {
  return '<div class="ph-row"><dt>' + title + '</dt><dd>' + detail + '</dd></div>';
}

function overview() {
  return '<section class="ph-highlight"><div><h2>כשירות מקורות המחיר</h2>' +
    '<p>מקורות שהחזירו קובץ כשיר בדגימה ישירה, קובץ אחד לכל מקור.</p></div>' +
    '<strong><bdi>26 / 33</bdi></strong></section>' +
    '<h2>מה הגיע עד מסך הקנייה?</h2><dl>' +
    reportRow("גוד פארם · ביאליק 64, רמת גן", 'במחירון הסניף נקראו 3,255 שורות. שתי אריזות סכיני גילוח של ג׳ילט תומחרו ב־20 ₪. זו בדיקת מחיר מדף שפורסם.') +
    reportRow("סל הבדיקה של המנוע", "20 מוצרים בארבעה סניפים. התקבל מחיר ב־52 מתוך 80 תאים. ל־28 תאים חסר מחיר.") +
    reportRow("טריות לפי האינדקסים", "מתוך 2,278 קובצי סניף מדווחים, ל־18 הייתה חותמת מקור ישנה מ־48 שעות. היקף הסניפים הפיזיים עדיין בבדיקה.") +
    '</dl>';
}

function feeds() {
  return '<h2>שבעת המקורות שדורשים בדיקה</h2><p>בדגימה ב־8 בדצמבר בשעה 00:40 לפי שעון ישראל, 26 מבין 33 מקורות סיפקו קובץ כשיר.</p>' +
    '<details class="ph-detail" open><summary>קובץ מחירון מלא חסר ברשימה · 3 מקורות</summary><p>ויקטורי, מחסני השוק ואושר עד. יש לבדוק את שעת הפרסום ולהשוות לרשימה הבאה של הרשת.</p></details>' +
    '<details class="ph-detail"><summary>חסרה הגדרת משקל · 3 מקורות</summary><p><bdi>KT</bdi>, וולט וסיטי מרקט. הקובץ התקבל, אך בסיס המשקל הנדרש לתמחור טרם הוכרע.</p></details>' +
    '<details class="ph-detail"><summary>קריאת הרשימה חרגה מהזמן · מקור אחד</summary><p>ח. כהן. הבדיקה הסתיימה לפני שהתקבלה רשימת הקבצים. נדרשת דגימה נוספת.</p></details>' +
    '<h2>חותמות הקבצים באינדקס</h2><dl>' +
    reportRow("עדכניים", "1,693") + reportRow("מתיישנים", "567") + reportRow("מעל 48 שעות", "18") +
    '</dl><p>הספירה מבוססת על חותמות האינדקס. הורדה חוזרת של כלל הקבצים ואימות זהות הסניפים עדיין נדרשים.</p>';
}

function release(preview) {
  return '<section class="ph-reader"><h2>המחירון הזמין לקורא</h2><p>' +
    (preview ? "אפשר לפתוח את תגובת המדריך השמורה מתרגיל גוד פארם." : "בדיקה ידנית קוראת את מדריך המחירים באותו מקור של הקונסולה.") +
    '</p><button type="button" data-directory-read>' + (preview ? "הצגת תגובת H לדוגמה" : "בדיקת המדריך כעת") +
    '</button><div data-directory-result role="status"></div></section>' +
    '<h2>החלפה ושחזור בתרגיל מקומי</h2><p>המזהים מתייחסים לתרגיל של H.</p>' +
    '<dl>' + reportRow("גרסת המקור", '<code dir="ltr">86fd2b41ce77</code> · שרשרת גוד פארם') +
    reportRow("גרסת התרגיל", '<code dir="ltr">50d1f4a27318</code> · פרסום מקומי נוסף') +
    reportRow("אחרי השחזור", '<code dir="ltr">86fd2b41ce77</code> · אומתה חזרה לגרסת המקור') +
    '</dl><details class="ph-detail"><summary>מה צריך לוודא בהחלפת גרסה?</summary>' +
    '<p>הקורא והמפרסם צריכים לעבור לאותה גרסה. אצל הקונה יש להציג שורות שדורשות אישור אריזה מחדש. הרשימה והכמויות נשמרות במכשיר.</p>' +
    '<p>בתרגיל, עצירת האחסון חסמה קריאות חדשות. תשובות שכבר במטמון מחייבות טיפול גם בדגל המוצר ובתהליך הקורא.</p></details>';
}

function gates() {
  return '<h2>מוכנות לשלב הצל המקומי</h2><p>החלטת H מאפשרת להתחיל שלב צל מבוקר. פתיחה לקהל ממתינה לראיות נוספות.</p>' +
    '<dl>' + reportRow("תצפית לאורך זמן", "נדרשת סדרה מלאה של 14 ימי צל. הדוח כולל דגימה נקודתית.") +
    reportRow("זהות ופרסום", "נדרשים חיבור המנוע באותו מקור, החלפת גרסה אטומית ובדיקת שחזור בסביבת היעד.") +
    reportRow("משק בית", "סנכרון מקומי נבדק עם מתאם מדומה. נדרשת קנייה עם שני חשבונות ושני מכשירים.") +
    reportRow("זכאות למבצעים", "נדרש חוזה לסל מזכה ולכפל מבצעים, כולל הוכחה שתנאי ההטבה מתקיימים.") +
    reportRow("עומס ותקציב", "מתוך 64 בקשות בו־זמנית התקבלו 8 ונדחו 56. הבקשה הבאה הצליחה. קיבולת ועלות ארציות טרם נמדדו.") +
    '</dl>';
}

export function pilotReport(view = "overview", prefix = "#pilot?view=", preview = false) {
  const renderers = { overview, feeds, release: () => release(preview), gates };
  const key = Object.hasOwn(renderers, view) ? view : "overview";
  const links = Object.entries(reportViews).map(([id, label]) =>
    '<a href="' + prefix + id + '"' + (key === id ? ' aria-current="page"' : '') + '>' + label + '</a>');
  return '<article class="ph-report" data-pilot-report="' + key + '">' +
    '<header><p class="ph-date">דוח H · <time datetime="2026-12-08">8 בדצמבר 2026</time> · צילום מצב מקומי</p>' +
    '<h1 tabindex="-1">בריאות פיילוט המחירים</h1></header>' +
    '<nav aria-label="פרקי דוח הפיילוט">' + links.join("") + '</nav>' + renderers[key]() + '</article>';
}

async function fetchDirectory() {
  const response = await fetch("/api/serving/v1", { method: "POST", mode: "same-origin",
    credentials: "omit", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(8000), headers: { "content-type": "application/json" },
    body: JSON.stringify({ operation: "directory" }) });
  if (!response.ok) throw Error("Directory unavailable");
  return response.json();
}

export async function inspectPilotDirectory(button, read = fetchDirectory, checkedAt = () => new Date()) {
  const output = button.parentElement.querySelector("[data-directory-result]");
  button.disabled = true;
  output.textContent = "קוראים את מדריך המחירים…";
  try {
    const data = await read();
    if (data.schema_version !== 1 || !Number.isFinite(Date.parse(data.generated_at)) ||
        !data.stores || typeof data.stores !== "object" || Array.isArray(data.stores)) throw Error("Invalid directory");
    const stores = Object.values(data.stores);
    const formatter = new Intl.DateTimeFormat("he-IL", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Jerusalem" });
    const rows = [
      ["מועד הבדיקה", formatter.format(checkedAt()) + " · שעון ישראל"],
      ["מועד בניית המדריך", formatter.format(new Date(data.generated_at))],
      ["מזהה הפרסום", data.release_id || "המדריך מזוהה לפי מועד הבנייה"],
      ["רשומות סניף במדריך שהתקבל", stores.length],
      ["רשומות שסומנו עם מחירון זמין", stores.filter((s) => s.price_coverage === "available").length],
      ["זהויות לא מוכרעות שהוחרגו", Number.isInteger(data.unresolved_count) ? data.unresolved_count : "לא דווח"],
    ];
    const list = document.createElement("dl");
    for (const [label, value] of rows) {
      const row = document.createElement("div"), dt = document.createElement("dt"), dd = document.createElement("dd");
      row.className = "ph-row";
      dt.textContent = label;
      dd.textContent = String(value);
      dd.dir = "auto";
      row.append(dt, dd); list.append(row);
    }
    output.replaceChildren(list);
  } catch {
    output.textContent = "אין תשובת מדריך תקינה מהכתובת הזו. אפשר לנסות שוב. נתוני דוח H מוצגים בהמשך.";
  } finally { button.disabled = false; }
}
