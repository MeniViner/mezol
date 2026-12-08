import {
  amountLabel,
  inputQty,
  linePrice,
  packageInfo,
  replacement,
  sizeLabel,
  weighted,
} from "./measure.js";
import { Model } from "./model.js";
import { decodeDirectory, loadNationalBranch, nationalDirectory } from "./national.js";
import {
  familyBranches,
  normalize,
  openCatalog,
  parseRequest,
  priceWindow,
  productPhoto,
} from "./prices.js";
import {
  addText,
  blankState,
  copy,
  envelope,
  hydrate,
  israelDay,
  loadedGuest,
  mergeStates,
  migratePrevious,
  newId,
  remember,
  requestItem,
} from "./state.js";
import {
  finishLink,
  firebaseServices,
  googleLogin,
  HouseholdCloud,
  importOldCloud,
  logout,
  mailLink,
  pendingLink,
  syncHousehold,
} from "./cloud.js";
import { departments, identifyDepartments } from "../hosting/departments.js";
import { reserveAI } from "./quota.js";
import { priceStatus, savedCopy } from "../hosting/daily-prices.js";
import { checkoutCell, createServingClient, productFromServing, releaseKey, requestLine, servingProduct } from "./serving.js";
import { comparablePlans, nationalPlans } from "./serving-plan.js";
const params = new URLSearchParams(location.search),
  example = params.get("example") === "family";
const pilotEnabled = params.get("national-shopping") === "1";
const pilotUI = pilotEnabled && params.get("pilot-ui") === "1";
const serving = pilotEnabled ? createServingClient() : null;
const pilot = { products: new Map(), branches: new Map(), legacyBranches: new Map(), directory: null, legacy: false };
const useServing = () => pilotEnabled && !pilot.legacy && !pilot.error;
const ART =
  '<img src="/household/citrus.svg" class="citrus" width="110" height="102" alt="">';
let catalog,
  D,
  B = {},
  fixed = [],
  common = [],
  services = null,
  user = null,
  sync = null,
  boxState;
let authStatus = "loading",
  syncStatus = "local",
  storageIssue = false,
  scopeKey = "",
  transition = 0,
  legacyChecked = false;
const sampleNS = params.get("trial");
const sessionSuffix = sampleNS && /^[a-z0-9-]{1,48}$/i.test(sampleNS)
  ? ":" + sampleNS
  : "";
const guestKey = example
  ? "mezol:family-example:v1" + sessionSuffix
  : "mezol:household:guest:v1";
const scopeFor = (uid) => "mezol:household:user:" + uid;
const idleFields = () => ({
  quickLine: "",
  search: "",
  filter: "all",
  altSearch: "",
  notice: "",
  undo: null,
  paste: "",
  draftLines: [],
  draftReceipts: {},
  keepSaved: false,
  attest: false,
});
let S = blankState();
const cadenceNames = {
  week: "כל שבוע",
  fortnight: "כל שבועיים",
  month: "כל חודש",
  flex: "לפי הצורך",
};

const clean = (v) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[c]),
  );
