import { FEED, metricDefinitions, RUNS } from "./data.js";

export const pages = {
  overview: [
    "תמונת מצב",
    "M3 10.5 12 3l9 7.5 M5 9v12h5v-7h4v7h5V9",
    "בית סקירה כללית",
  ],
  attention: [
    "דורש טיפול",
    "M10.3 4a2 2 0 0 1 3.4 0l7 12.5A2 2 0 0 1 19 19H5a2 2 0 0 1-1.7-2.5z M12 8v4 M12 15.5v.1",
    "תקלות בעיות התראות חריגות",
  ],
  sources: [
    "מקורות הנתונים",
    "M12 3 2 8l10 5 10-5z M3 12l9 4.5 9-4.5 M3 16l9 4.5 9-4.5",
    "הרשאות חיבורים מידע חסר מדידות",
  ],
  coverage: [
    "כיסוי לפי רשת",
    "M4 20V8 M4 20h17 M8 16v-4 M13 16V7 M18 16v-6",
    "רשתות ערים אשקלון ירושלים אמינות",
  ],
  prices: [
    "סניפים ומחירונים",
    "M3 9l2-6h14l2 6 M5 12v8h14v-8 M3 9q2 4 4 0 2 4 5 0 3 4 5 0 2 4 4 0",
    "חנות חנויות מחירים חיפוש סניף",
  ],
  catalog: [
    "מבחר המוצרים",
    "m12 3 8 4-8 4-8-4z M4 7v10l8 4 8-4V7 M12 11v10 M8 5l8 4",
    "מלאי קטלוג משקל ארוזים הצעות",
  ],
  updates: [
    "עדכוני מחירים",
    "M4 9a8 8 0 0 1 14-3l2 3 M20 4v5h-5 M20 15a8 8 0 0 1-14 3l-2-3 M4 20v-5h5",
    "עדכון יומן ריצות היסטוריה פרסום קובץ",
  ],
  people: [
    "חשבונות וקניות",
    "M15.5 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0 M4 21v-2a8 8 0 0 1 16 0v2",
    "משפחות משקי בית קבלות משתמשים הרשמה",
  ],
  visitors: [
    "ביקורים באתר",
    "M3 17l5-6 4 3 8-10 M15 4h5v5 M3 20h18",
    "תנועת מבקרים אנשים צפיות אנליטיקס analytics",
  ],
  screens: [
    "מסכים שנצפו",
    "M3 4h18v13H3z M8 21h8 M12 17v4 M6.5 13l3-4 3 2 4-5",
    "פעילות באתר פופולריים צפיות מסך דפים מה פתחו",
  ],
  recognition: [
    "זיהוי רשימות",
    "M4 8V5a1 1 0 0 1 1-1h3 M16 4h3a1 1 0 0 1 1 1v3 M20 16v3a1 1 0 0 1-1 1h-3 M8 20H5a1 1 0 0 1-1-1v-3 M8 9h8 M8 12h6 M8 15h4",
    "צילום סריקה בינה מלאכותית מכסה gemini ai",
  ],
  services: [
    "אתר ושרתים",
    "M4 3h16v7H4z M4 14h16v7H4z M7 6.5h2 M7 17.5h2",
    "זמינות שירותים ענן תשתית שרתים שרת בדיקה אחרונה firebase render sal-mefutzal",
  ],
  releases: [
    "גרסאות האתר",
    "M4 4h7l10 10-7 7L4 11z M8 8h.1",
    "פריסות פרסום גרסה שחזור עדכוני אתר",
  ],
  usage: [
    "פעילות השירותים",
    "M3 20h18 M5 17v-5h3v5zm6 0V5h3v12zm6 0v-8h3v8z",
    "בקשות שגיאות קריאות כתיבות תעבורה שימוש ענן",
  ],
  capacity: [
    "אחסון ומכסות",
    "M4 14l2-9h12l2 9 M4 14h16v5H4z M15 16.5h2",
    "מקום פנוי מגבלות חיוב נפח ניצול אחסון",
  ],
};
export const sections = [
  {
    id: "general",
    name: "מבט כללי",
    items: ["overview", "attention", "sources"],
  },
  {
    id: "market",
    name: "מחירים בחנויות",
    items: ["coverage", "prices", "catalog", "updates"],
  },
  {
    id: "community",
    name: "אנשים וקניות",
    items: ["people", "visitors", "screens", "recognition"],
  },
  {
    id: "operations",
    name: "תפעול האתר",
    items: ["services", "releases", "usage", "capacity"],
  },
];
const sectionOf = (page) =>
  sections.find((section) => section.items.includes(page));

// The question doubles as the keyboard-accessible disclosure for each page.
const readingGuides = {
  overview: [
    "איך בודקים מה שלומו של האתר?",
    ["זמינות", "הבדיקה מנסה לפתוח את אתר הקניות. אפשר לראות כמה זמן לקח לו לענות."],
    ["מה לבדוק קודם", "ברשימת הפריטים לבדיקה אפשר לפתוח את הסניף או השירות שזקוק לתשומת לב."],
  ],
  attention: [
    "מאיפה כדאי להתחיל?",
    ["בחירת פריט", "בחרו את הבעיה שמעניינת אתכם. לחיצה עליה פותחת את העמוד שבו נמצאו הפרטים."],
    ["כשחסר מידע", "לפעמים צריך לתת הרשאת קריאה כדי לברר מה קרה. בעמוד מקורות הנתונים מופיעה סיבת החוסר."],
  ],
  sources: [
    "למה לפעמים חסר מספר בדוח?",
    ["בדיקה אחרונה", "ליד כל מקור מופיעה השעה שבה הקונסולה ניסתה לקבל ממנו נתונים."],
    ["מציאת הסיבה", "בחרו ״עם מידע חסר״ כדי לראות אילו חיבורים דורשים הרשאה ואילו שירותים עדיין לא דיווחו."],
  ],
  coverage: [
    "באילו רשתות אפשר להשוות מחירים?",
    ["סניפים עם מחירון", "לכל רשת מוצג כמה מהסניפים שלה נכללים בהשוואה עם מחירון מאומת."],
    ["מציאת סניף", "לחיצה על רשת פותחת את רשימת הסניפים שלה. שם אפשר לראות את התאריך של כל מחירון."],
  ],
  prices: [
    "איך בודקים אם המחירון של הסניף עדכני?",
    ["חיפוש סניף", "הקלידו חלק משם הסניף או בחרו עיר ורשת כדי לצמצם את הרשימה."],
    ["תאריך המחירון", "התאריך שמפורסם לצד הסניף מתייחס למחירים שלו. תאריך הבדיקה מציין מתי הקונסולה בדקה את המידע."],
  ],
  catalog: [
    "מה ההבדל בין מוצר להצעת מחיר?",
    ["מוצר אחד", "חבילת אורז עם אותו ברקוד נחשבת לאותו מוצר גם כשהיא נמכרת בכמה סניפים."],
    ["כמה הצעות", "אם לשני סניפים יש מחיר לחבילה הזאת, אלה שתי הצעות שאפשר להשוות. הרשימה מתארת את המחירון של המקור שנבחר."],
  ],
  updates: [
    "איך יודעים אם המחירים הגיעו לאתר?",
    ["ניסיון עדכון", "ביומן אפשר לראות מתי התחיל העדכון ואם הסתיים בהצלחה."],
    ["מחירון שפורסם", "תאריך הפרסום מציין מתי הועמד מחירון לרשות האתר. לכל סניף יכול להיות תאריך מחירים משלו."],
  ],
  people: [
    "מי נספר בעמוד הזה?",
    ["חשבון ומשק בית", "חשבון נספר מרגע ההרשמה. משק בית נספר כשנתוני הקניות שלו נשמרים בענן."],
    ["קניות שנשמרו", "הספירה מבוססת על קניות שהסתנכרנו לענן. קנייה ששמורה רק בטלפון אינה מופיעה כאן."],
  ],
  visitors: [
    "מה ההבדל בין מבקר לביקור?",
    ["מבקר פעיל", "Google סופרת פעילות בדפדפנים שהסכימו למדידה. אדם שגולש משני מכשירים עשוי להיספר פעמיים."],
    ["ביקור חוזר", "אם מבקר חזר לאתר בהמשך היום, הוא עשוי להוסיף ביקור נוסף. בחירת 7 או 30 ימים משנה את הדוח שמתחת לספירת חצי השעה."],
  ],
  screens: [
    "מה אפשר ללמוד מצפייה במסך?",
    ["צפיות", "כל פתיחה נספרת. שלוש פתיחות של רשימת הקניות יכולות להגיע מאותו מבקר."],
    ["מבקרים במסך", "כל מסך נספר בנפרד. אותו אדם עשוי להופיע בכמה שורות, ולכן סכום השורות אינו מספר המבקרים באתר."],
  ],
  recognition: [
    "כמה רשימות עוד אפשר לשלוח לזיהוי?",
    ["בקשת זיהוי", "צילום רשימה ושליחתה לפענוח משתמשים במכסת הזיהוי. ניסיון נוסף עשוי להשתמש בבקשה נוספת."],
    ["חידוש המכסה", "מגבלת הדקה ומגבלת היממה מתחדשות בזמנים שונים. היתרה מתארת את המועד שבו נבדקה המכסה."],
  ],
  services: [
    "מה ההבדל בין זמן הנתון לזמן הבדיקה?",
    ["זמן הנתון", "המועד שאליו מתייחס המספר. לדוגמה, מחירון שפורסם אתמול יכול להיות המחירון האחרון גם היום."],
    ["בדיקה אחרונה", "השעה שבה הקונסולה בדקה את השירות. בדיקת החשבון ב־Render מסומנת בנפרד עם המועד שבו נפתחה רשימת השרתים."],
  ],
  releases: [
    "איך יודעים איזו גרסה פורסמה לאחרונה?",
    ["הפעולה האחרונה", "השורה העליונה ביומן מתארת את פעולת הפרסום האחרונה של אתר הקניות."],
    ["מה השתנה", "פרטי הגרסה מציגים את מזהה הגרסה ואת גודל הקבצים. את עדכוני המחירונים אפשר לראות בנפרד בעמוד ״עדכוני מחירים״."],
  ],
  usage: [
    "מה נחשב לפעולה בשירותי הענן?",
    ["בקשות", "פתיחת רשימת קניות אחת עשויה להפעיל כמה קריאות לשירות. גם כלי ניהול שולחים בקשות."],
    ["קריאת התרשים", "בחרו מה למדוד, למשל קריאות או שמירות. יום בלי דיווח מופיע כחסר, ואפס מציין שהתקבלה מדידה של אפס."],
  ],
  capacity: [
    "איך יודעים כמה מקום נשאר?",
    ["שטח בשימוש", "זה המקום שתופסים הקבצים בשירות שנבדק. לידו מופיעה המכסה כאשר הספק מדווח עליה."],
    ["מקום פנוי", "אפשר לחשב כמה מקום נותר כשידועים גם השימוש וגם המכסה. לכל שירות אחסון יש מדידה משלו."],
  ],
};

