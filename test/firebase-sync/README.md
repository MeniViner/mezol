# בדיקת סנכרון Firebase

הבדיקה מפעילה את לקוח MeZol מול פרויקט `me-zol` עם שני משתמשים זמניים ופרופילי Chromium מבודדים. הרשאת הניהול משמשת להקמה ולניקוי. הקריאות והכתיבות של האפליקציה משתמשות בהרשאות המשתמש המחובר. נבדקים סנכרון רשימה וקבלה, בידוד חשבונות ויציאה. במצב המורחב נערכים גם ניתוק, סגירת לשונית, התנגשות בכמות, בחירה במסך החשבון וחילופי משתמשים.

להרצה נדרשים Python, דפדפן Chromium והרשאות ניהול למשתמש שכבר מחובר ב־Google Cloud CLI לפרויקט. אפשר לקבוע `MEZOL_CHROME_PATH` עבור Chrome מותקן. סביבת Python זמנית ניתנת להקמה כך.

```sh
python3 -m venv /tmp/mezol-sync-venv
/tmp/mezol-sync-venv/bin/pip install -r test/firebase-sync/requirements.txt
/tmp/mezol-sync-venv/bin/python -m playwright install chromium
/tmp/mezol-sync-venv/bin/python test/firebase-sync/firebase_sync_smoke.py --help
```

הדגל `--run-live` מפעיל את הבדיקה החיה ויוצר את חשבונות הבדיקה. `MEZOL_QA_EXTENDED=1` מוסיף את תרחישי ממשק הקניות.

```sh
MEZOL_QA_EXTENDED=1 /tmp/mezol-sync-venv/bin/python test/firebase-sync/firebase_sync_smoke.py --run-live
```

הסיכום המקומי נכתב בתיקיית `~/.local/state/mezol-qa/runtime`. אפשר לבחור תיקיית מצב באמצעות `MEZOL_QA_STATE_DIR`. לאחר ההרצה מופיעים בסיכום תוצאות הניקוי ומספר המשתמשים והמסמכים שנמחקו.