const cleanText = (v) =>
  String(v ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
const norm = normalize;
const money = (n) =>
  new Intl.NumberFormat("he-IL", {
    minimumFractionDigits: n % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(n / 100);
const cash = (n) =>
  !Number.isFinite(n)
    ? "טרם תומחר"
    : '<bdi class="num">₪' + money(n) + "</bdi>";
const dateNow = () =>
  new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Jerusalem",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
const dateLabel = (s) =>
  s
    ? new Intl.DateTimeFormat("he-IL", {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(s + "T12:00:00Z"))
    : "לפי הצורך";
const qmap = (list) => Object.fromEntries(list.map((x) => [x.id, x.qty]));
function applyCatalog(next) {
  catalog = next;
  D = { branches: next.branches, items: next.sample };
  fixed = next.sample.filter((x) => !x.id.startsWith("request-"));
  common = fixed.filter((x) => x.common);
  rebuildBranches();
  if (next.branchAliases?.size) {
    const canonical = id => next.branchAliases.get(id) || id;
    S.prefs.branches = [...new Set(S.prefs.branches.map(canonical))];
    S.prefs.base = canonical(S.prefs.base);
  }
}
const national = {directory:[], quotes:new Map()};
const branchTasks = new Map(), branchErrors = new Set();
let nationalBusy = false, directoryError = false, lastNational = 0, directoryTask;
function rebuildPrices() {
  applyCatalog(priceLoader.build(national));
}
function branchFreshness(b) {
  if (branchTasks.has(b.key)) return "מחירון בטעינה…";
  const published = b.quoteStamp || b.verifiedAt?.replace("T", " ").slice(0,16) || (!b.partial && b.fileStamp) || b.date || "";
  const label = b.partial ? "גיבוי חלקי · " + (b.quoteSource || "") +
    (b.changeOnly ? " · תאריך המחיר הוותיק בגיבוי " : " · מחירים מ־") + b.date :
    published ? "מחירון " + published : "מועד מחירון לא ידוע";
  if (branchErrors.has(b.key)) return label + (b.verifiedAt ? " · מוצג העותק המובנה" : " · טעינת המחירים נכשלה");
  const backup = b.fullBackup ? " · גיבוי מלא · " + b.quoteSource + " · " + b.quoteRows.toLocaleString("he-IL") + " מוצרים" : "";
  const older = b.fullBackup && b.date < new Date(Date.now() - 3 * 86400000).toISOString().slice(0,10);
  return label + backup + (older ? " · מחירון ישן" : "") + (b.offline ? " · עותק שמור" : "");
}
function requestBranchPrices(force = false) {
  if (useServing()) return Promise.resolve();
  const selected = selectedBranches().filter(b => b.national && b.key);
  const keep = new Set(selected.map(b => b.key));
  for (const key of national.quotes.keys()) if (!keep.has(key)) national.quotes.delete(key);
  for (const b of selected) {
    if (branchTasks.has(b.key) || !force && (national.quotes.has(b.key) || branchErrors.has(b.key))) continue;
    const official = national.directory.find(store => store.key === b.key);
    const task = loadNationalBranch(official || b, force).then(data => {
      if (selectedBranches().some(x => x.key === b.key)) national.quotes.set(b.key,data);
      branchErrors.delete(b.key);
    }).catch(() => branchErrors.add(b.key)).finally(() => {
      branchTasks.delete(b.key);
      rebuildPrices();
      if (!selectedBranches().some(x => x.key === b.key)) return;
      if (route.name === "branches" && box.querySelector("#branchhits")) {
        box.querySelector("#branchhits").innerHTML = branchHits(ui.branchQuery || "");
      } else if (route.name === "catalog" || route.name === "match") {
        const hits = document.getElementById("hits");
        if (hits) hits.innerHTML = route.name === "catalog" ? hitList(ui.search,"catalog") : hitList(ui.altSearch,"match");
      } else safeRedraw();
    });
    branchTasks.set(b.key, task);
  }
  return Promise.all([...branchTasks.values()]);
}
function refreshNational(force = false) {
  if (directoryTask) return directoryTask;
  nationalBusy = true;
  directoryTask = (async () => {
    if (!national.directory.length) {
      try {
        const r = await fetch("/national-directory.json");
        if (r.ok) national.directory = decodeDirectory(await r.json());
        rebuildPrices();
        if (route.name === "branches") safeRedraw();
        void requestBranchPrices();
      } catch { /* The public feed also provides the directory. */ }
    }
    try {
      national.directory = await nationalDirectory();
      directoryError = false;
      lastNational = Date.now();
    } catch { directoryError = true; }
    nationalBusy = false;
    rebuildPrices();
    if (route.name === "branches") safeRedraw();
    await requestBranchPrices(force);
  })().finally(() => { directoryTask = null; nationalBusy = false; });
  return directoryTask;
}
function quoteNotice() {
  if (pilotEnabled) {
    if (useServing()) return servingNotice();
    return servingFallbackNotice() + legacyNotice();
  }
  return legacyNotice();
}
function legacyNotice() {
  if (!national.directory.length && nationalBusy && S.prefs.branches.some(id => id.startsWith("il-"))) {
    return note("טוענים את מחירי הסניפים שנבחרו…");
  }
  const chosen = selectedBranches();
  const loading = chosen.filter(b => branchTasks.has(b.key)).length;
  const partial = chosen.filter(b => b.partial || branchErrors.has(b.key) || b.offline).length;
  return loading ? note("מחירונים בטעינה · " + loading + " סניפים. ההשוואה תתעדכן בסיום.") :
    partial ? callout("חלק מהסניפים מוצגים בגיבוי או חסרים",
      "בדקו את המקור, התאריך וכיסוי המוצרים לפני היציאה.", true, "go", "source") : chosen.some(b => b.fullBackup) ? note("ההשוואה כוללת מחירון גיבוי מלא. תאריך הפרסום מופיע ליד כל סניף.") : "";
}
function rebuildBranches() {
  B = { ...S.locations, ...catalog.stores };
  pilot.branches.clear();
  pilot.legacyBranches.clear();
  if (!pilot.directory && !Object.values(S.locations).some((b) => b.servingSourceKey)) return;
  const bySource = new Map(Object.values(catalog.stores).map((branch) => [branch.key, branch.id]));
  const byOfficial = new Map(Object.values(catalog.stores).flatMap((branch) => {
    const match = /^PriceFull(\d+)-(\d+)-(\d+)-/i.exec(branch.file || "");
    return match ? [["mezol:store:v1:" + match.slice(1).map(
      (part, i) => i > 0 ? part.replace(/^0+(?=\d)/, "") : part
    ).join(":"), branch.id]] : [];
  }));
  for (const [id, branch] of Object.entries(S.locations)) {
    if (!branch.servingSourceKey) continue;
    const legacy = bySource.get(branch.servingSourceKey) || byOfficial.get(id);
    if (legacy && legacy !== id && B[legacy].city === branch.city) {
      pilot.legacyBranches.set(id, legacy);
      B[id] = { ...B[legacy], id };
    }
  }
  for (const store of Object.values(pilot.directory?.stores || {})) {
    if (!store.name || store.physical_status === "online" || store.closure_status === "closed" ||
        store.classification_hints?.includes("name_suggests_closed")) continue;
    const legacy = bySource.get(store.source_key) || byOfficial.get(store.id);
    const id = S.prefs.branches.includes(store.id) ? store.id :
      (legacy && (!B[legacy].city || B[legacy].city === store.city) ? legacy : store.id);
    pilot.branches.set(id, store);
    if (legacy && id !== legacy && B[legacy].city === store.city) {
      pilot.legacyBranches.set(id, legacy);
      B[id] = { ...B[legacy], id };
    }
    if (useServing()) B[id] = { ...B[id], id, name: store.name, city: store.city,
      address: store.address, kind: B[id]?.kind || "", serving: store };
    else if (!B[id]) B[id] = { id, name: store.name, city: store.city, address: store.address };
  }
}
function startLegacyFeeds() {
  void refreshNational();
  void refreshPrices();
}
function servingFailure() {
  if (pilot.error) return;
  pilot.error = true;
  rebuildBranches();
  startLegacyFeeds();
  safeRedraw();
}
async function loadPilotDirectory(force = false) {
  if (pilot.directoryTask || pilot.legacy) return pilot.directoryTask;
  if (force) serving.clear();
  pilot.error = false;
  if (force) { pilot.directory = null; ui.pilotQuote = null; rebuildBranches(); }
  pilot.directoryTask = (async () => {
    try {
      const result = await serving.read({ operation: "directory" });
      if (pilot.legacy) return;
      pilot.directory = result;
      rebuildBranches();
    } catch { if (!pilot.legacy) servingFailure(); }
  })().finally(() => { pilot.directoryTask = null; safeRedraw(); });
  return pilot.directoryTask;
}
function clubIds(id) {
  try {
    const value = JSON.parse(localStorage.getItem("mezol:serving-clubs:" + scopeKey) || "{}")[id];
    return Array.isArray(value) ? value : [];
  } catch { return []; }
}
function saveClubFields() {
  try {
    const key = "mezol:serving-clubs:" + scopeKey;
    const prefs = JSON.parse(localStorage.getItem(key) || "{}");
    for (const field of box.querySelectorAll("[data-club]")) {
      const id = field.dataset.club;
      const selected = [...box.querySelectorAll("input[data-club-store]:checked")]
        .filter((input) => input.dataset.clubStore === id).map((input) => input.value);
      const ids = [...new Set([...selected, ...field.value.trim().split(/[\s,]+/).filter(Boolean)])];
      if (ids.length > 30 || ids.some((club) => !/^[\w-]{1,100}$/.test(club))) return false;
      if (ids.length) prefs[id] = ids;
      else delete prefs[id];
    }
    localStorage.setItem(key, JSON.stringify(prefs));
    return true;
  } catch { return false; }
}
function pilotBasket() {
  const stores = S.prefs.branches.flatMap((id) => pilot.branches.has(id)
    ? [[id, pilot.branches.get(id)]] : []);
  const release = pilot.directory && releaseKey(pilot.directory);
  const rows = Object.entries(S.today).map(([id, qty]) => {
    const item = get(id);
    return { id, qty, item, line: requestLine(item, qty, release) };
  });
  const counts = new Map();
  for (const { line } of rows) if (line) counts.set(line.product_id, (counts.get(line.product_id) || 0) + 1);
  for (const row of rows) if (counts.get(row.line?.product_id) > 1) {
    row.line = null;
    row.duplicate = true;
  }
  const lines = rows.flatMap(({ line }) => line ? [line] : []);
  const regions = [...new Set(stores.map(([, store]) => store.region))];
  const limit = lines.length > 50 || regions.length > 8;
  const request = !limit && lines.length && stores.length
    ? { operation: "basket", regions, store_ids: stores.map(([, store]) => store.id), lines }
    : null;
  return { rows, stores, limit, request, key: JSON.stringify([release, request]) };
}
function pilotPending() {
  if (S.prefs.branches.length && !pilot.directory) return true;
  const basket = pilotBasket();
  return basket.request && ui.pilotQuote?.key !== basket.key;
}
function requestPilotBasket() {
  if (!pilot.directory) return;
  const { key, request } = pilotBasket(), owner = ui, scope = scopeKey;
  if (!request || owner.pilotBasketTask === key ||
      owner.pilotQuote?.key === key && Date.now() - owner.pilotQuote.receivedAt < 60_000) return;
  owner.pilotBasketTask = key;
  void serving.read(request).then((data) => {
    if (owner !== ui || scope !== scopeKey || !useServing() || pilotBasket().key !== key) return;
    if (releaseKey(data) !== releaseKey(pilot.directory)) { void loadPilotDirectory(true); return; }
    owner.pilotQuote = { key, data, receivedAt: serving.receivedAt(data) };
    safeRedraw();
  }).catch(() => {
    if (owner === ui && scope === scopeKey && useServing() && pilotBasket().key === key) servingFailure();
  }).finally(() => { if (owner.pilotBasketTask === key) owner.pilotBasketTask = null; });
}
const freshnessText = { fresh: "עדכני", aging: "מתיישן", stale: "מחיר ישן",
  unknown: "מועד מקור לא ידוע", future: "חותמת מקור עתידית" };
const provenanceText = { archive: "ארכיון", direct: "קמעונאי ישיר", retailer: "קמעונאי", fallback: "גיבוי",
  aggregator: "מקור חלופי", unknown: "מקור לא מזוהה", not_observed: "מקור לא נצפה" };
function sourceTime(stamp) {
  if (!Number.isFinite(Date.parse(stamp))) return "";
  return new Intl.DateTimeFormat("he-IL", { dateStyle: "short", timeStyle: "short",
    timeZone: "Asia/Jerusalem" }).format(new Date(stamp));
}
function servingBranchDetails(store) {
  const source = store.audit?.provenance;
  return [store.data_kind === "incremental" ? "קובצי רשת מנורמלים" : "מחירון שפורסם",
    provenanceText[source] || source || "מקור לא מזוהה",
    store.audit?.retained === true && "נתונים שנשמרו מפרסום קודם",
    sourceTime(store.source_timestamp),
    store.physical_status === "unknown" && !store.address && "כתובת לא אומתה",
    store.price_coverage !== "available" && "מחירון חסר",
  ].filter(Boolean).join(" · ");
}
function servingRowDetails(r) {
  const details = [freshnessText[r.freshness], sourceTime(r.priceDate),
    r.fallback && "מקור גיבוי", r.substitute && "כולל תחליף שאושר",
    r.promotion && (r.promotion.club_id === "0" ? "מבצע חושב" : "מבצע מועדון חושב")];
  return details.filter(Boolean).map((value) => " · " + clean(value)).join("");
}
function servingFallbackNotice() {
  return callout(pilot.error ? "מנוע המחירים הארצי אינו זמין כרגע" : "מוצגים הפידים הקיימים",
    "מוצרים וסניפים שנוספו ממקור v1 נשארים ברשימה. יוצג מחיר רק כשיש התאמה בפיד הקיים.",
    !!pilot.error, "pilotSource", "v1");
}
function releaseLabel(release) {
  const value = String(release || "");
  return /^[a-f\d]{64}$/i.test(value) ? value.slice(0, 12) : sourceTime(value) || value;
}
function pilotStoreName(branch) {
  if (!pilotUI || !branch?.serving || !selectedBranches().some((other) =>
    other.id !== branch.id && other.name === branch.name)) return branch?.name;
  return branch.name + " · סניף " + branch.serving.id.split(":").at(-1);
}
function reviewableRows() {
  const release = pilot.directory && releaseKey(pilot.directory);
  if (!release) return [];
  return Object.entries(S.today).flatMap(([id, qty]) => {
    const item = get(id);
    return servingProduct(item) && item.serving.release === release ? [] : [{ item, qty }];
  });
}
function linkReview() {
  let h = heading("רשימת הקנייה", "שיוך מוצרים למחירון",
    "בחרו אריזה לכל שורה שתרצו לתמחר. אפשר להמשיך לערוך את השאר ברשימה.");
  if (!useServing()) h += servingFallbackNotice();
  else if (!pilot.directory) h += note("טוענים את גרסת המחירון…");
  else {
    const rows = reviewableRows();
    h += value("גרסת המחירון שנבדקת", '<bdi>' + clean(releaseLabel(releaseKey(pilot.directory))) + '</bdi>');
    if (!rows.length) h += note(count(S.today) ? "כל שורות הקנייה משויכות לגרסה הזו." : "רשימת הקנייה ריקה.");
    for (const { item, qty } of rows) {
      const previous = servingProduct(item);
      h += row("match", item.id, clean(item.raw || item.name),
        amountLabel(qty, item) + " · " + (previous
          ? "שיוך קודם · <bdi>" + clean(releaseLabel(item.serving.release)) + "</bdi>"
          : "ממתין לבחירת אריזה"), previous ? "loop" : "search");
    }
  }
  setPage(h, pri("go", "today", "חזרה לרשימת הקנייה"));
}
function servingNotice() {
  const basket = pilotBasket();
  let h = note("מנוע המחירים הארצי · v1. מחירי מדף ומבצעים מחושבים לפי המידע שפורסם. זמינות ומחיר בקופה מתבררים בסניף.");
  if (pilotPending()) h += note("טוענים את מחירוני הסניפים…");
  if (basket.limit) h += note("להשוואת v1 אפשר לבחור עד 50 מוצרים מזוהים ועד 8 אזורים.", true);
  if (basket.stores.length < S.prefs.branches.length) h += note(
    "לחלק מהסניפים שבחרת אין כיסוי בגרסה הזו. אפשר להשוות אותם בפידים הקיימים.", true);
  if (basket.rows.some(({ item, line, duplicate }) => !line && !duplicate && !servingProduct(item))) {
    h += note("מוצרים מהרשימה הקיימת דורשים בחירת התאמה בקטלוג v1.");
  }
  if (basket.rows.some(({ item, line, duplicate }) => !line && !duplicate && servingProduct(item))) {
    h += note("לחלק מהמוצרים השיוך שייך לגרסת מחירונים קודמת. בחרו מחדש את המוצר.", true);
  }
  if (pilotUI && reviewableRows().length) h += btn("go", "linkReview", "בדיקת השורות הממתינות לשיוך", "paper-action", "search");
  if (basket.rows.some(({ duplicate }) => duplicate)) h += note(
    "אותו מוצר v1 מופיע בכמה שורות. אחדו את הכמויות כדי לקבל מחיר ומבצע תקינים.", true);
  const data = ui.pilotQuote?.key === basket.key ? ui.pilotQuote.data : null;
  if (data?.lines.some((line) => Object.values(line.stores).some(
    (cell) => ["stale", "aging", "unknown", "future"].includes(cell.freshness?.status)
  ))) h += note("לחלק מהמחירים מועד מקור ישן או לא ידוע. בדקו את השורה לפני הקנייה.", true);
  return h + '<div class="chips">' +
    btn("pilotSource", "legacy", "השוואה בפידים הקיימים", "text-action", "loop") +
    btn("go", "clubs", "העדפות מועדון", "text-action", "settings") + "</div>";
}

function exampleState() {
  const s = blankState();
  s.home = "הבית לדוגמה";
  s.prefs = {
    ...s.prefs,
    branches: [...familyBranches],
    base: "100398",
    cost: 1500,
    cadence: "fortnight",
  };
  s.saved = qmap(fixed);
  s.today = qmap(common);
  s.repeat = common.slice(0, 8).map((x) => x.id);
  return s;
}
function persistBox(b = boxState) {
  try {
    localStorage.setItem(scopeKey, JSON.stringify(b));
    storageIssue = false;
  } catch {
    storageIssue = true;
    if (catalog) {
      flash("האחסון במכשיר מלא או חסום. בדקו את מצב הסנכרון בחשבון.");
    }
  }
}
function save() {
  if (!boxState || !catalog) return;
  remember(S, catalog);
  if (pilotEnabled) {
    for (const id of S.prefs.branches) {
      const branch = B[id];
      if (branch?.serving) {
        const { name, city, address, kind } = branch;
        S.locations[id] = { id, name, city, address, kind, servingSourceKey: branch.serving.source_key };
      }
    }
  }
  rebuildBranches();
  if (JSON.stringify(S) === JSON.stringify(boxState.local)) return;
  if (sync) sync.set(S);
  else {
    boxState.local = copy(S);
    boxState.dirty = true;
    persistBox();
  }
}
function get(id) {
  const x = S.custom[id] || catalog.byId[id] || S.known[id] || pilot.products.get(id) ||
    {
      id,
      name: "מוצר שנשמר",
      sku: "",
      pack: "",
      cat: "יתר המוצרים",
      qty: 1,
      prices: {},
    };
  const link = S.servingLinks[id], product = x;
  const aliases = useServing() ? [] : [...pilot.legacyBranches].filter(([sid, legacy]) =>
    S.prefs.branches.includes(sid) && Number.isInteger(product.prices[legacy]));
  const cat = S.categories[id];
  if (!link && !cat && !aliases.length) return product;
  return { ...product, ...(link && { serving: link }), ...(cat && { cat }),
    ...(aliases.length && { prices: { ...product.prices,
      ...Object.fromEntries(aliases.map(([sid, legacy]) => [sid, product.prices[legacy]])) } }),
  };
}
const items = () =>
  Object.fromEntries(
    [
      ...new Set([
        ...Object.keys(S.saved),
        ...Object.keys(S.today),
        ...Object.keys(S.custom),
      ]),
    ].map((id) => [id, get(id)]),
  );
const selectedBranches = () =>
  S.prefs.branches.map((id) => B[id]).filter(Boolean);
const priceDates = () => priceWindow(selectedBranches());
const selectedArea = () =>
  [...new Set(selectedBranches().map((x) => x.city).filter(Boolean))].join(
    " · ",
  ) || "בחירת סניפים";
const count = (obj) => Object.keys(obj).length;
function quantitiesLabel(obj) {
  let packs = 0, grams = 0;
  for (const [id, q] of Object.entries(obj)) {
    if (weighted(get(id))) grams += q;
    else packs += q;
  }
  return [
    packs && amountLabel(packs),
    grams && amountLabel(grams, { basis: 1000 }),
  ].filter(Boolean).join(" · ");
}
const box = document.getElementById("page"),
  dock = document.getElementById("dock"),
  nav = document.getElementById("nav"),
  tabs = document.getElementById("bottom-nav"),
  head = document.getElementById("header"),
  toaster = document.getElementById("toast");
let route = { name: "home" }, stack = [], ui = idleFields(), timer;
const glyph = {
  tabList: "M7 4h10a1 1 0 0 1 1 1v14H6V5a1 1 0 0 1 1-1z M9 8h6m-6 4h6m-6 4h4",
  tabCompare: "M3 19h16 M5 15v-5h3v5zm6 0V5h3v10z",
  tabPantry:
    "M5 3h12v3H5z M6 6 5 9v9a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V9l-1-3 M8 11h6v4H8z",
  tabHistory: "M4 9a7.5 7.5 0 1 1 .5 6 M3 4v5h5 M11 7v5l3 2",
  tabTrip: "M2 4h3l2 10h10l3-7H6 M8 18h.01 M17 18h.01",
  menu: "M3 6h18M3 12h18M3 18h18",
  home: "M3 10.5 12 3l9 7.5 M5 9v12h5v-7h4v7h5V9",
  list: "M8 5h13M8 12h13M8 19h13 M3 5h.1M3 12h.1M3 19h.1",
  clock: "M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9z M12 6v6l4 2",
  settings:
    "M4 7h7m6 0h3M4 17h3m6 0h7 M11 7a3 3 0 1 0 6 0 3 3 0 1 0-6 0 M7 17a3 3 0 1 0 6 0 3 3 0 1 0-6 0",
  pin:
    "M12 21s7-7 7-12a7 7 0 0 0-14 0c0 5 7 12 7 12z M14 9a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  arrow: "M8 5l7 7-7 7",
  left: "M15 5l-7 7 7 7",
  bag: "M4 7h16l-1 14H5z M9 9V6a3 3 0 0 1 6 0v3",
  receipt: "M5 3h14v18l-3-2-4 2-4-2-3 2z M8 8h8m-8 5h6",
  split: "M12 21V10 M12 13l-7-7 M12 13l7-7 M5 11V5h6m2 0h6v6",
  search: "M16 10a6 6 0 1 1-12 0 6 6 0 1 1 12 0z M15 15l6 6",
  check: "M4 12l5 5L20 6",
  plus: "M12 5v14M5 12h14",
  loop:
    "M4 9a8 8 0 0 1 14-3l2 3 M20 4v5h-5 M20 15a8 8 0 0 1-14 3l-2-3 M4 20v-5h5",
  store: "M3 9l2-6h14l2 6 M5 12v8h14v-8 M3 9q2 4 4 0 2 4 5 0 3 4 5 0 2 4 4 0",
  leaf: "M4 19q0-15 16-16 0 16-16 16zM3 21l12-12",
  dairy: "M8 3h8l1 4 2 3v11H5V10l3-4z M8 7h9 M6 11h12 M8 15h5",
  grain:
    "M12 21V7 M12 16q-7 0-7-7 7 0 7 7 M12 12q7 0 7-7-7 0-7 7 M12 8q-4-4 0-7 4 3 0 7",
  bread: "M5 11c-5-4 0-8 4-6 3-4 7-2 8 0 5-2 8 4 3 6v8H5z",
  drink: "M7 3h9l2 17H7z M5 9h13 M13 3l2-2",
  snow: "M12 2v20 M3 7l18 10 M3 17 21 7 M9 4l3 3 3-3 M9 20l3-3 3 3",
  care: "M8 6h9l2 4v10H5V10z M9 6V3h7m-3 12h3m-3-2v4",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 11v6m0-10v.5",
  star: "m12 3 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z",
  bars: "M4 20V12m5 8V8m5 12V4m5 16v-9",
  book: "M4 4h7l1 2 1-2h7v15h-7l-1 2-1-2H4z",
  person:
    "M15.5 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0 M4 21v-2a8 8 0 0 1 16 0v2",
  scan: "M3 8V4h4m10 0h4v4M3 16v4h4m10 0h4v-4 M7 7v10m3-10v10m4-10v10m3-10v10",
  paste: "M8 4h8l1 3h-10z M7 6H4v15h16V6h-3 M8 12h8m-8 4h6",
};
function ic(name, sm = false) {
  return '<svg class="i' + (sm ? " small" : "") +
    '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' +
    (glyph[name] || glyph.bag) + '"/></svg>';
}
function catI(c) {
  return {
    "חלב וביצים": "dairy",
    "מזווה": "grain",
    "בוקר ומאפים": "bread",
    "חטיפים ומשקאות": "drink",
    "קפואים ובשר": "snow",
    "ניקיון וטיפוח": "care",
    "פירות וירקות ובקשות פתוחות": "leaf",
  }[c] || "bag";
}
const act = (a, v = "") =>
  ' data-a="' + clean(a) + '" data-v="' + clean(v) + '"';
const btn = (a, v, txt, cls = "btn", ico = "") =>
  '<button type="button" class="' + cls + '"' + act(a, v) + ">" +
  (ico ? ic(ico) : "") + txt + "</button>";
const navbtn = (name, txt, icon, active, action = "go") =>
  '<button type="button"' +
  (active ? ' aria-current="page" class="active"' : "") +
  act(action, name) + ">" + ic(icon) + "<span>" + txt + "</span></button>";
function currentTab() {
  for (const page of [route, ...stack.slice().reverse()]) {
    if (
      ["history", "receipt", "adjustReceipt", "checkout"].includes(page.name)
    ) return "history";
    if (
      ["compare", "plan", "drivers", "shop", "shelf", "branches"].includes(
        page.name,
      ) || page.shelf
    ) return "compare";
    if (
      page.name === "pantry" || page.dest === "pantry" ||
      page.context === "pantry"
    ) return "pantry";
    if (["home", "build", "today", "import", "review"].includes(page.name)) {
      return "home";
    }
  }
  return "home";
}
const heading = (eye, title, sub = "") =>
  '<div class="screenhead"><div class="over">' + eye + "</div><h1>" + title +
  "</h1>" + (sub ? '<p class="help">' + sub + "</p>" : "") + "</div>";
const section = (title, meta = "") =>
  '<div class="section"><h2>' + title + "</h2><small>" + meta +
  "</small></div>";
const well = (i, warm = false) =>
  '<span class="well' + (warm ? " warm" : "") + '">' + ic(i) + "</span>";
const note = (t, w = false) =>
  '<div class="note' + (w ? " warn" : "") + '">' + t + "</div>";
const chip = (a, v, txt, on) =>
  '<button type="button" class="chip' + (on ? " on" : "") + '" aria-pressed="' +
  !!on + '"' + act(a, v) + ">" + txt + "</button>";
const opt = (a, v, t, sub, on) =>
  '<button type="button" class="opt' + (on ? " on" : "") + '" aria-pressed="' +
  !!on + '"' + act(a, v) + '><i class="dot"></i><span class="fill"><strong>' +
  t + "</strong>" + (sub ? "<small>" + sub + "</small>" : "") +
  "</span></button>";
const row = (a, v, t, sub, icon, trailing = "") =>
  '<button type="button" class="row rowbutton"' + act(a, v) + ">" + well(icon) +
  '<span class="fill"><strong>' + t + "</strong><small>" + sub +
  "</small></span>" + (trailing || ic("left", true)) + "</button>";
const value = (t, n, total = false) =>
  '<div class="value' + (total ? " total" : "") + '"><span>' + t +
  "</span><b>" + n + "</b></div>";
const empty = (title, sub, action = "") =>
  '<div class="empty">' + well("bag", true) + "<h3>" + title +
  '</h3><p class="help">' + sub + "</p>" + action + "</div>";
const searchField = (key, val, hint) =>
  '<label class="search">' + ic("search") +
  '<input type="search" data-input="' + key + '" aria-label="' + hint +
  '" placeholder="' + hint + '" value="' + clean(val) + '"></label>';
const pri = (a, v, t, icn = "left") => btn(a, v, t, "btn primary full", icn);
function numField(key, title, n, help = "", opts = "") {
  return '<label class="field">' + title + '<input data-input="' + key +
    '" type="number" min="0" ' + (opts.includes("step=") ? "" : 'step="0.01"') +
    ' inputmode="decimal" value="' +
    clean(n) + '" ' + opts + ">" +
    (help ? '<span class="meta">' + help + "</span>" : "") + "</label>";
}
function priceToCents(raw) {
  const s = String(raw).trim().replace(",", ".");
  if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}
function summaryPlan() {
  if (useServing()) {
    const basket = pilotBasket();
    const result = ui.pilotQuote?.key === basket.key ? ui.pilotQuote : null;
    const byId = new Map((result?.data.lines || []).map((line) => [line.product_id, line]));
    const queryTime = result ? Date.parse(result.data.at) + Date.now() - result.receivedAt : 0;
    const selected = basket.stores.map(([sid, store]) => [sid, store, clubIds(store.id)]);
    const lines = basket.rows.map(({ id, qty, item, line }) => {
      const row = line && byId.get(line.product_id);
      const cells = {};
      for (const [sid, store, clubs] of selected) {
        const offer = checkoutCell(row?.stores[store.id], clubs,
          queryTime, result?.data.at, pilot.directory?.thresholds);
        if (offer) cells[sid] = { ...offer,
          fallback: store.audit?.retained === true || ["archive", "fallback"].includes(store.audit?.provenance),
          substitute: S.todaySubstitutes[id]?.length > 0,
        };
      }
      return { id, qty, basis: item.basis, cells };
    });
    const options = nationalPlans(lines, S.prefs.branches, { ...S.prefs, mode: S.tripMode });
    return { ...options, rec: options.choices.selected };
  }
  const o = Model.options(items(), S.today, S.prefs.branches);
  const choices = Model.forBasket(
    o,
    S.tripMode,
    S.prefs.cost,
    S.prefs.branches,
  );
  return { o, choices, rec: choices.selected, ref: Model.baseline(o, S.prefs) };
}
function pname(p) {
  return p.used.map((id) => B[id]?.name || id).join(" + ");
}
function go(name, args = {}, root = false) {
  if (
    route.name === name &&
    JSON.stringify(args) ===
      JSON.stringify(Object.fromEntries(
        Object.entries(route).filter(([k]) => k !== "name"),
      ))
  ) return;
  if (root) stack = [];
  else stack.push({ ...route, _scroll: box.scrollTop });
  route = { name, ...args };
  delete ui.pilotSearch;
  if (["pantry", "today", "build", "catalog"].includes(name)) {
    ui.search = "";
    ui.filter = "all";
  }
  if (name === "match") {
    const requested = args.reviewIndex != null
      ? ui.draftLines[args.reviewIndex]
      : get(args.id);
    ui.altSearch = (pilotUI && useServing() && !args.shelf && requested && requestedGtin(requested)) || requested?.name || "";
    if (pilotUI && useServing() && !args.shelf && requested && requestedGtin(requested)) {
      updatePilotSearch("match", ui.altSearch, true);
    }
  }
  if (name === "branches") ui.branchQuery = "";
  recordNavigation(false);
  render(true);
}
function back() {
  route = stack.pop() || { name: "home" };
  recordNavigation(true);
  render(true);
  box.scrollTop = route._scroll || 0;
}
function recordNavigation(replace) {
  try {
    const f = replace ? "replaceState" : "pushState";
    window.history[f](
      { mezol: true, scope: scopeKey, route, stack },
      "",
      "#" + encodeURIComponent(route.name),
    );
  } catch {}
}
window.addEventListener("popstate", (ev) => {
  if (!catalog) return;
  if (ev.state?.mezol && ev.state.scope === scopeKey) {
    route = ev.state.route;
    stack = ev.state.stack || [];
  } else {
    route = { name: "home" };
    stack = [];
  }
  render(true);
});
function flash(msg, undo = null) {
  clearTimeout(timer);
  ui.notice = msg;
  ui.undo = undo;
  toast();
  timer = setTimeout(() => {
    ui.notice = "";
    ui.undo = null;
    toast();
  }, undo ? 9000 : 3700);
}
function toast() {
  toaster.innerHTML = ui.notice
    ? "<span>" + clean(ui.notice) + "</span>" +
      (ui.undo ? btn("undo", "", "ביטול", "bare") : "")
    : "";
}
function updateConnectionNotice() {
  const main = box.querySelector("main");
  if (!pilotUI || !main) return;
  main.querySelector(".pilot-offline")?.remove();
  if (!navigator.onLine) main.insertAdjacentHTML("afterbegin",
    '<aside class="pilot-offline" role="status"><strong>עבודה ללא חיבור</strong><span>' +
    (storageIssue ? "האחסון במכשיר חסום או מלא. השמירה אינה מובטחת."
      : "אפשר לערוך את הרשימה במכשיר הזה. לבדיקת מחיר חדש דרוש חיבור.") + "</span></aside>");
}
function setPage(html, cta = "") {
  box.innerHTML = "<main>" + html + "</main>";
  updateConnectionNotice();
  dock.innerHTML = cta;
  const walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walk.nextNode())) {
    if (node.parentElement.closest("textarea,input,script,style")) continue;
    node.textContent = node.textContent.replace(
      /(?<![0-9])1 מוצרים נאספו/g,
      "מוצר אחד נאסף",
    ).replace(/(?<![0-9])1 מוצרים נותרו/g, "מוצר אחד נותר").replace(
      /(?<![0-9])1 מוצרים/g,
      "מוצר אחד",
    ).replace(/(?<![0-9])1 אריזות/g, "אריזה אחת").replace(
      /(?<![0-9])1 קניות/g,
      "קנייה אחת",
    ).replace(/(?<![0-9])1 סניפים/g, "סניף אחד").replace(
      /(?<![0-9])1 תחנות/g,
      "תחנה אחת",
    );
  }
}
const accessibleMoney = (n) => n === null ? "טרם אומת" : cash(n);
function clone(v) {
  return JSON.parse(JSON.stringify(v));
}
function branchCheck(id) {
  return S.prefs.branches.includes(id);
}
function nextShopping() {
  return Model.nextDate(S.prefs.last, S.prefs.cadence);
}
const routeNames = ["", "בסניף אחד", "בשני סניפים", "בשלושה סניפים"];
function modePicker() {
  return '<div class="segmented" role="group" aria-label="מסלול לקנייה הזאת">' +
    chip("tripMode", "best", "הכי משתלם", S.tripMode === "best") +
    chip("tripMode", "comfort", "נוחות", S.tripMode === "comfort") +
    chip("tripMode", "split", "פיצול", S.tripMode === "split") + "</div>";
}
function routeTotal(p) {
  return p?.rows.length ? cash(p.total) : "מחיר טרם נמצא";
}
function routeFacts(p, single) {
  if (!comparablePlans(p, single) || p.used.length < 2) return null;
  const gross = single.total - p.total, extra = Model.stopCost(p, S.prefs.cost);
  return { gross, extra, net: gross - extra };
}
function savingStrip(f) {
  if (!f) return "";
  const cell = (title, n) =>
    "<div><small>" + title + "</small><strong>" + cash(Math.abs(n)) +
    "</strong></div>";
  return '<div class="saving-strip">' +
    cell(f.gross < 0 ? "תוספת בקופות" : "חיסכון בקופות", f.gross) +
    cell("עלות העצירות", f.extra) +
    cell(f.net < 0 ? "תוספת נטו" : "חיסכון נטו", f.net) + "</div>";
}
function planKey(p) {
  return p?.used.length > 1
    ? ["", "", "two", "three"][p.used.length]
    : p?.ids[0] || "";
}
function callout(title, detail, warn = false, action = "", val = "") {
  const tag = action ? "button" : "div";
  return "<" + tag + ' class="callout' + (warn ? " warning" : "") + '"' +
    (action ? act(action, val) : "") + "><span><strong>" + title + "</strong>" +
    (detail ? "<small>" + detail + "</small>" : "") + "</span></" + tag + ">";
}
function panel(title, amount, caption = "", tone = "") {
  return '<div class="amount-panel ' + tone + '"><strong>' + title +
    '</strong><b class="panel-amount">' + amount + "</b>" +
    (caption ? "<small>" + caption + "</small>" : "") + "</div>";
}
function departmentGroups(ids) {
  const groups = new Map();
  for (const id of ids) {
    const cat = get(id).cat || "יתר המוצרים";
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat).push(id);
  }
  return [...groups].sort((a, b) =>
    b[1].length - a[1].length || a[0].localeCompare(b[0], "he")
  );
}
function familyHeading(eyebrow, n, detail) {
  return '<div class="family-heading"><div class="over">' + eyebrow +
    "</div><h1>הקנייה המשפחתית</h1><strong>" +
    (n === 1 ? "שורת קנייה אחת" : n + " שורות קנייה") + "</strong><small>" +
    detail + "</small>" + ART + "</div>";
}
function activeHome(trip) {
  const { count, priced, total } = Model.tripPricing(trip),
    collected = Model.collected(trip).length;
  let h = familyHeading(
    "הקנייה שבדרך",
    count,
    "נאספו " + collected + " מתוך " + count + " מוצרים",
  );
  h += panel(
    priced === count ? "מחיר הקנייה המתוכנן" : "מחיר המוצרים שתומחרו",
    total === null ? "טרם תומחר" : cash(total),
    priced < count ? priced + " מתוך " + count + " מוצרים עם מחיר" : "",
    "sage",
  );
  h += section(
    "תחנות הקנייה",
    trip.stores.length === 1 ? "סניף אחד" : trip.stores.length + " סניפים",
  );
  for (const id of trip.stores) {
    const lines = trip.rows.filter((r) => r.sid === id),
      marked = lines.filter((r) => trip.flags[r.id] === "yes").length;
    h += '<button class="department-line"' + act("station", id) +
      "><span><strong>" + clean(B[id]?.name || id) + "</strong><small>" +
      clean(B[id]?.address || "") + "</small></span><b>" + marked + " מתוך " +
      lines.length + "</b></button>";
  }
  const unassigned = trip.rows.filter((r) => !r.sid).length;
  if (unassigned) {
    h += callout(
      unassigned + " מוצרים לבדיקה על המדף",
      "מופיעים ברשימה בסניף",
      true,
      "go",
      "shop",
    );
  }
  h += btn("go", "today", "הכנת רשימה לקנייה הבאה", "paper-action", "list");
  setPage(h, pri("go", "shop", "המשך הקנייה"));
}
function writeList(ids) {
  const hasItems = ids.length > 0;
  let h = '<div class="writing-head"><h1>' +
    (hasItems ? "רשימת הקניות" : "מה צריך לקנות?") + "</h1>" + ART + "</div>" +
    '<form id="quick-add" class="writing-line"><input name="line" aria-label="שם מוצר וכמות" ' +
    'maxlength="120" placeholder="למשל, 2 חלב" enterkeyhint="done" autocomplete="off" ' +
    'data-input="quickLine" value="' + clean(ui.quickLine) + '">' +
    '<button type="submit">הוספה</button></form>';
  for (const id of ids) {
    const x = get(id);
    const qty = S.today[id];
    const amount = !x.sku && !weighted(x)
      ? (qty === 1 ? "יחידה אחת" : qty + " יחידות")
      : amountLabel(qty, x);
    h += '<button type="button" class="writing-item"' + act("item", id) +
      '><bdi>' + clean(x.name) + '</bdi><small>' +
      clean(amount) + '</small></button>';
  }
  h += '<div class="writing-tools">' +
    btn("go", "import", "הדבקת רשימה", "text-action", "paste") +
    (count(S.saved) ? btn("build", "", "בחירה מהמזווה", "text-action", "book") : "") +
    btn("catalog", "today", "חיפוש בקטלוג", "text-action", "search") + "</div>";
  const next = S.prefs.branches.length
    ? pri("go", "compare", "השוואת מחירים")
    : pri("go", "branches", "בחירת סניפים להשוואה");
  setPage(h, hasItems ? next : "");
}
function home() {
  const ids = Object.keys(S.today), n = ids.length;
  if (!n && S.active) return activeHome(S.active);
  if (!S.active && (!n || !S.prefs.branches.length || route.writing)) return writeList(ids);
  const { choices, ref } = summaryPlan(),
    p = choices.selected,
    single = choices.single;
  const groups = departmentGroups(ids),
    unresolved = ids.filter((id) => !get(id).sku);
  let h = familyHeading(
    S.active ? "הרשימה לקנייה הבאה" : "הרשימה הפעילה",
    n,
    groups.length ? groups.length + " מחלקות ברשימה" : "מה צריך לקנות הפעם?",
  );
  if (!S.prefs.branches.length) h += btn("go","branches","בחירת עיר וסניפים","paper-action","pin");
  const facts = routeFacts(p, single);
  const delta = comparablePlans(p, ref) && ref.total > p.total
    ? ref.total - p.total
    : 0;
  const priced = p && p.rows.length > 0;
  const amount = priced
    ? cash(p.total)
    : p && n
    ? "טרם תומחר"
    : n
    ? "בחירת סניפים"
    : "הרשימה פתוחה";
  const coverage = p && n
    ? (p.complete ? "" : "סכום חלקי · ") + p.rows.length + " מתוך " + n
    : "";
  h += '<div class="home-choice">' + modePicker() +
    '<button class="basket-quote"' +
    act("go", !n ? "today" : p ? "compare" : "branches") + "><strong>" +
    amount + "</strong><small>" + coverage + "</small></button></div>";
  if (facts) {
    h += '<p class="family-advantage"><strong>' +
      (facts.net < 0 ? "תוספת נטו " : "חיסכון נטו ") +
      cash(Math.abs(facts.net)) + "</strong> מול סניף אחד · " +
      cash(Math.abs(facts.gross)) +
      (facts.gross < 0 ? " יותר בקופות" : " פחות בקופות") + "</p>";
  } else if (delta) {
    h += '<p class="family-advantage"><strong>חיסכון של ' + cash(delta) +
      "</strong> מול " + clean(pname(ref)) + "</p>";
  }
  if (S.active) {
    h += callout(
      "להמשיך בקנייה",
      clean(B[S.active.station]?.name || "") + " · " +
        Model.collected(S.active).length + " מוצרים נאספו",
      false,
      "go",
      "shop",
    );
  }
  if (unresolved.length) {
    h += callout(
      unresolved.length === 1
        ? "בקשה אחת דורשת הבהרה"
        : unresolved.length + " בקשות דורשות הבהרה",
      unresolved.slice(0, 2).map((id) => clean(get(id).name)).join(" · "),
      true,
      "reviewToday",
    );
  }
  if (n) {
    h += section("לפי מחלקות", groups.length + " מחלקות");
    for (
      const [cat, members] of route.allDepartments ? groups : groups.slice(0, 4)
    ) {
      const sample = members.slice(0, 2).map((id) => get(id).name).join(", ");
      h += '<button class="department-line"' + act("department", cat) +
        "><span><strong>" +
        clean(cat) + "</strong><small>" + clean(sample) + "</small></span><b>" +
        (members.length === 1 ? "פריט אחד" : members.length + " פריטים") +
        "</b></button>";
    }
  }
  if (groups.length > 4) {
    h += btn(
      "allDepartments",
      "",
      route.allDepartments
        ? "הצגת ארבע המחלקות הראשונות"
        : "לכל " + groups.length + " המחלקות",
      "text-action",
    );
  }
  h += btn("go", "import", "הדבקה מרשימה אחרת", "paper-action", "paste") +
    '<div class="list-actions">' +
    btn("catalog", "today", "הוספת מוצר", "text-action", "plus") +
    btn("build", "", "בחירה מהמזווה", "text-action", "book") + "</div>";
  if (p?.missing.length) {
    h += btn(
      "gaps",
      planKey(p),
      "בדיקת המוצרים ללא מחיר",
      "paper-action",
      "list",
    );
  }
  h += btn(
    "go",
    "branches",
    S.prefs.branches.length === 1 ? "בחירת סניף נוסף" : "הסניפים שלי",
    "paper-action",
    "pin",
  );
  const timed = nextShopping();
  if (timed) {
    h += '<div class="schedule-line">' + ic("clock", true) +
      cadenceNames[S.prefs.cadence] + " · " + dateLabel(timed) + "</div>";
  }
  setPage(
    h,
    pri(
      "go",
      S.active ? "shop" : n ? "today" : "catalog",
      S.active
        ? "המשך הקנייה"
        : n
        ? "בדיקת מוצרים וכמויות"
        : "הוספת מוצר ראשון",
    ),
  );
}
function listRows(pool, type) {
  const all = items(), q = norm(ui.search);
  const ids = Object.keys(pool).filter((id) =>
    (!route.department || all[id]?.cat === route.department) &&
    (!route.unresolved || !all[id]?.sku)
  ).filter((id) =>
    all[id] &&
    (!q || norm(all[id].name + " " + all[id].sku + " " + id).includes(q))
  ).filter((id) =>
    ui.filter === "all" || (ui.filter === "repeat" && S.repeat.includes(id)) ||
    (ui.filter === "picked" && S.today[id]) ||
    (ui.filter === "check" && !Object.keys(all[id].prices).length)
  );
  if (!ids.length) {
    return empty(
      q ? "אין תוצאות לחיפוש" : "אין כאן מוצרים עדיין",
      q
        ? "אפשר לחפש לפי שם אחר או ברקוד."
        : "אפשר להוסיף מהקטלוג, להדביק רשימה או לבחור מהמוצרים של הבית.",
    );
  }
  let html = "", last = "";
  for (
    const id of ids.sort((a, b) => all[a].cat.localeCompare(all[b].cat, "he"))
  ) {
    const x = all[id], picked = Boolean(S.today[id]);
    if (x.cat !== last) {
      last = x.cat;
      if (!route.department) html += section(clean(last));
    }
    const sub = (type === "pantry"
      ? "כמות רגילה " + amountLabel(S.saved[id] || 1, x)
      : "הפעם " + amountLabel(S.today[id] || 0, x)) +
      " · " + (Object.keys(x.prices).length
        ? (S.repeat.includes(id) ? "בכל קנייה" : clean(x.pack))
        : "ממתין לשיוך");
    html +=
      '<div class="swrap"><div class="under" aria-hidden="true">הסרה</div><div class="row" data-swipe="' +
      clean(id) + '" data-context="' + type + '">' + (type === "today"
        ? '<button class="check ' + (picked ? "on" : "") + '" aria-label="' +
          (picked ? "הסרה מהקנייה" : "הוספה לקנייה") + " " + clean(x.name) +
          '" aria-pressed="' + picked + '"' + act("pick", id) + "><span>" +
          (picked ? ic("check", true) : "") + "</span></button>"
        : well(catI(x.cat))) +
      '<button class="plainrow"' + act("item", id) + "><strong>" +
      clean(x.name) + "</strong><small>" + sub + "</small></button>" +
      (type === "pantry"
        ? btn(
          "pick",
          id,
          picked ? ic("check") : ic("plus"),
          'iconbtn" aria-label="' + (picked ? "הסרה מהקנייה" : "הוספה לקנייה") +
            " " + clean(x.name),
        )
        : ic("left", true)) +
      "</div></div>";
  }
  return html;
}
function pantry() {
  let h = heading(
    "הרשימה הקבועה",
    "המוצרים של הבית",
    count(S.saved) +
      " מוצרים שמורים. הכמות הרגילה נשמרת גם כשקונים הפעם כמות אחרת.",
  );
  h += searchField("search", ui.search, "חיפוש במוצרים של הבית") +
    '<div class="chips">' + chip("filter", "all", "הכול", ui.filter === "all") +
    chip("filter", "repeat", "בכל קנייה", ui.filter === "repeat") +
    chip("filter", "picked", "נבחרו להיום", ui.filter === "picked") +
    '</div><div id="listrows">' + listRows(S.saved, "pantry") + "</div>";
  if (S.imports.length) {
    h += section("רשימות שנשמרו בעבר") +
      S.imports.map((x, i) =>
        row("savedImport", i, clean(x.name), "פתיחה כטיוטת ייבוא", "list")
      ).join("");
  }
  setPage(h, pri("catalog", "pantry", "הוספת מוצר לבית", "plus"));
}
function today() {
  let h = heading(
    "רשימה לקנייה הקרובה",
    route.department
      ? clean(route.department)
      : route.unresolved
      ? "בקשות להבהרה"
      : "מוצרים וכמויות",
    (route.department || route.unresolved
      ? "מתוך הקנייה המשפחתית"
      : count(S.today) + " מוצרים · " + quantitiesLabel(S.today)) +
      (S.active ? " · זו הטיוטה לקנייה הבאה" : ""),
  );
  h += '<div class="chips">' +
    btn("build", "", "בחירה מהבית", "btn soft", "book") +
    btn("catalog", "today", "חיפוש מוצר", "btn", "search") +
    btn("go", "import", "הדבקת רשימה", "btn", "paste") + "</div>";
  if (count(S.today)) {
    if (pilotUI && useServing() && reviewableRows().length) h += btn("go", "linkReview",
      "בדיקת השורות הממתינות לשיוך", "paper-action", "search");
    h += searchField("search", ui.search, "חיפוש ברשימה הנוכחית") +
      '<div class="chips">' +
      chip("filter", "all", "הכול", ui.filter === "all") +
      chip("filter", "check", "דורשים שיוך", ui.filter === "check") + "</div>";
  }
  h += '<div id="listrows">' + listRows(S.today, "today") + "</div>";
  setPage(
    h,
    pri(
      "go",
      count(S.today) ? "compare" : "build",
      count(S.today) ? "השוואת הסניפים שלי" : "בחירת מוצרים מהבית",
    ),
  );
}
function build() {
  const n = count(S.today);
  let h = heading(
    "הכנת הסל",
    "בוחרים מהבית",
    "מסמנים את מה שצריך הפעם. הרשימה הקבועה נשארת זמינה לקנייה הבאה.",
  );
  h += '<div class="chips">' +
    btn("addRepeat", "", "הוספת החוזרים", "btn soft", "loop") +
    btn("allSaved", "", "בחירת כל הבית", "btn") +
    btn("clearToday", "", "ניקוי הבחירה", "link") +
    '</div><div class="meta" id="pickcount">' + n +
    " מוצרים בקנייה הנוכחית</div>";
  h += searchField("search", ui.search, "חיפוש במוצרים שמורים") +
    '<div id="listrows">' + listRows(S.saved, "today") + "</div>";
  setPage(h, pri("go", "today", "חזרה לרשימת הקנייה"));
}
function catalogScreen() {
  let h = heading(
    "חיפוש והוספה",
    "איזה מוצר?",
    route.dest === "pantry"
      ? "המוצר יישמר ברשימת הבית."
      : "אפשר להוסיף מוצר חד־פעמי או לשמור אותו גם בבית.",
  );
  h += searchField("search", ui.search, "שם מוצר או ברקוד") +
    '<div id="hits">' + hitList(ui.search, "catalog") + "</div>";
  setPage(h);
}
function productArt(x) {
  const name = (x.name || "") + " " + (x.sku || "");
  const symbol = /שעועית.*(ירוק|חתוכ)|סנפרוסט/.test(name)
    ? "frozen"
    : /קולה|בקבוק/.test(name)
    ? (packageInfo(x).multi ? "multipack" : "bottle")
    : "";
  return symbol
    ? '<svg aria-hidden="true" viewBox="0 0 70 80"><use href="/household/produce-art.svg#' +
      symbol + '"></use></svg>'
    : well(catI(x.cat));
}
async function showPhoto(id) {
  const src = await productPhoto(id);
  if (!src || route.name !== "item" || route.id !== id) return;
  const target = document.getElementById("product-image");
  if (!target) return;
  const img = new Image();
  img.alt = "תמונת אריזה · " + get(id).name;
  img.className = "package-photo";
  img.onload = () => {
    if (!target.isConnected) return;
    const credit = document.createElement("a");
    credit.href = "https://world.openfoodfacts.org/product/" + id;
    credit.target = "_blank";
    credit.rel = "noopener noreferrer";
    credit.textContent = "צילום אריזה · Open Food Facts · CC BY-SA";
    target.replaceChildren(img, credit);
  };
  img.src = src;
}
function validSearch(text) {
  return text.length <= 100 && /[\p{L}\p{N}]{2}/u.test(text.normalize("NFKC").replace(/\p{M}/gu, ""));
}
function updatePilotSearch(kind, query, immediate = false) {
  const owner = ui, page = route;
  clearTimeout(owner.pilotSearchTimer);
  delete owner.pilotSearch;
  if (!useServing() || page.shelf) return;
  const text = query.trim();
  if (!validSearch(text)) return;
  const request = /^(?:\d{8}|\d{12,14})$/.test(text)
    ? { operation: "barcode", code: text, limit: 24 }
    : { operation: "search", text, limit: 24 };
  const pending = { text, kind, loading: true };
  owner.pilotSearch = pending;
  const current = () => owner === ui && page === route && useServing() && owner.pilotSearch === pending;
  const redraw = () => {
    const hits = document.getElementById("hits");
    if (hits) hits.innerHTML = hitList(query, kind);
  };
  const lookup = async () => {
    try {
      const data = await serving.read(request);
      if (!current()) return;
      if (pilot.directory && releaseKey(data) !== releaseKey(pilot.directory)) {
        pending.failed = true;
        void loadPilotDirectory(true);
        return;
      }
      pending.ids = data.products.map((row) => {
        const product = productFromServing(row, releaseKey(data));
        if (pilotUI && !product.pack && row.quantity && row.quantity_unit) {
          product.reportedPack = "כמות מדווחת " + row.quantity + " " + row.quantity_unit + " · הרכב האריזה טרם אומת";
        }
        pilot.products.set(product.id, product);
        return product.id;
      });
      pending.more = data.has_more;
    } catch { if (current()) pending.failed = true; }
    finally { if (current()) { pending.loading = false; redraw(); } }
  };
  if (immediate) void lookup();
  else owner.pilotSearchTimer = setTimeout(lookup, 260);
}
function pilotProductDetails(item) {
  const meta = item.serving;
  const branch = [...pilot.branches].find(([, store]) => store.id === meta?.storeId);
  return [item.pack || (pilotUI && item.reportedPack), item.brand, branch ? B[branch[0]]?.name : meta?.retailer,
    meta?.gtin, meta?.localCode]
    .filter(Boolean).join(" · ");
}
function pilotSearchResults(query, kind) {
  let out = "";
  const term = query.trim(), result = ui.pilotSearch;
  if (!term) return note("חפשו בקטלוג v1 לפי שם מוצר או ברקוד.");
  if (result?.text !== term || result?.kind !== kind) {
    out = validSearch(term)
      ? btn("pilotSearch", kind, "חיפוש בקטלוג v1", "paper-action", "search")
      : note("הזינו לפחות שתי אותיות רצופות או ברקוד תקין.");
  } else if (result.loading) out = '<div role="status">' + note("מחפשים בקטלוג v1…") + "</div>";
  else if (result.failed) out = note("קטלוג v1 אינו זמין כרגע. אפשר לנסות שוב או להשתמש בפידים הקיימים.", true) +
    btn("pilotSearch", kind, "חיפוש חוזר בקטלוג v1", "text-action", "loop");
  else if (!result.ids.length) out = note("לא נמצאו התאמות בגרסת המחירונים הזו.");
  else {
    out = section("תוצאות בקטלוג v1") + result.ids.map((id) => {
      const x = pilot.products.get(id);
      return '<button class="product-result" data-serving-pick' +
        act(kind === "match" ? "offer" : "found", id) +
        '><span class="product-thumb">' + productArt(x) +
        '</span><span class="product-copy"><strong>' + clean(x.name) +
        "</strong><small>" + clean(pilotProductDetails(x)) + "</small></span></button>";
    }).join("");
    if (result.more) out += note("יש תוצאות נוספות. אפשר לדייק את מילות החיפוש.");
  }
  if (kind === "catalog") out += btn(
    "custom", "", "הוספת ״" + clean(query) + "״ כבקשה", "btn full spacing", "plus");
  return out + btn("pilotSource", "legacy", "חיפוש בפידים הקיימים", "text-action", "loop");
}
const missingText = {
  prices_not_loaded: "מחירון הסניף לא נטען",
  audit_unavailable: "מקור הסניף לא אומת",
  not_in_snapshot: "המוצר חסר במחירון שפורסם",
  basis_unverified_or_mismatched: "בסיס המחיר לא תואם לכמות",
};
function pilotItemKey(item, qty) {
  const line = requestLine(item, qty, pilot.directory && releaseKey(pilot.directory));
  const stores = pilotBasket().stores.map(([, store]) => store);
  if (!line || !stores.length) return null;
  return { operation: "basket", lines: [line], regions: [...new Set(stores.map((store) => store.region))],
    store_ids: stores.map((store) => store.id) };
}
function requestPilotItem(item, qty) {
  const request = pilotItemKey(item, qty);
  if (!request || request.regions.length > 8) return;
  const key = JSON.stringify([item.serving.release, request]), owner = ui, scope = scopeKey;
  if (owner.pilotItem?.key === key && Date.now() - owner.pilotItem.receivedAt < 60_000 ||
      owner.pilotItemTask === key) return;
  owner.pilotItemTask = key;
  void serving.read(request).then((data) => {
    if (owner !== ui || scope !== scopeKey || !useServing() || !pilot.directory || owner.pilotItemTask !== key) return;
    if (releaseKey(data) !== releaseKey(pilot.directory)) { void loadPilotDirectory(true); return; }
    owner.pilotItem = { key, data, receivedAt: serving.receivedAt(data) };
    if (route.name === "item" || pilotUI && route.name === "offer") safeRedraw();
  }).catch(() => {
    if (owner !== ui || scope !== scopeKey || !useServing() || owner.pilotItemTask !== key) return;
    owner.pilotItem = { key, receivedAt: Date.now(), failed: true };
    if (route.name === "item" || pilotUI && route.name === "offer") safeRedraw();
  }).finally(() => { if (owner.pilotItemTask === key) owner.pilotItemTask = null; });
}
function servingItemDetails(item, qty, showActions = true) {
  if (!servingProduct(item)) return "";
  const isCurrent = pilot.directory && item.serving.release === releaseKey(pilot.directory);
  if (!isCurrent) return note(pilot.directory ? "מזהה המוצר שמור מגרסה אחרת." : "טוענים את מדריך המחירים…") +
    (pilot.directory ? btn("match", item.id, "התאמה בגרסת המחירונים הנוכחית", "paper-action", "search") : "");
  const request = pilotItemKey(item, qty);
  if (!request) return btn("go", "branches", "בחירת סניפי v1 להשוואה", "text-action", "pin");
  if (request.regions.length > 8) return note("בחרו סניפים בעד שמונה אזורים להשוואה.", true);
  requestPilotItem(item, qty);
  const key = JSON.stringify([item.serving.release, request]);
  const result = ui.pilotItem?.key === key ? ui.pilotItem : null;
  if (result?.failed) return note("מחירי המוצר אינם זמינים כרגע.", true);
  if (!result) return note("בודקים מחירים וכיסוי בסניפים…");
  const at = Date.parse(result.data.at) + Date.now() - result.receivedAt;
  const cells = result.data.lines[0]?.stores || {};
  let h = section("מחירי v1 בסניפים");
  for (const [sid, store] of pilotBasket().stores) {
    const cell = cells[store.id];
    const offer = checkoutCell(cell, clubIds(store.id), at, result.data.at, pilot.directory.thresholds);
    const comparable = cell?.comparable_unit_price;
    h += value(clean(pilotStoreName(B[sid])), offer ? cash(offer.sum) : "מחיר חסר");
    if (!offer) {
      const reason = cell?.missing_reason || cell?.quantity_status;
      h += note(clean(missingText[reason] || freshnessText[cell?.freshness?.status] || "חסר מחיר לשורה"));
      continue;
    }
    const unit = { kg: "לק״ג", l: "לליטר", unit: "ליחידת מידה" }[comparable?.per];
    h += note(clean(servingBranchDetails(store)) + servingRowDetails(offer) +
      (unit ? " · " + cash(comparable.price_cents) + " " + unit : ""));
    if (offer.promotion) h += note("מחיר מדף " + cash(offer.shelfSum) +
      (offer.promotion.description ? " · " + clean(offer.promotion.description) : ""));
    if (cell.promotions.some((o) => o.eligibility === "basket_requirement")) {
      h += note("הנחה מותנית בסכום סל שלא אומת.");
    }
    if (cell.promotions.some((o) => o.eligibility === "club_quote" && !clubIds(store.id).includes(o.club_id))) {
      h += note("קיים מבצע מועדון מותנה. מזהה מועדון: " + clean([...new Set(
        cell.promotions.filter((o) => o.eligibility === "club_quote").map((o) => o.club_id)
      )].join(", ")));
    }
    if (["feed_not_loaded", "feed_freshness_unverified"].includes(cell.promotion_status)) {
      h += note("מידע המבצעים בסניף חסר או ישן.");
    }
    if (pilotUI && cell.promotions.length) {
      h += '<details class="pilot-disclosure"><summary>תנאי המבצע בסניף</summary>';
      for (const promo of cell.promotions) {
        const label = promo === offer.promotion ? "נכלל בסכום לשורה"
          : promo.eligibility === "basket_requirement" ? "סכום הסל המזכה דורש בדיקה"
          : promo.eligibility === "club_quote" && !clubIds(store.id).includes(promo.club_id)
          ? "מותנה בחברות במועדון" : ({
            conditions_unverified: "תנאי ההצעה טרם אומתו",
            ineligible_quantity: "כמות השורה אינה מזכה בהנחה",
            expired: "תוקף ההצעה הסתיים",
            not_started: "ההצעה תיכנס לתוקף בהמשך",
          }[promo.eligibility] || "ההצעה אינה כלולה בסכום לשורה");
        h += '<div class="pilot-term"><strong>' + clean(promo.description || "הצעת המחירון") +
          "</strong><span>" + label + "</span>" +
          (promo.club_id && promo.club_id !== "0" ? "<span>מועדון <bdi>" + clean(promo.club_id) + "</bdi></span>" : "") +
          (promo.minimum_basket_cents > 0 ? "<span>סף הסל לפי הפרסום " + cash(promo.minimum_basket_cents) + "</span>" : "") +
          (sourceTime(promo.ends_at) ? "<span>עד " + clean(sourceTime(promo.ends_at)) + " · שעון ישראל</span>" : "") + "</div>";
      }
      h += "</details>";
    }
  }
  return showActions ? h + btn("pilotHistory", "", "היסטוריית מחיר לפי סניף", "paper-action", "clock") +
    btn("go", "clubs", "העדפות מועדון", "text-action", "settings") : h;
}
async function loadPilotHistory() {
  const item = selectedProduct(route.id), current = route, owner = ui, scope = scopeKey;
  const request = pilotItemKey(item, item.qty);
  if (!request || !useServing()) return;
  owner.pilotHistory = { id: item.id, release: item.serving.release, loading: true };
  render();
  const valid = () => current === route && owner === ui && scope === scopeKey && useServing();
  try {
    const { regions, store_ids } = request;
    const data = await serving.read({ operation: "history", ident: item.serving.id,
      regions, store_ids, limit: 15 });
    if (valid() && releaseKey(data) === item.serving.release) {
      Object.assign(owner.pilotHistory, { data, loading: false });
    } else if (valid()) Object.assign(owner.pilotHistory, { failed: true, loading: false });
  } catch { if (valid()) Object.assign(owner.pilotHistory, { failed: true, loading: false }); }
  if (valid()) safeRedraw();
}
function servingHistory(item) {
  const result = ui.pilotHistory;
  if (result?.id !== item.id || result?.release !== item.serving?.release) return "";
  if (result.loading) return note("טוענים היסטוריית מחירים…");
  if (result.failed) return note("לא ניתן לטעון היסטוריית מחירים כרגע.", true);
  const data = result.data;
  let h = section("היסטוריית מחירים שפורסמו");
  if (!data.history_input_loaded) return h + note("לא נטענה היסטוריה לגרסת המחירונים הזו.");
  if (!data.events.length) return h + note("לא תועדו שינויים למוצר בסניפים שנבחרו בחלון הזמין.");
  const stores = new Map(pilotBasket().stores.map(([sid, store]) => [store.id, B[sid]?.name]));
  for (const event of data.events) {
    if (!stores.has(event.store_id)) continue;
    const label = [clean(stores.get(event.store_id)), clean(sourceTime(event.observed_at))].join(" · ");
    const change = event.same_basis && event.before_cents != null && event.after_cents != null
      ? (event.after_cents < event.before_cents ? "ירידת מחיר · " : "שינוי מחיר · ") +
        cash(event.before_cents) + " ← " + cash(event.after_cents)
      : event.after_cents != null ? "מחיר תועד · " + cash(event.after_cents) : "המחיר הוסר מהמחירון";
    h += value(label, change);
  }
  return h + (data.has_more ? note("מוצגים עד 15 השינויים האחרונים.") : "");
}
function selectedProduct(id) {
  return (route.servingPick && useServing() && pilot.products.get(id)) || get(id);
}
function keepServingProduct(id) {
  const item = selectedProduct(id);
  if (route.servingPick && servingProduct(item)) S.known[id] = item;
}
function requestedGtin(x) {
  if (servingProduct(x)) return x.serving.gtin;
  const id = String(x.id || "");
  return /^(?:\d{8}|\d{12,14})$/.test(id) ? id.padStart(14, "0") : null;
}
function exactServingChoice(old, next) {
  if (!servingProduct(next) || weighted(old) !== weighted(next)) return false;
  if (old.serving?.id === next.serving.id) return true;
  if (pilotUI && servingProduct(old) && (!old.size || !next.size || old.serving.units !== next.serving.units)) return false;
  if (next.serving.units > 1 && old.serving?.units !== next.serving.units) return false;
  const gtin = requestedGtin(old);
  return Boolean(gtin && gtin === next.serving.gtin &&
    (!old.size || !next.size || old.size.amount === next.size.amount && old.size.kind === next.size.kind));
}

function hitList(query, kind) {
  if (pilotEnabled && useServing() && !route.shelf) return pilotSearchResults(query, kind);
  const term = norm(query),
    station = route.shelf
      ? (S.active?.rows.find((r) => r.id === route.id)?.sid ||
        S.active?.station)
      : null;
  const branch = station ||
    (kind === "match" && S.prefs.branches.includes(route.quoteBranch)
      ? route.quoteBranch
      : null);
  const matches = catalog.search(
    query,
    branch ? [branch] : S.prefs.branches,
    Boolean(branch) || (kind === "match" && S.prefs.branches.length > 0),
  ).slice(0, term ? 28 : 8);
  const wanted = kind === "match"
    ? matches.find((x) => x.id === route.id)
    : null;
  function productRow(x) {
    const eligible = branch ? [branch] : S.prefs.branches;
    const sid =
      eligible.filter((id) => Number.isInteger(x.prices[id])).sort((a, b) =>
        x.prices[a] - x.prices[b]
      )[0];
    const pack = packageInfo(x);
    const info = [pack.detail, pack.brand, sid && !branch ? B[sid].name : ""]
      .filter(Boolean).join(" · ");
    return '<button class="product-result"' +
      act(kind === "match" ? "offer" : "found", x.id) +
      (sid ? ' data-store="' + clean(sid) + '"' : "") +
      '><span class="product-thumb">' + productArt(x) +
      '</span><span class="product-copy"><strong>' + clean(x.name) +
      "</strong><small>" + clean(info) + "</small></span>" +
      (sid ? "<b>" + cash(x.prices[sid]) + "</b>" : "") + "</button>";
  }
  let resultRows = "";
  if (wanted) {
    const qty = route.shelf
      ? S.active?.rows.find((r) => r.id === wanted.id)?.qty
      : (route.origin === "pantry" ? S.saved[wanted.id] : S.today[wanted.id]);
    resultRows += section("מה ביקשת", qty ? amountLabel(qty, wanted) : "") +
      productRow(wanted);
    if (qty && wanted.size && !weighted(wanted)) {
      resultRows += callout(
        amountLabel(qty, wanted) + " · " +
          sizeLabel({ ...wanted.size, amount: wanted.size.amount * qty }) +
          " בסך הכול",
        "",
      );
    }
    const alternatives = matches.filter((x) => x.id !== wanted.id);
    if (alternatives.length) {
      resultRows += section("מוצרים ואריזות נוספים") +
        alternatives.map(productRow).join("");
    }
  } else {
    const packs = matches.filter((x) => packageInfo(x).multi);
    if (term && packs.length && packs.length < matches.length) {
      resultRows = section("אריזות בודדות") + matches.filter((x) =>
        !packageInfo(x).multi
      ).map(productRow).join("") +
        section("מארזים") + packs.map(productRow).join("");
    } else {resultRows = section(term ? "תוצאות" : "מוצרים מהקטלוג") +
        matches.map(productRow).join("");}
  }
  const out = (pilotEnabled ? servingFallbackNotice() : "") + (matches.length ? resultRows : empty(
    "לא נמצאה התאמה",
    kind === "match" && S.prefs.branches.length
      ? "נסו שם או ברקוד אחר. אפשר גם להרחיב את החיפוש לסניף נוסף."
      : "אפשר לשנות את החיפוש או לשמור את הנוסח המקורי.",
    kind === "match" && !station
      ? btn("go", "branches", "בחירת סניפים", "text-action", "pin")
      : "",
  ));
  return out +
    (kind === "catalog" && term
      ? btn(
        "custom",
        "",
        "הוספת ״" + clean(query) + "״ כבקשה",
        "btn full spacing",
        "plus",
      )
      : "");
}
function item() {
  const x = selectedProduct(route.id);
  if (!x) {
    setPage(empty("המוצר אינו קיים", "חזרו לרשימה כדי לבחור מוצר."));
    return;
  }
  const pack = packageInfo(x);
  const id = x.id,
    pending = !x.sku,
    context = route.context || "today",
    on = !!S.saved[id],
    selected = !!S.today[id];
  const current = (context === "pantry" ? S.saved[id] : S.today[id]) ||
    route.amount || x.qty;
  const priced = S.prefs.branches.filter((sid) =>
    Number.isInteger(x.prices[sid])
  );
  const sid = priced.includes(route.quoteBranch)
    ? route.quoteBranch
    : priced.includes(S.prefs.base)
    ? S.prefs.base
    : priced[0];
  let h = heading(
    "בדיקת מוצר · " + clean(x.cat),
    weighted(x) ? "כמה משקל?" : pending ? "איזה מוצר?" : "כמה אריזות?",
    sid ? clean(B[sid].name) : "",
  );
  h += '<div class="product-banner"><div><strong>' + clean(x.name) +
    "</strong><small>" +
    clean([pack.brand, pack.detail].filter(Boolean).join(" · ") || x.cat) +
    "</small>" +
    (!pending && !weighted(x)
      ? "<small><bdi>" + clean(servingProduct(x) ? x.serving.gtin || x.serving.localCode : id) + "</bdi></small>"
      : "") +
    '</div><div class="skuart" id="product-image">' + productArt(x) +
    "</div></div>";
  if (!pending && !weighted(x) && !pilotEnabled) queueMicrotask(() => showPhoto(id));
  h += section("מה ביקשת");
  const substitutes = (context === "pantry" ? S.savedSubstitutes : S.todaySubstitutes)[id];
  if (substitutes?.length) h += note("כולל תחליף שאושר ל־" + clean(substitutes.join(" · ")));
  if (pending) {
    h += callout(
      "נדרשת התאמה למוצר",
      clean(x.raw || x.reason || x.name),
      true,
      "match",
      id,
    );
  }
  if (weighted(x)) {
    h += numField(
      "weightQty",
      "משקל לקנייה (ק״ג)",
      current / 1000,
      "",
      'step="0.001" max="999.999"',
    ) + btn("weightQty", "", "עדכון המשקל", "paper-action");
  } else {h += '<div class="unit-line"><span><strong>' +
      amountLabel(current, x) + "</strong><small>" +
      clean(pack.detail || "הכמות ברשימה") +
      '</small></span><div class="counter" dir="ltr">' +
      btn("qty", "down", "−", 'bare" aria-label="הפחתת כמות') + "<b>" +
      current + "</b>" + btn("qty", "up", "+", 'bare" aria-label="הגדלת כמות') +
      "</div></div>";}
  if (useServing()) h += servingItemDetails(x, current) + servingHistory(x);
  if (sid && !useServing()) {
    h += '<div class="unit-line"><span><strong>' +
      (weighted(x) ? "מחיר לק״ג" : "מחיר לאריזה") +
      "</strong><small>לפי מחירון הסניף</small></span><b>" +
      cash(x.prices[sid]) + "</b></div>";
    if (x.size && !weighted(x)) {
      h += '<div class="unit-line"><span><strong>' +
        ({
          mass: "משקל כולל",
          volume: "נפח כולל",
          count: "מספר יחידות כולל",
        }[x.size.kind]) +
        "</strong><small>לכל האריזות</small></span><b>" +
        sizeLabel({ kind: x.size.kind, amount: x.size.amount * current }) +
        "</b></div>";
    }
    h += '<div class="unit-total"><strong>סך הכול לשורה</strong><b>' +
      cash(linePrice(x.prices[sid], current, x.basis)) + "</b></div>";
  }
  if (!pending && (on || selected)) {
    h += btn("match", id, useServing() ? "התאמת מוצר או בחירת תחליף" : "בחירת אריזה חלופית", "paper-action", "search");
  }
  if (x.reason && !pending) h += note(clean(x.reason));
  if (!pending && !useServing()) {
    h +=
      '<details class="paper-details"><summary>מחירים בסניפים והברקוד</summary>' +
      value("שם במחירון", clean(x.sku)) +
      (weighted(x) ? "" : value("ברקוד", clean(id))) +
      (S.prefs.branches.length
        ? S.prefs.branches.map((s) =>
          '<button class="store-result"' + act("quoteBranch", s) +
          "><span><strong>" + clean(B[s].name) + "</strong><small>" +
          clean(x.offers?.[s]?.name || B[s].address) + "</small></span><b>" +
          (Number.isInteger(x.prices[s]) ? cash(x.prices[s]) : "מחיר חסר") +
          "</b></button>"
        ).join("")
        : btn("go", "branches", "בחירת סניפים", "paper-action", "pin")) +
      "</details>";
  }
  h += section("שימוש חוזר") +
    opt("saveToggle", id, "שמירה בבית", "נגיש לבחירה בכל קנייה", on) +
    opt(
      "repeatToggle",
      id,
      "בכל קנייה",
      "הוספה מהמוצרים הקבועים",
      S.repeat.includes(id),
    );
  if (context === "pantry" && on) {
    h += btn("removeSaved", id, "הסרת המוצר מהבית", "link urgent");
  }
  if (context !== "pantry" && selected) {
    h += btn("removeToday", id, "הסרה מהקנייה הזאת", "link urgent");
  }
  setPage(
    h,
    pri(
      "itemDone",
      id,
      context === "pantry"
        ? (on ? "סיום עריכה" : "שמירת מוצר בבית")
        : (selected ? "אישור " + amountLabel(current, x) : "הוספה לקנייה"),
    ),
  );
}
function importForm() {
  let h = heading(
    "ייבוא מהודעה או מרשימה",
    "הדבקת רשימה",
    "כל שורה נשמרת עם הניסוח והכמות שהקלדת.",
  );
  h +=
    '<label class="field">הרשימה שלך<textarea data-input="paste" placeholder="2 חלב תנובה 3% ליטר&#10;3 אורז בסמטי סוגת קילו">' +
    clean(ui.paste) + "</textarea></label>" + (example
      ? btn(
        "samplePaste",
        "",
        "טעינת רשימת הניסוי המשפחתית · 76 שורות",
        "btn soft",
      )
      : "") +
    note(
      "הטיוטה מציגה את הנוסח המקורי לפני האישור. בקשה שהזיהוי שלה פתוח נשמרת להחלטה שלך.",
    );
  setPage(h, ui.parsing
    ? '<button disabled class="btn primary full" aria-busy="true">בודקים את מחירוני הסניפים…</button>'
    : pri("parse", "", "בדיקת הרשימה", "scan"));
}
function importReview() {
  const pending = ui.draftLines.filter((x) => !x.verified).length;
  let h = heading(
    "ייבוא מהודעה או מרשימה",
    "הדבקת רשימה",
    "כל שורה נשמרת עם הניסוח והכמות שהקלדת.",
  );
  h += '<div class="import-preview">' +
    ui.draftLines.slice(0, 3).map((x) => "<p>" + clean(x.raw) + "</p>").join(
      "",
    ) +
    (ui.draftLines.length > 3
      ? "<small>ועוד " + (ui.draftLines.length - 3) + " שורות</small>"
      : "") +
    "</div>" +
    '<div class="import-accepted"><strong>הרשימה נקלטה</strong><small>' +
    (ui.draftLines.length - pending) +
    " שורות שויכו למוצר · " + pending + " לבחירה</small></div>";
  h += btn(
    "identify",
    "",
    ui.aiState === "pending" ? "מזהה מחלקות…" : "זיהוי מחלקות והצעת מוצרים",
    "paper-action",
    "scan",
  ) +
    (ui.aiState && ui.aiState !== "pending" ? note(clean(ui.aiState)) : "");
  if (!user && !example && ui.aiState) {
    h += btn(
      "go",
      "welcome",
      "כניסה לחשבון עם הטיוטה הזאת",
      "btn full",
      "person",
    );
  }
  if (!S.prefs.branches.length) {
    h += row(
      "go",
      "branches",
      "באילו סניפים לחפש מוצרים?",
      "בחירת סניפים תאפשר להציע אריזות עם מחיר מקומי",
      "pin",
    );
  }
  h += opt(
    "keepImport",
    "",
    "לשמור גם בבית",
    "אפשר להשאיר את המוצרים בקנייה הזאת בלבד",
    ui.keepSaved,
  );
  const reviewLine = ({ x, i }) =>
    '<div class="row">' + well(x.verified ? "check" : "info", !x.verified) +
    '<div class="fill"><strong>' + clean(x.raw) + "</strong><small>" +
    clean(x.verified ? get(x.id).sku : "דורש שיוך ידני") +
    '</small><select aria-label="מחלקה לשורה ' + (i + 1) +
    '" data-department="' + i + '">' +
    [...new Set([x.cat, ...departments])].filter(Boolean).map((c) =>
      "<option" + (c === x.cat ? " selected" : "") + ">" + clean(c) +
      "</option>"
    ).join("") + "</select>" + (!x.verified
      ? (x.suggestion
        ? btn(
          "reviewOffer",
          i,
          "בדיקת ההצעה · " + clean(get(x.suggestion).name),
          "link",
        )
        : btn("reviewMatch", i, "בחירת מוצר מהקטלוג", "link"))
      : "") +
    "</div><b>" + amountLabel(x.qty, x) + "</b></div>";
  const numbered = ui.draftLines.map((x, i) => ({ x, i })),
    known = numbered.filter(({ x }) => x.verified);
  if (pending) {
    h += section("מה צריך לברר?", String(pending)) +
      numbered.filter(({ x }) => !x.verified).map(reviewLine).join("");
  }
  if (known.length) {
    h += '<details class="paper-details"><summary>' + known.length +
      " שורות שזוהו</summary>" + known.map(reviewLine).join("") + "</details>";
  }
  setPage(
    h,
    pri("commitImport", "", "הוספת " + ui.draftLines.length + " שורות לקנייה"),
  );
}
function match() {
  const x = route.reviewIndex != null
    ? ui.draftLines[route.reviewIndex]
    : get(route.id);
  let h = heading(
    "התאמת מוצר" + (x?.cat ? " · " + clean(x.cat) : ""),
    "בחירת מוצר",
    route.shelf
      ? clean(B[S.active?.station]?.name || "")
      : route.quoteBranch
      ? clean(B[route.quoteBranch]?.name || "")
      : x
      ? "הבקשה המקורית · " + clean(x.name)
      : "",
  );
  h += searchField("alt", ui.altSearch, "שם מדויק או ברקוד") +
    '<div id="hits">' + hitList(ui.altSearch, "match") + "</div>";
  setPage(h);
}
function offerChoice(x) {
  const row = route.reviewIndex != null
    ? ui.draftLines[route.reviewIndex]
    : null;
  let old = row || get(route.old), qty = row?.qty;
  if (route.shelf) {
    const r = S.active?.rows.find((r) => r.id === route.old);
    if (r) {
      old = { ...old, ...r };
      qty = r.qty;
    }
  }
  qty ||=
    (route.origin === "pantry" ? S.saved[route.old] : S.today[route.old]) ||
    S.saved[route.old] || old.qty || 1;
  const exact = useServing() && exactServingChoice(old, x);
  return exact ? { old, qty, exact } : { old, ...replacement(old, qty, x) };
}
function offer() {
  const x = selectedProduct(route.id), choice = offerChoice(x);
  const ids = route.shelf
    ? [S.active.rows.find((r) => r.id === route.old)?.sid || S.active.station]
    : S.prefs.branches;
  const priceBranch = ids.includes(route.quoteBranch) &&
      Number.isInteger(x.prices[route.quoteBranch])
    ? route.quoteBranch
    : ids.find((sid) => Number.isInteger(x.prices[sid]));
  let h = heading(
    "התאמת מוצר · " + clean(x.cat),
    "בחירת מוצר",
    priceBranch ? clean(B[priceBranch].name) : "",
  );
  h += section("מה ביקשת") + '<div class="unit-line"><strong>' +
    clean(choice.old.raw || choice.old.name) + "</strong></div>";
  if (pilotUI && servingProduct(choice.old)) h += note(clean(pilotProductDetails(choice.old)));
  h += '<div class="product-banner"><div><strong>' + clean(x.name) +
    "</strong><small>" + clean(packageInfo(x).detail) + "</small><small>" +
    clean(servingProduct(x) ? pilotProductDetails(x) : x.id) +
    '</small></div><div class="skuart">' + productArt(x) + "</div></div>";
  if (pilotUI && route.servingPick) h += note("תמונת האריזה חסרה במחירון. אפשר לזהות אותה לפי התיאור והברקוד.");
  if (servingProduct(x)) h += note(choice.exact
    ? "אשרו שזו אותה אריזה. הכמות והשורה הקיימת יישמרו."
    : (choice.old.sku ? "זו בחירת תחליף לשורה. השינוי חל רק לאחר האישור." : "אשרו את המוצר והכמות לבקשה."));
  if (choice.target) h += value("כמות מבוקשת", sizeLabel(choice.target));
  if (choice.provided) {
    h += callout("הכמות שתתקבל", sizeLabel(choice.provided));
    if (choice.provided.amount > choice.target.amount) {
      h += note(
        "עודף באריזות שלמות · " +
          sizeLabel({
            ...choice.target,
            amount: choice.provided.amount - choice.target.amount,
          }),
        true,
      );
    }
  }
  if (priceBranch) {
    h += value(
      weighted(x) ? "מחיר לק״ג" : "מחיר לאריזה",
      cash(x.prices[priceBranch]),
    );
  }
  if (choice.qty != null) {
    h += section("כמות לאישור", amountLabel(choice.qty, x));
    if (pilotUI && useServing() && route.servingPick) h += servingItemDetails(x, choice.qty, false);
  } else {h += numField(
      "offerQty",
      weighted(x) ? "כמה ק״ג לקחת?" : "כמה אריזות לקחת?",
      "",
      "יש לבחור כמות לאריזה החדשה.",
      weighted(x) ? 'step="0.001"' : 'step="1"',
    );}
  for (const sid of ids.filter((id) => Number.isInteger(x.prices[id]))) {
    h += value(
      clean(B[sid].name) +
        (choice.qty == null ? (weighted(x) ? " · לק״ג" : " · לאריזה") : ""),
      cash(
        choice.qty == null
          ? x.prices[sid]
          : linePrice(x.prices[sid], choice.qty, x.basis),
      ),
    );
  }
  setPage(
    h,
    pri(
      "confirmMatch",
      x.id,
      choice.exact ? "אישור התאמה לאותה אריזה" : pilotUI && route.servingPick && choice.old.sku
        ? "אישור התחליף והכמות" : choice.qty == null
        ? "אישור המוצר והכמות"
        : "בחירת " + amountLabel(choice.qty, x),
    ),
  );
}
function prefs() {
  const p = S.prefs;
  let h = heading(
    "משק הבית",
    "ההעדפות שלי",
    "אפשר לשנות את תנאי ההשוואה לפני כל יציאה לקניות.",
  );
  h +=
    row("go", "account", clean(S.home), "פרופיל משק הבית ב־MeZol", "person") +
    row(
      "go",
      "branches",
      "הסניפים שלי",
      p.branches.length + " סניפים · " + clean(selectedArea()),
      "pin",
    ) + row("go", "routine", "מתי קונים?", cadenceNames[p.cadence], "clock") +
    row("go", "source", "מקור המחירים", "תאריך, כיסוי ותנאי ההשוואה", "info");
  if (pilotEnabled) h += row("go", "clubs", "מועדוני לקוחות", "הגדרה במכשיר הזה לפי סניף", "settings");
  setPage(h);
}
function clubs() {
  let h = heading("העדפות קנייה", "מועדוני לקוחות",
    pilotUI ? "בחרו את המועדון שלכם לפי ההצעה שהתקבלה מהסניף. הבחירה נשמרת במכשיר."
      : "הזינו רק מזהה מועדון כפי שמופיע במחירון, ללא מספר חבר או פרטים אישיים.");
  const stores = selectedBranches().filter((branch) => branch.serving);
  const release = pilot.directory && releaseKey(pilot.directory);
  const quotes = pilotUI ? [ui.pilotItem?.data, ui.pilotQuote?.data]
    .filter((data) => data && release && releaseKey(data) === release) : [];
  for (const branch of stores) {
    const id = branch.serving.id;
    const known = [...new Set(quotes.flatMap((data) => data.lines.flatMap((line) =>
      (line.stores[id]?.promotions || []).map((offer) => offer.club_id)
    )).filter((club) => typeof club === "string" && club !== "0" && /^[\w-]{1,100}$/.test(club)))];
    const saved = clubIds(id);
    if (pilotUI) {
      h += '<fieldset class="pilot-clubs"><legend>' + clean(pilotStoreName(branch)) + '</legend>';
      for (const club of known) h += '<label class="pilot-check"><input type="checkbox" data-club-store="' +
        clean(id) + '" value="' + clean(club) + '"' + (saved.includes(club) ? " checked" : "") +
        '><span>יש לי חברות במועדון <bdi>' + clean(club) + "</bdi></span></label>";
      if (!known.length) h += note("בהצעות שנטענו לסניף הזה עדיין אין מזהה מועדון.");
    }
    h += '<label class="field">' + (pilotUI ? "מזהים נוספים מהמחירון (רשות)" : clean(branch.name)) +
      '<input data-club="' + clean(id) + '" type="text" maxlength="300" autocomplete="off" value="' +
      clean(saved.filter((club) => !known.includes(club)).join(", ")) + '"></label>';
    if (pilotUI) h += "</fieldset>";
  }
  if (!stores.length) h += callout("טרם נבחרו סניפי v1", "", false, "go", "branches");
  h += note("ההעדפות נשמרות במכשיר הזה בלבד. מבצע ייכלל רק כשכל התנאים שנתמכים אומתו.");
  setPage(h, stores.length ? pri("clubsSave", "", "שמירת העדפות מועדון") : pri("back", "", "חזרה"));
}
function account() {
  const signed = user && !example,
    summary = {
      ready: "הנתונים מסונכרנים לחשבון",
      pending: "השינויים ממתינים לסנכרון",
      error: "הסנכרון נכשל. השינויים נשמרים במכשיר.",
      offline: "עבודה ללא חיבור. השינויים יסונכרנו כשאפשר.",
      conflict: "אותו נתון השתנה בשני מכשירים. בחרו איזו גרסה לשמור.",
      local: "שמירה במכשיר זה",
    };
  let h = heading(
    "החשבון שלי ב־MeZol",
    "משק הבית",
    signed
      ? "מחובר לחשבון " + clean(user.email || user.displayName || "MeZol")
      : "המוצרים, הסניפים והקבלות של הבית.",
  );
  h +=
    '<label class="field">שם משק הבית<input data-input="homename" maxlength="45" value="' +
    clean(S.home) + '"></label>';
  if (example) {
    h += note("סל נפרד להתנסות. המוצרים והקבלות כאן נשמרים רק בסל הזה.") +
      btn("endExample", "", "חזרה למשק הבית", "btn full");
  } else if (signed) {
    h += note(
      summary[syncStatus] || summary.local,
      syncStatus === "error" || syncStatus === "conflict",
    );
    if (syncStatus === "conflict") {
      h += btn("resolve", "local", "שמירת העריכה שלי", "btn") +
        btn("resolve", "remote", "טעינת גרסת החשבון", "btn");
    }
    if (["offline", "error"].includes(syncStatus)) {
      h += btn("syncRetry", "", "ניסיון סנכרון נוסף", "btn");
    }
    const guest = loadedGuest(localStorage, guestKey)?.local;
    if (guest && !S.migrations.guest && Object.keys(guest.today || {}).length) {
      h += row(
        "attachGuest",
        "",
        "הוספת הרשימה מהמכשיר הזה",
        "מוצרים וכמויות יתווספו לטיוטה בחשבון",
        "list",
      );
    }
    h += btn("logout", "", "יציאה מהחשבון", "link");
  } else {h += note(
      authStatus === "unavailable"
        ? "שירות הכניסה אינו זמין כרגע. ניתן להמשיך לעבוד במכשיר הזה."
        : "הרשימה שמורה במכשיר זה. התחברות מאפשרת לפתוח אותה גם ממכשיר נוסף.",
    ) +
      row("go", "welcome", "התחברות ל־MeZol", "שמירה בחשבון האישי", "person");}
  if (storageIssue) {
    h += note("המכשיר לא הצליח לשמור את השינויים האחרונים.", true);
  }
  setPage(h, pri("homeSave", "", "שמירת שם משק הבית", "check"));
}
function branches() {
  const p = S.prefs;
  let h = heading(
    "אזור הקנייה · " + clean(selectedArea()),
    "הסניפים שלי",
    "בחרו היכן נוח לקנות ומהו הסניף הרגיל שלכם.",
  );
  if (pilotEnabled) h += useServing()
    ? note(pilot.directory ? "מוצגים הסניפים שבגרסת המחירונים הארצית." : "טוענים את מדריך סניפי v1…") +
      btn("pilotSource", "legacy", "כל הסניפים בפידים הקיימים", "text-action", "loop")
    : servingFallbackNotice();
  if (p.branches.length) h += section("נבחרו להשוואה", p.branches.length + " סניפים") +
    '<div class="chips">' + selectedBranches().map(b => btn("branch",b.id,clean(b.name) + " ×","chip on")).join("") + "</div>";
  const cities = [...new Set(branchDirectory().map(b => b.city).filter(Boolean))].sort((a,b) => a.localeCompare(b,"he"));
  h += '<label class="field national-city">עיר לקנייה<select data-input="city"><option value="">בחירת עיר</option>' +
    cities.map(city => '<option value="' + clean(city) + '"' + (p.city === city ? ' selected' : '') + '>' +
      clean(city) + '</option>').join("") + '</select></label>';
  if (nationalBusy && !national.directory.length) h += note("טוענים את מדריך הסניפים הארצי…");
  if (directoryError) h += note("מדריך הסניפים הזמין במכשיר מוצג כעת.");
  h += searchField(
    "branchQuery",
    ui.branchQuery || "",
    "חיפוש לפי שם, עיר או רחוב",
  ) +
    '<div id="branchhits">' + branchHits(ui.branchQuery || "") + "</div>";
  h += '<details class="branch-base"><summary><small>הסניף הרגיל שלי</small>' +
    clean(B[p.base]?.name || "בחירת סניף רגיל") +
    "<b>שינוי</b></summary>" +
    opt("base", "", "ללא סניף רגיל", "השוואה בין הסניפים המסומנים", !p.base) +
    p.branches.map((id) =>
      opt("base", id, clean(B[id]?.name || id), clean(B[id]?.address), p.base === id)
    ).join("") + "</details>";
  setPage(
    h,
    count(S.today) && p.branches.length
      ? pri("go", "compare", "השוואה בין הסניפים")
      : p.branches.length ? pri("go", "import", "הכנסת רשימת קניות", "paste") : pri("back", "", "סיום בחירת סניפים"),
  );
}
function branchDirectory() {
  if (useServing() && pilot.directory) {
    return [...new Set([...pilot.branches.keys(), ...S.prefs.branches])].flatMap((id) => B[id] ? [B[id]] : []);
  }
  const selected = new Map([...pilot.legacyBranches].filter(([id]) => branchCheck(id))
    .map(([id, legacy]) => [legacy, B[id]]));
  return selected.size ? D.branches.map((branch) => selected.get(branch.id) || branch) : D.branches;
}
function branchHits(query) {
  const term = norm(query),
    stores = branchDirectory().filter((b) =>
      (!S.prefs.city || b.city === S.prefs.city) &&
      (S.prefs.city || term || !b.national || branchCheck(b.id)) &&
      norm([b.city, b.name, b.address, b.kind].join(" ")).includes(term)
    );
  const line = (b) =>
    '<button class="branch-line" aria-pressed="' + branchCheck(b.id) + '"' +
    act("branch", b.id) + "><i>" +
    (branchCheck(b.id) ? ic("check", true) : "") + "</i><span><strong>" +
    clean(b.name) + "</strong><small>" +
    clean(
      [
        b.address,
        b.address?.includes(b.city) ? "" : b.city,
        b.inferred ? "עיר לפי שם הסניף" : "",
        b.serving ? servingBranchDetails(b.serving) : b.unavailable ? "מחירון טרם זמין" : branchFreshness(b),
      ].filter(
        Boolean,
      ).join(" · "),
    ) +
    "</small></span><em>" + clean(b.kind || "") + "</em></button>";
  if (S.prefs.city) return stores.map(line).join("") || empty("אין סניפים מתאימים", "נסו עיר או שם סניף אחר.");
  if (!term && !S.prefs.branches.length) return note("בחרו עיר כדי להציג את הסניפים שלה.");
  if (!stores.length) {
    return empty("אין סניפים מתאימים", "נסו שם רחוב, עיר או שכונה.");
  }
  if (term || !S.prefs.branches.length) return stores.map(line).join("");
  const extra = stores.filter((b) => !branchCheck(b.id));
  return selectedBranches().map(line).join("") +
    (extra.length
      ? '<details class="paper-details"><summary>הוספת סניף להשוואה</summary>' +
        extra.map(line).join("") + "</details>"
      : "");
}
function routine() {
  let h = heading(
    "הרגלי קנייה",
    "מתי קונים?",
    "הקנייה הבאה נספרת ממועד הקנייה האחרונה. תמיד אפשר לצאת קודם.",
  );
  for (const [k, v] of Object.entries(cadenceNames)) {
    h += opt(
      "cadence",
      k,
      v,
      {
        week: "כל 7 ימים",
        fortnight: "כל 14 ימים",
        month: "אותו יום בחודש הבא, או יומו האחרון",
        flex: "ללא תאריך מתוכנן",
      }[k],
      S.prefs.cadence === k,
    );
  }
  h +=
    '<label class="field">מועד הקנייה האחרונה<input type="date" data-input="last" max="' +
    dateNow() + '" value="' + S.prefs.last + '"></label>' + note(
      nextShopping()
        ? "הקנייה הבאה · " + dateLabel(nextShopping())
        : "קנייה חדשה תתחיל כשתבחרו.",
    );
  const observed = Model.learnedCadence(S.logs.map((l) => l.date)),
    demoDates = ["2026-10-29", "2026-11-12", "2026-11-26"];
  h += section("מה למדנו מהקניות?");
  const shown = observed ||
    (ui.cadenceDemo ? Model.learnedCadence(demoDates) : null);
  if (shown) {
    h += note(
      (observed ? "לפי הקניות שלך" : "דוגמה להמחשה") + " · " +
        shown.days.map(dateLabel).join(" · ") + "<br>מרווחים של " +
        shown.intervals.join(" ו־") + " ימים. ההצעה היא " +
        cadenceNames[shown.cadence] + ".",
    ) +
      btn(
        "adoptCadence",
        shown.cadence,
        "בחירה בתדירות המוצעת",
        "btn soft",
        "clock",
      );
  } else {h +=
      note("הצעה תופיע אחרי שלושה ימי קנייה לפחות עם מרווחים עקביים.") +
      (example ? btn("cadenceDemo", "", "דוגמה לזיהוי תדירות", "link") : "");}
  setPage(h, pri("back", "", "שמירת התדירות", "check"));
}
function priority() {
  setPage(
    heading(
      "תכנון קנייה",
      "עלות עצירה נוספת",
      "ערך משוער לזמן ולנסיעה לכל סניף נוסף. הסכום משמש לחישוב החיסכון נטו.",
    ) +
      numField("cost", "עלות לעצירה אחת (₪)", S.prefs.cost / 100) +
      (pilotEnabled ? '<label class="field">מספר סניפים מרבי<select data-input="stops">' +
        [1, 2, 3].map((n) => '<option value="' + n + '"' + (n === S.prefs.stops ? ' selected' : '') +
          '>' + n + '</option>').join("") + '</select></label>' : ""),
    pri("prefSave", "", "שמירה וחזרה להשוואה"),
  );
}
function source() {
  if (useServing()) {
    const h = heading("שקיפות", "מאיפה המחיר?", "מקור v1 · " + clean(sourceTime(pilot.directory?.generated_at))) +
      (pilotUI && pilot.directory ? value("גרסת המחירון", "<bdi>" + clean(releaseLabel(releaseKey(pilot.directory))) + "</bdi>") : "") +
      quoteNotice() + selectedBranches().map((branch) => row("go", "branches", clean(branch.name),
        clean(branch.serving ? servingBranchDetails(branch.serving) : "לסניף אין כיסוי ב־v1"), "store")).join("") +
      (pilot.directory?.unresolved_count ? note(pilot.directory.unresolved_count + " סניפים עם זהות לא מוכרעת הוחרגו.") : "") +
      btn("refreshFeed", "", "טעינה מחדש של גרסת המחירים", "btn full", "loop") +
      btn("go", "clubs", "העדפות מועדון", "paper-action", "settings");
    setPage(h, pri("back", "", "חזרה"));
    return;
  }
  let h = heading(
    "שקיפות",
    "מאיפה המחיר?",
    "מחירונים של הסניפים הפיזיים. התאריך שייך לכל סניף בנפרד.",
  );
  h += '<div class="slip">' + value("בסיס ההשוואה", "אותו ברקוד ואותה כמות") +
    value("מוצרים בקטלוג", catalog.products.length.toLocaleString("he-IL")) +
    value("טווח מחירוני הבחירה", priceDates()) + "</div>";
  for (const b of selectedBranches()) {
    h += row(
      "go",
      "branches",
      clean(b.name),
      clean(b.address) + " · " + clean(branchFreshness(b)) +
        (b.quoteSource && !b.partial && !b.fullBackup ? " · " + clean(b.quoteSource) : "") +
        (b.refreshWarning || b.checkedAt
          ? " · " + clean(priceStatus(b).slice(1).join(" · "))
          : "") +
        (b.unavailable ? " · חסר מחירון" : ""),
      "store",
    );
  }
  h += note(
    "מחירון הסניף משקף מחיר מדף שפורסם. מלאי בפועל, מבצעים מותנים ומחיר בקופה עשויים להשתנות.",
  );
  h += section("קובצי המקור") +
    '<div class="chips"><a class="chip" target="_blank" rel="noopener noreferrer" href="https://prices.shufersal.co.il/">שופרסל</a><a class="chip" target="_blank" rel="noopener noreferrer" href="https://prices.carrefour.co.il/">קרפור</a><a class="chip" target="_blank" rel="noopener noreferrer" href="https://www.over.org.il/api/">גרסאות לעם</a><a class="chip" target="_blank" rel="noopener noreferrer" href="https://github.com/MeniViner/mezol-retailer-prices">מחירוני הרשתות · גיבוי מלא</a><a class="chip" target="_blank" rel="noopener noreferrer" href="https://priceil.dev/developers">PriceIL · גיבוי</a></div>';
  if (selectedBranches().some((b) => b.priceSource === "snapshot")) {
    h += note(
      "בחלק מסניפי ירושלים מוצג צילום נתוני PriceIL מתאריך האיסוף. הכיסוי כולל את המוצרים שנדגמו בסניף.",
    );
  }
  if (savedCopy) h += note("מוצג העותק השמור האחרון של מחירוני אשקלון.", true);
  h += btn("refreshFeed", "", "בדיקת עדכון מחירונים", "btn full", "loop");
  if (example) {
    h += section("בחירת סל להתנסות") + '<div class="chips">' +
      btn("preset", "29", "29 משותפים", "chip") +
      btn("preset", "54", "54 מזוהים", "chip") +
      btn("preset", "76", "76 בקשות", "chip") + "</div>" +
      btn("endExample", "", "חזרה למשק הבית", "link");
  } else {h += row(
      "openExample",
      "",
      "התנסות בסל המשפחתי",
      "29, 54 או 76 בקשות ברשימה נפרדת",
      "bag",
    );}
  setPage(h, pri("back", "", "חזרה"));
}
function routeRow(p) {
  return '<button class="store-result"' + act("branchResult", p.ids[0]) +
    "><span><strong>" +
    clean(B[p.ids[0]]?.name || "סניף שמור") + "</strong><small>" + p.rows.length + " מתוך " +
    count(S.today) +
    "</small></span><b>" + (p.rows.length ? cash(p.total) : "טרם תומחר") +
    "</b></button>";
}
function selectedPlan(choices) {
  const stations = Number(route.stations);
  return S.tripMode === "split" && [2, 3].includes(stations)
    ? choices.options[stations - 1] || choices.selected
    : choices.selected;
}
function comparisonBase(o, plan, ref) {
  if (!plan?.complete) return null;
  if (ref && comparablePlans(plan, ref)) return ref;
  return o.singles.find((option) =>
    comparablePlans(plan, option) && option.ids[0] !== plan.ids[0]
  ) || null;
}
function compare() {
  const { o, choices, ref } = summaryPlan(),
    n = o.lines,
    p = selectedPlan(choices);
  let h = heading(
    "הקנייה המשפחתית · " + n + " מוצרים",
    "איפה הכי זול?",
    n
      ? quantitiesLabel(S.today) + " · " + S.prefs.branches.length +
        " סניפים שבחרת"
      : "",
  );
  h += quoteNotice();
  if (useServing() && pilotPending()) {
    setPage(h, pri("go", "today", "חזרה לרשימה"));
    return;
  }
  if (!n || !p) {
    setPage(
      h +
        empty(
          n ? "עוד לא נבחרו סניפים" : "הרשימה לקנייה ריקה",
          n ? "בחרו היכן נוח לכם לקנות." : "הוסיפו מוצרים לקנייה המשפחתית.",
        ),
      pri("go", n ? "branches" : "today", n ? "בחירת סניפים" : "עריכת הרשימה"),
    );
    return;
  }
  const single = choices.single, base = comparisonBase(o, single, ref);
  const saving = single?.complete && base ? base.total - single.total : 0;
  if (p.used.length > 1) {
    showPlan(p, true, choices);
    return;
  }
  if (p.complete && saving > 0) {
    h += panel(
      clean(pname(p)),
      cash(saving),
      "לעומת " + clean(pname(base)) + (base === ref ? ", הסניף הרגיל שלך" : ""),
      "price-gap",
    );
  } else if (p.rows.length) {
    h += panel(
      clean(pname(p)),
      cash(p.total),
      p.complete
        ? "המחיר לסל המלא בסניף אחד"
        : "סכום חלקי · " + p.rows.length + " מתוך " + n + " מוצרים תומחרו",
    );
  } else {h += callout(
      "עדיין אין מחיר לרשימה",
      n + " מוצרים לבדיקה בסניפים שבחרת.",
      true,
      "gaps",
      planKey(p),
    );}
  h += section("אותו סל בסניף אחד") + o.singles.map(routeRow).join("");
  const f = routeFacts(choices.split, single);
  if (f) {
    h += callout(
      "פיצול " + (f.gross < 0 ? "מוסיף " : "חוסך ") + cash(Math.abs(f.gross)) +
        " בקופות",
      "עלות העצירות " + cash(f.extra) + " · " +
        (f.net < 0 ? "תוספת נטו " : "חיסכון נטו ") + cash(Math.abs(f.net)),
      f.net <= 0,
      "tripMode",
      "split",
    );
  } else if (choices.split) {
    h += callout(
      "בדיקת הסל המפוצל",
      choices.split.rows.length + " מתוך " + n + " מוצרים תומחרו בפיצול.",
      false,
      "tripMode",
      "split",
    );
  }
  if (p.missing.length) {
    h += btn(
      "gaps",
      planKey(p),
      "בדיקת המוצרים ללא מחיר",
      "paper-action",
      "list",
    );
  }
  h += '<div class="compare-options">' + modePicker() +
    btn(
      "go",
      "branches",
      S.prefs.branches.length === 1 ? "בחירת סניף נוסף" : "הסניפים שלי",
      "text-action",
      "pin",
    ) + "</div>";
  if (S.tripMode === "split" && !choices.split) {
    h += note(
      S.prefs.branches.length < 2
        ? "לפיצול צריך לבחור לפחות שני סניפים."
        : "לא נמצא פיצול שמשפר את כיסוי הרשימה.",
    );
  }
  h += btn("plan", planKey(p), "תוכנית הקנייה בסניף", "paper-action", "bag") +
    btn(
      "go",
      "priority",
      "עלות עצירה נוספת · " + cash(S.prefs.cost),
      "paper-action",
      "settings",
    ) +
    btn(
      "go",
      "source",
      "מחירוני הסניפים · " + clean(priceDates()),
      "paper-action",
      "info",
    );
  if (
    selectedBranches().some((b) =>
      b.date && Date.now() - Date.parse(b.date) > 7 * 86400000
    )
  ) h += note("לחלק מהסניפים מחירון בן יותר משבוע.", true);
  setPage(
    h,
    S.active
      ? pri("go", "shop", "המשך הקנייה הפתוחה")
      : saving > 0
      ? pri("explainRoute", planKey(p), "מה יצר את ההפרש?")
      : pri("plan", planKey(p), "פתיחת תוכנית הקנייה"),
  );
}
function drivers() {
  const { o, ref } = summaryPlan(),
    rec = currentPlan(route.kind),
    base = comparisonBase(o, rec, ref);
  let h = heading(
    base && rec
      ? clean(pname(base)) + " מול " + clean(pname(rec))
      : "השוואת המחירים",
    "מאיפה החיסכון?",
    base && rec?.complete
      ? rec.rows.length + " מוצרים משותפים · " + quantitiesLabel(S.today)
      : "",
  );
  if (base && rec?.complete) {
    const rows = rec.rows.map((r) => ({
      r,
      d: base.rows.find((line) => line.id === r.id).sum - r.sum,
    })).sort((a, b) => b.d - a.d);
    h += '<div class="driver-total"><b>הפרש כולל</b><strong>' +
      cash(base.total - rec.total) + "</strong></div>";
    const max = Math.max(1, ...rows.map((x) => Math.abs(x.d)));
    const each = ({ r, d }) =>
      '<button class="driver-line"' + act("item", r.id) + "><span><strong>" +
      clean(get(r.id).name) +
      '</strong><i><u style="width:' + Math.round(100 * Math.abs(d) / max) +
      '%"></u></i></span><small>' +
      amountLabel(r.qty, r) + "</small><b>" + cash(d) + "</b></button>";
    h += rows.slice(0, 5).map(each).join("");
    if (rows.length > 5) {
      h += '<details class="paper-details"><summary><span>יתר ' +
        (rows.length - 5) + " השורות<small>הפרש מצטבר</small></span><b>" +
        cash(rows.slice(5).reduce((v, x) => v + x.d, 0)) + "</b></summary>" +
        rows.slice(5).map(each).join("") + "</details>";
    }
    if (rec.used.length > 1) {
      h += callout(
        "אחרי עלות העצירות",
        cash(base.total - rec.total - Model.stopCost(rec, S.prefs.cost)),
      );
    } else {
      const split = summaryPlan().choices.split;
      if (comparablePlans(rec, split)) {
        const savings = split.rows.map((r) => ({
          name: get(r.id).name,
          d: rec.rows.find((line) => line.id === r.id).sum - r.sum,
        })).filter((x) => x.d > 0).sort((a, b) => b.d - a.d);
        if (savings.length) {
          h += callout(
            "מהיכן מגיע החיסכון הנוסף בפיצול?",
            savings.slice(0, 3).map((x) => clean(x.name) + " " + cash(x.d))
              .join(" · "),
          );
        }
      }
    }
  } else {h += callout(
      "נדרש סל בר השוואה",
      "בחרו סניף רגיל שמכסה את כל הרשימה.",
      false,
      "go",
      "branches",
    );}
  h += btn("plan", route.kind, "פתיחת תוכנית הקנייה", "paper-action", "bag");
  setPage(h, pri("back", "", "חזרה להשוואה"));
}
function currentPlan(which) {
  const { o, choices } = summaryPlan();
  if (which === "one") return choices.single;
  if (which === "two") return choices.options[1];
  if (which === "three") return choices.options[2];
  if (which && B[which]) return o.singles.find((p) => p.ids[0] === which);
  return choices.selected;
}
function plan() {
  const p = currentPlan(route.kind);
  if (p) return showPlan(p, false, summaryPlan().choices);
  setPage(
    heading("תכנון מסלול", "מסלול לא זמין"),
    pri("go", "compare", "חזרה להשוואה"),
  );
}
function showPlan(p, fromCompare, choices) {
  const split = p.used.length > 1, key = planKey(p), n = count(S.today);
  let h = heading(
    "סל הקנייה המשפחתי",
    split ? "הסל המפוצל" : "קנייה בסניף אחד",
    p.rows.length + " מתוך " + n + " מוצרים תומחרו" +
      (split ? " " + routeNames[p.used.length] : ""),
  );
  h += quoteNotice();
  if (useServing() && pilotPending()) {
    setPage(h, pri("go", "compare", "חזרה להשוואה"));
    return;
  }
  h += panel(
    p.complete ? "סה״כ בקופות לפי המחירון" : "סכום המוצרים שתומחרו",
    routeTotal(p),
  );
  if (split && choices.options[1] && choices.options[2]) {
    h +=
      '<div class="stop-picker" role="group" aria-label="מספר סניפים לפיצול">' +
      chip("planStations", "2", "שני סניפים", p.used.length === 2) +
      chip("planStations", "3", "שלושה סניפים", p.used.length === 3) + "</div>";
  }
  h += section(split ? "מה קונים בכל תחנה" : "מה קונים בסניף");
  for (const [i, sid] of p.used.entries()) {
    const lines = p.rows.filter((r) => r.sid === sid);
    h += '<details class="station-detail"><summary><i>' + (i + 1) +
      "</i><span><strong>" + clean(B[sid].name) + "</strong><small>" +
      clean(B[sid].address) + " · " + lines.length +
      " מוצרים</small></span><b>" + cash(lines.reduce((v, r) => v + r.sum, 0)) +
      "</b></summary>" + lines.map((r) =>
        row(
          "item",
          r.id,
          clean(get(r.id).name),
          amountLabel(r.qty, r) + " · " + cash(r.each) +
            (weighted(r) ? " לק״ג" : " לאריזה") +
            (p.serving ? servingRowDetails(r) : ""),
          catI(get(r.id).cat),
          "<b>" + cash(r.sum) + "</b>",
        )
      ).join("") + mapLink(sid) + "</details>";
  }
  const f = routeFacts(p, choices.single);
  if (pilotUI && p.serving && split) {
    const rows = [...p.rows, ...(choices.single?.rows || [])];
    const reasons = [
      (!p.complete || !choices.single?.complete) && "לחלק מהמוצרים חסר מחיר באחד המסלולים.",
      rows.some((r) => r.freshness !== "fresh") && "יש מחירים שמועד המקור שלהם ישן או לא מאומת.",
      rows.some((r) => r.fallback) && "חלק מהשורות משתמשות במחיר ממקור גיבוי.",
      rows.some((r) => r.substitute) && "אחד המסלולים כולל תחליף למוצר שהתבקש.",
    ].filter(Boolean);
    h += '<details class="pilot-disclosure"><summary>למה לפצל את הסל?</summary><p>' +
      "ההשוואה נותנת עדיפות למסלול שבו תומחרו יותר מוצרים. בכיסוי זהה נבדקת גם עלות העצירות." +
      "</p>" + value("מוצרים שתומחרו בפיצול", p.rows.length + " מתוך " + n) +
      (choices.single ? value("מוצרים שתומחרו בסניף אחד", choices.single.rows.length + " מתוך " + n) : "") +
      value("עלות לכל עצירה נוספת", cash(S.prefs.cost)) +
      (f ? "<p>שני המסלולים מכסים את אותן כמויות במחירים עדכניים. פירוט הפער מופיע מתחת למסלול.</p>"
        : "<p>פער חיסכון אינו זמין להשוואה הזו.</p><ul>" + reasons.map((r) => "<li>" + r + "</li>").join("") + "</ul>") +
      btn("go", "priority", "שינוי עלות עצירה", "text-action", "settings") + "</details>";
  }
  if (f) {
    h += savingStrip(f) + callout(
      f.net < 0
        ? "סניף אחד משתלם יותר אחרי עלות העצירות"
        : "החיסכון מול הסניף היחיד הזול ביותר",
      clean(pname(choices.single)) + " · " + cash(choices.single.total),
      f.net < 0,
    );
  } else if (split && choices.single && !choices.single.complete) {
    h += callout(
      "בסניף אחד תומחרו " + choices.single.rows.length + " מתוך " + n +
        " מוצרים",
      "דרוש מחיר לכל הרשימה כדי לחשב את החיסכון.",
      true,
    );
  }
  if (p.serving && split && !f) {
    const travel = Model.stopCost(p, S.prefs.cost);
    h += value("עלות העצירות", cash(travel));
    h += value(p.complete ? "סה״כ כולל עצירות" : "סכום חלקי כולל עצירות", cash(p.total + travel));
  }
  if (p.serving && split && choices.single?.complete && !f) {
    h += note("פער החיסכון דורש כיסוי מלא ומחירים עדכניים בני השוואה בשני המסלולים.");
  }
  if (p.missing.length) {
    h += callout(
      p.missing.length + " מוצרים ללא מחיר",
      "הצגת השורות שנשארו לבדיקה על המדף",
      true,
      "gaps",
      key,
    );
  }
  h += btn(
    "go",
    "source",
    "מחירוני הסניפים · " + clean(priceWindow(p.ids.map((id) => B[id]))),
    "paper-action",
    "info",
  );
  if (fromCompare) {
    if (p.serving) h += btn("go", "priority", "עלות עצירה נוספת · " + cash(S.prefs.cost),
      "paper-action", "settings");
    h += '<div class="compare-options">' + modePicker() +
      btn("go", "branches", "הסניפים שלי", "text-action", "pin") + "</div>";
  }
  if (p.used.length) {
    h += btn("sharePlan", "", "שיתוף רשימת הקנייה", "paper-action", "list");
  }
  setPage(
    h,
    pri(
      "start",
      key,
      S.active
        ? "המשך הקנייה הפתוחה"
        : p.missing.length
        ? "יציאה עם רשימה חלקית"
        : split
        ? "פתיחת רשימה לסניף הראשון"
        : "פתיחת הרשימה לסניף",
    ),
  );
}
function servingGap(id, ids) {
  const basket = pilotBasket(), row = basket.rows.find((line) => line.id === id);
  if (row?.duplicate) return "יש לאחד שורות של אותו מוצר";
  if (!row?.line) return "ממתין לשיוך בגרסת v1";
  const data = ui.pilotQuote?.key === basket.key ? ui.pilotQuote.data : null;
  const cells = data?.lines.find((line) => line.product_id === row.line.product_id)?.stores;
  return ids.map((sid) => {
    const cell = cells?.[pilot.branches.get(sid)?.id];
    return clean((B[sid]?.name || "סניף שמור") + " · " +
      (missingText[cell?.missing_reason || cell?.quantity_status] ||
        (cell?.freshness?.status === "future" ? freshnessText.future : "חסר מחיר זמין בגרסת v1")));
  }).join("<br>");
}
function gaps() {
  const { o } = summaryPlan(),
    sel = route.sid ? currentPlan(route.sid) : o.bestCoverage;
  let h = heading(
    "כיסוי הרשימה",
    "מה חסר בסניף?",
    "מחיר חסר עשוי לנבוע מכיסוי המחירון. זמינות המלאי מתבררת בחנות.",
  );
  h += '<div class="chips">' +
    chip("gapBranch", "", "הכיסוי הטוב ביותר", !route.sid) +
    S.prefs.branches.map((id) =>
      chip("gapBranch", id, clean(B[id].name), route.sid === id)
    ).join("") + "</div>";
  if (!sel || !sel.missing.length) {
    h += note(
      sel
        ? "לכל המוצרים נמצא מחיר במסלול הזה."
        : "בחרו סניפים ומוצרים להתחלת בדיקה.",
    );
  }
  if (sel?.missing.length) {
    const matchCount = sel.missing.filter((id) => !get(id).sku).length,
      withoutPrice = sel.missing.length - matchCount;
    const reasons = [];
    if (matchCount) {
      reasons.push(
        matchCount === 1
          ? "בקשה אחת מחכה לבחירת מוצר מדויק"
          : matchCount + " בקשות מחכות לבחירת מוצר מדויק",
      );
    }
    if (withoutPrice) {
      reasons.push(
        withoutPrice === 1
          ? "למוצר מזוהה אחד חסר מחיר בסניפים האלה"
          : withoutPrice + " מוצרים מזוהים ללא מחיר בסניפים האלה",
      );
    }
    h += note(reasons.join(" · ")) +
      btn("go", "branches", "בחירת סניפים להשוואה", "text-action", "pin");
  }
  if (sel) {
    for (const id of sel.missing) {
      const x = get(id);
      h += row(
        "item",
        id,
        clean(x.name),
        sel.serving ? servingGap(id, sel.ids) : Object.keys(x.prices).length
          ? "יש שיוך למוצר, חסר מחיר בסניף"
          : "ממתין לשיוך לאריזה מזוהה",
        catI(x.cat),
      );
    }
  }
  setPage(h, pri("go", "today", "עריכת הרשימה לקנייה"));
}

function shop() {
  const t = S.active;
  if (!t) {
    setPage(
      heading("מצב קנייה", "אין קנייה פתוחה") +
        row("go", "today", "פתיחת רשימה לקנייה", "בחרו מה תצטרכו הפעם", "bag"),
    );
    return;
  }
  const sid = t.station,
    i = t.stores.indexOf(sid),
    rows = t.rows.filter((r) => r.sid === sid),
    bought = Model.collected(t).length,
    next = t.stores.slice(i + 1).find((id) =>
      t.rows.some((r) => r.sid === id && !t.flags[r.id])
    );
  let h = '<div class="shop-head">' +
    heading(
      "תחנה " + (i + 1) + " מתוך " + t.stores.length + " · " +
        clean(B[sid].address),
      "בסניף עכשיו",
      clean(B[sid].name),
    ) + '<small class="meta">' + "נאספו " + bought + " מתוך " + t.rows.length +
    (storageIssue ? " · בעיית שמירה במכשיר" : " · ההתקדמות נשמרת") +
    "</small></div>";
  function checklist(lines, title) {
    if (!lines.length) return "";
    let html = section(
      title,
      lines.filter((r) => t.flags[r.id] === "yes").length + " מתוך " +
        lines.length,
    );
    for (const r of lines) {
      const flag = t.flags[r.id], x = get(r.id), qty = t.taken?.[r.id] || r.qty;
      html +=
        '<div class="swrap"><div class="under" aria-hidden="true">חסר על המדף</div><div class="row shop-line" data-swipe="' +
        clean(r.id) +
        '" data-context="shop"><button class="check ' +
        (flag === "yes" ? "on" : "") + '" aria-pressed="' + (flag === "yes") +
        '" aria-label="סימון נאסף ' + clean(x.name) + '"' +
        act("bought", r.id) +
        "><span>" + (flag === "yes" ? ic("check", true) : "") +
        '</span></button><button class="plainrow"' + act("shelf", r.id) +
        "><strong>" + clean(r.name || x.name) + "</strong><small>" +
        amountLabel(qty, r) +
        (r.pack && !weighted(r) ? " · " + clean(r.pack) : "") +
        '</small></button><small class="ledger-qty">' +
        (flag === "missing"
          ? "חסר על המדף"
          : flag === "yes"
          ? "נאסף"
          : r.each == null
          ? "מחיר חסר"
          : "על המדף") +
        "</small></div></div>";
    }
    return html;
  }
  const groups = departmentGroups(rows.map((r) => r.id));
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const [cat, ids] of groups) {
    h += checklist(ids.map((id) => byId.get(id)), clean(cat));
  }
  h += checklist(t.rows.filter((r) => !r.sid), "לבדיקה על המדף");
  if (next) {
    const upcoming = t.rows.filter((r) => r.sid === next && !t.flags[r.id]);
    h += section(
      "התחנה הבאה · " + clean(B[next].name),
      upcoming.length + " מוצרים",
    );
    for (const r of upcoming.slice(0, 4)) {
      h += '<button class="department-line upcoming"' + act("station", next) +
        "><strong>" + clean(r.name || get(r.id).name) +
        '</strong><span class="ledger-qty">' + amountLabel(r.qty, r) +
        "</span></button>";
    }
  }
  if (t.stores.length > 1) {
    h += section("תחנות הקנייה") +
      t.stores.filter((id) => id !== sid).map((id) =>
        row(
          "station",
          id,
          clean(B[id].name),
          t.rows.filter((r) => r.sid === id).length + " מוצרים בסניף",
          "pin",
        )
      ).join("");
  }
  h +=
    row("shareStation", sid, "שיתוף הרשימה לסניף", clean(B[sid].name), "list") +
    mapLink(sid);
  if (next) {
    h += btn("finishOpen", "", "סיכום הקנייה כעת", "text-action", "receipt");
  }
  setPage(
    h,
    next
      ? pri("station", next, "מעבר לסניף הבא")
      : pri("finishOpen", "", "סיכום הקנייה"),
  );
}
function shelf() {
  const t = S.active, r = t?.rows.find((x) => x.id === route.id);
  if (!r) {
    setPage(
      heading("בסניף", "המוצר כבר עודכן"),
      pri("go", "shop", "חזרה לרשימה"),
    );
    return;
  }
  const x = get(r.id), sid = r.sid || t.station, fl = t.flags[r.id];
  const index = t.stores.indexOf(t.station),
    next = t.stores.slice(index + 1).find((id) =>
      Number.isInteger(x.prices[id])
    );
  const unavailable = route.missing || fl === "missing";
  let h = heading(
    "תחנה " + (index + 1) + " · " + clean(B[t.station].address),
    "בסניף עכשיו",
    clean(B[t.station].name),
  );
  h += section(clean(x.cat));
  const related = t.rows.filter((y) =>
    (y.sid || t.station) === t.station && get(y.id).cat === x.cat &&
    y.id !== r.id
  ).slice(0, 1);
  for (const y of [...related, r]) {
    h += '<div class="shelf-preview"><span><strong>' +
      clean(y.name || get(y.id).name) + "</strong><small>" +
      amountLabel(y.qty, y) + "</small></span><small>" +
      (t.flags[y.id] === "yes"
        ? "נאסף"
        : t.flags[y.id] === "missing"
        ? "חסר"
        : "על המדף") +
      "</small></div>";
  }
  h += '<section class="shelf-paper"><h2>' +
    (unavailable ? "חסר על המדף" : "המוצר על המדף") + '</h2><p class="help">' +
    clean(x.name) + " · " + amountLabel(r.qty, r) + "</p>";
  if (unavailable) {
    h += btn(
      "shelfReplace",
      r.id,
      "חיפוש חלופה באותו סניף",
      "paper-action",
      "search",
    );
    if (next) {
      h += btn(
        "shelfNext",
        next,
        "בדיקת מחיר בסניף הבא",
        "paper-action",
        "pin",
      );
    }
    h += '<p class="help">השורה תישאר ברשימה עד שתבחרו מה לעשות.</p>';
  }
  if (route.nextQuote && next) {
    h += callout(
      clean(B[next].name),
      amountLabel(r.qty, r) + " · " +
        cash(linePrice(x.prices[next], r.qty, r.basis)),
      false,
    );
  }
  h += '<details class="paper-details"' + (unavailable ? "" : " open") +
    "><summary>הכמות והמחיר על המדף</summary>" +
    value(r.promotion ? "אומדן לפי המבצע" : "לפי מחיר המדף",
      r.sum != null ? cash(r.sum) : "טרם הוזן מחיר");
  if (r.unpriced) {
    h += numField(
      "observed",
      weighted(r) ? "מחיר מדף לק״ג (₪)" : "מחיר מדף לאריזה (₪)",
      r.each == null ? "" : r.each / 100,
    ) + btn("shelfPrice", "", "שמירת מחיר המדף", "btn full");
  }
  h += "</details>" +
    opt("shelfMark", "yes", "נאסף", "כל הכמות נרכשה", fl === "yes") +
    opt(
      "shelfMark",
      "missing",
      "חסר במדף",
      "היתרה תישמר לקנייה הבאה",
      fl === "missing",
    ) + opt("shelfMark", "open", "טרם נאסף", "החזרה לרשימה הפעילה", !fl);
  if (weighted(r) || r.qty > 1) {
    h += numField(
      "partial",
      weighted(r) ? "משקל שנאסף בפועל (ק״ג)" : "כמה אריזות נאספו בפועל?",
      (t.taken?.[r.id] || r.qty) / (r.basis || 1),
      "היתרה תישמר לקנייה הבאה.",
      weighted(r) ? 'step="0.001"' : 'step="1" max="' + r.qty + '"',
    ) + btn("partial", "", "עדכון הכמות שנאספה", "btn full");
  }
  if (!unavailable) {
    h += btn(
      "shelfReplace",
      r.id,
      "בחירת חלופה בסניף",
      "paper-action",
      "search",
    );
  }
  h += "</section>";
  setPage(
    h,
    pri("back", "", unavailable ? "השארה להמשך הקנייה" : "חזרה לרשימת הסניף"),
  );
}
function checkout() {
  const t = S.active;
  if (!t) {
    setPage(
      heading("סיום", "הקנייה כבר נסגרה") +
        btn("go", "history", "להיסטוריה", "btn"),
    );
    return;
  }
  const bought = Model.collected(t),
    stores = t.stores.filter((id) => bought.some((r) => r.sid === id)),
    missing = t.rows.filter((r) => t.flags[r.id] === "missing").length;
  let h = heading(
    "הקנייה המשפחתית",
    "אחרי הקנייה",
    bought.length + " מוצרים נאספו · " + Model.remaining(t).length +
      " נשארים לקנייה הבאה",
  );
  const pricing = Model.tripPricing(t);
  h += panel(
    pricing.priced === pricing.count
      ? "הסכום המתוכנן למוצרים"
      : "הסכום המתוכנן למוצרים שתומחרו",
    pricing.total === null ? "טרם תומחר" : cash(pricing.total),
    pricing.priced < pricing.count ? "לחלק מהמוצרים חסר מחיר." : "",
    "sage",
  );
  if (!bought.length) {
    h += empty(
      "עוד לא סומן מוצר שנאסף",
      "אפשר להמשיך לאסוף ולחזור לסיכום בסוף.",
    );
    setPage(h, pri("go", "shop", "המשך איסוף"));
    return;
  }
  h += section("כמה שולם בקופה?");
  for (const id of stores) {
    const group = bought.filter((r) => r.sid === id),
      allKnown = group.every((r) => r.sum != null);
    const expect = group.reduce(
      (a, r) => a + r.sum,
      0,
    );
    h += '<details class="paper-details receipt-entry"' +
      (ui.draftReceipts[id] !== undefined ? " open" : "") + "><summary><span>" +
      clean(B[id].name) +
      "<small>הזנת סכום מהקבלה</small></span><b>הוספה</b></summary>" + numField(
        "paid-" + id,
        "סכום הקבלה (₪)",
        ui.draftReceipts[id] ?? "",
        (allKnown
          ? "לפי התכנון עבור מה שנאסף · " + money(expect) + " ₪."
          : "לחלק מהמוצרים שנאספו חסר מחיר מדף.") + " אפשר להשאיר ריק.",
      ) + "</details>";
  }
  h += opt(
    "attest",
    "",
    "הקבלות הן על המוצרים שסימנתי",
    "אריזות, כמויות וסניפים תואמים. נדרש לחישוב הפער מול מחיר הייחוס.",
    !!ui.attest,
  );
  h += note(
    Model.remaining(t).length + " מוצרים יישארו בטיוטה הבאה, מתוכם " + missing +
      " סומנו כחסרים. אפשר לשמור הוצאה גם כשחסרה השוואה.",
  );
  setPage(h, pri("finish", "", "שמירת סיכום הקנייה", "check"));
}
function forecast() {
  const { rec, ref } = summaryPlan(), p = S.prefs;
  if (!comparablePlans(rec, ref) || p.cadence === "flex") {
    return note("תחזית תופיע לאחר בחירת תדירות, סל מלא וסניף רגיל להשוואה.");
  }
  const delta = ref.total - rec.total - Model.stopCost(rec, p.cost),
    today = dateNow(),
    end = new Date(today + "T12:00:00Z");
  end.setUTCDate(end.getUTCDate() + 90);
  let dates = [], d = nextShopping();
  for (let i = 0; d && i < 600 && d <= end.toISOString().slice(0, 10); i++) {
    if (d > today) dates.push(d);
    d = Model.nextDate(d, p.cadence);
  }
  return '<div class="slip">' + value("פער לקנייה לפי הסל הנבחר", cash(delta)) +
    value("קניות מתוכננות ב־90 הימים הבאים", String(dates.length)) +
    value("תחזית לפי הסל והמחירים האלה", cash(delta * dates.length), true) +
    "</div>" +
    note(
      "זו תחזית בהנחה של סל ומחירים זהים בכל קנייה. היא מוצגת בנפרד מהקניות עם קבלות.",
    );
}
function history() {
  let h = heading(
    "הקניות שלי",
    "היסטוריה וחיסכון",
    "כל קנייה שומרת את המוצרים שנאספו, הסניפים והקבלות שלה.",
  );
  const window = route.period || "all",
    cut = new Date(dateNow() + "T12:00:00Z");
  cut.setUTCDate(cut.getUTCDate() - (window === "30" ? 29 : 89));
  const filtered = S.logs.filter((t) =>
      window === "all" || t.date >= cut.toISOString().slice(0, 10)
    ),
    confirmed = filtered.filter((t) => Number.isInteger(t.net)),
    sum = confirmed.reduce((n, t) => n + t.net, 0);
  h += '<div class="chips">' + chip("period", "all", "הכול", window === "all") +
    chip("period", "30", "30 יום", window === "30") +
    chip("period", "90", "90 יום", window === "90") + "</div>";
  h +=
    '<div class="kpi"><div class="over">פער לפי קבלות · לאחר עלות עצירה</div><h2>' +
    (confirmed.length ? cash(Math.abs(sum)) : "טרם חושב חיסכון") +
    '</h2><p class="sub">' +
    (confirmed.length
      ? (sum >= 0 ? "פחות" : "יותר") + " ממחיר הייחוס · " +
        (confirmed.length === 1
          ? "קנייה אחת עם קבלה"
          : confirmed.length + " קניות עם קבלות")
      : "נדרש סכום קבלה ומחיר ייחוס לאותם מוצרים.") +
    "</p></div>";
  h += section("יומן הקניות", filtered.length + " קניות");
  if (!filtered.length) {
    h += empty(
      "אין קניות בתקופה הזאת",
      "קנייה שסיימתם תופיע כאן עם פירוט מה שנאסף.",
    );
  }
  for (const t of [...filtered].reverse()) {
    h += row(
      "receipt",
      t.id,
      dateLabel(t.date),
      t.products.length + " מוצרים · " +
        t.stores.map((id) => B[id].name).join(" + "),
      "receipt",
      "<b>" + (t.paidComplete ? cash(t.paid) : "קבלה חסרה") + "</b>",
    );
  }
  h += section("תחזית ל־90 יום") + forecast();
  setPage(h);
}
function receipt() {
  const t = S.logs.find((l) => l.id === route.id);
  if (!t) {
    setPage(
      heading("היסטוריה", "לא נמצאה קנייה") +
        btn("go", "history", "חזרה ליומן", "btn"),
    );
    return;
  }
  let h = heading(
    "סיכום קנייה",
    dateLabel(t.date),
    t.products.length + " מוצרים נאספו · " + t.left + " נשארו לקנייה אחרת",
  );
  h += '<div class="slip">' +
    value(
      "תכנון עבור המוצרים שנקנו",
      t.planned == null ? "מחיר חלקי" : cash(t.planned),
    ) +
    value(
      t.paidComplete ? "שולם לפי הקבלות" : "סכום הקבלות שהוזנו",
      t.recorded ? cash(t.paid) : "קבלה חסרה",
    ) +
    (t.ref != null
      ? value("מחיר ההשוואה · " + clean(B[t.base].name), cash(t.ref))
      : "") +
    value(
      t.saved < 0 ? "תוספת ששולמה בקופות" : "פער מחירים לפי קבלות",
      t.saved == null ? accessibleMoney(null) : cash(Math.abs(t.saved)),
    ) +
    value("עלות עצירה משוערת", cash(t.cost)) +
    value(
      t.net < 0 ? "תוספת לאחר עלות העצירות" : "חיסכון לאחר עלות העצירות",
      t.net == null ? accessibleMoney(null) : cash(Math.abs(t.net)),
      true,
    ) + "</div>";
  if (t.net === null) {
    h += note(
      t.paidComplete
        ? "לא אושר בסיס השוואה מלא לאותם מוצרים. ההוצאה מופיעה ביומן."
        : "הקבלה החסרה מונעת חישוב חיסכון לקנייה הזאת.",
      true,
    );
  }
  for (const id of t.stores) {
    h += section(
      clean(B[id].name),
      t.receipts[id] != null ? cash(t.receipts[id]) : "קבלה חסרה",
    );
    h += t.products.filter((x) => x.sid === id).map((x) =>
      '<div class="row">' + well(catI(get(x.id).cat)) +
      '<span class="fill"><strong>' + clean(x.name || get(x.id).name) +
      "</strong><small>" + amountLabel(x.qty, x) +
      (x.original ? " · חלופה ל" + clean(x.original) : "") +
      "</small></span><b>" + cash(x.sum) + "</b></div>"
    ).join("");
  }
  h += row(
    "editReceipt",
    t.id,
    "עדכון קבלות",
    "השלמה או תיקון של הסכומים",
    "receipt",
  );
  setPage(h, pri("reuse", t.id, "הוספת המוצרים שנקנו לקנייה הבאה", "loop"));
}
function adjustReceipt() {
  const t = S.logs.find((l) => l.id === route.id);
  if (!t) return back();
  let h = heading(
    "היסטוריית קניות",
    "עריכת הקבלות",
    dateLabel(t.date) + " · הנתונים יתעדכנו באותה קנייה.",
  );
  for (const id of t.stores) {
    h += numField(
      "paid-" + id,
      "קבלה · " + clean(B[id].name) + " (₪)",
      ui.draftReceipts[id] ?? "",
    );
  }
  h += opt(
    "attest",
    "",
    "הקבלות הן על המוצרים שסימנתי",
    "אישור התאמה לכמויות שנאספו",
    !!ui.attest,
  );
  setPage(h, pri("saveEdited", t.id, "עדכון הסכומים", "check"));
}