function readingGuide(page) {
  const [question, ...terms] = readingGuides[page];
  return '<details class="reading-guide"><summary>' +
    '<span class="guide-symbol" aria-hidden="true">?</span>' + esc(question) +
    '<span class="guide-chevron" aria-hidden="true"></span></summary><dl>' +
    terms.map(([title, body]) =>
      "<div><dt>" + esc(title) + "</dt><dd>" + esc(body) + "</dd></div>"
    ).join("") + "</dl></details>";
}
const labels = {
  scope: "נדרשת הרשאת קריאה נוספת",
  auth: "נדרשת כניסה לחשבון בעל גישה",
  permission: "לחשבון אין הרשאת קריאה למקור",
  owner: "החשבון אינו מנהל מורשה של פרויקט MeZol",
  billing: "הספק מגביל את הקריאה במסלול הנוכחי",
  disabled: "ממשק הדיווח כבוי בפרויקט",
  unlinked: "טרם קושר נכס Google Analytics לפרויקט",
  stream: "לא נמצא חיבור המדידה של אתר הקניות",
  reader: "חסרה לחשבון המקומי הרשאה לקריאת דוחות הביקורים",
  quota: "מכסת הבקשות של המקור נוצלה",
  missing: "המשאב לא נמצא אצל הספק",
  connection: "לא התקבלה תשובה מהמקור",
  integrity: "הקובץ שהתקבל אינו תואם לחתימה",
  invalid: "המקור החזיר נתון שאינו ניתן לאימות",
  limit: "נפח התוצאות חרג מחלון הקריאה",
  config: "הגדרת החיבור דורשת בדיקה",
  unconfigured: "טרם חובר",
  upstream: "הספק החזיר שגיאה",
};
export const reason = (code) => labels[code] || "המקור אינו זמין כרגע";
export const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[c]),
  );
const num = new Intl.NumberFormat("he-IL", { maximumFractionDigits: 1 });
export const n = (v) =>
  typeof v === "number" && Number.isFinite(v) ? num.format(v) : "—";
const dt = new Intl.DateTimeFormat("he-IL", {
  timeZone: "Asia/Jerusalem",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const dayFmt = new Intl.DateTimeFormat("he-IL", {
  timeZone: "UTC",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
});
function date(v) {
  if (!v || !Number.isFinite(Date.parse(v))) return "—";
  return v.length === 10 ? dayFmt.format(new Date(v)) : dt.format(new Date(v));
}
function briefDate(v) {
  return v ? dayFmt.format(new Date(v)) : "—";
}
export function bytes(value) {
  if (value == null || !Number.isFinite(value)) return "—";
  const units = ["בייט", "ק״ב", "מ״ב", "ג״ב", "ט״ב"];
  let i = 0, v = value;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return n(v) + " " + units[i];
}
export function glyph(path) {
  return '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' +
    path + '"/></svg>';
}
export function nav(current) {
  return sections.map((group) =>
    '<div class="navgroup" role="group" aria-label="' + esc(group.name) +
    '"><p class="navlabel" aria-hidden="true">' + esc(group.name) + "</p>" +
    group.items.map((key) => {
      const [title, path, terms] = pages[key];
      return '<a href="#' + key + '" data-find="' +
        esc(group.name + " " + title + " " + terms) + '"' +
        (current === key ? ' aria-current="page"' : "") + ">" + glyph(path) +
        "<span>" + esc(title) + "</span></a>";
    }).join("") + "</div>"
  ).join("");
}
function matchMenu(container) {
  const search = document.getElementById(container.dataset.search);
  const words = search.value.trim().toLocaleLowerCase("he").split(/\s+/u);
  let visible = 0;
  for (const group of container.children) {
    let count = 0;
    for (const anchor of group.querySelectorAll("a")) {
      anchor.hidden = !words.every((w) => anchor.dataset.find.includes(w));
      if (!anchor.hidden) count++;
    }
    group.hidden = count === 0;
    visible += count;
  }
  document.getElementById(search.id + "-result").textContent = !visible
    ? "אין מסכים שמתאימים לחיפוש."
    : "";
}
export function renderNavigation(page) {
  for (const id of ["railnav", "mobilenav"]) {
    const container = document.getElementById(id);
    if (container.dataset.current !== page) {
      document.getElementById(container.dataset.search).value = "";
    }
    container.dataset.current = page;
    container.innerHTML = nav(page);
    matchMenu(container);
  }
  document.querySelector(".location").textContent = sectionOf(page).name;
}
export function bindNavigation() {
  const dialog = document.getElementById("navigation");
  document.querySelectorAll("nav[data-search]").forEach((container) => {
    document.getElementById(container.dataset.search).addEventListener(
      "input",
      () => matchMenu(container),
    );
  });
  const opener = document.getElementById("menu");
  function closeMenu() {
    dialog.close();
    opener.focus({ preventScroll: true });
  }
  opener.addEventListener("click", () => {
    const menu = document.getElementById("mobilenav");
    document.getElementById(menu.dataset.search).value = "";
    matchMenu(menu);
    dialog.showModal();
    dialog.querySelector("#close-menu").focus();
    dialog.querySelector(".menuscroll").scrollTop = 0;
  });
  dialog.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      closeMenu();
    }
  }, true);
  document.getElementById("close-menu").addEventListener("click", closeMenu);
  document.getElementById("mobilenav").addEventListener("click", (e) => {
    if (e.target.closest("a")) {
      dialog.close();
      if (e.target.closest("a").hash === location.hash) {
        document.querySelector("#main h1")?.focus();
      }
    }
  });
}
const cloud = "https://console.firebase.google.com/project/me-zol/";
const serviceNames = {
  "firebasehosting.googleapis.com": "אירוח אתר הקניות",
  "firestore.googleapis.com": "מסמכי משקי הבית והקניות",
  "firebasedatabase.googleapis.com": "מסד זמן־אמת",
  "identitytoolkit.googleapis.com": "כניסה לחשבון",
  "firebaseappcheck.googleapis.com": "אימות בקשות מהאפליקציה",
  "firebaseml.googleapis.com": "שירותי זיהוי ולמידת מכונה",
  "firebasevertexai.googleapis.com": "זיהוי רשימות באמצעות Firebase AI",
  "firebasedataconnect.googleapis.com": "חיבור למסד נתונים יחסי",
  "generativelanguage.googleapis.com": "מודלי Gemini",
  "monitoring.googleapis.com": "ניטור הענן",
  "logging.googleapis.com": "יומני הענן",
  "cloudresourcemanager.googleapis.com": "ניהול פרויקט הענן",
  "serviceusage.googleapis.com": "מלאי שירותי הענן",
  "sqladmin.googleapis.com": "מסדי נתונים SQL",
  "run.googleapis.com": "שירותי Cloud Run",
  "compute.googleapis.com": "מכונות וירטואליות",
  "cloudfunctions.googleapis.com": "פונקציות בענן",
  "container.googleapis.com": "אשכולות Kubernetes",
  "appengine.googleapis.com": "אירוח App Engine",
  "storage.googleapis.com": "אחסון קבצים",
};
function ext(url, label) {
  return '<a href="' + esc(url) + '" target="_blank" rel="noreferrer">' +
    esc(label) + " ↗</a>";
}
const link = (route, label) =>
  '<a href="#' + esc(route) + '">' + esc(label) + "</a>";
const badge = (s, kind = "") =>
  '<span class="tag ' + kind + '">' + esc(s) + "</span>";
const warn = (s) => '<p class="notice warn">' + esc(s) + "</p>";
const note = (s) => '<p class="notice">' + esc(s) + "</p>";
function sources(text, links) {
  return '<footer class="source"><span>' + esc(text) + "</span>" +
    links.map(([u, l]) => ext(u, l)).join(" ") + "</footer>";
}
function hero(title, body, opt = {}) {
  const illustration = opt.hero
    ? '<div class="fruit-frame"><img class="fruit" src="/household/citrus.svg" alt=""></div>'
    : opt.icon
    ? '<span class="brief-icon">' + glyph(pages[opt.icon][1]) + "</span>"
    : "";
  return '<section class="brief' + (opt.hero ? " hero" : "") +
    '" data-od-id="page-snapshot">' + illustration +
    '<div class="briefcopy"><h2>' +
    esc(title) + "</h2><p>" + esc(body) + "</p>" + (opt.cta || "") +
    "</div></section>";
}
function tiles(cards) {
  return '<div class="metrics" data-od-id="key-figures">' +
    cards.map(([title, value, detail, route]) => {
      const shown = value === "—" ? '<span class="missing-value">אין נתון</span>' : esc(value);
      const content = "<h3>" + esc(title) + "</h3><strong><bdi>" + shown +
        "</bdi></strong><p>" + esc(detail) + "</p>";
      return route
        ? '<a class="metric linked" href="#' + esc(route) + '">' + content +
          '<span class="tile-arrow" aria-hidden="true">←</span></a>'
        : '<article class="metric">' + content + "</article>";
    }).join("") + "</div>";
}
function fold(label, content) {
  return '<details class="fold"><summary>' + esc(label) +
    '</summary><div class="foldbody">' + content + "</div></details>";
}
function meter(value, limit) {
  if (value == null || !(limit > 0)) return "";
  const p = Math.min(100, Math.max(0, (value / limit) * 100));
  return '<div class="meter" aria-hidden="true"><span style="width:' + p +
    '%"></span></div>';
}
const arrow = '<span class="action-arrow" aria-hidden="true">←</span>';
function jump(route, icon, title, detail) {
  return '<a class="jump" href="#' + esc(route) + '"><span class="jump-icon">' +
    glyph(pages[icon][1]) +
    "</span><span><strong>" + esc(title) + "</strong><small>" + esc(detail) +
    "</small></span>" + arrow + "</a>";
}
function panel(title, content, action = "") {
  return '<section class="panel"><div class="panelhead"><h2>' + esc(title) +
    "</h2>" + action + "</div>" + content + "</section>";
}
function row(label, sub, side = "") {
  return '<div class="row"><div><strong>' + esc(label) + "</strong><p>" +
    esc(sub) + "</p></div>" + side + "</div>";
}
const cap = (s) => '<p class="caption">' + esc(s) + "</p>";
const cols = (a, b) =>
  '<div class="cols"><div>' + a + "</div><div>" + b + "</div></div>";
function table(headers, rows, stack = true) {
  return '<div class="scrolltable"><table class="' + (stack ? "stacks" : "") +
    '"><thead><tr>' +
    headers.map((x) => '<th scope="col">' + esc(x) + "</th>").join("") +
    "</tr></thead><tbody>" +
    rows.map((c) =>
      "<tr>" + c.map((x, i) =>
        '<td data-label="' + esc(headers[i]) + '">' + x + "</td>"
      ).join("") + "</tr>"
    ).join("") + "</tbody></table></div>";
}
function val(data, key) {
  return data.results[key]?.ok ? data.results[key].value : null;
}
function hint(data, key, success) {
  const s = data.results[key];
  return s?.ok ? success : reason(s?.code);
}
function checkTime(d, key) {
  const at = d.results[key]?.checkedAt;
  if (at) return "נבדק ב־" + date(at);
  return d.results[key] ? "מועד תמונת המצב " + date(d.collectedAt) : "טרם נבדק";
}
function webReport(d, key) {
  const value = val(d, key);
  return value?.streamId && value.streamId === val(d, "gaProperty")?.streamId ? value : null;
}
function metricText(data, key) {
  const m = val(data, key);
  return metricDefinitions[key][3] === "bytes" ? bytes(m?.value) : n(m?.value);
}
function sampled(data, key) {
  const m = val(data, key);
  if (!m) return hint(data, key, "");
  if (m.value === null) return "טרם התקבלה מדידה לתקופה";
  if (m.points.length) {
    return n(m.points.filter((p) => p.value !== null).length) + " מתוך " +
      data.range.days + " ימים עם מדידה";
  }
  return "נמדד ב־" + date(m.at);
}
const completePeriod = (d) =>
  "ימים מלאים לפי UTC • " + briefDate(d.range.start) + " – " +
  briefDate(new Date(Date.parse(d.range.end) - 1).toISOString());
