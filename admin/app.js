import { checkedSource, collect, googleReader, requireOwner, SourceError, visitorReport } from "./data.js";
import {
  bindNavigation,
  branchRows,
  draw,
  esc,
  glyph,
  liveVisitorPanel,
  pages,
  visitorCount,
  reason,
  renderNavigation,
  sections,
} from "./view.js";

const pilotUI = new URLSearchParams(location.search).get("pilot-ui") === "1";
let pilotReport, inspectPilotDirectory;
if (pilotUI) {
  ({ pilotReport, inspectPilotDirectory } = await import("./pilot-report.js"));
  pages.pilot = ["בריאות פיילוט המחירים", pages.coverage[1], "דוח צל מקור מחירון שחזור"];
  sections.find((group) => group.id === "market").items.push("pilot");
  const css = document.createElement("link");
  css.rel = "stylesheet";
  css.href = new URL("./pilot-report.css", import.meta.url).href;
  document.head.append(css);
}
const $ = (id) => document.getElementById(id);
const main = $("main");
bindNavigation();
let mode = "", snapshot = null, days = 7, pending = false, generation = 0;
let sdk = null,
  sdkPromise = null,
  token = null,
  expires = 0,
  expiryTimer,
  logged = false;
const cache = new Map();
let params = {}, page = "overview";
function route() {
  const [key, query] = location.hash.slice(1).split("?");
  page = Object.hasOwn(pages, key) ? key : "overview";
  params = Object.fromEntries(new URLSearchParams(query || ""));
}
function setQuery(values) {
  Object.assign(params, values);
  const q = new URLSearchParams(
    Object.entries(params).filter(([, v]) => v && v !== "all"),
  );
  history.replaceState(null, "", "#" + page + (q.size ? "?" + q : ""));
}
function speak(text) {
  $("announce").textContent = text;
}
function button(id, label, icon = "") {
  return '<button type="button" class="btn" id="' + id + '">' +
    (icon ? glyph(icon) : "") + esc(label) + "</button>";
}
function actions() {
  if (logged && page === "pilot") {
    $("actions").innerHTML = button("logout", "יציאה");
    return;
  }
  $("actions").innerHTML = logged
    ? (button("refresh", pending ? "מרענן…" : "רענון", pages.updates[1]) +
      button("export", "ייצוא נתונים") + button("logout", "יציאה"))
    : "";
  if (logged) {
    $("refresh").disabled = pending;
    $("export").disabled = !snapshot || pending;
  }
}
function navigation() {
  renderNavigation(page);
  $("mode").textContent = mode === "local"
    ? "חיבור פרטי מהמחשב"
    : mode === "cloud"
    ? "חיבור לחשבון Google"
    : "";
  document.title = pages[page][0] + " · ניהול MeZol";
}
function gate(title, body, extra = "") {
  main.innerHTML =
    '<section class="gate"><span class="word" lang="en">MeZol</span><h1>' +
    esc(title) + "</h1><p>" + esc(body) + "</p>" + extra + "</section>";
}
function loading() {
  gate(
    "אוסף את תמונת המצב",
    "קורא את מדדי הענן, המחירונים והריצות האחרונות.",
    '<div class="loading" role="status" aria-label="קריאת נתונים"></div>',
  );
}
function show(focus = false) {
  navigation();
  actions();
  if (logged && (page === "pilot" || snapshot)) {
    main.innerHTML = page === "pilot" ? pilotReport(params.view) : draw(page, snapshot, params, mode === "cloud");
    if (focus) main.querySelector("h1")?.focus({ preventScroll: true });
  }
}
function privateGate() {
  gate(
    "פתיחה פרטית מהמחשב",
    "כדי לפתוח חלון ניהול מורשה, יש לפתוח במחשב את הקובץ ״פתיחת הקונסולה.command״ שבתיקיית המסירה.",
  );
}
function cloudGate(message) {
  gate(
    "כניסה למרכז הניהול",
    message ||
      "הכניסה מיועדת לחשבון Google שמנהל את פרויקט MeZol. נתוני הניהול נקראים לאחר בדיקת הרשאה.",
    '<button id="login" class="btn primary">כניסה עם Google</button>',
  );
}
function clearAccess() {
  ++generation;
  clearTimeout(expiryTimer);
  logged = false;
  token = null;
  expires = 0;
  cache.clear();
  snapshot = null;
  pending = false;
  actions();
}
async function initializeCloud() {
  const config =
    await (await fetch("/__/firebase/init.json", { cache: "no-store" })).json();
  if (
    config.projectId !== "me-zol" ||
    !["me-zol.firebaseapp.com", "me-zol.web.app"].includes(config.authDomain)
  ) throw new SourceError("config");
  const base = "https://www.gstatic.com/firebasejs/11.10.0/";
  const [apps, authApi] = await Promise.all([
    import(base + "firebase-app.js"),
    import(base + "firebase-auth.js"),
  ]);
  const app = apps.initializeApp(config, "mezol-owner");
  const auth = authApi.initializeAuth(app, {
    persistence: authApi.inMemoryPersistence,
    popupRedirectResolver: authApi.browserPopupRedirectResolver,
  });
  auth.useDeviceLanguage();
  sdk = { auth, authApi };
  return sdk;
}
function cloudSDK() {
  return sdkPromise ??= initializeCloud().catch((error) => {
    sdkPromise = null;
    throw error;
  });
}
async function login(expanded = false) {
  const b = $(expanded ? "extra-access" : "login");
  if (b) b.disabled = true;
  try {
    const { auth, authApi } = await cloudSDK();
    const provider = new authApi.GoogleAuthProvider();
    for (
      const scope of [
        "cloud-platform.read-only",
        "monitoring.read",
        "analytics.readonly",
        ...(expanded ? ["firebase", "datastore"] : []),
      ]
    ) {
      provider.addScope("https://www.googleapis.com/auth/" + scope);
    }
    provider.setCustomParameters({ prompt: "select_account" });
    const result = await authApi.signInWithPopup(auth, provider);
    const candidate = authApi.GoogleAuthProvider.credentialFromResult(result)
      ?.accessToken;
    if (!candidate) throw new SourceError("auth");
    await requireOwner(googleReader(() => candidate));
    clearAccess();
    token = candidate;
    expires = Date.now() + 54 * 60000;
    logged = true;
    expiryTimer = setTimeout(
      () => logout("פג תוקף החיבור המאובטח. אפשר להיכנס שוב."),
      54 * 60000,
    );
    await refresh();
  } catch (e) {
    if (e.code === "auth/popup-closed-by-user" && logged) {
      if (b) b.disabled = false;
      return;
    }
    clearAccess();
    await sdk?.authApi.signOut(sdk.auth).catch(() => {});
    const message = e.code === "auth/popup-closed-by-user"
      ? "חלון הכניסה נסגר."
      : e.code === "auth/popup-blocked"
      ? "הדפדפן חסם את חלון הכניסה. יש לאפשר חלונות קופצים לאתר ולנסות שוב."
      : e instanceof SourceError
      ? reason(e.code)
      : "הכניסה לא הושלמה. בדקו שהדפדפן מחובר ושיש לחשבון הרשאה לפרויקט.";
    cloudGate(message);
  }
}
async function logout(message) {
  clearAccess();
  if (mode === "cloud") {
    await sdk?.authApi.signOut(sdk.auth).catch(() => {});
    cloudGate(message);
  } else {
    await fetch("/admin/api/logout", {
      method: "POST",
      credentials: "same-origin",
    }).catch(() => {});
    privateGate();
  }
}
async function refresh(force = false, focusPeriodOn = null) {
  if (page === "pilot" && logged) { show(); return; }
  const id = ++generation, target = days;
  pending = true;
  actions();
  if (!snapshot) loading();
  try {
    let next;
    if (mode === "local") {
      const url = "/admin/api/snapshot?days=" + target +
        (force ? "&refresh=1" : "");
      const result = await fetch(url, {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (result.status === 401) {
        if (id === generation) {
          clearAccess();
          privateGate();
        }
        return;
      }
      if (!result.ok) throw new SourceError("connection");
      next = await result.json();
    } else {
      if (!token || Date.now() >= expires) {
        await logout("פג תוקף החיבור. אפשר להיכנס שוב.");
        return;
      }
      const entry = cache.get(target);
      if (!force && entry && Date.now() - entry.at < 240000) next = entry.data;
      else {
        const currentToken = token;
        next = await collect({
          days: target,
          google: googleReader(() => currentToken),
          servers: async () => {
            throw new SourceError("unconfigured");
          },
        });
      }
    }
    if (id !== generation || !logged) return;
    if (
      next.schema !== 1 || next.project !== "me-zol" ||
      next.range?.days !== target
    ) throw new SourceError("invalid");
    snapshot = next;
    cache.set(target, { data: next, at: Date.now() });
    pending = false;
    show();
    if (focusPeriodOn === page && document.activeElement === document.body) {
      main.querySelector('[data-days][aria-pressed="true"]')?.focus({
        preventScroll: true,
      });
    }
    speak("תמונת המצב עודכנה עבור " + target + " ימים.");
  } catch (e) {
    if (id !== generation) return;
    pending = false;
    actions();
    if (page === "pilot" && logged) { show(); return; }
    if (snapshot) {
      show();
      const p = document.createElement("p");
      p.className = "notice warn";
      p.textContent = "הרענון נכשל. מוצגים הנתונים ממועד הבדיקה הקודם.";
      main.prepend(p);
    } else {gate(
        "הנתונים לא נטענו",
        reason(e.code),
        button("retry", "ניסיון נוסף"),
      );}
  }
}
// Only the visible visitor indicator refreshes in the background. Period reports keep their own timestamps.
let readingLive = false;
async function updateLiveVisitors() {
  if (
    readingLive || !logged || pending || !snapshot || document.hidden ||
    !["overview", "visitors"].includes(page)
  ) return;
  const report = snapshot, last = Date.parse(report.results.visitorsNow?.checkedAt || "");
  if (Number.isFinite(last) && Date.now() - last < 55000) return;
  readingLive = true;
  try {
    let result;
    if (mode === "local") {
      const response = await fetch("/admin/api/visitors-now", {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (response.status === 401 && logged) {
        clearAccess();
        privateGate();
        return;
      }
      if (!response.ok) throw new SourceError("connection");
      result = await response.json();
      if (typeof result.ok !== "boolean" || !Number.isFinite(Date.parse(result.checkedAt))) {
        throw new SourceError("invalid");
      }
    } else {
      if (!token || Date.now() >= expires) return;
      const currentToken = token;
      const property = report.results.gaProperty;
      result = await checkedSource(() => {
        if (!property?.ok) throw new SourceError(property?.code || "unlinked");
        return visitorReport(googleReader(() => currentToken), property.value, 7, true);
      });
    }
    if (!logged || pending || report !== snapshot) return;
    report.results.visitorsNow = result;
    const slot = $("visitor-live");
    if (slot) slot.innerHTML = liveVisitorPanel(report);
    const tile = main.querySelector('a.metric[href="#visitors"]');
    if (tile) {
      const count = visitorCount(report);
      const display = tile.querySelector("bdi");
      display.textContent = count.value === "—" ? "אין נתון" : count.value;
      display.classList.toggle("missing-value", count.value === "—");
      tile.querySelector("p").textContent = count.detail;
    }
  } catch {
    // The last confirmed reading remains visible with its original check time.
  } finally {
    readingLive = false;
  }
}
window.setInterval(updateLiveVisitors, 60000);
document.addEventListener("visibilitychange", updateLiveVisitors);
function save(bytes, name, type) {
  const url = URL.createObjectURL(new Blob([bytes], { type })),
    a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 6000);
}
function exportBranches() {
  const rows = branchRows(snapshot, params).rows,
    keys = [
      "id",
      "name",
      "city",
      "chain",
      "status",
      "published",
      "checked",
      "offers",
      "weighted",
      "reason",
    ];
  const states = {
    verified: "מאומת",
    missing: "חסר אימות",
    stale: "דורש עדכון",
    dated: "צילום מתוארך",
  };
  const quote = (v) => {
    let s = String(v ?? "");
    if (/^[=+@\-\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replaceAll('"', '""') + '"';
  };
  const header = [
    "מזהה",
    "שם סניף",
    "עיר",
    "רשת",
    "מצב",
    "פרסום",
    "בדיקה",
    "הצעות ארוזות",
    "הצעות במשקל",
    "סיבה",
  ];
  const csv = [
    header,
    ...rows.map((r) =>
      keys.map((k) =>
        k === "status"
          ? states[r.status]
          : r.status === "missing" && ["offers", "weighted"].includes(k)
          ? ""
          : r[k]
      )
    ),
  ].map((r) => r.map(quote).join(",")).join("\r\n");
  save(
    "\ufeff" + csv,
    "MeZol-branches-" + snapshot.collectedAt.slice(0, 10) + ".csv",
    "text/csv;charset=utf-8",
  );
}
function filterBranches() {
  setQuery({
    q: $("branch-search").value,
    city: $("city").value,
    chain: $("chain").value,
    status: $("store-status").value,
  });
  const { html, rows, summary } = branchRows(snapshot, params);
  $("branch-snapshot").innerHTML = summary;
  $("branch-results").innerHTML = html;
  speak("סניפים בתצוגה · " + rows.length);
}
document.addEventListener("input", (e) => {
  if (e.target.id === "branch-search" && snapshot) filterBranches();
});
document.addEventListener("change", (e) => {
  if (["city", "chain", "store-status"].includes(e.target.id) && snapshot) {
    filterBranches();
  }
  if (e.target.id === "metric-choice" && snapshot) {
    setQuery({ metric: e.target.value });
    show();
    $("metric-choice").focus({ preventScroll: true });
  }
});
document.addEventListener("click", (e) => {
  const buttonEl = e.target.closest("button");
  if (!buttonEl) return;
  const id = buttonEl.id;
  if (logged && page === "pilot" && buttonEl.hasAttribute("data-directory-read")) {
    void inspectPilotDirectory(buttonEl);
  }
  if (id === "login") void login();
  if (id === "extra-access") void login(true);
  if (id === "logout") void logout();
  if (id === "refresh" || id === "retry") void refresh(true);
  if (id === "export" && snapshot && logged) {
    save(
      JSON.stringify(snapshot, null, 2),
      "MeZol-" + snapshot.collectedAt.slice(0, 10) + "-" + snapshot.range.days +
        "d.json",
      "application/json",
    );
  }
  if (id === "export-branches" && snapshot && logged) exportBranches();
  if (buttonEl.dataset.days && logged) {
    const value = Number(buttonEl.dataset.days);
    if ([7, 30].includes(value) && value !== days) {
      days = value;
      snapshot = null;
      void refresh(false, page);
    }
  }
});
document.querySelector(".skip").addEventListener("click", (e) => {
  e.preventDefault();
  main.focus();
});
window.addEventListener("hashchange", () => {
  route();
  show(true);
  if (logged && page !== "pilot" && !snapshot && !pending) void refresh();
  void updateLiveVisitors();
  window.scrollTo(0, 0);
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted && logged) {
    if (mode === "cloud" && Date.now() >= expires) {
      void logout();
    } else void refresh();
  }
});
async function boot() {
  route();
  navigation();
  if (["127.0.0.1", "localhost", "[::1]"].includes(location.hostname)) {
    try {
      const res = await fetch("/admin/api/session", { cache: "no-store" });
      if (res.ok) {
        const s = await res.json();
        if (s.local) {
          mode = "local";
          logged = s.authorized;
          navigation();
          if (logged) await refresh();
          else privateGate();
          return;
        }
      }
    } catch {}
  }
  if (location.protocol !== "https:") {
    privateGate();
    return;
  }
  mode = "cloud";
  navigation();
  cloudGate();
  void cloudSDK().catch(() => {});
}
void boot();