const views = {
  home,
  pantry,
  today,
  build,
  catalog: catalogScreen,
  item,
  import: importForm,
  review: importReview,
  match,
  offer,
  prefs,
  clubs,
  ...(pilotUI && { linkReview }),
  account,
  branches,
  routine,
  priority,
  source,
  compare,
  drivers,
  plan,
  gaps,
  shop,
  shelf,
  checkout,
  history,
  receipt,
  adjustReceipt,
  welcome,
  signin,
  code,
};
function welcome() {
  setPage(
    heading(
      "החשבון שלי",
      "הקניות של הבית",
      "כניסה לחשבון אישי מחברת את רשימת הבית, ההעדפות והקבלות בין המכשירים.",
    ) +
      '<div class="hero"><div class="over">משק הבית</div><h1>MeZol</h1><p>מהרשימה הקבועה ועד הקבלה.</p>' +
      ART + "</div>" +
      row(
        "google",
        "",
        "המשך עם Google",
        "כניסה מאובטחת לחשבון האישי",
        "person",
      ) +
      row(
        "go",
        "signin",
        "כניסה בקישור לאימייל",
        "קישור חד־פעמי מ־MeZol",
        "book",
      ),
    pri("go", "home", "המשך במכשיר הזה"),
  );
}
function signin() {
  setPage(
    heading(
      "כניסה ל־MeZol",
      "נכנסים הביתה",
      "נשלח קישור כניסה חד־פעמי לכתובת שלך.",
    ) +
      '<label class="field">אימייל<input dir="ltr" type="email" autocomplete="email" data-input="email" value="' +
      clean(ui.email || "") + '"></label>' +
      btn("google", "", "המשך עם Google", "btn full"),
    pri("sendMail", "", "שליחת קישור כניסה", "person"),
  );
}
function code() {
  const inbound = services && pendingLink(services);
  setPage(
    heading(
      "כניסה ל־MeZol",
      inbound ? "השלמת הכניסה" : "בודקים את האימייל",
      inbound
        ? "יש לאשר את הכתובת שאליה נשלח הקישור."
        : "שלחנו קישור חד־פעמי לכתובת " + clean(ui.email || "שבחרת") +
          ". פתחו אותו כדי להיכנס.",
    ) +
      (inbound
        ? '<label class="field">אימייל<input type="email" dir="ltr" data-input="email" autocomplete="email" value="' +
          clean(ui.email || "") + '"></label>'
        : btn("sendMail", "", "שליחה חוזרת של קישור", "link")) +
      btn("go", "signin", "שינוי כתובת", "link"),
    inbound
      ? pri("completeMail", "", "כניסה למשק הבית", "person")
      : pri("go", "home", "חזרה לקניות"),
  );
}