const rangeButtons = (days) =>
  '<div class="period" role="group" aria-label="טווח המדידה">' +
  [7, 30].map((x) =>
    '<button type="button" data-days="' + x + '" aria-pressed="' +
    (x === days) + '">' + x + " ימים</button>"
  ).join("") + "</div>";
function chart(points, format = n) {
  const live = points.filter((p) => p.value != null);
  if (!live.length) return note("אין מדידות לתקופה שנבחרה. אפשר לבחור תקופה אחרת.");
  const peak = Math.max(1, ...live.map((p) => p.value));
  const bars = points.map((p) =>
    '<div class="slot" title="' +
    esc(
      briefDate(p.day) + " · " +
        (p.value == null ? "אין דגימה" : format(p.value)),
    ) + '">' + (p.value == null
      ? '<span class="hole"></span>'
      : '<span class="fill" style="height:' +
        Math.max(2, Math.round(p.value / peak * 100)) + '%"></span>') +
    "</div>"
  ).join("");
  return '<div class="plot" aria-hidden="true"><div class="plot-scale"><bdi>' +
    esc(format(peak)) + "</bdi><bdi>" + esc(format(0)) +
    '</bdi></div><div class="trend">' + bars +
    '</div></div><div class="axis"><span>' + esc(briefDate(points[0].day)) +
    "</span><span>" + esc(briefDate(points.at(-1).day)) +
    '</span></div><div class="chartkey"><span>ערך מדוד</span>' +
    (live.length < points.length ? "<span>אין דגימה</span>" : "") +
    '</div><details class="numbers"><summary>הצגת הערכים לכל יום</summary>' +
    table(
      ["יום", "ערך"],
      points.map(
        (p) => [
          esc(briefDate(p.day)),
          esc(p.value == null ? "אין דגימה" : format(p.value)),
        ],
      ),
      false,
    ) + "</details>";
}
function metricChart(d, key) {
  const m = val(d, key);
  if (!m) return warn(hint(d, key, ""));
  return cap(completePeriod(d) + " • " + sampled(d, key)) +
    chart(m.points, metricDefinitions[key][3] === "bytes" ? bytes : n);
}
const statusText = {
  verified: ["מאומת", "ok"],
  missing: ["חסר אימות", "warn"],
  stale: ["דורש עדכון", "warn"],
  dated: ["מחירון מתוארך", "info"],
};
const branchTag = (s) => badge(...statusText[s.status]);
const stores = (d) =>
  ["ash", "jerusalem", "legacyPrices"].flatMap((k) => val(d, k)?.stores || []);
function branchData(d) {
  const a = val(d, "ash");
  return {
    a,
    total: a?.stores.length,
    verified: a?.stores.filter((s) => s.status === "verified").length,
    issues: a?.stores.filter((s) => ["missing", "stale"].includes(s.status)) ||
      [],
  };
}
function feedLabel(a) {
  return a
    ? a.live ? "הקובץ שפורסם אומת" : "מוצג עותק הבסיס"
    : "חסר מידע על הפיד";
}
const responseTime = (ms) =>
  ms >= 1000 ? n(ms / 1000) + " שניות" : n(ms) + " מילישניות";
const branchAttention = (count) =>
  count === 1 ? "סניף אחד דורש בדיקה." : n(count) + " סניפים דורשים בדיקה.";
const catalogSources = [
  ["ash", "אשקלון", "מחירון יומי"],
  ["jerusalem", "שופרסל בירושלים", "מחירון מתוארך"],
  ["legacyPrices", "סניפים נוספים בירושלים", "מחירון מתוארך"],
];
function attentionItems(d) {
  const { a, issues } = branchData(d), runs = val(d, "runs");
  const items = [];
  if (!val(d, "site")) {
    items.push([
      "services",
      "services",
      "בדיקת האתר לא הושלמה",
      hint(d, "site", "") + ". אפשר לפתוח את פרטי החיבור.",
    ]);
  }
  for (const s of val(d, "servers") || []) {
    if (!s.ok) {
      items.push([
        "services",
        "services",
        s.name,
        "בדיקת השרת לא הושלמה. " + reason(s.code),
      ]);
    }
  }
  if (!a || !a.live) {
    items.push([
      "updates",
      "updates",
      a ? "מוצג מחירון אשקלון שמור" : "חסר מחירון אשקלון",
      a ? reason(a.reason) : hint(d, "ash", ""),
    ]);
  }
  for (const s of issues) {
    items.push([
      "prices?status=issues&q=" + encodeURIComponent(s.id),
      "prices",
      s.name,
      s.reason || statusText[s.status][0],
    ]);
  }
  const last = runs?.[0];
  if (last?.state === "completed" && last.outcome !== "success") {
    items.push([
      "updates",
      "updates",
      "עדכון המחירים האחרון הסתיים ללא הצלחה",
      runState(last)[0] + " · " + date(last.started),
    ]);
  }
  for (
    const [used, limit, label] of [[
      "hostingSize",
      "hostingLimit",
      "אחסון האתר",
    ], ["monthlyTraffic", "monthlyLimit", "התעבורה החודשית"]]
  ) {
    const u = val(d, used)?.value, l = val(d, limit)?.value;
    if (u != null && l > 0 && u >= l) {
      items.push([
        "capacity",
        "capacity",
        "מכסת " + label + " נוצלה",
        bytes(u) + " מתוך " + bytes(l) + " לפי מדידת הספק.",
      ]);
    }
  }
  const budget = val(d, "budget");
  if (
    [budget?.minute, budget?.day].some((w) =>
      w && !w.expired && w.limit > 0 && w.used >= w.limit
    )
  ) {
    items.push([
      "recognition",
      "recognition",
      "מכסת זיהוי הרשימות נוצלה",
      "אפשר לבדוק מתי נפתחות בקשות חדשות.",
    ]);
  }
  for (const key of ["visitorsNow", "visitors"]) {
    if (d.results[key] && !d.results[key].ok) {
      items.push(["visitors", "visitors", "דוח הביקורים דורש בדיקה", reason(d.results[key].code)]);
      break;
    }
  }
  return items;
}
const countItems = (size) =>
  size === 1 ? "פריט אחד לבדיקה" : n(size) + " פריטים לבדיקה";
function overview(d, recorded) {
  const { a, verified, total, issues } = branchData(d), site = val(d, "site");
  const tasks = attentionItems(d);
  const title = !site
    ? "בדיקת האתר דורשת תשומת לב"
    : !a
    ? "האתר עונה. חסר מידע על המחירים"
    : !a.live
    ? "האתר עונה עם מחירון שמור"
    : issues.length
    ? "האתר עונה. " + branchAttention(issues.length)
    : "האתר עונה והמחירונים באשקלון מאומתים";
  const desc = a
    ? "באשקלון יש מחירון מאומת ל־" + n(verified) + " מתוך " + n(total) +
      " סניפים."
    : hint(d, "ash", "") + ". פרטי הבדיקה זמינים בעמוד מקורות הנתונים.";
  return hero(title, desc, {
    hero: true,
    cta: link(
      tasks.length ? "attention" : "coverage",
      tasks.length ? "מה דורש טיפול?" : "לכיסוי לפי רשת",
    ),
  }) +
    tiles([
      [
        "זמינות אתר הקניות",
        site ? "זמין" : "לא ידוע",
        site ? "האתר ענה תוך " + responseTime(site.ms) : hint(d, "site", ""),
        "services",
      ],
      [
        "חשבונות רשומים",
        n(val(d, "accounts")),
        hint(d, "accounts", "נכון למועד הבדיקה"),
        "people",
      ],
      [
        recorded ? "מבקרים בחצי השעה שקדמה לצילום" : "מבקרים ב־30 הדקות האחרונות",
        visitorCount(d).value,
        visitorCount(d).detail,
        "visitors",
      ],
    ]) +
    cols(
      panel(
        "כיסוי מחירים באשקלון",
        coverageSummary(d) + (a ? link("coverage", "פירוט לפי רשת") : ""),
      ),
      panel(
        "מה כדאי לבדוק",
        tasks.length
          ? tasks.slice(0, 2).map((item) => jump(...item)).join("") +
            (tasks.length > 2 ? link("attention", "לכל הפריטים לבדיקה") : "")
          : note("בבדיקות שהושלמו לא נמצאו פריטים לטיפול.") +
            link("sources", "למצב מקורות הנתונים"),
      ),
    ) +
    panel(
      "כמה מידע נשלח מאתר הקניות?",
      metricChart(d, "delivery"),
      link("usage?metric=delivery", "לפעילות השירותים"),
    ) +
    sources(
      "הזמינות נבדקת ממקום פתיחת הקונסולה. המחירים והספירות נבדקים כל אחד מול המקור שלו.",
      [[cloud + "hosting/main", "אירוח האתר"], [
        FEED + "latest.json",
        "פרסום המחירים",
      ]],
    );
}
function attention(d) {
  const items = attentionItems(d);
  const groups = [["אתר ושרתים", ["services"]], ["ביקורים באתר", ["visitors"]], ["מחירים בחנויות", [
    "prices",
    "updates",
  ]], ["מכסות", ["capacity", "recognition"]]];
  return hero(
    items.length
      ? countItems(items.length)
      : "לא נמצאו פריטים לטיפול בבדיקות שהושלמו",
    "הפריטים מסודרים לפי נושא. בחרו פריט כדי לראות מה קרה ומתי נבדק.",
    { icon: "attention" },
  ) +
    groups.map(([label, keys]) => {
      const relevant = items.filter((item) => keys.includes(item[1]));
      return relevant.length
        ? panel(label, relevant.map((item) => jump(...item)).join(""))
        : "";
    }).join("") +
    panel(
      "אילו בדיקות הושלמו?",
      jump(
        "sources",
        "sources",
        "מצב מקורות הנתונים",
        "בדיקת חיבור, הרשאות ודגימות שהתקבלו מכל מקור.",
      ),
    );
}

