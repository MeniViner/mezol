const screens = {
  split: "סניף אחד או פיצול",
  match: "בחירת מוצר לבקשה",
  version: "המחירון התחלף",
  club: "מועדון ותנאי מבצע",
  coverage: "מחיר חסר או ישן",
  offline: "הרשימה ללא חיבור",
};
const storageKey = "mezol:design:pilot-completion:2026-12-08";
const products = [
  { key: "blue2", name: "ג׳ילט בלו 2 פלוס", pack: "חמישה סכיני גילוח חד־פעמיים", gtin: "3014260283254", amount: "20.00", each: "10.00" },
  { key: "blue3", name: "ג׳ילט בלו 3", pack: "שלושה סכיני גילוח חד־פעמיים", gtin: "7702018489619", amount: "29.80", each: "14.90" },
];
const state = { mode: "split", travel: false, club: false, store: "7",
  linked: "", substituteFor: "", releasePending: false, drafts: [], disconnected: true };
let stored = true;
try {
  const saved = JSON.parse(localStorage.getItem(storageKey) || "{}");
  for (const key of ["travel", "club", "releasePending", "disconnected"]) {
    if (typeof saved?.[key] === "boolean") state[key] = saved[key];
  }
  if (["split","single"].includes(saved?.mode)) state.mode = saved.mode;
  if (products.some((p) => p.key === saved?.linked)) state.linked = saved.linked;
  if (products.some((p) => p.key === saved?.substituteFor)) state.substituteFor = saved.substituteFor;
  if (Array.isArray(saved?.drafts)) state.drafts = saved.drafts.filter((s) => typeof s === "string").map((s) => s.slice(0, 100));
} catch { stored = false; }
let current = "", candidate = "", words = "", versionMatch = false;
const main = document.getElementById("content");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const cash = (value) => '<bdi class="num" dir="ltr">₪' + value + '</bdi>';
const heading = (eye, title, sub) => '<header class="screen-intro"><p class="eyeline">' + eye + '</p><h1 tabindex="-1">' + title + '</h1><p class="intro">' + sub + '</p></header>';
const line = (label, amount, sub = "") => '<div class="line"><dt>' + label + (sub ? "<span>" + sub + "</span>" : "") + "</dt><dd>" + amount + "</dd></div>";
const action = (key, label, primary = false) => '<button type="button" class="button' + (primary ? ' primary' : '') + '" data-action="' + key + '">' + label + '</button>';
const choice = (key, label, selected) => '<button type="button" data-action="' + key + '" aria-pressed="' + selected + '">' + label + '</button>';
const sample = (label) => '<p class="source-note">' + label + '</p>';
const group = (label, html) => '<div class="choice" role="group" aria-label="' + label + '">' + html + '</div>';
function persist() {
  try { localStorage.setItem(storageKey, JSON.stringify(state)); stored = true; }
  catch { stored = false; }
}
function say(message) { document.getElementById("announce").textContent = message; }
function splitScreen() {
  const split = state.mode === "split";
  const total = split ? (state.travel ? "52.80" : "49.80") : "51.80";
  return heading("רשימת הקנייה · אשקלון", "איפה כדאי לקנות?", "שני מוצרים, שני סניפי ויקטורי שבחרתם. אפשר לראות מה משתנה כשמוסיפים עצירה.") +
    group("מסלול הקנייה", choice("single", "סניף אחד", !split) + choice("split", "פיצול", split)) +
    '<section class="basket-card"><div><h2>' + (split ? "הסל המפוצל" : "הסל בסניף ברנע") + '</h2><p>2 מתוך 2 מוצרים · ' +
    (split ? "כולל עלות עצירה" : "עצירה אחת") + '</p></div><strong>' + cash(total) + '</strong></section>' +
    '<div class="layout-two"><section><h2 class="block-title">' + (split ? "מה קונים בכל סניף?" : "מה קונים בברנע?") +
    '</h2><dl class="ledger">' + line("מינוט שווארמה פרגית", cash(split ? "29.90" : "31.90"), (split ? "אשקלון · סניף 52" : "ברנע · סניף 41") + " · אריזה אחת") +
    line("טופי שמחות 700", cash("19.90"), "ברנע · סניף 41 · אריזה אחת") + '</dl></section><section class="ticket"><h2>עלות העצירה הנוספת</h2>' +
    group("עלות לעצירה", choice("cost0", cash("0"), !state.travel) + choice("cost3", cash("3"), state.travel)) +
    '<p class="sub">הערך כולל את הזמן והנסיעה שאתם מייחסים לעצירה.</p></section></div>' +
    '<details class="fold"><summary>למה לפצל את הסל?</summary><div><dl>' +
    line("בסניף אחד", cash("51.80")) + line("בשתי קופות", cash("49.80")) + line("עלות עצירה נוספת", cash(state.travel ? "3.00" : "0")) +
    line(state.travel ? "תוספת נטו בפיצול" : "חיסכון נטו בפיצול", cash(state.travel ? "1.00" : "2.00")) +
    '</dl><p>שני המסלולים כוללים אותן אריזות וכמויות במחירי מדף עדכניים למועד הדגימה.</p></div></details>' +
    sample("מדגם אשקלון של מנוע F · מחירונים מ־7 בדצמבר 2026. הסכומים משחזרים את תרחיש הדפדפן.");
}
function results() {
  const fits = products.filter((p) => (p.name + " " + p.pack + " " + p.gtin).includes(words.trim().replace(/['’]/g, "׳")));
  return fits.length ? fits.map((p) => '<button type="button" class="result" data-action="pick-' + p.key + '"><span><strong>' +
    p.name + '</strong><small>' + p.pack + ' · ברקוד <bdi>' + p.gtin + '</bdi></small></span><b>' + cash(p.each) +
    '</b></button>').join("") : '<p class="note-box">לא נמצאה אריזה כזו במדגם. אפשר לשנות את החיפוש או להשאיר את הבקשה ברשימה.</p>';
}
function matchScreen() {
  const old = products.find((p) => p.key === state.linked);
  const p = products.find((p) => p.key === candidate);
  if (p) {
    const other = !!old && p.key !== old.key;
    return heading("רשימת הקנייה · אישור אריזה", other ? "לאשר את התחליף?" : "זו האריזה שהתכוונתם אליה?", "גוד פארם · ביאליק 64, רמת גן") +
      '<section class="ticket"><h2>מה ביקשתם</h2><p>סכיני גילוח · 2 אריזות</p>' +
      (old ? '<p class="sub">השיוך הקודם · ' + old.name + ' · ' + old.pack + '</p>' : '') +
      '<h2 class="block-title">' + p.name + '</h2><p>' + p.pack + '</p><p class="sub">תמונת האריזה חסרה במחירון.</p><dl>' +
      line("ברקוד", '<bdi>' + p.gtin + '</bdi>') + line("מחיר לאריזה", cash(p.each)) +
      line("מחיר לשתי האריזות", cash(p.amount)) + '</dl></section>' +
      (other ? '<p class="note-box">מספר הסכינים באריזה משתנה. השורה תסומן כתחליף לאחר האישור.</p>' : '') +
      '<div class="actions">' + action("confirm", other ? "אישור התחליף והכמות" : "אישור השיוך לשתי אריזות", true) + action("back-results", "חזרה לתוצאות") + '</div>';
  }
  return heading("רשימת הקנייה · טיפוח", versionMatch ? "בחירת אריזה במחירון החדש" : "בחירת מוצר לבקשה",
    "הבקשה המקורית נשארת ברשימה בזמן שבוחרים מוצר בסניף.") +
    '<section class="action-card"><h2>סכיני גילוח · 2 אריזות</h2><p>' +
    (old ? "אריזה שנבחרה · " + old.name + " · " + old.pack : "ממתין לבחירת אריזה") + '</p>' +
    (state.substituteFor ? '<p>אושר תחליף עבור ' + products.find((p) => p.key === state.substituteFor).name + '.</p>' : '') + '</section>' +
    '<label class="field">חיפוש לפי שם או ברקוד<input id="product-query" type="search" value="' + esc(words) + '" autocomplete="off"></label>' +
    '<h2 class="block-title">אריזות בגוד פארם</h2><div id="results" aria-live="polite">' + results() + '</div>' +
    sample("מחירון מקור מ־7 בדצמבר 2026 · גוד פארם, ביאליק 64. המחיר מוצג לאריזה. את המחיר הסופי והמלאי בודקים בסניף.");
}
function versionScreen() {
  const p = products.find((p) => p.key === state.linked);
  return heading("מקור המחירים", "המחירון התחלף", "בדיקת שיוך מחדש שומרת על הבקשה, הברקוד והכמות.") +
    '<section class="ticket"><h2>סכיני גילוח · 2 אריזות</h2><dl>' +
    line("האריזה ברשימה", p ? p.name : "ג׳ילט בלו 2 פלוס") +
    line("גרסת המחירון לבדיקה", '<bdi class="hash">86fd2b41ce77</bdi>', "גוד פארם · דגימת H") +
    line("מצב השורה", state.releasePending ? "ממתינה לאישור מחדש" : p ? "שויכה לגרסה שנבדקה" : "שיוך שמור מתרגיל קודם") + '</dl></section>' +
    (state.releasePending ? '<p class="note-box">עד אישור האריזה, הסל חלקי והמחיר הקודם אינו נכלל בחישוב.</p><div class="actions">' +
      action("rematch", "בדיקת האריזה במחירון", true) + '</div>' :
      '<div class="actions">' + action("change-version", "הדמיית החלפת גרסה", true) + '</div>') +
    sample("תרגיל ממשק מקומי. החלפת הגרסה כאן מדמה שינוי שיוך בלבד. בקונסולת המפעיל מופיע תיעוד השחזור שבוצע ב־H.");
}
function clubScreen() {
  return heading("תמחור לפי סניף · נתוני בדיקה", "מה נותן המועדון?", "שתי אריזות חלב בסניף בדיקה 7. הבחירה מתייחסת להצעה שבמחירון של הסניף.") +
    '<section class="basket-card"><div><h2>מחיר לשתי האריזות</h2><p>' + (state.club ? "הצעת המועדון נכללת" : "לפי מחיר המדף") +
    '</p></div><strong>' + cash(state.club ? "12.50" : "18.00") + '</strong></section>' +
    '<form id="membership" class="ticket"><h2>חברות במועדון</h2><label class="check"><input type="checkbox" id="club-check"' +
    (state.club ? ' checked' : '') + '>יש לי חברות במועדון <bdi>999</bdi></label><button class="button primary" type="submit">שמירת הבחירה</button></form>' +
    '<details class="fold"><summary>תנאי המבצע ומה נכלל בסכום</summary><div><dl>' +
    line("מחיר מדף לשתי אריזות", cash("18.00")) + line("מחיר מועדון לכמות הזו", cash("12.50")) +
    line("תוקף ההצעה בתרחיש", "7.12.2026 · 18:00", "שעון ישראל") +
    '</dl><p>במחירון קיימת גם הצעה שתנאיה לא אומתו. היא מחוץ לסכום. גם הטבה שתלויה בסל מזכה ממתינה לאימות הסף והסל כולו.</p></div></details>' +
    sample("חוזה המבצעים · תרחיש F/G ב־7 בדצמבר 2026 בשעה 12:00 בישראל. 999 הוא מזהה ההצעה למועדון במחירון.");
}
function coverageScreen() {
  const first = state.store === "7";
  return heading("כיסוי המחירון · נתוני בדיקה", "מה חסר בסניף?", "לכל סניף תאריך מקור משלו. אפשר להמשיך עם רשימה חלקית ולבדוק את המדף בחנות.") +
    group("סניף לבדיקה", choice("store7", "סניף 7", first) + choice("store8", "סניף 8", !first)) +
    '<section class="basket-card"><div><h2>סכום חלקי</h2><p>מוצר אחד מתוך שניים תומחר</p></div><strong>' +
    cash(first ? (state.club ? "12.50" : "18.00") : "3.40") + '</strong></section><dl>' +
    line("חלב · שתי אריזות", first ? cash(state.club ? "12.50" : "18.00") : "מחיר חסר", first ? "מחירון שנבדק בתרחיש" : "המוצר חסר במחירון שפורסם") +
    line("תוצרת מקומית · חצי ק״ג", first ? "מחיר חסר" : cash("3.40"), first ? "המוצר חסר במחירון שפורסם" : "מחיר ישן · מקור מ־3 בדצמבר") +
    '</dl><p class="note-box">' + (first ? "כיסוי חלקי. אין פער חיסכון לסל כולו." : "בתאריך הבדיקה מחיר המשקל כבר היה ישן. אי אפשר להסתמך עליו להצגת חיסכון.") +
    '</p><div class="actions"><a class="button" href="#club">בדיקת תנאי המועדון</a></div>' + sample("תרחיש F/G שנבדק ב־7 בדצמבר 2026. חוסר במחירון דורש בדיקת מחיר ומלאי בסניף.");
}
function offlineScreen() {
  return heading("רשימת הקנייה · תרחיש חיבור", state.disconnected ? "הרשימה ללא חיבור" : "החיבור חזר",
    state.disconnected ? "אפשר להוסיף בקשה לקנייה. עדכון מחיר חדש דורש חיבור." : "הבקשות שערכתם עדיין ברשימה. אפשר לחזור לבחירת אריזה.") +
    '<section class="ticket"><h2>הבקשות שלי</h2>' + (state.drafts.length ? '<ul>' +
      state.drafts.map((name) => '<li>' + esc(name) + '</li>').join("") + '</ul>' : '<p class="sub">טרם נוספו בקשות בתרחיש הזה.</p>') +
    '<form id="add-draft"><label class="field">מה חסר בבית?<input id="draft-name" name="name" required maxlength="100" autocomplete="off" placeholder="למשל, לחם כפרי"></label>' +
    '<button class="button primary" type="submit">הוספה לרשימה</button></form></section>' +
    '<div class="actions">' + action("connection", state.disconnected ? "הדמיית חזרת החיבור" : "הדמיית ניתוק") +
    (state.disconnected ? "" : '<a class="button" href="#match">לבחירת אריזה</a>') + '</div>' +
    sample(stored ? "רשימת התרגול נשמרת בדפדפן הזה. התרחיש מדמה ניתוק וחיבור מקומיים." : "האחסון בדפדפן חסום. הבקשות זמינות בחלון הפתוח בלבד.");
}
const shopperViews = {split: splitScreen, match: matchScreen, version: versionScreen, club: clubScreen, coverage: coverageScreen, offline: offlineScreen};
const opsScreens = Object.fromEntries(Object.entries(reportViews).map(([id, title]) => ["ops-" + id, title]));
function render(focusHeading = false) {
  const ops = Object.hasOwn(opsScreens, current);
  const pages = ops ? opsScreens : screens;
  const items = Object.entries(pages);
  document.getElementById("rail-title").textContent = ops ? "דוח המפעיל" : "מסלול הקנייה";
  document.getElementById("rail-nav").innerHTML = items.map(([id, title]) => '<a href="#' + id + '"' +
    (id === current ? ' aria-current="page"' : '') + '>' + title + '</a>').join("");
  document.getElementById("mobile-route").innerHTML = items.map(([id, title]) => '<option value="' + id + '"' +
    (id === current ? " selected" : "") + '>' + title + '</option>').join("");
  for (const [id, active] of [["shop-role", !ops], ["ops-role", ops]]) {
    const link = document.getElementById(id);
    if (active) link.setAttribute("aria-current","true"); else link.removeAttribute("aria-current");
  }
  main.innerHTML = ops ? pilotReport(current.slice(4), "#ops-", true) : shopperViews[current]();
  document.title = (pages[current] || "הקנייה שלי") + " · MeZol";
  if (focusHeading) main.querySelector("h1").focus({preventScroll:true});
}
function visit(name, push = true) {
  current = Object.hasOwn(screens,name) || Object.hasOwn(opsScreens,name) ? name : "split";
  candidate = ""; words = ""; versionMatch = false;
  if (push && location.hash !== "#" + current) {
    try { history.pushState({screen:current},"","#" + current); } catch { /* An embedded preview can isolate navigation. */ }
  }
  render(push); if (push) window.scrollTo(0,0);
}
document.addEventListener("click", (event) => {
  const reader = event.target.closest("[data-directory-read]");
  if (reader) {
    void inspectPilotDirectory(reader, async () => ({
      schema_version: 1, release_id: "86fd2b41ce77c1091966857c2f83200ac88bfc5910364d76b09199f1cdffe0f1",
      generated_at: "2026-12-07T22:44:07.564477+00:00", unresolved_count: 0,
      stores: { "mezol:store:v1:7290058197699:0:970": { price_coverage:"available" } },
    }), () => new Date("2026-12-07T22:44:07.564477+00:00"));
    return;
  }
  const link = event.target.closest('a[href^="#"]');
  if (link) {
    event.preventDefault();
    const name = link.getAttribute("href").slice(1);
    if (name === "content") main.focus(); else visit(name);
    return;
  }
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const key = button.dataset.action;
  if (key === "rematch") {
    visit("match"); versionMatch = true; words = (products.find((p) => p.key === state.linked) || products[0]).gtin;
    render(true); return;
  }
  if (key === "confirm") {
    const p = products.find((entry) => entry.key === candidate);
    if (!p) return;
    if (p.key === state.substituteFor) state.substituteFor = "";
    else if (state.linked && state.linked !== p.key && !state.substituteFor) state.substituteFor = state.linked;
    state.linked = p.key; state.releasePending = false; persist();
    const carry = versionMatch; visit(carry ? "version" : "match"); say("השיוך נשמר לשתי האריזות"); return;
  }
  if (key.startsWith("pick-")) { candidate = key.slice(5); render(true); window.scrollTo(0,0); return; }
  if (key === "back-results") { candidate = ""; render(); document.getElementById("product-query").focus(); return; }
  if (key === "split" || key === "single") state.mode = key;
  if (key === "cost0" || key === "cost3") state.travel = key === "cost3";
  if (key === "store7" || key === "store8") state.store = key.slice(-1);
  if (key === "connection") state.disconnected = !state.disconnected;
  if (key === "change-version") { state.releasePending = true; if (!state.linked) state.linked = products[0].key; }
  persist(); render();
  const target = key === "change-version" ? "rematch" : key;
  main.querySelector('[data-action="' + target + '"]')?.focus({preventScroll:true});
  say(main.querySelector(".basket-card")?.innerText || main.querySelector("h1").textContent);
});
document.getElementById("mobile-route").addEventListener("change", (event) => visit(event.target.value));
document.addEventListener("input", (event) => {
  if (event.target.id === "product-query") { words = event.target.value; document.getElementById("results").innerHTML = results(); }
});
document.addEventListener("submit", (event) => {
  if (!["membership","add-draft"].includes(event.target.id)) return;
  event.preventDefault();
  const club = event.target.id === "membership";
  if (club) state.club = document.getElementById("club-check").checked;
  else {
    const field = document.getElementById("draft-name"), name = field.value.trim();
    if (!name) { field.setCustomValidity("הזינו שם לבקשה"); field.reportValidity(); field.oninput = () => field.setCustomValidity(""); return; }
    state.drafts.push(name);
  }
  persist(); render(); document.getElementById(club ? "club-check" : "draft-name").focus();
  say(club ? "בחירת המועדון עודכנה" : "הבקשה נוספה לרשימה");
});
window.addEventListener("popstate", () => visit(location.hash.slice(1), false));
visit(location.hash.slice(1), false);