function render(top = false) {
  const name = route.name;
  const phone = document.getElementById("phone");
  phone.dataset.view = name;
  const menu = document.getElementById("navigation");
  head.innerHTML = btn("tab", "home", "MeZol", "brand") +
    '<div class="nav-group">' +
    '<button type="button" class="toploc bare" aria-haspopup="dialog" aria-controls="navigation"' +
    act("openMenu") + ">ניווט " + ic("menu", true) + "</button></div>";
  const active = currentTab();
  tabs.innerHTML = [
    ["home", "הרשימה", "tabList"],
    [
      "compare",
      S.active ? "בקנייה" : "השוואה",
      S.active ? "tabTrip" : "tabCompare",
    ],
    ["pantry", "המזווה", "tabPantry"],
    ["history", "היסטוריה", "tabHistory"],
  ].map(([k, t, i]) => navbtn(k, t, i, k === active, "tab")).join("");
  nav.innerHTML =
    (stack.length
      ? navbtn("", "חזרה למסך הקודם", "arrow", false, "back")
      : "") + [
      ["today", "עריכת הרשימה", "list"],
      ["branches", "הסניפים שלי", "pin"],
      ["routine", "תדירות הקנייה", "clock"],
      ["priority", "עלות עצירה נוספת", "split"],
      ["source", "מקור המחירים", "info"],
      ["prefs", "העדפות וחשבון", "settings"],
    ].map(([k, t, i]) => navbtn(k, t, i, false)).join("");
  if (menu.open) menu.close();
  const offline = pilotUI && !navigator.onLine;
  if (!offline && useServing() && ["home", "compare", "drivers", "gaps", "plan", "item"].includes(name)) requestPilotBasket();
  if (offline && name === "home" && !S.active) writeList(Object.keys(S.today));
  else if (offline && ["compare", "plan", "drivers"].includes(name)) {
    setPage(heading("הקנייה המשפחתית", "בדיקת המחירים ממתינה לחיבור",
      "הרשימה זמינה לעריכה. כשהחיבור יחזור נבדוק באיזו גרסה אפשר לתמחר אותה."),
      S.active ? pri("go", "shop", "המשך הקנייה הפתוחה") : pri("go", "today", "עריכת הרשימה"));
  } else (views[name] || home)();
  if (top) {
    box.scrollTop = 0;
    if (pilotUI) {
      const title = box.querySelector("h1");
      if (title) { title.tabIndex = -1; title.focus({ preventScroll: true }); }
    }
  }
  box.setAttribute("data-screen", name);
  toast();
}
function updateView() {
  save();
  const y = box.scrollTop;
  render();
  box.scrollTop = y;
}
function removeDraftItem(id) {
  const quantity = S.today[id], substitutes = S.todaySubstitutes[id];
  delete S.today[id];
  delete S.todaySubstitutes[id];
  return () => {
    if (quantity) S.today[id] = quantity;
    if (substitutes) S.todaySubstitutes[id] = substitutes;
  };
}
function markPick(id) {
  if (S.today[id]) {
    flash("המוצר הוסר מהקנייה", removeDraftItem(id));
  } else {
    S.today[id] = S.saved[id] || get(id).qty;
    if (S.savedSubstitutes[id]) S.todaySubstitutes[id] = S.savedSubstitutes[id];
    flash("המוצר נוסף לקנייה");
  }
  updateView();
}
function removeSavedItem(id) {
  const q = S.saved[id], was = S.repeat.includes(id), substitutes = S.savedSubstitutes[id];
  delete S.saved[id];
  delete S.savedSubstitutes[id];
  S.repeat = S.repeat.filter((x) => x !== id);
  flash("המוצר הוסר מהבית", () => {
    if (q) S.saved[id] = q;
    if (substitutes) S.savedSubstitutes[id] = substitutes;
    if (was && !S.repeat.includes(id)) S.repeat.push(id);
  });
}
function readPref() {
  const stops = Number(box.querySelector('[data-input="stops"]')?.value);
  const cs = box.querySelector('[data-input="cost"]'),
    ts = box.querySelector('[data-input="threshold"]');
  if (cs) {
    const n = priceToCents(cs.value);
    if (n === null) {
      flash("יש להזין עלות עצירה תקינה.");
      return false;
    }
    S.prefs.cost = n;
  }
  if (ts) {
    const n = priceToCents(ts.value);
    if (n === null) {
      flash("יש להזין סף חיסכון תקין.");
      return false;
    }
    S.prefs.threshold = n;
  }
  if ([1, 2, 3].includes(stops)) S.prefs.stops = stops;
  return true;
}
function startTrip(kind) {
  if (S.active) {
    go("shop");
    return;
  }
  const { o, rec } = summaryPlan(), p = currentPlan(kind) || rec;
  if (useServing() && ui.pilotQuote &&
      Date.now() - ui.pilotQuote.receivedAt >= 60_000) {
    ui.pilotQuote = null;
    render();
    return;
  }
  if (!p || useServing() && pilotPending() || !count(S.today) || !p.ids.length) {
    go("compare");
    return;
  }
  const base = branchCheck(S.prefs.base)
    ? S.prefs.base
    : (o.singles.find((other) =>
      other.complete && (p.used.length > 1 || other.ids[0] !== p.ids[0])
    )?.ids[0] || null);
  const reference = o.singles.find((other) => other.ids[0] === base);
  S.active = {
    id: newId("trip"),
    date: dateNow(),
    cost: S.prefs.cost,
    base,
    rows: Model.tripRows(p, items(), S.today, base).map((r) => ({
      ...r,
      priceDate: r.priceDate || B[r.sid]?.date || null,
      ...(p.serving && {
        // Price terms may contain retailer club identifiers. The chosen total
        // is sufficient to carry the estimate into the existing household sync.
        promotion: r.promotion ? true : null,
        ref: comparablePlans(p, reference) && !reference.rows.some((row) => row.promotion)
          ? reference.rows.find((line) => line.id === r.id)?.each ?? null : null,
        ...(S.todaySubstitutes[r.id]?.length && { substitute: true,
          original: S.todaySubstitutes[r.id].join(" · ") }),
      }),
    })),
    stores: p.used.length ? p.used : [p.ids[0]],
    station: p.used[0] || p.ids[0],
    flags: {},
  };
  S.today = {};
  S.todaySubstitutes = {};
  ui.draftReceipts = {};
  ui.attest = false;
  save();
  go("shop", {}, true);
}
function draftAmounts(stores) {
  const out = {};
  for (const s of stores) {
    let r = ui.draftReceipts[s];
    if (r == null || String(r).trim() === "") continue;
    let v = priceToCents(r);
    if (v === null) {
      flash("יש לבדוק את סכום הקבלה.");
      return null;
    }
    out[s] = v;
  }
  return out;
}
function archive(t, amounts, attested, date, left) {
  const r = Model.receipt(t, amounts),
    ok = attested && r.hasReceipts && r.ref !== null;
  return {
    id: t.id,
    date,
    base: t.base,
    products: r.bought.map((x) => ({ ...x })),
    stores: r.stores,
    left,
    receipts: amounts,
    paid: r.known,
    recorded: Object.keys(amounts).length,
    paidComplete: r.hasReceipts,
    planned: r.bought.every((x) => x.sum != null)
      ? r.bought.reduce((a, x) => a + x.sum, 0)
      : null,
    cost: Math.max(0, r.stores.length - 1) * (t.cost || 0),
    ref: ok ? r.ref : null,
    saved: ok ? r.saved : null,
    net: ok ? r.net : null,
    attested: attested,
    stopCost: t.cost,
  };
}
function doFinish() {
  const t = S.active;
  if (!t) return;
  const bought = Model.collected(t);
  if (!bought.length) {
    flash("יש לסמן לפחות מוצר שנאסף.");
    return;
  }
  const stores = [...new Set(bought.map((r) => r.sid))],
    am = draftAmounts(stores);
  if (!am) return;
  const left = Model.remaining(t),
    log = archive(t, am, ui.attest, dateNow(), left.length);
  for (const r of left) {
    const id = r.carryId || r.request || r.id;
    S.today[id] = (S.today[id] || 0) + r.qty;
    if (r.substitute && r.original) S.todaySubstitutes[id] = [r.original];
  }
  S.logs.push(log);
  S.tripMode = "best";
  S.active = null;
  S.prefs.last = log.date;
  ui.draftReceipts = {};
  ui.attest = false;
  save();
  go("receipt", { id: log.id }, true);
  flash("הקנייה נשמרה בהיסטוריה");
}
async function prepareImport(lines, text) {
  const owner = scopeKey, draft = ui, origin = route;
  if (draft.parsing) return;
  draft.parsing = true;
  importForm();
  try {
    if (!useServing() && S.prefs.branches.length) {
      if (!national.directory.length) await refreshNational();
      await requestBranchPrices();
    }
  } finally {
    draft.parsing = false;
  }
  if (ui !== draft || route !== origin || owner !== scopeKey) return;
  if (ui.paste !== text) { importForm(); return; }
  ui.draftLines = lines.map(knownLine);
  ui.aiState = "";
  ui.keepSaved = false;
  go("review");
}
function knownLine(raw) {
  return parseRequest(raw, catalog, S.custom, S.aliases);
}
function newItem(name, category, raw) {
  return requestItem(S, cleanText(name), category, raw);
}
function replaceItem(selected, quantity) {
  const from = route.old, fromShelf = route.shelf, x = selectedProduct(selected);
  if (!x) return;
  if (fromShelf) {
    const t = S.active, r = t?.rows.find((x) => x.id === from);
    const sid = r?.sid || t?.station;
    if (!r || !Number.isInteger(x.prices[sid])) {
      flash("אין לחלופה מחיר בסניף הזה.");
      return;
    }
    if (from !== selected && t.rows.some((x) => x.id === selected)) {
      flash("החלופה כבר נמצאת בקנייה. בחרו מוצר אחר.");
      return;
    }
    const oldName = r.original || get(from).name;
    r.request = r.request || from;
    r.original = oldName;
    r.id = selected;
    r.sid = sid;
    r.carryId = selected;
    r.qty = quantity;
    r.basis = x.basis || 1;
    r.unpriced = false;
    delete r.promotion;
    r.name = x.name;
    r.pack = x.pack;
    r.priceDate = B[r.sid].date;
    if (t.taken) delete t.taken[from];
    r.each = x.prices[r.sid];
    r.sum = linePrice(r.each, r.qty, r.basis);
    r.ref = t.base ? x.prices[t.base] ?? null : null;
    delete t.flags[from];
    t.flags[selected] = "yes";
    save();
    go("shop", {}, true);
    flash("החלופה סומנה כנאספה");
    return;
  }
  const inSaved = route.origin === "pantry", pool = inSaved ? S.saved : S.today;
  const destination = inSaved ? "pantry" : pilotUI && route.origin === "linkReview" ? "linkReview" : "today";
  if (servingProduct(x) && offerChoice(x).exact && pool[from]) {
    if (servingProduct(S.known[from])) {
      S.known[from] = { ...x, id: from };
      if (S.servingLinks[from]) S.servingLinks[from] = x.serving;
    } else S.servingLinks[from] = x.serving;
    save();
    go(destination, {}, true);
    flash("המוצר המדויק שויך לגרסת המחירונים");
    return;
  }
  const replacements = inSaved ? S.savedSubstitutes : S.todaySubstitutes;
  if (servingProduct(x) && from !== selected && pool[from] && get(from).sku) {
    replacements[selected] = [...new Set([...(replacements[selected] || []),
      ...(replacements[from] || [get(from).name])])];
  }
  if (from !== selected) delete replacements[from];
  if (
    !get(from).sku && !weighted(x) && !offerChoice(x).target &&
    quantity === pool[from]
  ) S.aliases[norm(get(from).name)] = selected;
  if (from !== selected && pool[from]) {
    keepServingProduct(selected);
    pool[selected] = inSaved
      ? Math.max(pool[selected] || 0, quantity)
      : (pool[selected] || 0) + quantity;
    delete pool[from];
    if (inSaved && S.repeat.includes(from)) {
      S.repeat = [...new Set(S.repeat.map((i) => i === from ? selected : i))];
    }
  }
  save();
  go(destination, {}, true);
  flash("השיוך נשמר");
}
function mapLink(id) {
  const b = B[id];
  if (!b?.address) return "";
  const target = "https://www.google.com/maps/search/?api=1&query=" +
    encodeURIComponent([b.name, b.address, b.city].join(" "));
  return '<a class="btn full maplink" rel="noopener noreferrer" target="_blank" href="' +
    clean(target) + '">' + ic("pin") + "ניווט אל " + clean(b.name) + "</a>";
}
async function shareShopping(station) {
  const plan = station
    ? S.active
    : route.name === "compare"
    ? selectedPlan(summaryPlan().choices)
    : currentPlan(route.kind);
  if (!plan) return;
  const rows = station
    ? plan.rows.filter((r) => r.sid === station || !r.sid)
    : [
      ...plan.rows,
      ...plan.missing.map((id) => ({
        id,
        qty: S.today[id],
        basis: get(id).basis,
        sum: null,
        sid: null,
      })),
    ];
  const parts = [...new Set(rows.map((r) => r.sid))].map((sid) =>
    [
      B[sid]?.name || "לבדיקה על המדף",
      B[sid]?.address || "",
      ...rows.filter((r) => r.sid === sid).map((r) =>
        amountLabel(r.qty, r) + " · " + (r.name || get(r.id).name) + " · " +
        (r.sum == null ? "מחיר חסר" : money(r.sum) + " ₪")
      ),
    ].join("\n")
  );
  const text = parts.join("\n\n");
  try {
    if (navigator.share) {
      await navigator.share({ title: "הקנייה שלי · MeZol", text });
    } else {
      await navigator.clipboard.writeText(text);
      flash("הרשימה הועתקה.");
    }
  } catch (e) {
    if (e.name !== "AbortError") flash("לא ניתן לשתף כרגע.");
  }
}
function captureInputs() {
  for (const e of box.querySelectorAll('[data-input^="paid-"]')) {
    ui.draftReceipts[e.dataset.input.slice(5)] = e.value;
  }
}
function dispatch(a, v, el) {
  const menu = document.getElementById("navigation");
  if (a !== "openMenu" && menu.open) menu.close();
  switch (a) {
    case "openMenu":
      menu.showModal();
      break;
    case "closeMenu":
      break;
    case "tab": {
      const dest = v === "compare" && S.active ? "shop" : v;
      if (dest === route.name && Object.keys(route).length === 1) {
        box.scrollTop = 0;
      } else go(dest, {}, true);
      break;
    }
    case "allDepartments":
      route.allDepartments = !route.allDepartments;
      render();
      break;
    case "department":
      go("today", { department: v });
      break;
    case "reviewToday":
      go("today", { unresolved: true });
      break;
    case "tripMode":
      if (!["best","comfort","split"].includes(v)) break;
      S.tripMode = v;
      delete route.stations;
      updateView();
      if (route.name === "compare") box.scrollTop = 0;
      break;
    case "planStations":
      if (route.name === "plan") route.kind = v === "3" ? "three" : "two";
      else route.stations = Number(v);
      render(true);
      break;
    case "explainRoute":
      go("drivers", { kind: v });
      break;
    case "go":
      if (["home", "pantry", "history", "prefs"].includes(v)) go(v, {}, true);
      else go(v);
      break;
    case "back":
      back();
      break;
    case "google":
    case "sendMail":
    case "completeMail":
    case "logout":
      runAccountAction(a);
      break;
    case "syncRetry":
      sync?.retry();
      break;
    case "resolve":
      sync?.resolve(v === "local");
      break;
    case "openExample":
      location.assign("/?example=family");
      break;
    case "endExample":
      location.assign("/");
      break;
    case "attachGuest":
      attachGuest();
      break;
    case "pilotSearch":
      updatePilotSearch(v, v === "match" ? ui.altSearch : ui.search, true);
      document.getElementById("hits").innerHTML = hitList(v === "match" ? ui.altSearch : ui.search, v);
      break;
    case "pilotHistory":
      void loadPilotHistory();
      break;
    case "pilotSource":
      if (!pilotEnabled) break;
      pilot.legacy = v === "legacy";
      ui.pilotQuote = null;
      if (pilot.legacy) {
        serving.clear();
        rebuildBranches();
        startLegacyFeeds();
        render();
      } else {
        void loadPilotDirectory(true);
        render();
      }
      break;
    case "clubsSave":
      if (saveClubFields()) {
        back();
        flash("העדפות המועדון נשמרו במכשיר");
      } else flash("בדקו את מזהי המועדון שהוזנו.");
      break;
    case "refreshFeed":
      if (pilotEnabled && !pilot.legacy) void loadPilotDirectory(true);
      else refreshPrices(true);
      break;
    case "identify":
      classify();
      break;
    case "savedImport": {
      const x = S.imports[Number(v)];
      if (x) {
        ui.paste = x.text;
        go("import");
      }
      break;
    }
    case "homeSave": {
      const val = cleanText(box.querySelector('[data-input="homename"]').value);
      if (!val) {
        flash("צריך שם למשק הבית.");
        break;
      }
      S.home = val;
      save();
      back();
      flash("שם משק הבית נשמר");
      break;
    }
    case "undo": {
      const command = ui.undo;
      ui.notice = "";
      ui.undo = null;
      if (command) command();
      updateView();
      break;
    }
    case "quoteBranch":
      if (Number.isInteger(get(route.id).prices[v])) {
        route.quoteBranch = v;
        render();
      }
      break;
    case "item": {
      const plan = ["compare", "plan", "drivers"].includes(route.name)
        ? route.name === "compare"
          ? selectedPlan(summaryPlan().choices)
          : currentPlan(route.kind)
        : null;
      go("item", {
        id: v,
        context: route.name === "pantry" ? "pantry" : "today",
        quoteBranch: plan?.rows.find((r) => r.id === v)?.sid,
      });
      break;
    }
    case "catalog":
      go("catalog", { dest: v });
      break;
    case "build":
      ui.search = "";
      ui.filter = "all";
      go("build");
      break;
    case "filter":
      ui.filter = v;
      updateView();
      break;
    case "pick":
      markPick(v);
      break;
    case "weightQty": {
      const x = selectedProduct(route.id),
        q = inputQty(box.querySelector('[data-input="weightQty"]').value, x);
      if (!q) {
        flash("הזינו משקל תקין בקילוגרמים.");
        break;
      }
      const pool = route.context === "pantry" ? S.saved : S.today;
      if (route.pending && !pool[x.id]) route.amount = q;
      else pool[x.id] = q;
      updateView();
      flash("המשקל עודכן");
      break;
    }
    case "qty": {
      const id = route.id,
        coll = route.context === "pantry" ? S.saved : S.today;
      if (!coll[id] && route.pending) {
        route.amount = Math.max(
          1,
          Math.min(999, (route.amount || get(id).qty) + (v === "up" ? 1 : -1)),
        );
      } else {coll[id] = Math.max(
          1,
          Math.min(999, (coll[id] || get(id).qty) + (v === "up" ? 1 : -1)),
        );}
      updateView();
      break;
    }
    case "saveToggle":
      if (S.saved[v]) removeSavedItem(v);
      else {
        keepServingProduct(v);
        S.saved[v] = S.today[v] || route.amount || get(v).qty;
        flash("המוצר נשמר בבית");
      }
      updateView();
      break;
    case "repeatToggle":
      if (S.repeat.includes(v)) S.repeat = S.repeat.filter((id) => id !== v);
      else {
        keepServingProduct(v);
        S.saved[v] = S.saved[v] || S.today[v] || route.amount || get(v).qty;
        S.repeat.push(v);
      }
      updateView();
      break;
    case "removeSaved":
      removeSavedItem(v);
      save();
      back();
      break;
    case "removeToday": {
      const restore = removeDraftItem(v);
      save();
      back();
      flash("המוצר הוסר מהקנייה", restore);
      break;
    }
    case "itemDone": {
      const family = route.context === "pantry",
        coll = family ? S.saved : S.today;
      const input = box.querySelector('[data-input="weightQty"]');
      const item = selectedProduct(v);
      if (input) {
        const q = inputQty(input.value, item);
        if (!q) {
          flash("הזינו משקל תקין בקילוגרמים.");
          break;
        }
        coll[v] = q;
      } else if (!coll[v]) coll[v] = route.amount || item.qty;
      keepServingProduct(v);
      save();
      back();
      flash(family ? "הרשימה הקבועה עודכנה" : "הרשימה לקנייה עודכנה");
      break;
    }
    case "found":
      go("item", {
        id: v,
        context: route.dest || "today",
        quoteBranch: el?.dataset.store,
        pending: true,
        servingPick: el?.hasAttribute("data-serving-pick") || false,
      });
      break;
    case "custom": {
      if (!cleanText(ui.search)) break;
      const x = newItem(ui.search);
      save();
      go("item", { id: x.id, context: route.dest || "today", pending: true });
      break;
    }
    case "addRepeat":
    case "allSaved": {
      const ids = a === "allSaved"
        ? Object.keys(S.saved)
        : S.repeat.filter((id) => S.saved[id]);
      let n = 0;
      for (const id of ids) {
        if (!S.today[id]) {
          S.today[id] = S.saved[id];
          if (S.savedSubstitutes[id]) S.todaySubstitutes[id] = S.savedSubstitutes[id];
          n++;
        }
      }
      updateView();
      flash(n + " מוצרים נוספו לקנייה");
      break;
    }
    case "clearToday": {
      const was = S.today, substitutes = S.todaySubstitutes;
      S.today = {};
      S.todaySubstitutes = {};
      updateView();
      flash("הבחירה לקנייה נוקתה", () => {
        S.today = { ...was, ...S.today };
        S.todaySubstitutes = { ...substitutes, ...S.todaySubstitutes };
      });
      break;
    }
    case "samplePaste":
      ui.paste = D.items.map((x) => x.qty + " " + x.name).join("\n");
      updateView();
      break;
    case "parse": {
      const val = box.querySelector('[data-input="paste"]').value;
      ui.paste = val;
      const lines = val.split(/\r?\n/).map((x) => x.trim()).filter((x) =>
        x && !/^~.*~$/.test(x)
      );
      if (val.length > 20000 || lines.length > 500) {
        flash("אפשר לבדוק עד 500 שורות ו־20,000 תווים בכל הדבקה.");
        break;
      }
      if (!lines.length) {
        flash("הוסיפו לפחות שורת מוצר אחת.");
        break;
      }
      void prepareImport(lines, val).catch(() => { if (route.name === "import") { importForm(); flash("לא ניתן לבדוק את הרשימה כעת. נסו שוב."); } });
      break;
    }
    case "keepImport":
      ui.keepSaved = !ui.keepSaved;
      updateView();
      break;
    case "commitImport": {
      for (const r of ui.draftLines) {
        const id = r.id || newItem(r.name, r.cat, r.raw).id;
        if (r.cat) S.categories[id] = r.cat;
        if (r.servingLink) S.servingLinks[id] = r.servingLink;
        if (r.servingProduct) S.known[id] = r.servingProduct;
        if (r.confirmedByUser) S.aliases[norm(r.name)] = id;
        S.today[id] = (S.today[id] || 0) + r.qty;
        if (r.substituteFor) S.todaySubstitutes[id] = [...new Set(
          [...(S.todaySubstitutes[id] || []), r.substituteFor]
        )];
        if (ui.keepSaved && !S.saved[id]) S.saved[id] = r.qty;
      }
      let n = ui.draftLines.length;
      ui.draftLines = [];
      ui.paste = "";
      save();
      go("today", {}, true);
      flash(n + " שורות נוספו לקנייה");
      break;
    }
    case "match": {
      const item = get(v),
        priced = S.prefs.branches.filter((id) =>
          Number.isInteger(item.prices[id])
        );
      const quoteBranch = priced.includes(route.quoteBranch)
        ? route.quoteBranch
        : priced.includes(S.prefs.base)
        ? S.prefs.base
        : priced[0];
      go("match", { id: v, shelf: false, origin: route.name === "linkReview" ? "linkReview" : route.context, quoteBranch });
      break;
    }
    case "reviewOffer": {
      const i = Number(v), r = ui.draftLines[i];
      if (r?.suggestion) go("offer", { id: r.suggestion, reviewIndex: i });
      break;
    }
    case "reviewMatch": {
      const i = Number(v);
      if (ui.draftLines[i]) go("match", { reviewIndex: i });
      break;
    }
    case "offer":
      go("offer", {
        id: v,
        old: route.id,
        quoteBranch: el?.dataset.store || route.quoteBranch,
        origin: route.origin,
        shelf: !!route.shelf,
        reviewIndex: route.reviewIndex,
        servingPick: el?.hasAttribute("data-serving-pick") || false,
      });
      break;
    case "confirmMatch": {
      const product = selectedProduct(v), choice = offerChoice(product);
      if (pilotUI && route.servingPick && (!useServing() || !pilot.directory ||
          product.serving?.release !== releaseKey(pilot.directory))) {
        back();
        flash("המחירון התחלף. בחרו שוב את האריזה בגרסה הזמינה.");
        break;
      }
      const qty = choice.qty ??
        inputQty(box.querySelector('[data-input="offerQty"]')?.value, product);
      if (!qty) {
        flash("בחרו כמות תקינה לחלופה.");
        break;
      }
      if (route.reviewIndex != null) {
        const r = ui.draftLines[route.reviewIndex], x = product;
        if (r && x.sku) {
          const original = get(r.id);
          if (servingProduct(x) && original.sku && !choice.exact) r.substituteFor = original.name;
          if (choice.exact && r.id) r.servingLink = x.serving;
          else {
            r.id = v;
            if (route.servingPick && servingProduct(x)) r.servingProduct = x;
          }
          r.qty = qty;
          r.basis = x.basis || 1;
          r.verified = true;
          r.suggestion = null;
          r.confirmedByUser = !choice.target && !weighted(x) &&
            parseRequest(r.raw, catalog).qty === qty;
          r.cat = r.manual ? r.cat : x.cat;
          go("review", {}, true);
          flash("המוצר שויך לשורה המקורית");
        }
      } else replaceItem(v, qty);
      break;
    }
    case "branch": {
      const p = S.prefs;
      if (branchCheck(v)) {
        p.branches = p.branches.filter((id) => id !== v);
        if (p.base === v) p.base = "";
      } else {
        if (!B[v]) break;
        if (p.branches.length >= 12) { flash("אפשר להשוות עד 12 סניפים בקנייה אחת."); break; }
        p.branches.push(v);
      }
      void requestBranchPrices();
      updateView();
      break;
    }
    case "base":
      S.prefs.base = v;
      updateView();
      break;
    case "cadenceDemo":
      ui.cadenceDemo = true;
      updateView();
      break;
    case "adoptCadence":
      S.prefs.cadence = v;
      updateView();
      flash("התדירות נבחרה");
      break;
    case "cadence":
      S.prefs.cadence = v;
      updateView();
      break;
    case "prefSave":
      if (readPref()) {
        save();
        back();
        flash("העדפות המסלול נשמרו");
      }
      break;
    case "plan":
      go("plan", { kind: v });
      break;
    case "branchResult":
      go("plan", { kind: v });
      break;
    case "preset": {
      if (!example) break;
      const previous = clone(S.today),
        list = v === "29" ? common : v === "54" ? fixed : D.items;
      S.today = {};
      for (const x of list) {
        const parsed = x.id.startsWith("request-") ? knownLine(x.name) : null;
        const local = parsed?.basis === 1000 &&
          S.prefs.branches.some((sid) => get(parsed.id).prices[sid] != null);
        const id = local ? parsed.id : x.id;
        S.today[id] = (S.today[id] || 0) + (local ? parsed.qty * x.qty : x.qty);
      }
      save();
      go("compare", {}, true);
      flash("סל ההדגמה הוחלף", () => {
        S.today = previous;
      });
      break;
    }
    case "gaps":
      go("gaps", { sid: v });
      break;
    case "gapBranch":
      route.sid = v;
      updateView();
      break;
    case "start":
      startTrip(v);
      break;
    case "sharePlan":
    case "shareStation":
      void shareShopping(a === "shareStation" ? v : null);
      break;
    case "station":
      if (!S.active?.stores.includes(v)) break;
      S.active.station = v;
      save();
      if (route.name === "home") go("shop");
      else render(true);
      break;
    case "bought": {
      const t = S.active;
      if (!t) break;
      const r = t.rows.find((x) => x.id === v), was = t.flags[v];
      if (!r) break;
      if (was === "yes") {
        delete t.flags[v];
        if (r.unpriced && r.each == null) r.sid = null;
      } else {
        t.flags[v] = "yes";
        r.sid ||= t.station;
      }
      if (t.taken) delete t.taken[v];
      updateView();
      break;
    }
    case "shelf":
      go("shelf", { id: v });
      break;
    case "shelfPrice": {
      const t = S.active,
        r = t?.rows.find((x) => x.id === route.id),
        cents = priceToCents(
          box.querySelector('[data-input="observed"]').value,
        );
      if (!r || cents == null) {
        flash("יש להזין מחיר מדף תקין.");
        break;
      }
      r.sid ||= t.station;
      r.each = cents;
      delete r.promotion;
      r.sum = linePrice(cents, r.qty, r.basis);
      updateView();
      flash("מחיר המדף נשמר");
      break;
    }
    case "shelfMark": {
      const t = S.active, id = route.id;
      if (t.taken) delete t.taken[id];
      const r = t.rows.find((x) => x.id === id);
      if (v === "yes") r.sid ||= t.station;
      else if (r.unpriced && r.each == null) r.sid = null;
      if (v === "open") delete t.flags[id];
      else t.flags[id] = v;
      save();
      back();
      break;
    }
    case "partial": {
      const t = S.active,
        r = t?.rows.find((x) => x.id === route.id),
        q = inputQty(box.querySelector('[data-input="partial"]').value, r);
      if (!r || !Number.isInteger(q) || q < 1 || (!weighted(r) && q > r.qty)) {
        flash(
          weighted(r)
            ? "הזינו משקל בקילוגרמים, עד שלוש ספרות אחרי הנקודה."
            : "בחרו כמות בין 1 למספר האריזות ברשימה.",
        );
        break;
      }
      r.sid ||= t.station;
      t.taken = { ...t.taken, [r.id]: q };
      t.flags[r.id] = "yes";
      save();
      back();
      break;
    }
    case "shelfNext":
      route.nextQuote = true;
      render();
      break;
    case "shelfReplace":
      go("match", { id: v, shelf: true });
      break;
    case "finishOpen":
      ui.attest = !!S.active?.draft?.attest;
      ui.draftReceipts = { ...S.active?.draft?.receipts };
      go("checkout");
      break;
    case "attest":
      captureInputs();
      ui.attest = !ui.attest;
      if (route.name === "checkout" && S.active) {
        S.active.draft = {
          attest: ui.attest,
          receipts: { ...ui.draftReceipts },
        };
      }
      updateView();
      break;
    case "finish":
      captureInputs();
      doFinish();
      break;
    case "period":
      route.period = v;
      updateView();
      break;
    case "receipt":
      go("receipt", { id: v });
      break;
    case "reuse": {
      const t = S.logs.find((l) => l.id === v);
      let n = 0;
      for (const x of t.products) {
        if (!S.today[x.id]) {
          S.today[x.id] = x.qty;
          n++;
        }
      }
      save();
      go("today", {}, true);
      flash(n + " מוצרים נוספו לקנייה הבאה");
      break;
    }
    case "editReceipt": {
      const t = S.logs.find((l) => l.id === v);
      ui.draftReceipts = Object.fromEntries(
        Object.entries(t.receipts).map(([s, n]) => [s, String(n / 100)]),
      );
      ui.attest = t.attested;
      go("adjustReceipt", { id: v });
      break;
    }
    case "saveEdited": {
      captureInputs();
      const idx = S.logs.findIndex((l) => l.id === v),
        t = S.logs[idx],
        am = draftAmounts(t.stores);
      if (!am) break;
      const tr = {
        id: t.id,
        rows: t.products,
        flags: Object.fromEntries(t.products.map((x) => [x.id, "yes"])),
        stores: t.stores,
        cost: t.stopCost,
        base: t.base,
      };
      S.logs[idx] = archive(tr, am, ui.attest, t.date, t.left);
      save();
      back();
      flash("הקבלות עודכנו");
      break;
    }
  }
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-a]");
  if (!b) return;
  if (Date.now() < suppressClickUntil && b.closest("[data-swipe]")) return;
  dispatch(b.dataset.a, b.dataset.v, b);
});
box.addEventListener("submit", (e) => {
  if (e.target.id !== "quick-add") return;
  e.preventDefault();
  const input = e.target.elements.line;
  const line = input.value.trim();
  if (!addText(S, line, catalog)) {
    input.focus();
    flash("כתבו שם של מוצר");
    return;
  }
  ui.quickLine = "";
  if (S.prefs.branches.length && !route.writing) {
    route.writing = true;
    recordNavigation(true);
  }
  updateView();
  box.querySelector('[data-input="quickLine"]')?.focus({ preventScroll: true });
  if (!storageIssue) flash("נוסף לרשימה");
});
document.addEventListener("input", (e) => {
  const k = e.target.dataset.input;
  if (!k) return;
  const val = e.target.value;
  if (k === "quickLine") ui.quickLine = val;
  else if (k === "search") {
    ui.search = val;
    const list = document.querySelector("#listrows");
    if (list) {
      list.innerHTML = listRows(
        route.name === "pantry" || route.name === "build" ? S.saved : S.today,
        route.name === "pantry" ? "pantry" : "today",
      );
    } else if (route.name === "catalog") {
      updatePilotSearch("catalog", val);
      document.getElementById("hits").innerHTML = hitList(val, "catalog");
    }
  } else if (k === "branchQuery") {
    ui.branchQuery = val;
    document.getElementById("branchhits").innerHTML = branchHits(val);
  } else if (k === "alt") {
    ui.altSearch = val;
    updatePilotSearch("match", val);
    document.getElementById("hits").innerHTML = hitList(val, "match");
  } else if (k === "email") ui.email = val;
  else if (k === "paste") ui.paste = val;
  else if (k.startsWith("paid-")) {
    ui.draftReceipts[k.slice(5)] = val;
    if (route.name === "checkout" && S.active) {
      S.active.draft = { receipts: { ...ui.draftReceipts }, attest: ui.attest };
      save();
    }
  }
});
document.addEventListener("change", (e) => {
  if (e.target.hasAttribute("data-department")) {
    const row = ui.draftLines[Number(e.target.dataset.department)];
    if (row) {
      row.cat = e.target.value;
      row.manual = true;
    }
    return;
  }
  if (e.target.dataset.input === "city") {
    S.prefs.city = e.target.value;
    ui.branchQuery = "";
    updateView();
    return;
  }
  if (e.target.dataset.input === "last") {
    const val = e.target.value;
    if (!val || val > dateNow()) {
      flash("בחרו תאריך עד היום.");
      render();
      return;
    }
    S.prefs.last = val;
    updateView();
  }
});
let gesture = null, suppressClickUntil = 0;
function releaseGesture() {
  if (gesture?.el) gesture.el.style.transform = "";
  gesture = null;
}
box.addEventListener("pointerdown", (e) => {
  const el = e.target.closest("[data-swipe]");
  if (el && e.isPrimary) gesture = { el, x: e.clientX, y: e.clientY };
});
box.addEventListener("pointermove", (e) => {
  if (!gesture) return;
  const x = e.clientX - gesture.x, y = e.clientY - gesture.y;
  if (Math.abs(y) > Math.abs(x) + 8) {
    releaseGesture();
    return;
  }
  if (Math.abs(x) > 18) {
    gesture.el.style.transform = "translateX(" +
      Math.max(-88, Math.min(88, x)) + "px)";
  }
});
box.addEventListener("pointercancel", releaseGesture);
box.addEventListener("pointerup", (e) => {
  if (!gesture) return;
  const { el, x, y } = gesture;
  releaseGesture();
  if (Math.abs(e.clientX - x) < 66 || Math.abs(e.clientY - y) > 42) return;
  suppressClickUntil = Date.now() + 450;
  const id = el.dataset.swipe, ctx = el.dataset.context;
  if (ctx === "shop") {
    go("shelf", { id, missing: true });
    return;
  } else if (ctx === "pantry") removeSavedItem(id);
  else if (S.today[id]) {
    flash("הוסר מהקנייה", removeDraftItem(id));
  }
  updateView();
});
document.addEventListener("keydown", (e) => {
  if (document.getElementById("navigation").open) return;
  if (e.key === "Escape" && !["INPUT", "TEXTAREA"].includes(e.target.tagName)) {
    back();
  }
});