const sourceGroups = [
  ["מחירונים ופרסום", [
    ["ash", "מחירי אשקלון"],
    ["jerusalem", "מחירון שופרסל בירושלים"],
    ["legacyPrices", "מחירוני ירושלים הוותיקים"],
    ["runs", "יומן עדכוני המחירים"],
    ["nationalFeed", "פרסום מדריך הסניפים הארצי"],
    ["nationalSupplier", "ספק המחירים הארצי"],
  ]],
  ["אנשים וקניות", [
    ["accounts", "חשבונות רשומים"],
    ["households", "משקי בית"],
    ["trips", "קניות שסונכרנו"],
    ["legacyLists", "רשימות ותיקות"],
    ["budget", "מכסת זיהוי רשימות"],
    ["gaProperty", "חיבור למדידת ביקורים"],
    ["visitInstallation", "התקנת המדידה באתר"],
    ["visitorsNow", "מבקרים ב־30 הדקות האחרונות"],
    ["visitors", "דוח המבקרים לתקופה"],
    ["screensNow", "מסכים שנצפו בחצי השעה"],
    ["screensHistory", "מסכים שנצפו בתקופה"],
  ]],
  ["אתר וענן", [
    ["site", "זמינות אתר הקניות"],
    ["releases", "גרסאות האתר"],
    ["databases", "מסדי מסמכים"],
    ["realtime", "מסדי זמן־אמת"],
    ["buckets", "אחסון קבצים"],
    ["billing", "חיבור חיוב"],
    ["appcheck", "אימות בקשות"],
    ["enabled", "שירותים מופעלים"],
    ["machines", "מלאי המחשוב בענן"],
    ["sql", "מסדי נתונים יחסיים"],
    ["servers", "שרתים עצמאיים"],
  ]],
  ["מדידות שימוש", [
    ["apiBreakdown", "בקשות לפי שירות"],
    ...Object.entries(metricDefinitions).map(([key, def]) => [key, def[2]]),
  ]],
];
function sourceStatus(d, key) {
  const result = d.results[key];
  if (!result?.ok) return ["missing", "חסר מידע", reason(result?.code)];
  const value = result.value;
  if (key === "ash" && !value.live) {
    return ["partial", "עותק שמור", reason(value.reason)];
  }
  if (key === "servers" && value.some((server) => !server.ok)) {
    const answered = value.filter((server) => server.ok).length;
    return ["partial", "דורש בדיקה", n(answered) + " מתוך " + n(value.length) +
      " שרתים ענו. פרטי הבדיקה מופיעים בעמוד אתר ושרתים."];
  }
  if (
    (key === "servers" && !value.length) ||
    (key === "machines" && !value.configured) ||
    (key === "gaProperty" && !value.linked)
  ) {
    return [
      "partial",
      "טרם חובר",
      key === "servers"
        ? "לא הוגדר שרת עצמאי לבדיקה."
        : key === "machines"
        ? "מלאי המחשוב הכולל של Google Cloud כבוי."
        : "אין נכס מדידה מקושר לפרויקט.",
    ];
  }
  if (Object.hasOwn(metricDefinitions, key)) {
    if (value.value == null) {
      return ["partial", "אין דגימות", "הספק ענה בלי ערך מדוד לתקופה."];
    }
    return ["ok", "יש מדידה", sampled(d, key)];
  }
  if (key === "visitInstallation" && !value.installed) {
    return ["partial", "דורש בדיקה", "קובצי המדידה של האתר אינם תואמים לחיבור."];
  }
  if (key === "visitors" || key === "visitorsNow") {
    if (!webReport(d, key)?.total) return ["partial", "ללא ספירה זמינה", "אין נתון מלא לזרם של אתר הקניות."];
    return ["ok", "יש מדידה", "התקבל דוח Google Analytics לאתר הקניות."];
  }
  return [
    "ok",
    "התקבלה תשובה",
    Array.isArray(value)
      ? n(value.length) + " רשומות בתשובה"
      : "הקריאה למקור הושלמה.",
  ];
}
function sourceReport(d, show) {
  const groups = sourceGroups.map((
    [name, items],
  ) => [name, items.map(([k, title]) => [title, ...sourceStatus(d, k), checkTime(d, k)])]);
  const all = groups.flatMap(([, entries]) => entries);
  const ok = all.filter(([, state]) => state === "ok").length,
    gaps = all.length - ok;
  const onlyGaps = show === "gaps";
  return hero(
    "נתונים זמינים ב־" + n(ok) + " מתוך " + n(all.length) + " בדיקות",
    "בכל שורה מופיעים השירות שנבדק, התוצאה ושעת הבדיקה. אפשר להציג רק בדיקות שחסר בהן מידע.",
    { icon: "sources" },
  ) +
    routeTabs("הצגת מקורות", [["sources", "כל הבדיקות"], [
      "sources?show=gaps",
      "עם מידע חסר (" + n(gaps) + ")",
    ]], onlyGaps ? 1 : 0) +
    groups.map(([name, entries]) => {
      const gapsHere = entries.filter(([, s]) => s !== "ok"),
        read = entries.filter(([, s]) => s === "ok");
      const one = ([title, state, label, detail, checked]) =>
        row(
          title,
          detail + " · " + checked,
          badge(
            label,
            state === "ok" ? "ok" : state === "partial" ? "info" : "warn",
          ),
        );
      if (onlyGaps && !gapsHere.length) return "";
      return panel(
        name,
        gapsHere.map(one).join("") + (!onlyGaps && read.length
          ? fold(
            "בדיקות עם נתונים (" + n(read.length) + ")",
            read.map(one).join(""),
          )
          : ""),
      );
    }).join("") +
    (onlyGaps && !gaps ? note("לכל הבדיקות התקבלה תשובה עם נתונים.") : "");
}
function routeTabs(label, items, index) {
  return '<div class="routetabs" role="group" aria-label="' + esc(label) +
    '">' +
    items.map(([route, title], i) =>
      '<a href="#' + esc(route) + '"' +
      (i === index ? ' aria-current="true"' : "") + ">" + esc(title) + "</a>"
    ).join("") + "</div>";
}
function serviceCard(d, key, title, provider, status, description, asOf, route, action) {
  const readable = d.results[key]?.ok;
  return '<article class="service-card"><div class="service-head"><p class="service-provider">' +
    esc(provider) +
    "</p>" + badge(readable ? status[0] : "חסר מידע", readable ? status[1] : "warn") +
    "</div><h3>" + esc(title) + '</h3><p class="service-desc">' +
    esc(readable ? description : hint(d, key, "")) + "</p><dl><div><dt>זמן הנתון</dt><dd>" +
    esc(asOf || "המקור לא מסר מועד") + "</dd></div><div><dt>בדיקה אחרונה</dt><dd>" +
    esc(d.results[key]?.checkedAt ? date(d.results[key].checkedAt) : checkTime(d, key)) +
    "</dd></div></dl>" +
    (route ? link(route, action) : "") + "</article>";
}
function operations(d) {
  const site = val(d, "site"), release = val(d, "releases")?.[0], run = val(d, "runs")?.[0];
  const db = val(d, "databases"), rt = val(d, "realtime"), feed = val(d, "nationalFeed");
  const supplier = val(d, "nationalSupplier"),
    counts = val(d, "accounts"),
    live = webReport(d, "visitorsNow");
  const lastDbSample = [val(d, "reads")?.at, val(d, "writes")?.at].filter(Boolean).sort().at(-1);
  function measured(key, text) {
    const value = val(d, key)?.value;
    return value == null ? "אין מדידה של " + text : metricText(d, key) + " " + text;
  }
  function at(key) {
    return d.results[key]?.checkedAt ? date(d.results[key].checkedAt) : null;
  }
  function grid(cards) {
    return '<div class="service-grid">' + cards.map((args) => serviceCard(d, ...args)).join("") +
      "</div>";
  }
  const active = ["נגיש", "ok"], unknown = ["טרם אומת", "info"];
  const connections = val(d, "rtConnections");
  return panel(
    "האתר והנתונים של MeZol",
    grid([
      [
        "site",
        "אתר הקניות",
        "Firebase Hosting",
        ["זמין", "ok"],
        site ? "דף הבית נפתח תוך " + responseTime(site.ms) + "." : "",
        release?.at ? "פורסם ב־" + date(release.at) : null,
        "releases",
        "היסטוריית גרסאות",
      ],
      [
        "databases",
        "נתוני משקי הבית",
        "Cloud Firestore",
        db?.length ? ["מחובר", "ok"] : unknown,
        db?.length
          ? measured("reads", "קריאות") + " · " + measured("writes", "כתיבות") + " ב־" +
            d.range.days + " ימים."
          : "לא נמצא מסד מסמכים בפרויקט.",
        lastDbSample ? "סוף הדגימה " + date(lastDbSample) : null,
        "usage?metric=reads",
        "פעילות מסד הנתונים",
      ],
      [
        "realtime",
        "מסד זמן־אמת",
        "Firebase Realtime Database",
        rt?.some((r) => r.state === "ACTIVE")
          ? ["פעיל", "ok"]
          : unknown,
        rt?.length
          ? (connections?.value != null
            ? n(connections.value) + " חיבורים בדגימה האחרונה."
            : "המסד קיים. טרם התקבלה דגימה של מספר החיבורים.")
          : "לא נמצא מסד זמן־אמת בפרויקט.",
        connections?.at ? date(connections.at) : at("realtime"),
        "usage?metric=rtTraffic",
        "תעבורה במסד",
      ],
      [
        "accounts",
        "כניסה לחשבון",
        "Firebase Authentication",
        ["מחובר", "ok"],
        counts === 1 ? "חשבון אחד רשום במערכת." : "במערכת רשומים " + n(counts) + " חשבונות.",
        at("accounts"),
        "people",
        "חשבונות ומשקי בית",
      ],
      [
        "visitorsNow",
        "מדידת ביקורים",
        "Google Analytics",
        live?.total ? ["מחובר", "ok"] : unknown,
        live?.total
          ? "מבקרים פעילים בחצי השעה האחרונה · " + n(live.total.activeUsers)
          : "אין ספירה מלאה לאתר.",
        at("visitorsNow"),
        "visitors",
        "דוח המבקרים",
      ],
      [
        "aiCalls",
        "זיהוי רשימות קנייה",
        "Firebase AI Logic",
        val(d, "aiCalls")?.value != null ? ["יש מדידה", "ok"] : ["אין דגימות", "info"],
        measured("aiCalls", "פעולות זיהוי") + " ב־" + d.range.days + " ימים.",
        val(d, "aiCalls")?.at ? "סוף הדגימה " + date(val(d, "aiCalls").at) : null,
        "recognition",
        "פעילות ומכסת זיהוי",
      ],
    ]),
  ) + panel(
    "עדכון ופרסום המחירים",
    grid([
      [
        "runs",
        "עדכון המחירים האוטומטי",
        "GitHub Actions",
        run ? runState(run) : ["אין ריצות", "info"],
        run
          ? "הריצה האחרונה " + (run.state === "completed" ? "הסתיימה." : "עדיין פעילה.")
          : "לא התקבלו ריצות בטווח שנבחר.",
        run ? date(run.ended || run.started) : null,
        "updates",
        "יומן העדכונים",
      ],
      [
        "nationalFeed",
        "מדריך הסניפים הארצי",
        "GitHub Pages",
        active,
        "בקובץ ל־" + date(feed?.day) + " יש " + n(feed?.records) + " רשומות סניפים.",
        feed?.publishedAt ? "פורסם ב־" + date(feed.publishedAt) : date(feed?.day),
      ],
      [
        "nationalSupplier",
        "ספק המחירים הארצי",
        "גרסאות לעם · Over.org.il",
        supplier?.day ? active : ["חסר תאריך", "info"],
        "בודק מול ספק המחירים מהו היום האחרון שיש עבורו נתוני כיסוי.",
        supplier?.day ? date(supplier.day) : null,
      ],
    ]),
  );
}
function renderServerReview(d, servers) {
  const service = "sal-mefutzal";
  const configured = servers?.find((server) => server.name.toLowerCase() === service);
  const review = d.renderReview;
  const reviewed = review?.service === service && review.result === "absent" &&
    Number.isFinite(Date.parse(review.reviewedAt));
  if (configured?.ok) return "";
  const title = reviewed ? "השרת לא נמצא בסביבת העבודה שנבדקה" : "טרם אומתה כתובת פעילה לשרת";
  const status = configured ? "החיבור שהוגדר דורש בדיקה" : "ללא חיבור לניטור";
  const timing = reviewed
    ? '<time datetime="' + esc(review.reviewedAt) + '">' + esc(date(review.reviewedAt)) + "</time>"
    : "אין בדיקת חשבון שמורה בתצוגה זו";
  return '<section class="server-review" aria-labelledby="render-server"><div class="server-review-head">' +
    '<h2 id="render-server"><bdi lang="en">sal-mefutzal</bdi> ב־Render</h2>' +
    badge(status, "info") + "</div><h3>" + esc(title) + "</h3><p>" +
    (reviewed
      ? "ברשימת השירותים של Render לא הופיע שרת בשם הזה. כדי למדוד בקשות וזמן תגובה דרושה כתובת פעילה."
      : "כדי להציג זמינות ובקשות דרושה כתובת של שרת פעיל. אתר הקניות נבדק בנפרד.") +
    '</p><div class="review-time"><span>בדיקה ידנית אחרונה ב־Render</span><strong>' + timing +
    '</strong></div>' +
    (reviewed ? fold("מה נבדק בחשבון?", cap("נבדקו השירותים הפעילים והמושהים בסביבת העבודה הזמינה לחשבון.") +
      row("שירותים פעילים", "", badge(n(review.activeServices))) +
      row("שירותים מושהים", "", badge(n(review.suspendedServices))) +
      (review.candidateRouting === "no-server"
        ? cap("נבדקה גם הכתובת sal-mefutzal.onrender.com. לפי Render היא אינה משויכת לשרת.") : "") +
      ext("https://dashboard.render.com/", "פתיחת רשימת השירותים ב־Render")) : "") +
    "</section>";
}

