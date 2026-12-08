# מפת מסלולי הפיתוח של MeZol

נכון ל־8 בדצמבר 2026, ענף `pilot` מרכז את קוד האפליקציה והעיצוב. בשני מאגרי הפידים אפשר לפתוח כל בקשת מיזוג, לעבור ללשונית **Commits** ולראות מה השתנה. בקשות המיזוג המקושרות בטבלה פתוחות כטיוטות.

| מסלול | מה נשמר | קוד ובקשות מיזוג |
|---|---|---|
| A · איכות הנתונים | כיסוי ארצי, זיהוי סניפים וחוזי איכות | [מנוע המחירים #3](https://github.com/MeniViner/mezol-retailer-prices/pull/3) |
| B · איסוף | איתור מחירונים, הגבלת ניסיונות חוזרים ומקורות גיבוי | [מנוע המחירים #4](https://github.com/MeniViner/mezol-retailer-prices/pull/4) · [אשקלון #2](https://github.com/MeniViner/mezol-ashkelon-feed/pull/2) |
| C · עיבוד | קליטת עדכונים חלקיים ושמירת היסטוריית שינויים | [מנוע המחירים #2](https://github.com/MeniViner/mezol-retailer-prices/pull/2) |
| D · אחסון | אחסון אובייקטים מבודד לגרסאות הפיילוט | [מנוע המחירים #1](https://github.com/MeniViner/mezol-retailer-prices/pull/1) |
| E · אמינות | תזמור איסוף, התאוששות ואימות גרסה | [מנוע המחירים #5](https://github.com/MeniViner/mezol-retailer-prices/pull/5) · [אשקלון #3](https://github.com/MeniViner/mezol-ashkelon-feed/pull/3) |
| F · חיפוש והשוואה | חיפוש מוצרים והשוואת מחירים אזורית | [מנוע המחירים #6](https://github.com/MeniViner/mezol-retailer-prices/pull/6) |
| G · אפליקציית הקניות | חיבור מנוע המחירים לרשימת משק הבית | [קומיט השילוב באפליקציה](https://github.com/MeniViner/mezol/commit/ffb210fe399c569ddbacbdfedf6e2c977194a215) |
| H · שילוב ובדיקות | שילוב האיסוף וההגשה, בדיקות עומס וסנכרון משק הבית | [מנוע המחירים #7](https://github.com/MeniViner/mezol-retailer-prices/pull/7) · [אשקלון #4](https://github.com/MeniViner/mezol-ashkelon-feed/pull/4) · [קומיט הבדיקות באפליקציה](https://github.com/MeniViner/mezol/commit/6594b36095088dea7394f23327c21cbe916f50bb) |

## המשך העבודה בפיילוט

| נושא | מימוש |
|---|---|
| כיסוי ומחירי משקל | [תיקוני איסוף וכיסוי #9](https://github.com/MeniViner/mezol-retailer-prices/pull/9) |
| מבצעים | [עיבוד בפיד #8](https://github.com/MeniViner/mezol-retailer-prices/pull/8) · [הצגה באפליקציה](https://github.com/MeniViner/mezol/commit/5cbc0a8c3b4e09e641dd0e60c897de3a129ffbad) |
| פיילוט צל | [הרצת התצפיות #10](https://github.com/MeniViner/mezol-retailer-prices/pull/10) · [תוכנית המדידה ותוצאות הפתיחה](pilot/2026-12-08/README.md) |
| חשבונות וסנכרון | [תרחישי Firebase לשני משתמשי בדיקה ולעריכה ללא חיבור](../test/firebase-sync/README.md) |
| עיצוב | [קומיט מסכי הקניות והניהול](https://github.com/MeniViner/mezol/commit/7430fc272d4486d103a4142e280327d232df1fc7) · [מקור Open Design, אבטיפוס ותצוגות](../design/pilot-completion-2026-12-08/) |