let priceLoader, checkingPrices, accountBusy = false;
let awaitingFirstAccount = true;
const initialNavigation = window.history.state;
function safeRedraw() {
  if (!catalog || !boxState) return;
  if (
    !box.contains(document.activeElement) ||
    !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)
  ) render();
}
function switchLocal(key) {
  scopeKey = key;
  boxState = envelope(localStorage, key);
  S = copy(boxState.local);
  if (example && !loadedGuest(localStorage, key)) S = exampleState();
  if (!example && key === guestKey) {
    const previous = loadedGuest(localStorage, "split:preview-guest");
    if (previous) {
      migratePrevious(S, previous.data || previous, catalog, "previousDevice");
    }
  }
  rebuildBranches();
  serving?.clear();
  if (S.active?.draft) {
    ui.draftReceipts = { ...S.active.draft.receipts };
    ui.attest = !!S.active.draft.attest;
  }
  save();
}
async function refreshPrices(manual = false) {
  if (checkingPrices || !priceLoader) return;
  try {
    checkingPrices = true;
    if (manual) flash("בודקים אם פורסם מחירון חדש…");
    await priceLoader.refresh();
    rebuildPrices();
    if (manual) await refreshNational(true);
    safeRedraw();
    if (manual) {
      const limited = selectedBranches().some(b => b.partial || b.offline || branchErrors.has(b.key));
      flash(limited ? "הבדיקה הסתיימה. לחלק מהסניפים זמין גיבוי בלבד." :
        savedCopy ? "מוצג המחירון השמור האחרון." : "בדיקת המחירונים הסתיימה.");
    }
  } catch {
    if (manual) flash("העדכון לא הצליח. אפשר להמשיך עם המחירון השמור.");
  } finally {
    checkingPrices = false;
  }
}
async function migrateAccount(signed, token) {
  if (legacyChecked || S.migrations.previousAccount || token !== transition) {
    return;
  }
  legacyChecked = true;
  try {
    const cloud = await importOldCloud(services, signed);
    if (token !== transition || !user || user.uid !== signed.uid) return;
    const old = loadedGuest(
      localStorage,
      "split:sally:" + encodeURIComponent(signed.uid),
    );
    const changed = migratePrevious(
      S,
      old?.data || old,
      catalog,
      "previousAccount",
      cloud,
      departments,
    );
    if (changed) {
      save();
      safeRedraw();
      flash("הרשימה מהגרסה הקודמת נוספה למשק הבית.");
    }
  } catch {
    if (token === transition) legacyChecked = false;
  }
}
function onAccount(signed) {
  if (example) return;
  const restoring = awaitingFirstAccount;
  awaitingFirstAccount = false;
  authStatus = "ready";
  if (
    scopeKey === (signed ? scopeFor(signed.uid) : guestKey) &&
    user?.uid === signed?.uid
  ) {
    user = signed;
    if (route.name === "account") safeRedraw();
    return;
  }
  const epoch = ++transition;
  sync?.close();
  sync = null;
  legacyChecked = false;
  const switching = !!user;
  user = signed;
  // Retain an anonymous import draft while the same device signs in to classify it.
  const retained = !switching && signed && ui.draftLines.length
    ? { draftLines: ui.draftLines, paste: ui.paste, keepSaved: ui.keepSaved }
    : null;
  ui = { ...idleFields(), ...retained };
  syncStatus = signed ? "pending" : "local";
  switchLocal(signed ? scopeFor(signed.uid) : guestKey);
  void requestBranchPrices();
  const safeRoutes = [
    "home",
    "account",
    "welcome",
    "signin",
    "code",
    "prefs",
    "pantry",
    "today",
    "compare",
    "branches",
    "routine",
    "priority",
    "source",
    "import",
    "history",
    "shop",
  ];
  const saved = restoring && initialNavigation?.mezol &&
      initialNavigation.scope === scopeKey &&
      Object.hasOwn(views, initialNavigation.route?.name) &&
      !["review", "adjustReceipt", "match", "offer", "code"].includes(
        initialNavigation.route.name,
      )
    ? initialNavigation
    : null;
  stack = saved?.stack || [];
  route = retained
    ? { name: "review" }
    : signed
    ? (saved?.route || (restoring && safeRoutes.includes(route.name)
      ? { name: route.name }
      : { name: "home" }))
    : { name: "account" };
  if (route.name === "checkout" && !S.active) route = { name: "home" };
  recordNavigation(true);
  if (signed) {
    const cloud = new HouseholdCloud(services, signed.uid);
    sync = syncHousehold({
      cloud,
      box: boxState,
      onSave: (b) => {
        if (epoch === transition) persistBox(b);
      },
      onLocal: (local) => {
        if (epoch !== transition) return;
        S = copy(local);
        rebuildBranches();
        void requestBranchPrices();
        if (
          route.name === "checkout" && S.active?.draft &&
          !box.contains(document.activeElement)
        ) {
          ui.draftReceipts = { ...S.active.draft.receipts };
          ui.attest = !!S.active.draft.attest;
        }
        safeRedraw();
      },
      onStatus: (kind) => {
        if (epoch !== transition) return;
        syncStatus = kind;
        if (route.name === "account") safeRedraw();
        if (kind === "ready") void migrateAccount(signed, epoch);
      },
    });
  }
  render(true);
}
async function connect() {
  if (example) return;
  try {
    const next = await firebaseServices();
    if (services === next) return;
    services = next;
    services.authApi.onAuthStateChanged(services.auth, onAccount, () => {
      authStatus = "unavailable";
      if (route.name === "account") safeRedraw();
    });
    if (pendingLink(services)) {
      const email = localStorage.getItem("mezol:pending-email");
      if (email) {
        ui.email = email;
        await runAccountAction("completeMail");
      } else go("code");
    }
  } catch {
    authStatus = "unavailable";
    if (route.name === "account") safeRedraw();
  }
}
async function runAccountAction(action) {
  if (example || accountBusy) return;
  const email =
    (box.querySelector('[data-input="email"]')?.value || ui.email || "").trim();
  if (
    ["sendMail", "completeMail"].includes(action) &&
    !/^\S+@\S+\.\S+$/.test(email)
  ) {
    flash("יש להזין כתובת אימייל תקינה.");
    return;
  }
  accountBusy = true;
  try {
    if (!services) await connect();
    if (!services) throw Error("network");
    if (action === "google") await googleLogin(services);
    if (action === "logout") await logout(services);
    if (action === "sendMail") {
      await mailLink(services, email);
      ui.email = email;
      if (route.name === "code") flash("נשלח קישור נוסף לאימייל.");
      else go("code");
    }
    if (action === "completeMail") {
      await finishLink(services, email);
      go("home", {}, true);
    }
  } catch (e) {
    const err = e.code || "";
    if (err === "auth/operation-not-allowed") {
      flash("צורת הכניסה הזאת אינה זמינה כרגע. אפשר להיכנס עם Google.");
    } else if (err === "auth/popup-blocked") {
      flash("הדפדפן חסם את חלון הכניסה. אפשר לאשר חלונות קופצים ל־MeZol.");
    } else if (
      err === "auth/popup-closed-by-user" ||
      err === "auth/cancelled-popup-request"
    ) flash("הכניסה בוטלה.");
    else if (
      err === "auth/invalid-action-code" || err === "auth/expired-action-code"
    ) flash("הקישור פג או שכבר נוצל. בקשו קישור חדש.");
    else flash("החיבור לחשבון לא הושלם. בדקו את החיבור ונסו שוב.");
  } finally {
    accountBusy = false;
  }
}
function attachGuest() {
  if (!user || S.migrations.guest) return;
  const home = loadedGuest(localStorage, guestKey)?.local;
  if (!home) return;
  const guest = hydrate(home);
  for (const [id, q] of Object.entries(guest.today)) {
    S.today[id] = (S.today[id] || 0) + q;
  }
  for (const [id, q] of Object.entries(guest.saved)) {
    if (!S.saved[id]) S.saved[id] = q;
  }
  for (const field of ["custom", "known", "categories", "aliases"]) {
    S[field] = { ...guest[field], ...S[field] };
  }
  S.repeat = [...new Set([...S.repeat, ...guest.repeat])];
  S.migrations.guest = true;
  save();
  render();
  flash("מוצרי הבית והקנייה מהמכשיר נוספו לחשבון.");
}
async function classify() {
  if (ui.aiState === "pending" || !ui.draftLines.length) return;
  if (!user || example) {
    ui.aiState = example
      ? "הסל לדוגמה מאפשר לערוך את המחלקות ידנית."
      : "זיהוי מחלקות ב־AI זמין אחרי כניסה לחשבון. הטיוטה תישמר בזמן הכניסה.";
    render();
    return;
  }
  const draft = ui.draftLines, epoch = transition;
  ui.aiState = "pending";
  render();
  try {
    for (let start = 0; start < draft.length; start += 60) {
      if (draft !== ui.draftLines || epoch !== transition) return;
      const chunk = draft.slice(start, start + 60);
      const choices = chunk.map((r) =>
        r.verified || !S.prefs.branches.length
          ? []
          : catalog.search(r.name, S.prefs.branches, true).slice(0, 4)
      );
      await reserveAI(services);
      const rows = await identifyDepartments(
        services.app,
        chunk.map((r) => r.raw),
        choices,
      );
      if (draft !== ui.draftLines || epoch !== transition) return;
      for (const match of rows) {
        const line = chunk[match.id];
        if (line && !line.manual) line.cat = departments[match.department];
        if (line && !line.verified) line.suggestion = match.suggestion || null;
      }
    }
    ui.aiState = "המחלקות עודכנו. הצעות למוצר ולאריזה מחכות לאישור שלך.";
  } catch (e) {
    if (draft !== ui.draftLines || epoch !== transition) return;
    ui.aiState = e.message === "ai-quota" ||
        /429|quota|resource-exhausted/i.test(e.code || e.message)
      ? "מכסת הזיהוי מוצתה כרגע. אפשר לבחור מחלקות ידנית או לנסות בהמשך."
      : "שירות הזיהוי אינו זמין כרגע. השורות והכמויות נשמרו וניתן לערוך מחלקות ידנית.";
  }
  if (route.name === "review") render();
}
async function boot() {
  try {
    priceLoader = await openCatalog();
    applyCatalog(priceLoader.initial);
    switchLocal(guestKey);
    const restored = window.history.state, hash = location.hash.slice(1);
    const direct = [
      ...(pilotUI ? ["linkReview", "clubs"] : []),
      "home",
      "today",
      "pantry",
      "prefs",
      "compare",
      "branches",
      "account",
      "welcome",
      "signin",
      "shop",
      "history",
      "import",
      "source",
      "priority",
      "routine",
    ];
    if (
      restored?.mezol && restored.scope === scopeKey &&
      Object.hasOwn(views, restored.route?.name) &&
      !["adjustReceipt", "review", "code"].includes(restored.route.name)
    ) {
      route = restored.route;
      stack = restored.stack || [];
    } else route = { name: direct.includes(hash) ? hash : "home" };
    const preset = (params.get("branches") || "").split(",").filter((id) =>
      catalog.stores[id]
    );
    if (!example && preset.length && !S.prefs.branches.length) {
      S.prefs.branches = preset;
      save();
    }
    recordNavigation(true);
    render(true);
    if (useServing()) void loadPilotDirectory();
    else startLegacyFeeds();
    void connect();
    setInterval(() => {
      if (!useServing() && !document.hidden && Date.now() - lastNational > 4 * 3600000) void refreshNational(true);
    }, 30 * 60000);
    document.addEventListener("visibilitychange", () => {
      if (!useServing() && !document.hidden && Date.now() - lastNational > 4 * 3600000) void refreshNational(true);
    });
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" })
        .catch(() => {});
    }
    if (pilotUI) window.addEventListener("offline", () => {
      updateConnectionNotice();
      if (["home", "compare", "plan", "drivers"].includes(route.name)) safeRedraw();
    });
    window.addEventListener("online", () => {
      updateConnectionNotice();
      if (pilotEnabled && !pilot.legacy) void loadPilotDirectory(true);
      else { void refreshNational(true); void refreshPrices(); }
      if (!services) void connect();
    });
  } catch (e) {
    box.innerHTML = "<main>" +
      heading(
        "MeZol",
        "לא ניתן לטעון את משק הבית",
        "בדקו את החיבור ונסו לפתוח מחדש.",
      ) + '<a class="btn primary full" href="/">טעינה מחדש</a></main>';
    console.error("Household startup error", e?.name, e?.message);
  }
}
void boot();