function services(d) {
  const site = val(d, "site"), servers = val(d, "servers");
  const machines = val(d, "machines"),
    enabled = val(d, "enabled"),
    checks = val(d, "appcheck");
  const resources = [
    ["databases", "מסד המסמכים של משקי הבית"],
    ["realtime", "מסד זמן־אמת"],
    ["buckets", "אחסון קבצים בענן"],
    ["sql", "מסדי נתונים יחסיים"],
  ];
  const inventory = resources.map(([key, title]) => {
    const items = val(d, key);
    return row(
      title,
      items?.length
        ? items.map((x) =>
          [x.name, x.region, x.state === "ACTIVE" ? "פעיל" : x.state].filter(
            Boolean,
          ).join(" · ")
        ).join(" / ")
        : hint(d, key, "לא נמצאו משאבים מסוג זה."),
      badge(items ? n(items.length) : "אין נתון", items?.length ? "ok" : ""),
    );
  }).join("");
  const remote = servers?.length
    ? servers.map((s) => {
      const m = s.metrics;
      return row(
        s.name,
        (s.ok ? "זמן תגובה " + responseTime(s.ms) : reason(s.code)) + " · " +
          (s.checkedAt ? "נבדק ב־" + date(s.checkedAt) : checkTime(d, "servers")),
        badge(s.ok ? "השרת ענה" : "דורש בדיקה", s.ok ? "ok" : "warn"),
      ) +
        (m
          ? fold(
            "מה קרה בשרת " + s.name + "?",
            cap(m.sampledAt ? "השרת מדד את הפעילות ב־" + date(m.sampledAt) : "השרת לא מסר מתי נמדדה הפעילות.") +
            tiles([
              ["זמן פעילות", m.uptimeSeconds == null ? "—" : n(m.uptimeSeconds / 3600) + " שעות", "מאז ההפעלה"],
              ["זיכרון בשימוש", bytes(m.rss), "זיכרון פיזי של התהליך"],
              ["בקשות שהגיעו", n(m.requests.total), "מאז ההפעלה"],
              ["שגיאות שרת", n(m.requests.serverErrors), "בקשות שהשרת התקשה להשלים"],
            ]) +
              table(["מדד", "ערך"], [
                ["שיטת אחסון", esc(m.store)],
                ["רשומות במטמון", n(m.cacheEntries)],
                ["קריאות משותפות ל־PriceIL", n(m.sharedPriceCalls)],
                ["בקשות בתור", n(m.priceQueue)],
                ["שגיאות לקוח", n(m.requests.clientErrors)],
                ["זיכרון ערימה", esc(bytes(m.heapUsed))],
                ["זמן מעבד מצטבר", n(m.cpuSeconds) + " שניות"],
              ]),
          )
          : s.ok
          ? cap("מידע נוסף על השרת · " + reason(s.detail))
          : "");
    }).join("")
    : "";
  const compute = [
    "compute.googleapis.com",
    "run.googleapis.com",
    "cloudfunctions.googleapis.com",
    "container.googleapis.com",
    "appengine.googleapis.com",
  ];
  return hero(
    site ? "אתר הקניות ענה לבדיקה" : "זמינות האתר טרם אומתה",
    site
      ? "אתר הקניות מתארח ב־Firebase. דף הבית נפתח תוך " + responseTime(site.ms) +
        ". " + checkTime(d, "site") + "."
      : hint(d, "site", ""),
    {
      icon: "services",
      cta: ext("https://me-zol.web.app/", "פתיחת אתר הקניות"),
    },
  ) +
    renderServerReview(d, servers) +
    (remote ? panel("שרתים עצמאיים שחוברו", remote) : "") +
    (!servers ? warn(hint(d, "servers", "")) : "") +
    operations(d) +
    panel(
      "פרטים נוספים על התשתית",
      fold("מסדי נתונים ואחסון בענן", inventory) + fold(
        "מלאי מחשוב ושירותים מופעלים",
        (machines?.configured
          ? (machines.items.length
            ? table(
              ["משאב", "סוג", "אזור", "מצב"],
              machines.items.map((
                m,
              ) => [esc(m.name), esc(m.type), esc(m.region), esc(m.state)]),
            )
            : note("בדיקת המלאי הושלמה ולא נמצאו מופעי מחשוב מהסוגים שנבדקו."))
          : cap(
            machines
              ? "המלאי הכולל של Google Cloud כבוי. מצב הממשקים מופיע בהמשך."
              : hint(d, "machines", ""),
          )) +
          (enabled
            ? compute.map((id) =>
              row(
                serviceNames[id],
                id,
                badge(
                  enabled.some((s) => s.id === id) ? "ממשק מופעל" : "ממשק כבוי",
                  "info",
                ),
              )
            ).join("") +
              fold(
                "כל הממשקים המופעלים (" + n(enabled.length) + ")",
                table(
                  ["שירות", "מזהה"],
                  enabled.map((
                    s,
                  ) => [
                    esc(serviceNames[s.id] || s.title),
                    "<bdi>" + esc(s.id) + "</bdi>",
                  ]),
                ),
              )
            : warn(hint(d, "enabled", ""))),
      ) +
        fold(
          "אימות בקשות מהאפליקציה",
          checks
            ? checks.map((c) =>
              row(
                serviceNames[c.service] || c.service,
                "Firebase App Check",
                badge(
                  ({ ENFORCED: "נאכף", UNENFORCED: "ללא אכיפה" })[c.mode] ||
                    c.mode,
                  "info",
                ),
              )
            ).join("") || note("לא התקבלו שירותים.")
            : warn(hint(d, "appcheck", "")),
        ) +
        fold(
          "פרטי בדיקת אתר הקניות",
          site
            ? row(
              "מזהה הבנייה שהאתר מציג",
              site.release,
              badge("HTTP " + site.status, "ok"),
            )
            : warn(hint(d, "site", "")),
        ),
    ) +
    sources("המלאי מתייחס לפרויקט MeZol ולשרתים שחוברו לקונסולה.", [[
      cloud + "settings/general",
      "הגדרות הענן",
    ]]);
}
function timeline(items) {
  return '<ol class="timeline">' +
    items.map(([title, detail, side, more]) =>
      '<li><div class="event"><div><strong>' +
      esc(title) + "</strong><p>" + esc(detail) + "</p></div>" + (side || "") +
      "</div>" + (more || "") + "</li>"
    ).join("") + "</ol>";
}
function releasesPage(d) {
  const items = val(d, "releases"), last = items?.[0];
  const types = {
    DEPLOY: "פרסום גרסה",
    ROLLBACK: "חזרה לגרסה קודמת",
    SITE_DISABLE: "השבתת האתר",
  };
  const action = (r) => types[r.type] || r.type || "שינוי באתר";
  return hero(
    last
      ? action(last) + " ב־" + date(last.at)
      : items
      ? "טרם נמצאו גרסאות שפורסמו"
      : "יומן הגרסאות אינו זמין",
    last
      ? "זוהי הפעולה האחרונה שדווחה בשירות האירוח. אפשר לפתוח כל גרסה כדי לראות מה פורסם בה."
      : hint(d, "releases", "גרסאות יופיעו כאן אחרי פרסום באתר."),
    { icon: "releases" },
  ) +
    (last
      ? tiles([["פעולות ביומן", n(items.length), "עד 15 הפעולות האחרונות"], [
        "קבצים בגרסה האחרונה",
        n(last.files),
        "לפי שירות האירוח",
      ], ["נפח הגרסה האחרונה", bytes(last.bytes), "סך גודלי הקבצים"]])
      : "") +
    panel(
      "היסטוריית גרסאות",
      items?.length
        ? timeline(
          items.map((
            r,
            i,
          ) => [
            action(r),
            date(r.at) + " · שעון ישראל",
            i === 0 ? badge("האחרונה", "ok") : "",
            fold(
              "פרטי הגרסה",
              row("מזהה הגרסה", r.version || "לא דווח") +
                row("קבצים וגודל", n(r.files) + " קבצים · " + bytes(r.bytes)),
            ),
          ]),
        )
        : note(hint(d, "releases", "היומן ריק.")),
    ) +
    sources("היומן מציג את פעולות האירוח האחרונות, לפי סדר הפרסום.", [[
      cloud + "hosting/main",
      "הגרסאות ב־Firebase",
    ]]);
}
function options(items, selected) {
  return items.map(([v, label]) =>
    '<option value="' + esc(v) + '"' + (selected === v ? " selected" : "") +
    ">" + esc(label) + "</option>"
  ).join("");
}
export function branchRows(d, filter) {
  const q = (filter.q || "").trim().toLocaleLowerCase("he");
  const rows = stores(d).filter((s) =>
    (filter.city === "all" || !filter.city || s.city === filter.city) &&
    (filter.chain === "all" || !filter.chain || s.chain === filter.chain) &&
    (!filter.status || filter.status === "all" ||
      (filter.status === "issues"
        ? ["stale", "missing"].includes(s.status)
        : s.status === filter.status)) &&
    (!q ||
      [s.name, s.id, s.chain, s.city].some((v) =>
        String(v).toLocaleLowerCase("he").includes(q)
      ))
  );
  rows.sort((
    a,
    b,
  ) => ({ missing: 0, stale: 1, verified: 2, dated: 3 }[a.status] -
      { missing: 0, stale: 1, verified: 2, dated: 3 }[b.status] ||
    a.name.localeCompare(b.name, "he"))
  );
  const filtered = q ||
    [filter.city, filter.status, filter.chain].some((v) => v && v !== "all");
  if (!catalogSources.some(([key]) => val(d, key))) {
    return {
      rows,
      filtered,
      summary: hero(
        "עדיין אין רשימת סניפים להצגה",
        "אפשר לבדוק בהמשך העמוד אילו מקורות חסרים.",
        { icon: "prices" },
      ),
      html: note("עדיין לא התקבלו מחירונים להצגה."),
    };
  }
  const single = filtered && rows.length === 1 ? rows[0] : null;
  const summary = hero(
    single
      ? single.name
      : filtered
      ? (rows.length
        ? "נמצאו " + n(rows.length) + " סניפים לפי הבחירה"
        : "לא נמצאו סניפים לפי הבחירה")
      : "ברשימה " + n(rows.length) + " סניפים מהמחירונים שנקראו",
    single
      ? statusText[single.status][0] + " · " +
        (single.reason || "מועד פרסום המחירון " + date(single.published))
      : filtered
      ? "אפשר לשנות את הסינון או לפתוח סניף כדי לראות את המחירים ואת תאריך הבדיקה."
      : "חפשו סניף ובחרו בשמו כדי לראות מתי המחירון פורסם וכמה מחירים יש בו.",
    { icon: "prices" },
  );
  const list = rows.map((s) => {
    const field = (label, value) =>
      "<div><dt>" + esc(label) + "</dt><dd>" + esc(value) + "</dd></div>";
    return '<details class="branch-item"' +
      (rows.length === 1 && q ? " open" : "") +
      '><summary><span class="branch-id"><strong>' +
      esc(s.name) + "</strong><small>" +
      esc([s.city, s.chain].filter(Boolean).join(" · ")) + "</small></span>" +
      branchTag(s) +
      '</summary><div class="branch-body">' +
      (s.reason && !single ? warn(s.reason) : "") +
      '<dl class="facts">' +
      field(
        "מחירים למוצרים ארוזים",
        s.status === "missing" ? "טרם אומת" : n(s.offers),
      ) +
      field(
        "מחירים לפי משקל",
        s.status === "missing" ? "טרם אומת" : n(s.weighted),
      ) +
      field("פרסום המחירון", date(s.published)) +
      field("בדיקה אחרונה", date(s.checked)) + field("מזהה סניף", s.id) +
      "</dl></div></details>";
  }).join("");
  return {
    rows,
    filtered,
    summary,
    html: '<div class="result-head">' + cap(
      rows.length === 1 ? "סניף אחד בתצוגה" : n(rows.length) + " סניפים בתצוגה",
    ) +
      (filtered ? link("prices", "ניקוי הסינון") : "") + "</div>" +
      (rows.length ? '<div class="branches">' + list + "</div>" : note(
        "אין סניפים שמתאימים לבחירה. אפשר לנקות את הסינון או לחפש שם אחר.",
      )),
  };
}
function prices(d, filters) {
  const all = stores(d),
    available = catalogSources.filter(([k]) => val(d, k)).length;
  const filterSelect = (id, title, items, value) =>
    '<label class="field">' + esc(title) + '<select id="' + id + '">' +
    options(items, value) + "</select></label>";
  const choices = (key) =>
    [...new Set(all.map((s) => s[key]).filter(Boolean))].sort((a, b) =>
      a.localeCompare(b, "he")
    ).map((v) => [v, v]);
  const form =
    '<div class="filters"><label class="field searchfield">חיפוש סניף<input type="search" id="branch-search" placeholder="שם סניף או מספר" value="' +
    esc(filters.q) + '"></label>' +
    filterSelect(
      "city",
      "עיר",
      [["all", "כל הערים"], ...choices("city")],
      filters.city,
    ) +
    filterSelect(
      "chain",
      "רשת",
      [["all", "כל הרשתות"], ...choices("chain")],
      filters.chain,
    ) +
    filterSelect("store-status", "מצב מחירון", [
      ["all", "כל המצבים"],
      ["issues", "דורש בדיקה"],
      ["verified", "מאומת"],
      ["missing", "חסר אימות"],
      ["stale", "דורש עדכון"],
      ["dated", "מחירון מתוארך"],
    ], filters.status) + "</div>";
  const result = branchRows(d, filters);
  const controls = '<details class="fold filter-fold"' +
    (result.filtered ? "" : " open") + "><summary>חיפוש וסינון</summary>" +
    form + "</details>";
  return '<div id="branch-snapshot">' + result.summary + "</div>" +
    panel(
      "רשימת הסניפים",
      controls + '<div id="branch-results">' + result.html + "</div>",
      '<button class="btn" id="export-branches">ייצוא הסניפים</button>',
    ) +
    (available !== catalogSources.length
      ? panel(
        "מחירונים שחסרים ברשימה",
        catalogSources.filter(([k]) => !val(d, k)).map(([k, label]) =>
          row(label, hint(d, k, ""))
        ).join(""),
      )
      : "") +
    sources(
      "הצעת מחיר נספרת פעם אחת לכל שילוב של מוצר וסניף. המחירונים המתוארכים בירושלים משקפים את מועד הפרסום המוצג.",
      [[FEED + "latest.json", "פרסום אשקלון"], [
        "https://me-zol.web.app/#source",
        "המקורות באתר הקניות",
      ]],
    );
}
function coverageSummary(d) {
  const { a, verified, total } = branchData(d);
  if (!a || !total) {
    return note(hint(d, "ash", "טרם התקבלו סניפים לחישוב הכיסוי."));
  }
  const ratio = Math.round(100 * verified / total);
  return '<div class="coverfigure"><div class="ring" style="--covered:' +
    ratio + '%" aria-hidden="true"><bdi>' + n(ratio) + "%</bdi></div>" +
    "<div><strong>" +
    esc(n(verified) + " מתוך " + n(total) + " סניפים מאומתים") +
    "</strong><p>" +
    esc(
      total === verified
        ? "כל סניפי אשקלון עברו את בדיקת המחירון."
        : branchAttention(total - verified),
    ) + "</p></div></div>";
}
function coverage(d) {
  const { a, total, verified } = branchData(d);
  const chains = new Map();
  for (const s of a?.stores || []) {
    const by = chains.get(s.chain) || { total: 0, ok: 0 };
    by.total++;
    if (s.status === "verified") by.ok++;
    chains.set(s.chain, by);
  }
  const rows = [...chains].sort(([a, x], [b, y]) =>
    x.ok / x.total - y.ok / y.total || a.localeCompare(b, "he")
  ).map(([chain, c]) => {
    const route = "prices?" +
      new URLSearchParams({ city: "אשקלון", chain }).toString();
    return '<a class="coverrow" href="#' + esc(route) + '"><span><strong>' +
      esc(chain || "רשת ללא שם") + "</strong><span>" +
      esc(n(c.ok) + " מתוך " + n(c.total) + " מאומתים") + "</span></span>" +
      meter(c.ok, c.total) + "</a>";
  }).join("");
  const jerusalem = catalogSources.slice(1).map(([key, title]) => {
    const s = val(d, key);
    const dates = s
      ? [...new Set(s.stores.map((row) => row.published).filter(Boolean))]
        .sort()
      : [];
    const span = dates.length
      ? " · פרסום " + date(dates[0]) +
        (dates.length > 1 ? " עד " + date(dates.at(-1)) : "")
      : "";
    return row(
      title,
      s ? n(s.stores.length) + " סניפים" + span : hint(d, key, ""),
      badge(s ? "מתוארך" : "חסר מידע", s ? "info" : "warn"),
    );
  }).join("");
  return hero(
    a
      ? "ל־" + n(verified) + " מתוך " + n(total) +
        " סניפי אשקלון יש מחירון מאומת"
      : "כיסוי אשקלון ממתין לנתונים",
    a?.live
      ? "כל רשת נבדקת לפי הסניפים שמחירוניהם אומתו בעדכון היומי האחרון."
      : a
      ? "מוצג העותק השמור של מחירון אשקלון."
      : hint(d, "ash", ""),
    { icon: "coverage" },
  ) +
    cols(
      panel(
        "כמה סניפים מכוסים בכל רשת באשקלון?",
        rows || note(hint(d, "ash", "אין סניפים להשוואה.")),
      ),
      panel(
        "כיסוי המחירון היומי",
        coverageSummary(d) +
          link("prices?city=" + encodeURIComponent("אשקלון"), "לסניפי אשקלון"),
      ) +
        panel(
          "מחירונים מתוארכים בירושלים",
          jerusalem +
            link(
              "prices?city=" + encodeURIComponent("ירושלים"),
              "לסניפי ירושלים",
            ),
        ),
    ) +
    sources(
      "שיעור הכיסוי מחלק את מספר הסניפים עם מחירון מאומת במספר הסניפים שנכללו באותו מקור.",
      [[FEED + "latest.json", "פרסום המחירים"]],
    );
}
function catalogPage(d, source) {
  const index = Math.max(
    0,
    catalogSources.findIndex(([key]) => key === source),
  );
  const [key, label, type] = catalogSources[index], c = val(d, key);
  const tabs = routeTabs(
    "בחירת מחירון",
    catalogSources.map(([k, t]) => ["catalog?source=" + k, t]),
    index,
  );
  const storesWithPrices = c?.stores.filter((s) =>
    s.offers > 0 || s.weighted > 0
  ).length;
  return hero(
    c
      ? "מחירון " + label + " כולל " + n(c.products) + " מוצרים ארוזים"
      : "אין נתוני מבחר עבור " + label,
    "אותו מוצר יכול להימכר בכמה סניפים. כל מחיר של אותו מוצר בסניף אחר נספר כהצעה נוספת.",
    { icon: "catalog" },
  ) +
    tabs +
    (c
      ? tiles([["מוצרים ארוזים", n(c.products), "רשומות במחירון הנבחר"], [
        "מוצרים לפי משקל",
        n(c.weights),
        "רשומות שנמדדות בקילוגרמים",
      ], [
        "סניפים עם הצעות",
        n(storesWithPrices),
        "מתוך " + n(c.stores.length) + " סניפים במקור",
      ]])
      : "") +
    panel(
      "הצעות במחירון " + label,
      c
        ? row(
          "מחירים למוצרים ארוזים",
          "מחיר למוצר ארוז בסניף מסוים",
          badge(n(c.offers), "ok"),
        ) +
          row(
            "מחירים לפי משקל",
            "מחיר לקילוגרם בסניף מסוים",
            badge(n(c.weightedOffers), "ok"),
          ) +
          cap(
            type + (key === "ash"
              ? " · " + feedLabel(c)
              : " · תאריך הפרסום מופיע בפרטי הסניף"),
          )
        : note(hint(d, key, "")),
    ) +
    sources("כל מחירון נספר בנפרד. מוצרים יכולים להופיע ביותר ממקור אחד.", [[
      key === "ash" ? FEED + "latest.json" : "https://me-zol.web.app/#source",
      "מקור המחירון",
    ]]);
}
function runState(r) {
  return r.state !== "completed"
    ? ["בתהליך", "info"]
    : r.outcome === "success"
    ? ["הצלחה", "ok"]
    : r.outcome === "failure"
    ? ["נכשלה", "bad"]
    : r.outcome === "cancelled"
    ? ["בוטלה", "warn"]
    : [r.outcome || "ללא תוצאה", "warn"];
}
const eventLabel = (event) =>
  ({
    schedule: "עדכון אוטומטי",
    workflow_dispatch: "עדכון בהפעלה ידנית",
    push: "עדכון בעקבות שינוי בקוד",
  })[event] || event;
