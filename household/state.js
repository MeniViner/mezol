import { parseRequest } from "./prices.js";

export const copy = (value) =>
  value === undefined ? undefined : JSON.parse(JSON.stringify(value));
export const israelDay = () =>
  new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Jerusalem",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
export const newId = (prefix) => prefix + "-" + crypto.randomUUID();
export function blankState() {
  return {
    version: 1,
    home: "הבית שלי",
    prefs: {
      branches: [],
      base: "",
      cadence: "flex",
      mode: "balance",
      threshold: 0,
      cost: 0,
      stops: 2,
      last: israelDay(),
    },
    tripMode: "best",
    saved: {},
    today: {},
    repeat: [],
    custom: {},
    known: {},
    servingLinks: {},
    todaySubstitutes: {},
    savedSubstitutes: {},
    categories: {},
    aliases: {},
    locations: {},
    active: null,
    logs: [],
    imports: [],
    migrations: {},
    sequence: 0,
  };
}
export function hydrate(value) {
  const b = blankState();
  if (!value || value.version !== 1) return b;
  const s = { ...b, ...value, prefs: { ...b.prefs, ...value.prefs } };
  if (!["best","comfort","split"].includes(value.tripMode)) s.tripMode = "comfort";
  for (
    const k of [
      "custom",
      "known",
      "servingLinks",
      "todaySubstitutes",
      "savedSubstitutes",
      "categories",
      "aliases",
      "locations",
      "saved",
      "today",
      "migrations",
    ]
  ) if (!s[k] || Array.isArray(s[k]) || typeof s[k] !== "object") s[k] = {};
  for (const k of ["repeat", "logs", "imports"]) {
    if (!Array.isArray(s[k])) s[k] = [];
  }
  return s;
}
export function requestItem(state, name, cat = "בקשות מהבית", raw = "") {
  const found = Object.values(state.custom).find((x) => x.name === name);
  if (found) return found;
  const item = {
    id: newId("request"),
    name,
    raw: raw || name,
    cat,
    qty: 1,
    pack: "",
    sku: "",
    prices: {},
    reason: "ממתין לבחירת מוצר ואריזה להשוואת המחיר.",
  };
  state.custom[item.id] = item;
  return item;
}
export function remember(state, catalog) {
  const ids = new Set([
    ...Object.keys(state.today),
    ...Object.keys(state.saved),
    ...(state.active?.rows || []).map((x) => x.id),
  ]);
  for (const id of ids) {
    const x = catalog.byId[id];
    if (!x) continue;
    state.known[id] = {
      id,
      name: x.name,
      sku: x.sku,
      pack: x.pack,
      ...(x.basis ? { basis: x.basis } : {}),
      ...(x.size ? { size: x.size } : {}),
      qty: x.qty || 1,
      cat: x.cat,
      prices: {},
    };
  }
  for (const sid of state.prefs.branches) {
    const b = catalog.stores[sid];
    if (b) {
      state.locations[sid] = {
        id: sid,
        name: b.name,
        address: b.address,
        city: b.city,
        kind: b.kind,
      };
    }
  }
}
export function addText(
  state,
  text,
  catalog,
  saveToHouse = false,
  departments = null,
) {
  const lines = String(text || "").split(/\r?\n/).map((s, i) => [s.trim(), i])
    .filter(([s]) => s && !/^~.*~$/.test(s));
  for (const [line, i] of lines) {
    const r = parseRequest(line, catalog, state.custom, state.aliases);
    const id = r.id ||
      requestItem(state, r.name, departments?.[i] || r.cat, r.raw).id;
    state.today[id] = (state.today[id] || 0) + r.qty;
    if (saveToHouse && !state.saved[id]) state.saved[id] = r.qty;
  }
  return lines.length;
}
export function migratePrevious(
  state,
  previous,
  catalog,
  flag,
  cloud = null,
  departmentNames = [],
) {
  if (state.migrations[flag] || (!previous && !cloud)) return false;
  const original = previous || {};
  const rows = Array.isArray(original.items) ? original.items : [];
  if (rows.length) {
    for (const r of rows) {
      if (!r?.name) continue;
      const checked = (r.cands || []).filter((x) => x?.checked);
      const x = checked.length === 1
        ? catalog.find(String(checked[0].barcode))
        : null;
      const id = x?.id || catalog.find(r.name)?.id ||
        requestItem(state, r.name, "בקשות מהבית", r.name).id;
      const q = (Number.isSafeInteger(r.qty) && r.qty > 0 ? r.qty : 1) *
        (catalog.byId[id]?.basis || 1);
      state.today[id] = (state.today[id] || 0) + q;
      if (!state.saved[id]) state.saved[id] = q;
    }
  } else if (original.list || cloud?.items) {
    const text = original.list || cloud.items,
      labels = text === cloud?.items && Array.isArray(cloud?.departments)
        ? cloud.departments.map((i) => departmentNames[i])
        : null;
    addText(state, text, catalog, true, labels);
  }
  const oldLists = [...(original.lists || [])];
  if (
    cloud?.items && (rows.length || original.list) &&
    original.list !== cloud.items
  ) oldLists.push({ name: "הרשימה הקודמת מהחשבון", text: cloud.items });
  for (const list of oldLists) {
    if (list?.text && !state.imports.some((x) => x.text === list.text)) {
      state.imports.push({
        name: String(list.name || "רשימה שמורה"),
        text: String(list.text),
      });
    }
  }
  const branches = (original.pilotStoreIds || original.sel || []).map(String)
    .filter((id) => catalog.stores[id]);
  state.prefs.branches = [...new Set([...state.prefs.branches, ...branches])];
  if (
    original.extraCost != null && Number.isFinite(Number(original.extraCost))
  ) {
    state.prefs.cost = Math.max(
      0,
      Math.round(100 * Number(original.extraCost)),
    );
  }
  if (original.maxStores) {
    state.prefs.stops = Math.max(
      1,
      Math.min(2, Number(original.maxStores) || 2),
    );
  }
  state.migrations[flag] = true;
  remember(state, catalog);
  return true;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
export function mergeStates(base, local, remote) {
  const conflicts = [];
  function merge(b, l, r, path) {
    if (same(l, b)) return copy(r);
    if (same(r, b) || same(l, r)) return copy(l);
    if (
      ["repeat", "prefs.branches"].includes(path) && Array.isArray(l) &&
      Array.isArray(r)
    ) {
      const prev = new Set(b || []), left = new Set(l), right = new Set(r);
      return [...new Set([...l, ...r])].filter((id) =>
        prev.has(id)
          ? left.has(id) && right.has(id)
          : left.has(id) || right.has(id)
      );
    }
    if (path === "logs") {
      const idx = (rows) =>
        Object.fromEntries((rows || []).map((x) => [x.id, x]));
      return Object.values(merge(idx(b), idx(l), idx(r), "receipts")).sort((
        x,
        y,
      ) => x.date.localeCompare(y.date) || x.id.localeCompare(y.id));
    }
    if (path === "imports" && Array.isArray(l) && Array.isArray(r)) {
      return [...new Map([...r, ...l].map((x) => [x.text, x])).values()];
    }
    if (path === "active" && l && r && l.id !== r.id) {
      conflicts.push(path);
      return copy(l);
    }
    if (plain(l) && plain(r) && (plain(b) || b === undefined)) {
      const out = Object.create(null);
      for (
        const key of new Set([
          ...Object.keys(b || {}),
          ...Object.keys(l),
          ...Object.keys(r),
        ])
      ) {
        const v = merge(
          b?.[key],
          l[key],
          r[key],
          path ? path + "." + key : key,
        );
        if (v !== undefined) out[key] = v;
      }
      return out;
    }
    conflicts.push(path);
    return copy(l);
  }
  const state = merge(base, local, remote, "");
  return { state, conflicts };
}
export function loadedGuest(storage, key) {
  try {
    return JSON.parse(storage.getItem(key) || "null");
  } catch {
    return null;
  }
}
export function envelope(storage, key) {
  const previous = loadedGuest(storage, key);
  return {
    local: hydrate(previous?.local),
    base: previous?.base ? hydrate(previous.base) : null,
    revision: previous?.revision || 0,
    dirty: !!previous?.dirty,
  };
}
