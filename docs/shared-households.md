# משק בית משותף

ב־Firestore יש מרחב משותף נפרד לכל בית. משתמש יכול להחזיק רשימה אישית ולהצטרף למספר בתים. הפיילוט מממש רשימת צרכים משותפת אחת לכל בית ומספר קניות עם קונה מוקצה. מיקום המחירים והקבלות הפרטיות נפרד מנתיבי השיתוף.

| נתיב מתחת ל־`sharedHouseholds/{homeId}` | תוכן והרשאה |
|---|---|
| מסמך הבית | היוצר שומר `ownerUid` ו־`name`. הבעלים והחברים שאישרו הזמנה יכולים לקרוא אותו לפי מזהה. רק הבעלים יכול לשנות את שם הבית. |
| `members/{uid}` | הבעלים יוצר הזמנה ל־UID ידוע רק עם `state: invited`, תפקיד `member` או `viewer`, חותמת `issuedAt` של השרת ומועד `expiresAt` עתידי. המוזמן קורא את ההזמנה ומאשר בעצמו לפני הפקיעה. הבעלים יכול לבטל הזמנה או להסיר חבר. החבר יכול לעזוב. רק הבעלים יכול לקרוא את רשימת החברים. |
| `needs/{needId}` | בעלים וחבר מלא מוסיפים צורך עם `name`, ‏`quantity`, ‏`unit` ו־`addedBy`. מבצע הפעולה מזוהה לפי Firebase. מקור הצורך נשמר בעת איסוף ובסיום. תפקיד הצופה מאפשר קריאה של רשימת הצרכים המשותפת. |
| `trips/{tripId}` | הבעלים מקצה קונה. המסמך מכיל `shopperUid`, ‏`shopperGrant`, ‏`revision` ו־`closed`. בחירת חבר משתמשת בחותמת `issuedAt` של החברות הפעילה. בהקצאה לעצמו הבעלים מעביר `null`. הבעלים יכול להחליף קונה. לקונה הפעיל ולבעלים יש הרשאה לסיים את הקנייה. |
| `trips/{tripId}/picks/{needId}` | הקונה המוקצה רושם כמות מצטברת לצורך קיים. כל חבר מלא יכול לקרוא התקדמות. אין גישה לצופה. בהזמנה של שלוש אריזות אפשר לאסוף אפס עד שלוש. בצורך במשקל אפשר להזין את המשקל שנמדד בגרמים, גם כשהוא גבוה מהמשקל המבוקש. |

## הזמנה ופעולת איסוף

הדוגמה משתמשת ב־Firebase Web SDK המודולרי, ב־`db` של האפליקציה ובמשתמש המחובר. מסך הבעלים מייצר מזהה בית אקראי. המוזמן מקבל קישור עם מזהה הבית ומתחבר לזהות שאליה הופנתה ההזמנה. הקישור מאפשר להגיע למסמך ההזמנה של המשתמש המחובר.

```js
// Run in the owner's session.
const home = doc(db, "sharedHouseholds", homeId);
await setDoc(home, {ownerUid: owner.uid, name: "הבית שלנו"});
const target = doc(home, "members", invitedUid);
await setDoc(target, {
  role: "member", state: "invited",
  issuedAt: serverTimestamp(), expiresAt: Timestamp.fromDate(expiryChosenByOwner)
});

// Run in the recipient's session, keep the exact Timestamp from the server.
const grant = doc(db, "sharedHouseholds", homeId, "members", signedInUser.uid);
const invitation = (await getDocFromServer(grant)).data();
await updateDoc(grant, {state: "active", acceptedGrantAt: invitation.issuedAt});
```

לכל הוספה לרשימה שומרים מזהה צורך קבוע. ניסיון חוזר משתמש באותו מזהה ובאותו תוכן. צילום הרשימה של חבר מלא נגיש באמצעות `getDocs(query(collection(home, "needs"), limit(50)))` או `onSnapshot`. השרת אוכף את ההרשאות גם בבקשת REST ישירה.

```js
// Run in the assigned shopper's session.
const pick = doc(db, "sharedHouseholds", homeId, "trips", tripId, "picks", needId);
await setDoc(pick, {
  pickedBy: signedInUser.uid, quantity: 2,
  tripRevision: observedTripRevision,
  revision: observedPickRevision + 1, operationId: recordedOperationId
});
```

הגרסה הראשונה של כל קנייה ושל כל שורת איסוף היא 1. ניתן לשלוח שוב את אותה פעולת איסוף בלי להגדיל את הכמות. שתי פקודות שונות המבוססות על אותה גרסת שורה מתנגשות. אחת מתקבלת והשנייה נדחית. במקרה דחייה יש לטעון מחדש מהשרת את החברות, ההקצאה ושורת האיסוף. ממשק הרשת צריך להציג את השינוי של הקונה האחר ולאפשר הכרעה מפורשת. תור אופליין צריך לשמור את מזהה הפעולה, הכמות המוחלטת ושתי הגרסאות המקוריות עד לאישור השרת.

מחיקת מסמך החברות מבטלת קריאות וכתיבות חדשות של המשתמש בבית. הצטרפות מחודשת יוצרת חותמת הנפקה חדשה. אישור ישן והקצאת קונה ישנה אינם מקנים הרשאת איסוף. נתוני שימוש קודמים עשויים להישאר במטמון המכשיר. לממשק יש עדיין עבודת ניקוי מטמון והצגת שלילת הרשאה אחרי חידוש הקשר.

## אימות מקומי

```sh
firebase emulators:exec --only firestore,auth --project demo-mezol-household --config firebase.shared-emulator.json 'node --test test/shared-household-emulator.mjs'
```

נדרשים Firebase CLI ו־Java מתאימה לאמולטור Firestore. התצורה משתמשת ב־loopback ובמזהה פרויקט הדגמה. הבדיקה פותחת שלושה חשבונות Firebase זמניים ומשתמשת באסימונים שהונפקו להם בפניות REST ישירות ל־Firestore. היא מכסה הזמנה שפגה, צופה, פרטיות הרשימה האישית, הוספה בזמן קנייה, שתי פקודות מקבילות, ביטול חברות, הצטרפות מחדש וסגירת קנייה.

הקמת התשתית המארחת, שליחת הזמנות למשתמשים, הרשאה נפרדת לכל רשימת מקור, קניות מקבילות עם כמה קונים, מחיקה מדורגת של בית ובדיקת ניתוק בשני טלפונים נשארו פתוחות. סגירת הקנייה המשותפת נועלת את סימוני האיסוף. שמירת קבלה וסכום ששולם נעשית בשירות הרכישות ומצריכה חיבור בין שני הממשקים.