function duration(r) {
  if (!r.ended) return "—";
  const s = Math.round((Date.parse(r.ended) - Date.parse(r.started)) / 1000);
  if (!Number.isFinite(s) || s < 0) return "—";
  if (s < 60) return s === 1 ? "שנייה אחת" : n(s) + " שניות";
  const minutes = Math.floor(s / 60), seconds = s % 60;
  const minuteText = minutes === 1 ? "דקה" : n(minutes) + " דקות";
  return seconds ? minuteText + " ו־" + n(seconds) + " שנ׳" : minuteText;
}
function updates(d) {
  const runs = val(d, "runs"), a = val(d, "ash"), last = runs?.[0];
  const finished = runs?.filter((r) => r.state === "completed"),
    ok = finished?.filter((r) => r.outcome === "success").length;
  const title = !last
    ? runs
      ? "לא היו עדכוני מחירים בטווח שנבחר"
      : "יומן עדכוני המחירים אינו זמין"
    : last.state !== "completed"
    ? "עדכון המחירים האחרון עדיין בתהליך"
    : last.outcome === "success"
    ? "עדכון המחירים האחרון הסתיים בהצלחה"
    : last.outcome === "failure"
    ? "עדכון המחירים האחרון נכשל"
    : "עדכון המחירים האחרון הסתיים ללא הצלחה";
  const journal = runs?.length
    ? timeline(
      runs.map((
        r,
      ) => [
        eventLabel(r.event),
        date(r.started) + (r.ended ? " · משך " + duration(r) : ""),
        badge(...runState(r)),
        ext(
          RUNS + "/runs/" + encodeURIComponent(r.id),
          "פרטי עדכון " + n(r.number),
        ),
      ]),
    )
    : note(hint(d, "runs", "לא נמצאו עדכונים בתקופה שנבחרה."));
  return hero(
    title,
    last
      ? eventLabel(last.event) + " ב־" + date(last.started) + ". " +
        feedLabel(a) + "."
      : hint(d, "runs", "כאן יופיע כל ניסיון לעדכן את מחירוני החנויות."),
    { icon: "updates" },
  ) +
    tiles([[
      "ניסיונות עדכון",
      n(runs?.length),
      "ב־" + d.range.days + " הימים האחרונים, כולל היום",
    ], [
      "עדכונים שהצליחו",
      n(ok),
      finished
        ? "מתוך " + n(finished.length) + " שהסתיימו"
        : hint(d, "runs", ""),
    ], [
      "משך העדכון האחרון",
      last ? duration(last) : "—",
      last
        ? (last.ended ? "מתחילת העדכון עד סיומו" : "יתפרסם בסיום העדכון")
        : hint(d, "runs", "אין עדכון בטווח"),
    ]]) +
    cols(
      panel("יומן עדכוני המחירים", journal),
      panel(
        "המחירון שפורסם באתר",
        row(
          "מחירון אשקלון",
          a?.live
            ? "הקובץ שהתקבל תואם לטביעת האימות שפורסמה לצדו."
            : a
            ? reason(a.reason)
            : hint(d, "ash", ""),
          badge(
            a?.live ? "אומת" : a ? "עותק שמור" : "חסר מידע",
            a?.live ? "ok" : "warn",
          ),
        ) +
          row("בדיקת המחירון האחרונה", date(a?.checked)) +
          (a?.live
            ? fold(
              "טביעת האימות של הקובץ",
              cap("SHA-256") + '<p class="hash"><bdi>' + esc(a.digest) +
                "</bdi></p>",
            )
            : "") +
          jump(
            "coverage",
            "coverage",
            "כיסוי הסניפים",
            "לראות אילו סניפים קיבלו מחירון מאומת.",
          ),
      ) +
        (finished?.length
          ? panel(
            "שיעור הצלחה",
            '<p class="large-number"><bdi>' + n(100 * ok / finished.length) +
              "%</bdi></p>" +
              meter(ok, finished.length) +
              cap("מתוך העדכונים שהסתיימו בטווח שנבחר."),
          )
          : ""),
    ) +
    sources("עדכוני מחירים נמדדים עד רגע הבדיקה. השעות ביומן לפי שעון ישראל.", [
      [RUNS + "/workflows/prices.yml", "כל העדכונים ב־GitHub"],
      [FEED + "latest.json", "פרסום המחירון"],
    ]);
}
function cloudCountsAccess(d, keys, remote) {
  return remote && keys.some((key) => d.results[key]?.code === "scope")
    ? '<p class="notice">לקריאת הספירות דרוש חיבור נוסף לחשבון Google. חלון ההרשאה של Google כולל גם אפשרויות שינוי. הקונסולה קוראת את הספירות בלבד.</p><button class="btn" id="extra-access">חיבור ספירות הענן</button>'
    : "";
}
function people(d, remote) {
  const hh = val(d, "households");
  const counts = [
    ["חשבונות רשומים", "accounts", "אנשים שפתחו חשבון"],
    ["משקי בית", "households", "משקי בית שנשמרו בענן"],
    ["קניות שנשמרו", "trips", "קבלות שהגיעו לענן"],
    ["רשימות ותיקות", "legacyLists", "רשימות מגרסת סאלי"],
  ];
  return hero(
    hh === null
      ? "ספירת משקי הבית ממתינה לנתונים"
      : hh === 1
      ? "משק בית אחד נשמר בענן"
      : n(hh) + " משקי בית נשמרו בענן",
    "הספירה כוללת חשבונות וקניות שסונכרנו עם MeZol. רשימות של אורחים נשמרות במכשיר שלהם.",
    { icon: "people" },
  ) +
    tiles(
      counts.map((
        [title, key, detail],
      ) => [title, n(val(d, key)), hint(d, key, detail)]),
    ) +
    cloudCountsAccess(d, counts.map(([, key]) => key), remote) +
    panel(
      "איך לקרוא את הספירות",
      row(
        "חשבון ומשק בית",
        "אדם יכול לפתוח חשבון לפני שנשמר משק הבית הראשון שלו.",
      ) +
        row("קנייה שמורה", "קנייה שהושלמה וסונכרנה מהטלפון לענן.") +
        jump(
          "visitors",
          "visitors",
          "כמה אנשים ביקרו באתר?",
          "למדידה של פעילות באתר לאורך זמן.",
        ),
    ) +
    sources("הספירות מצטברות עד מועד הבדיקה. הקונסולה מקבלת מספרים מצרפיים.", [[
      cloud + "authentication/users",
      "ניהול חשבונות",
    ], [cloud + "firestore", "מסד הנתונים"]]);
}
function recognition(d, remote) {
  const b = val(d, "budget"), daily = b?.day;
  const remaining = (w) => Math.max(0, w.limit - w.used);
  const win = (w, title) =>
    w
      ? '<div class="allowance"><div><h3>' + esc(title) + "</h3>" +
        badge(n(remaining(w)) + " פנויות", w.used >= w.limit ? "warn" : "ok") +
        "</div>" +
        meter(w.used, w.limit) +
        cap(
          n(w.used) + " בקשות נוצלו מתוך " + n(w.limit) + ". " +
            (w.until && !w.expired
              ? "החלון מסתיים ב־" + date(w.until) + "."
              : "החלון הבא מתחיל בבקשה חדשה."),
        ) + "</div>"
      : row(title, hint(d, "budget", ""), badge("אין נתון", "warn"));
  return hero(
    daily
      ? "נותרו " + n(remaining(daily)) + " בקשות זיהוי במכסת היממה"
      : "יתרת זיהוי הרשימות אינה זמינה",
    "שליחת צילום לפענוח משתמשת בבקשת זיהוי. כאן רואים כמה בקשות נותרו ומתי המכסה מתחדשת.",
    { icon: "recognition" },
  ) +
    cloudCountsAccess(d, ["budget"], remote) +
    cols(
      panel(
        "כמה בקשות נשארו?",
        win(b?.minute, "בדקה") + win(daily, "ב־24 שעות"),
      ),
      panel(
        "פעולות זיהוי שדווחו",
        '<p class="large-number"><bdi>' + esc(metricText(d, "aiCalls")) +
          "</bdi></p>" + metricChart(d, "aiCalls"),
      ),
    ) +
    panel(
      "פרטי המדידה",
      fold(
        "איך נספרת בקשת זיהוי?",
        cap(
          "מונה האפליקציה מתקדם כשהבקשה נשמרת. גרף הפעילות מבוסס על הפעולות ששירות הזיהוי דיווח שביצע.",
        ),
      ) +
        fold(
          "נתוני הפלט של Gemini",
          row(
            "יחידות טקסט שנוצרו",
            sampled(d, "aiTokens"),
            badge(metricText(d, "aiTokens"), "info"),
          ),
        ),
    ) +
    sources("היתרות מתייחסות לרגע הבדיקה. התרשים מתייחס לתקופה שנבחרה.", [[
      cloud + "firestore",
      "מונה האפליקציה",
    ], [
      "https://console.cloud.google.com/monitoring?project=me-zol",
      "מדידות הענן",
    ]]);
}
export function visitorCount(d) {
  const live = webReport(d, "visitorsNow");
  return {
    value: n(live?.total?.activeUsers),
    detail: live?.total
      ? checkTime(d, "visitorsNow")
      : hint(d, "visitorsNow", "אין ספירה זמינה לאתר"),
  };
}
export function liveVisitorPanel(d, recorded = false) {
  const live = webReport(d, "visitorsNow"), count = live?.total?.activeUsers;
  const observed = Number.isFinite(count);
  const when = checkTime(d, "visitorsNow");
  return '<section class="pulse" data-od-id="page-snapshot" aria-labelledby="live-heading">' +
    '<div class="pulse-intro"><span class="pulse-icon">' + glyph(pages.visitors[1]) +
    '</span><h2 id="live-heading">' +
    (recorded ? "מבקרים בחצי השעה שקדמה לצילום" : "מבקרים ב־30 הדקות האחרונות") + "</h2></div>" +
    '<div class="pulse-value"><strong><bdi>' + n(count) + "</bdi></strong><span>" +
    (observed
      ? (count === 1 ? "מבקר פעיל באתר הקניות" : "מבקרים פעילים באתר הקניות")
      : "הספירה אינה זמינה") +
    "</span></div>" +
    '<div class="pulse-foot"><span>' + esc(when) + "</span><span>" +
    esc(
      observed
        ? n(live.total.screenPageViews) + " צפיות במסכים בחצי השעה"
        : hint(d, "visitorsNow", "Google לא מסרה ספירה מלאה"),
    ) +
    "</span></div></section>";
}
function visitors(d, recorded) {
  const report = webReport(d, "visitors"), total = report?.total;
  const property = val(d, "gaProperty"), site = val(d, "site");
  const installation = val(d, "visitInstallation");
  const tag = site?.visitTag && installation?.installed;
  const dates = report?.startDay && report?.endDay
    ? date(report.startDay) + " עד " + date(report.endDay)
    : "עד אתמול, לפי שעון הדוח";
  const window = n(d.range.days) + " הימים המלאים האחרונים";
  const url = property?.id
    ? "https://analytics.google.com/analytics/web/#/p" + encodeURIComponent(property.id) +
      "/reports/intelligenthome"
    : cloud + "analytics";
  return '<div id="visitor-live">' + liveVisitorPanel(d, recorded) + "</div>" +
    '<section class="visitor-period"><div class="period-intro"><h2>' + esc(window) +
    "</h2><p>" + esc(dates) + " · " + esc(checkTime(d, "visitors")) + "</p></div>" +
    tiles([
      ["מבקרים פעילים", n(total?.activeUsers), "כל מבקר נספר פעם אחת לאורך התקופה"],
      ["ביקורים", n(total?.sessions), "אותו מבקר יכול לחזור כמה פעמים"],
      ["צפיות במסכים", n(total?.screenPageViews), "מספר הפעמים שנפתח מסך באתר"],
    ]) +
    (report && !total?.sessions && total ? cap("Google לא דיווחה על ביקורים בימים שנבחרו.") : "") +
    (!total ? warn(hint(d, "visitors", "אין ספירה מלאה לתקופה.")) : "") + "</section>" +
    (report?.days?.length
      ? panel(
        "ביקורים לפי יום",
        chart(
          report.days.map((r) => ({
            day: r.date.slice(0, 4) + "-" + r.date.slice(4, 6) + "-" + r.date.slice(6),
            value: r.sessions,
          })),
        ),
      )
      : "") +
    (report?.thresholded || webReport(d, "visitorsNow")?.thresholded
      ? note("Google הגבילה את פירוט הדוח כדי לשמור על פרטיות המבקרים.")
      : "") +
    cols(
      panel(
        "מי נספר בדוח?",
        cap(
          "הספירה כוללת ביקורים באתר הקניות מדפדפנים שאישרו מדידה. שימוש באפליקציית Android נספר בזרם נפרד. אותו אדם עשוי להיספר שוב ממכשיר אחר.",
        ) +
          cap(
            "המדידה הנוכחית באתר הופעלה ב־28 בנובמבר 2026. ימים קודמים עשויים להופיע ללא ביקורים מדודים.",
          ),
      ),
      panel(
        "מצב החיבור",
        row(
          "שליחת ביקורים מהאתר",
          tag ? "המדידה מופעלת אחרי הסכמה." : "פרטי ההתקנה זמינים בעמוד מקורות הנתונים.",
          badge(tag ? "מותקן" : "דורש בדיקה", tag ? "ok" : "warn"),
        ) +
          row(
            "קריאת הדוח לתקופה",
            checkTime(d, "visitors"),
            badge(report ? "מחובר" : "דורש בדיקה", report ? "ok" : "warn"),
          ),
      ),
    ) +
    jump("screens", "screens", "אילו מסכים נפתחו?", "צפיות ומבקרים בכל מסך של אתר הקניות.") +
    sources("מקור הספירה הוא Google Analytics של אתר MeZol.", [[url, "פתיחת Google Analytics"], [
      cloud + "analytics",
      "הדוח ב־Firebase",
    ]]);
}
function screensPage(d, recorded) {
  const recent = webReport(d, "screensNow"), first = recent?.items[0];
  function screenList(key) {
    const report = webReport(d, key);
    if (!report) return warn(hint(d, key, "טרם התקבל דוח מסכים לאתר."));
    if (!report.items.length) {
      return note(
        report.thresholded
          ? "Google הגבילה את הפירוט מטעמי פרטיות."
          : "לא דווחו צפיות במסכים בתקופה הזאת.",
      );
    }
    const list = table(
      ["מסך באתר", "צפיות", "מבקרים פעילים"],
      report.items.map((item) => [esc(item.name), n(item.views), n(item.users)]),
    );
    return list + (report.thresholded ? cap("Google הגבילה חלק מהפירוט מטעמי פרטיות.") : "");
  }
  const history = webReport(d, "visitors");
  const dates = history?.startDay && history?.endDay
    ? " · " + date(history.startDay) + " עד " + date(history.endDay)
    : "";
  const tied = first && recent.items.filter((item) => item.views === first.views).length > 1;
  return hero(
    tied
      ? "נמדדו צפיות ב־" + n(recent.items.length) + " מסכים בחצי שעה"
      : first
      ? "המסך הנצפה ביותר בחצי שעה הוא " + first.name
      : recent
      ? (recent.thresholded ? "Google הגבילה את פירוט המסכים בחצי השעה שנבדקה" : "לא דווחו צפיות במסכים בחצי השעה שנבדקה")
      : "דוח המסכים טרם התקבל",
    "כל פתיחה של מסך נספרת כצפייה. מבקר אחד יכול לפתוח כמה מסכים.",
    { icon: "screens", cta: link("visitors", "לסך המבקרים באתר") },
  ) +
    panel(
      recorded ? "בחצי השעה שקדמה לצילום" : "ב־30 הדקות האחרונות",
      cap(checkTime(d, "screensNow")) + screenList("screensNow"),
    ) +
    panel(
      "ב־" + n(d.range.days) + " הימים המלאים האחרונים",
      cap(checkTime(d, "screensHistory") + dates) + screenList("screensHistory"),
    ) +
    sources("Google Analytics מציגה את שמות המסכים הכלליים באתר הקניות.", [[
      cloud + "analytics",
      "הדוח ב־Firebase",
    ]]);
}
function usage(d, chosen) {
  const calls = val(d, "api")?.value;
  const apiRows = [...(val(d, "apiBreakdown") || [])].sort((a, b) =>
    b.total - a.total
  ).map((a) => [esc(serviceNames[a.name] || a.name), n(a.total), n(a.errors)]);
  const headers = ["שירות", "בקשות", "תשובות שגיאה"];
  const hist = Object.entries(metricDefinitions).filter(([, v]) =>
    ["sum", "distribution"].includes(v[1])
  );
  if (!hist.some(([k]) => k === chosen)) chosen = "delivery";
  const select =
    '<label class="field metric-choice">מה להציג בתרשים<select id="metric-choice">' +
    options(hist.map(([k, v]) => [k, v[2]]), chosen) + "</select></label>";
  return hero(
    calls != null
      ? "שירותי הענן דיווחו על " + n(calls) + " בקשות"
      : "פעילות השירותים בתקופה שנבחרה",
    "בקשה היא פנייה לשירות, למשל כדי לקרוא רשימה או לשמור שינוי. הספירה כוללת גם פניות מכלי ניהול.",
    { icon: "usage" },
  ) +
    tiles([["תשובות שגיאה", metricText(d, "errors"), sampled(d, "errors")], [
      "קריאות ממסד הנתונים",
      metricText(d, "reads"),
      sampled(d, "reads"),
    ], ["שמירות במסד הנתונים", metricText(d, "writes"), sampled(d, "writes")]]) +
    panel("פעילות לפי יום", select + metricChart(d, chosen)) +
    panel(
      "בקשות לפי שירות",
      apiRows.length
        ? table(headers, apiRows.slice(0, 5)) +
          (apiRows.length > 5
            ? fold(
              "עוד " + n(apiRows.length - 5) + " שירותים",
              table(headers, apiRows.slice(5)),
            )
            : "")
        : note(hint(d, "apiBreakdown", "לא התקבלו דגימות בתקופה.")),
    ) +
    panel(
      "פירוט המדידות",
      fold(
        "כל מדדי הפעילות לתקופה",
        table(
          ["מה נמדד", "ערך", "כיסוי"],
          hist.map((
            [key, def],
          ) => [
            esc(def[2]),
            "<bdi>" + esc(metricText(d, key)) + "</bdi>",
            esc(sampled(d, key)),
          ]),
        ),
      ) +
        jump(
          "capacity",
          "capacity",
          "כמה מקום פנוי נשאר?",
          "אחסון, מכסות וחיבור החיוב של הפרויקט.",
        ),
    ) +
    sources(
      "המדדים מחברים את הימים שבהם התקבלה דגימה. דיווחי הספק עשויים להגיע באיחור.",
      [[
        "https://console.cloud.google.com/monitoring?project=me-zol",
        "מדידות הענן",
      ]],
    );
}
function capacity(d) {
  const bill = val(d, "billing");
  const quota = (usedKey, limitKey, label) => {
    const used = val(d, usedKey)?.value, limit = val(d, limitKey)?.value;
    const ratio = used != null && limit > 0 ? 100 * used / limit : null;
    const level = ratio == null ? "אין מספיק נתונים לחישוב" : n(ratio) + "% נוצלו";
    return panel(
      label,
      '<div class="quotahead"><strong><bdi>' + esc(bytes(used)) +
        "</bdi></strong>" +
        badge(level, ratio == null ? "info" : ratio >= 100 ? "warn" : "ok") +
        "</div>" + meter(used, limit) +
        row("המכסה הכוללת", sampled(d, limitKey), badge(bytes(limit))) +
        row(
          "כמה נשאר",
          sampled(d, usedKey),
          badge(ratio == null ? "—" : bytes(Math.max(0, limit - used)), "info"),
        ),
    );
  };
  const used = val(d, "hostingSize")?.value,
    limit = val(d, "hostingLimit")?.value;
  const dbMetrics = ["dbSize", "dbConnections", "rtSize", "rtConnections"];
  return hero(
    used != null && limit > 0
      ? used >= limit
        ? "מכסת האחסון של האתר נוצלה"
        : "נותרו כ־" + bytes(limit - used) + " לאחסון האתר"
      : "כמה מקום ותעבורה זמינים לאתר?",
    "שירות האירוח מדווח כמה מקום תופסות הגרסאות וכמה מידע נשלח בחודש המכסה. לכל מדידה מופיע המועד שלה.",
    { icon: "capacity" },
  ) +
    cols(
      quota("hostingSize", "hostingLimit", "מקום לגרסאות האתר"),
      quota("monthlyTraffic", "monthlyLimit", "תעבורת האתר בחודש המכסה"),
    ) +
    panel(
      "חיוב ואחסון נוסף",
      row(
        "חיבור החיוב לפרויקט",
        bill == null
          ? hint(d, "billing", "")
          : bill
          ? "הפרויקט מחובר לחשבון חיוב."
          : "הפרויקט פועל ללא חיבור לחשבון חיוב.",
        badge(bill == null ? "לא ידוע" : bill ? "מחובר" : "כבוי", "info"),
      ) +
        fold(
          "אחסון וחיבורים במסדי הנתונים",
          dbMetrics.map((key) =>
            row(
              metricDefinitions[key][2],
              sampled(d, key),
              badge(metricText(d, key)),
            )
          ).join(""),
        ),
    ) +
    sources(
      "נפחי האחסון והתעבורה מוצגים לפי הדגימה האחרונה של כל מדד. התצוגה משתמשת ביחידות של 1,024 בייט לק״ב.",
      [[cloud + "usage", "שימוש ומכסות ב־Firebase"]],
    );
}
export function draw(page, d, params = {}, remote = false, recorded = false) {
  const filters = {
    q: params.q || "",
    city: params.city || "all",
    chain: params.chain || "all",
    status: params.status || "all",
  };
  const group = sectionOf(page);
  const header = '<div class="pagehead"><div><h1 tabindex="-1">' +
    esc(pages[page][0]) +
    '</h1><p class="stamp">' + (recorded ? "תמונת מצב שנשמרה ב־" : "איסוף הנתונים הסתיים ב־") +
    '<time datetime="' + esc(d.finishedAt || d.collectedAt) +
    '">' + esc(date(d.finishedAt || d.collectedAt)) +
    "</time> · שעון ישראל</p></div>" +
    (["overview", "visitors", "screens", "recognition", "updates", "usage", "sources", "services"]
        .includes(page)
      ? '<div class="report-period"><span>תקופת הדוח</span>' + rangeButtons(d.range.days) + '</div>'
      : "") +
    "</div>";
  const render = {
    overview: () => overview(d, recorded),
    attention,
    sources: () => sourceReport(d, params.show),
    coverage,
    prices: () => prices(d, filters),
    catalog: () => catalogPage(d, params.source),
    updates,
    people: () => people(d, remote),
    visitors: () => visitors(d, recorded),
    screens: () => screensPage(d, recorded),
    recognition: () => recognition(d, remote),
    services,
    releases: releasesPage,
    usage: () => usage(d, params.metric),
    capacity,
  };
  return '<div class="report ' + group.id + '" data-view="' + page + '">' +
    header + readingGuide(page) + render[page](d) + "</div>";
}
