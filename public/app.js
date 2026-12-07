import { parseLine, buildTable, optimize, basketSaving, rankCandidates, haversine } from './optimizer.js';

import { $, el, api, ls, preview } from './core.js';

const money = (n) => '₪' + n.toFixed(2);
const ageDays = (d) => Math.round((Date.now() - Date.parse(d)) / 86400000);
const monthOf = (d) => new Date(d).toLocaleDateString('he-IL', { month: '2-digit', year: 'numeric' });
const kmText = (k) => (k < 0.05 ? 'ממש לידך' : k < 1 ? `${Math.round(k * 100) * 10} מ׳` : `${k.toFixed(1)} ק״מ`);
const key = (name) => name.trim().toLowerCase().replace(/\s+/g, ' ');
const PHARM = /פארם|^be$/i;
const nItems = (n) => (n === 1 ? 'פריט אחד' : `${n} פריטים`);
const storeLabel = (s) => (s.name.includes(s.chain) ? s.name : `${s.chain} ${s.name}`);
const ltr = (text) => el('bdi', { dir: 'ltr' }, text);

const state = {
  stores: [], coords: {}, me: ls.get('me', null),
  selected: new Set(ls.get('sel', [])),
  items: [], prices: {}, busy: false,
  ticks: new Set(ls.get('ticks', [])),
  matches: ls.get('matches', {}),          // remembered product choice per list line
  maxStores: ls.get('maxStores', 3), planN: null,
};

// ---------- 1. stores ----------
const dist = (s) => (state.me && state.coords[s.id] ? haversine(state.me, state.coords[s.id]) : null);
const storeById = (id) => state.stores.find((s) => s.id === id);

async function loadStores() {
  const city = $('city').value.trim();
  if (!city) return;
  ls.set('city', city);
  $('loadStores').disabled = true;
  $('storeCount').textContent = 'טוען סניפים…';
  try {
    const stores = await api('/api/stores?city=' + encodeURIComponent(city));
    const pilot = new Set(ls.get('pilotStoreIds', [...state.selected]));
    state.stores = preview?.isOfficial() ? stores.filter(s => pilot.has(s.id) && !s.unavailable) : stores;
    state.coords = {};
    $('storeTools').hidden = !state.stores.length;
    if (preview?.isOfficial()) {
      $('pilotSummary').hidden = false;
      $('pilotSummary').textContent = state.stores.length
        ? 'הפיילוט שלי: ' + state.stores.map(s => s.name).join(' · ')
        : 'בחרו סניפים לפיילוט כדי להשוות בהם את רשימת הקניות.';
      if (!state.stores.length) $('storeCount').textContent = '';
    }
    renderStores();
    if (state.me) pollGeo(city);
  } catch (e) { $('storeCount').replaceChildren(el('span', { class: 'err' }, e.message)); }
  $('loadStores').disabled = false;
  schedule();
}

let geoRun = 0;
async function pollGeo(city) {
  const run = ++geoRun;
  for (;;) {
    let g;
    try { g = await api('/api/geo?city=' + encodeURIComponent(city)); } catch { return; }
    if (run !== geoRun) return;
    state.coords = g.coords;
    const found = Object.keys(g.coords).length;
    $('geoStatus').textContent = g.finished
      ? `ממוין לפי מרחק מ${state.me.label || 'המיקום שלך'}. ${found} מתוך ${g.total} סניפים אותרו על המפה, לפי כתובת הרחוב.`
      : `מאתר סניפים על המפה… ${g.done}/${g.total} (פעם ראשונה בלבד, כשנייה לסניף)`;
    $('radius').hidden = !found;
    renderStores(true);
    if (g.finished) { schedule(); return; }
    await new Promise((r) => setTimeout(r, 2500));
  }
}

function visibleStores() {
  const f = $('storeFilter').value.trim();
  let list = state.stores.filter((s) => {
    if ($('hidePharm').checked && (PHARM.test(s.chain) || PHARM.test(s.parent)) && !state.selected.has(s.id)) return false;
    if ($('onlySel').checked && !state.selected.has(s.id)) return false;
    return !f || `${s.chain} ${s.parent} ${s.name} ${s.address}`.includes(f);
  });
  const hasDist = state.me && Object.keys(state.coords).length;
  list = list.map((s) => ({ s, d: dist(s) })).sort((a, b) =>
    hasDist ? (a.d ?? 1e9) - (b.d ?? 1e9) || a.s.chain.localeCompare(b.s.chain, 'he')
      : a.s.chain.localeCompare(b.s.chain, 'he') || a.s.name.localeCompare(b.s.name, 'he'));
  return list;
}

function renderStores(keepScroll = false) {
  const box = $('stores');
  const top = keepScroll ? box.scrollTop : 0;
  box.hidden = !state.stores.length;
  const rows = visibleStores().map(({ s, d }) => {
    const cb = el('input', { type: 'checkbox', checked: state.selected.has(s.id), onchange: () => { cb.checked ? state.selected.add(s.id) : state.selected.delete(s.id); selectionChanged(); } });
    return el('label', { class: 'store' }, cb,
      el('span', {}, el('b', {}, s.chain), ' ', s.name, el('small', {}, s.address + (state.coords[s.id]?.approx ? ' (מיקום משוער לפי הרחוב)' : '')),
        preview?.isOfficial() ? preview.priceStatus(s).map(text => el('small', {}, text)) : null),
      d != null ? el('span', { class: 'km' + (d <= 1.5 ? ' near' : '') }, kmText(d)) : null);
  });
  box.replaceChildren(...(rows.length ? rows : [el('div', { class: 'empty' }, 'אין סניפים שמתאימים לסינון.')]));
  box.scrollTop = top;
  updateCount();
}
function updateCount() {
  updateTabs();
  if (!state.stores.length) return;
  const n = state.stores.filter((s) => state.selected.has(s.id)).length;
  $('storeCount').textContent = n ? `${n} סניפים מסומנים מתוך ${state.stores.length}.` : `${state.stores.length} סניפים. סמן את אלה שנוח לך להגיע אליהם.`;
}
function selectionChanged() {
  ls.set('sel', [...state.selected]);
  updateCount();
  state.planN = null;
  for (const it of state.items) if (!it.pending && !it.cands.some((c) => c.checked)) autoPick(it);
  renderItems(); schedule();
}

async function setMe(me) {
  state.me = me; ls.set('me', me);
  $('geoStatus').textContent = `מיקום: ${me.label || 'המיקום שלך'}`;
  const city = $('city').value.trim();
  if (state.stores.length && city) pollGeo(city);
}
$('locateAddr').onclick = async () => {
  const a = $('addr').value.trim(); if (!a) { $('addr').focus(); return; }
  ls.set('addr', a);
  $('geoStatus').textContent = 'מאתר כתובת…';
  try {
    const city = $('city').value.trim();
    const hit = await api('/api/geocode?q=' + encodeURIComponent(a.includes(city) ? a : `${a}, ${city}`));
    setMe({ lat: hit.lat, lon: hit.lon, label: a });
  } catch (e) { $('geoStatus').replaceChildren(el('span', { class: 'err' }, e.message + '. נסה רחוב ומספר בלבד.')); }
};
$('locateMe').onclick = () => {
  if (!navigator.geolocation) { $('geoStatus').textContent = 'הדפדפן לא תומך באיתור מיקום. הקלד כתובת.'; return; }
  $('geoStatus').textContent = 'מבקש מיקום מהמכשיר…';
  navigator.geolocation.getCurrentPosition(
    (p) => setMe({ lat: p.coords.latitude, lon: p.coords.longitude, label: '' }),
    () => { $('geoStatus').replaceChildren(el('span', { class: 'err' }, 'לא התקבל מיקום מהמכשיר. הקלד כתובת ולחץ "אתר כתובת".')); },
    { timeout: 10000, maximumAge: 600000 });
};
$('radius').onclick = (e) => {
  const km = +e.target.dataset?.km; if (!km) return;
  for (const { s, d } of visibleStores()) if (d != null && d <= km) state.selected.add(s.id);
  renderStores(true); selectionChanged();
};
$('loadStores').onclick = loadStores;
$('city').onkeydown = (e) => { if (e.key === 'Enter') loadStores(); };
$('addr').onkeydown = (e) => { if (e.key === 'Enter') $('locateAddr').click(); };
$('storeFilter').oninput = () => renderStores();
$('hidePharm').onchange = () => renderStores();
$('onlySel').onchange = () => renderStores();
$('clearStores').onclick = () => { state.selected.clear(); $('onlySel').checked = false; renderStores(); selectionChanged(); };

// ---------- 2. list → products ----------
const maxAge = () => +$('maxAge').value || 0;
function coverage(barcode) {
  const age = maxAge();
  const rows = (state.prices[barcode] || []).filter((p) => state.selected.has(p.storeId) && p.price > 0 && (!age || ageDays(p.verifiedAt || p.date) <= age));
  const ps = rows.map((p) => p.price);
  return { n: new Set(rows.map((p) => p.storeId)).size, min: Math.min(...ps), max: Math.max(...ps) };
}
/** Search rank first; among equally good matches prefer the one sold in more of the chosen stores. */
function autoPick(it) {
  if (it.requiresChoice) return;
  const pick = it.cands.find((c) => coverage(c.barcode).n > 0);
  const same = (c) => pick && key(c.name) === key(pick.name) && (c.quantity || null) === (pick.quantity || null) && coverage(c.barcode).n > 0;
  it.cands.forEach((c) => (c.checked = c === pick || same(c)));   // same name + size under another barcode = same product
}
async function ensurePrices(barcodes) {
  await Promise.all(barcodes.filter((b) => !state.prices[b]).map(async (b) => { state.prices[b] = (await api('/api/prices?barcode=' + encodeURIComponent(b))).prices; }));
}
/** Two selected stores from different chains — their shelves are where we look for candidates. */
function anchors() {
  const sel = state.stores.filter((s) => state.selected.has(s.id) && !PHARM.test(s.parent));
  const out = [];
  for (const s of sel) if (!out.some((o) => o.parent === s.parent)) out.push(s);
  return out.slice(0, 2).map((s) => s.id);
}
async function findProducts(it, { fresh = false } = {}) {
  it.pending = true; it.error = null; renderItems();
  try {
    let saved = !fresh && state.matches[key(it.name)];
    if (preview && saved) saved = saved.filter(c => preview.catalog.prices[c.barcode]);
    if (saved?.length) {
      it.cands = saved.map((c) => ({ ...c, checked: true })); it.more = []; it.fromMemory = true;
      await ensurePrices(it.cands.map((c) => c.barcode));
    } else {
      const found = rankCandidates(it.name, await api(`/api/search?q=${encodeURIComponent(it.name)}&storeIds=${(preview ? [...state.selected] : anchors()).join(',')}`));
      it.cands = found.slice(0, 5).map((c) => ({ ...c, checked: false })); it.more = found.slice(5); it.fromMemory = false;
      await ensurePrices(it.cands.map((c) => c.barcode));
      it.requiresChoice = found.length > 1;
      autoPick(it);
    }
  } catch (e) { it.error = e.message; it.cands = it.cands || []; }
  it.pending = false;
}
async function showMore(it) {
  const extra = it.more.splice(0, 5).map((c) => ({ ...c, checked: false }));
  it.pending = true; renderItems();
  try { await ensurePrices(extra.map((c) => c.barcode)); it.cands.push(...extra); } catch (e) { it.error = e.message; }
  it.pending = false; renderItems();
}
function remember(it) {
  const chosen = it.cands.filter((c) => c.checked).map(({ checked, ...c }) => c);
  if (chosen.length) state.matches[key(it.name)] = chosen; else delete state.matches[key(it.name)];
  ls.set('matches', state.matches);
}
const persistItems = () => ls.set('items', state.items.filter((i) => !i.pending).map(({ pending, error, ...i }) => i));

let prog = { done: 0, total: 0 };
function setBusy(b) {
  state.busy = b; $('analyze').disabled = b; $('catalogSource').disabled = b;
  $('barWrap').hidden = !b; if (b) pollStatus(); else { $('progressText').textContent = ''; $('rate').hidden = true; }
}
async function pollStatus() {
  while (state.busy && !preview) {
    try {
      const s = await api('/api/status');
      $('rate').hidden = false;
      $('rate').textContent = `Price-IL: ${s.usedInWindow}/${s.limit} בקשות בדקה` + (s.queued ? `, ${s.queued} ממתינות` : '');
      $('progressText').textContent = `${prog.done}/${prog.total} מוצרים` + (s.queued && s.usedInWindow >= s.limit - 1 ? '. ממתין למכסת הבקשות של ה־API החינמי…' : '');
    } catch {}
    $('bar').style.width = prog.total ? (100 * prog.done) / prog.total + '%' : '0';
    await new Promise((r) => setTimeout(r, 1200));
  }
}
async function analyze() {
  const lines = $('list').value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  ls.set('list', $('list').value);
  if (!lines.length) { $('list').focus(); return; }
  if (!state.selected.size) { $('progressText').replaceChildren(el('span', { class: 'err' }, 'קודם סמן לפחות סניף אחד בשלב 1.')); return; }
  // merge duplicate lines
  const merged = new Map();
  for (const l of lines) { const p = parseLine(l); const k = key(p.name); merged.has(k) ? (merged.get(k).qty += p.qty) : merged.set(k, p); }
  state.items = [...merged.values()].map((p) => ({ ...p, cands: [], more: [], pending: true }));
  state.ticks.clear(); ls.set('ticks', []); state.planN = null;
  prog = { done: 0, total: state.items.length };
  setBusy(true); renderItems();
  for (const it of state.items.slice()) {
    await findProducts(it);
    prog.done++; renderItems(); schedule();
  }
  setBusy(false); persistItems();
  if (phone.matches) setTab(state.items.some(it => it.requiresChoice && !it.cands.some(c => c.checked)) ? 'list' : 'result');
}
$('analyze').onclick = analyze;
$('file').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  const text = (await f.text()).replace(/^﻿/, '');
  // CSV: first column is the product, an optional numeric second column is the quantity
  const lines = text.split(/\r?\n/).map((l) => {
    const cells = l.split(/[,;\t]/).map((c) => c.trim().replace(/^"|"$/g, ''));
    return cells[1] && /^\d+$/.test(cells[1]) ? `${cells[1]} ${cells[0]}` : cells[0];
  }).filter((l) => l && !/^(מוצר|שם|product|item)$/i.test(l));
  $('list').value = lines.join('\n'); e.target.value = '';
  analyze();
};

function renderItems() {
  updateTabs();
  const box = $('items');
  const active = document.activeElement?.dataset?.focus;
  box.replaceChildren(...state.items.map((it, idx) => {
    const qty = el('input', { type: 'number', class: 'qty', min: 1, value: it.qty, 'aria-label': 'כמות', 'data-focus': `q${idx}`,
      onchange: () => { it.qty = Math.max(1, +qty.value || 1); persistItems(); schedule(); } });
    const name = el('input', { type: 'text', class: 'name', value: it.name, 'aria-label': 'שם המוצר לחיפוש', 'data-focus': `n${idx}`,
      onkeydown: (e) => { if (e.key === 'Enter') name.blur(); },
      onchange: async () => { const v = name.value.trim(); if (!v || v === it.name) { name.value = it.name; return; } it.name = v; await findProducts(it); renderItems(); persistItems(); schedule(); } });
    const head = el('div', { class: 'item-head' }, qty, name,
      el('button', { class: 'icon', title: 'הסר מהרשימה', 'aria-label': `הסר את ${it.name}`, onclick: () => { state.items.splice(idx, 1); renderItems(); persistItems(); schedule(); } }, '✕'));

    let body;
    if (it.pending) body = el('p', { class: 'hint' }, 'מחפש מוצרים ומחירים…');
    else if (it.error) body = el('p', { class: 'hint err' }, it.error);
    else if (!it.cands.length) body = el('p', { class: 'hint' }, 'לא נמצא מוצר כזה. נסה ניסוח אחר, למשל שם מותג או גודל אריזה (לחץ על השם כדי לערוך).');
    else body = el('ul', { class: 'cands' }, it.cands.map((c) => {
      const cv = coverage(c.barcode);
      const cb = el('input', { type: 'checkbox', checked: c.checked, onchange: () => { c.checked = cb.checked; remember(it); persistItems(); renderItems(); schedule(); } });
      const size = c.quantity ? `${c.quantity} ${c.unit || ''}`.trim() : '';
      return el('li', {}, el('label', { class: 'cand' + (cv.n ? '' : ' none') }, cb,
        el('span', {}, c.name, size && !c.name.includes(String(c.quantity)) ? `, ${size}` : '', c.weighted ? ' (לפי משקל, מחיר לק״ג)' : '',
          ' ', el('span', { class: 'where' }, cv.n ? `ב־${cv.n} מהסניפים שלך` : '')),
        el('span', { class: 'range' }, !cv.n ? 'אין בסניפים שלך' : ltr(cv.min === cv.max ? money(cv.min) : `${money(cv.min)}–${money(cv.max)}`))));
    }));

    const chosen = it.cands.filter((c) => c.checked).length;
    const foot = it.pending ? null : el('div', { class: 'item-foot' },
      it.cands.length && !chosen ? el('span', { class: 'note' }, 'בחרו מוצר וגודל אריזה כדי לכלול אותו בסל.') : null,
      chosen > 1 ? el('span', { class: 'hint' }, 'סומנו כמה מוצרים: בכל סניף ייבחר הזול מביניהם.') : null,
      it.more?.length ? el('button', { class: 'link', onclick: () => showMore(it) }, 'עוד תוצאות') : null,
      it.fromMemory ? el('button', { class: 'link', onclick: async () => { await findProducts(it, { fresh: true }); renderItems(); persistItems(); schedule(); } }, 'נבחר לפי הפעם הקודמת. חפש חלופות') : null);
    return el('div', { class: 'item' }, head, body, foot);
  }));
  if (active) box.querySelector(`[data-focus="${active}"]`)?.focus();
}

// ---------- 3. result ----------
let raf = 0;
function schedule() { cancelAnimationFrame(raf); raf = requestAnimationFrame(renderResult); }

/** "3 מתוך 5 בעגלה" under the receipt header; the receipt dims once everything is collected. */
function withGot(receipt) {
  let c = receipt.querySelector('.got-count');
  if (!c) { c = el('p', { class: 'got-count', 'aria-live': 'polite' }); receipt.querySelector('.receipt-head').after(c); }
  const all = receipt.querySelectorAll('.line').length, got = receipt.querySelectorAll('.line.got').length;
  c.textContent = !got ? '' : got === all ? 'הכול בעגלה. אפשר לקופה.' : `${got} מתוך ${all} בעגלה`;
  receipt.classList.toggle('done', got === all);
  return receipt;
}

function placeholder(title, text) { return el('div', { class: 'placeholder' }, el('b', {}, title), text); }

function planText(plan, items, only) {
  const blocks = [];
  for (const [sid, rows] of groupByStore(plan, items)) {
    if (only != null && sid !== only) continue;
    const s = storeById(sid) || { chain: '', name: 'סניף ' + sid, address: '' };
    blocks.push(`*${storeLabel(s)}*${s.address ? ` (${s.address})` : ''}\n` + rows.map(({ it, a }) => `▫️ ${it.qty > 1 ? it.qty + ' × ' : ''}${it.cands.find(c => c.barcode === a.barcode)?.name || it.name} · ${money(a.cost)}`).join('\n')
      + `\nסה״כ ${money(rows.reduce((t, r) => t + r.a.cost, 0))}`);
  }
  return blocks.join('\n\n');
}
function groupByStore(plan, items) {
  const m = new Map();
  plan.assign.forEach((a, i) => { if (a) { if (!m.has(a.storeId)) m.set(a.storeId, []); m.get(a.storeId).push({ it: items[i], a }); } });
  return [...m].sort((x, y) => (dist(storeById(x[0]) || {}) ?? 1e9) - (dist(storeById(y[0]) || {}) ?? 1e9) || y[1].length - x[1].length);
}
function copyBtn(label, text) {
  const b = el('button', { class: 'btn quiet', onclick: async () => {
    try { await navigator.clipboard.writeText(text.replace(/\*/g, '')); b.textContent = 'הועתק'; } catch { b.textContent = 'ההעתקה נכשלה'; }
    setTimeout(() => (b.textContent = label), 1600);
  } }, label);
  return b;
}

function renderResult() {
  const out = $('result');
  state.lastTotal = null; queueMicrotask(updateTabs);
  const ids = (preview || state.stores.length) ? state.stores.filter((s) => state.selected.has(s.id)).map((s) => s.id) : [...state.selected];
  const ready = state.items.filter((it) => !it.pending);
  const items = ready.filter((it) => it.cands.some((c) => c.checked)).map((it) => ({ ...it, barcodes: it.cands.filter((c) => c.checked).map((c) => c.barcode) }));

  if (!ids.length) return out.replaceChildren(placeholder('עוד אין סניפים מסומנים', preview ? 'בשלב הסופרים אפשר לבחור סניפים לפיילוט ולסמן היכן להשוות את הרשימה.' : 'בשלב 1, סמן את הסופרים שנוח לך להגיע אליהם. אפשר להקליד כתובת כדי למיין אותם לפי מרחק.'));
  if (!state.items.length) return out.replaceChildren(placeholder('הרשימה ריקה', 'בשלב 2, הדבק או העלה רשימת קניות ולחץ "השווה מחירים".'));
  if (!items.length) return out.replaceChildren(placeholder(state.busy ? 'מחפש מחירים…' : `תומחרו 0 מתוך ${state.items.length} שורות`, state.busy ? 'התוצאה תתעדכן עם כל מוצר שנמצא.' : 'סמן בשלב 2 מוצר מתאים לכל שורה ברשימה.'));

  const table = buildTable(items, state.prices, ids, maxAge(), Date.now());
  const r = optimize(items, table, ids, state.maxStores, Math.max(0, +$('extraCost').value || 0));
  if (!r.recommended) return out.replaceChildren(placeholder(`תומחרו 0 מתוך ${state.items.length} שורות`, 'אין מחיר מתאים בסניפים שנבחרו. הרחב את טווח המחירים למעלה ("כל הזמנים"), או סמן סניפים נוספים.'));

  const plan = r.plans.find((p) => p.n === state.planN) || r.recommended;
  state.lastTotal = plan.total;
  const single = r.singleBest;
  const groups = groupByStore(plan, items);
  const nodes = [];

  // headline
  const [sh, ag] = plan.total.toFixed(2).split('.');
  const requested = state.items.length;
  const covered = plan.assign.filter(Boolean).length;
  let line = null;
  if (plan.n > 1) {
    const saving = basketSaving(single, plan, requested);
    if (saving > 0) line = `חיסכון של ${money(saving)} על אותם מוצרים לעומת סניף אחד (${money(single.total)}), לפני עלות עצירות.`;
    else if (plan.missing < single.missing) line = 'הפיצול מכסה יותר פריטים מסניף אחד.';
  } else if (r.plans.length > 1) {
    const alternative = r.plans[1];
    const saving = basketSaving(single, alternative, requested);
    if (saving > 0) line = `ב־${alternative.n} סניפים אותם מוצרים עולים ${money(saving)} פחות, לפני עלות עצירות.`;
    else if (alternative.missing < single.missing) line = 'אפשר לכסות יותר פריטים בפיצול בין סניפים.';
  }
  const coverageLabel = covered === requested ? `סל מלא · ${covered} מתוך ${requested} שורות`
    : `סכום חלקי · ${covered} מתוך ${requested} שורות`;
  nodes.push(el('div', { class: 'summary' },
    el('div', { class: 'total', 'aria-label': `סך הכול ${money(plan.total)}` }, el('small', {}, '₪'), sh, el('span', { class: 'ag' }, '.' + ag)),
    el('div', { class: 'summary-text' }, el('strong', {}, coverageLabel), el('span', {}, plan.n === 1 ? 'קנייה בסניף אחד' : `פיצול ל־${plan.n} סניפים`), line)));

  const omitted = state.items.filter(it => it.pending || !it.cands.some(c => c.checked)).map(it => it.name)
    .concat(items.filter((_, index) => !plan.assign[index]).map(it => it.name));
  const all = [planText(plan, items), omitted.length ? 'מחוץ לסכום: ' + omitted.join(', ') : ''].filter(Boolean).join('\n\n');
  nodes.push(el('div', { class: 'actions' },
    el('a', { class: 'btn', href: 'https://wa.me/?text=' + encodeURIComponent(all), target: '_blank', rel: 'noopener' }, 'שלח לוואטסאפ'),
    copyBtn('העתק הכול', all),
    el('button', { class: 'btn quiet', onclick: () => window.print() }, 'הדפס')));

  // notices
  const unchosen = ready.filter((it) => !it.cands.some((c) => c.checked)).map((i) => i.name);
  if (unchosen.length) nodes.push(el('div', { class: 'notice' }, `לא בחישוב, כי לא נבחר להם מוצר: ${unchosen.join(', ')}.`));
  const missing = plan.assign.map((a, i) => (a ? null : items[i].name)).filter(Boolean);
  if (missing.length) nodes.push(el('div', { class: 'notice' }, `אין להם מחיר בסניפים שסימנת: ${missing.join(', ')}. נסה מוצר חלופי, עוד סניפים, או טווח מחירים רחב יותר.`));
  const ages = plan.assign.filter(Boolean).map((a) => ageDays(a.verifiedAt || a.date));
  if (Math.max(...ages) > 60) nodes.push(el('div', { class: 'notice' }, `המידע על חלק מהמחירים בן כ־${Math.round(Math.max(...ages) / 30)} חודשים. ההשוואה בין הסניפים טובה ככיוון, אבל המחיר על המדף היום עשוי להיות שונה.`));

  // receipts
  for (const [sid, rows] of groups) {
    const s = storeById(sid) || { chain: '', name: 'סניף ' + sid, address: '' };
    const d = dist(s);
    const sub = rows.reduce((t, x) => t + x.a.cost, 0);
    nodes.push(withGot(el('article', { class: 'receipt' },
      el('div', { class: 'receipt-head' },
        el('div', {}, el('h3', {}, s.chain), el('p', {}, s.name.replace(s.chain, '').replace(/^[\s|,-]+/, '') || s.name, s.address ? ', ' + s.address : '', d != null ? ` · ${kmText(d)} ממך` : ''),
          preview?.isOfficial() ? preview.priceStatus(s).map(text => el('small', { class: 'branch-update' }, text)) : null),
        el('div', { class: 'sub' }, el('small', {}, '₪'), sub.toFixed(2))),
      el('ul', { class: 'lines' }, rows.map(({ it, a }) => {
        const cand = it.cands.find((c) => c.barcode === a.barcode);
        const tk = `${sid}|${key(it.name)}`;
        const old = ageDays(a.verifiedAt || a.date) > 90;
        const li = el('li', {});
        const cb = el('input', { type: 'checkbox', checked: state.ticks.has(tk), 'aria-label': 'נאסף', onchange: () => { cb.checked ? state.ticks.add(tk) : state.ticks.delete(tk); ls.set('ticks', [...state.ticks]); lab.classList.toggle('got', cb.checked); withGot(lab.closest('.receipt')); } });
        const lab = el('label', { class: 'line' + (state.ticks.has(tk) ? ' got' : '') }, cb,
          el('span', { class: 'what' }, it.name, el('small', {}, cand?.name || '', a.verifiedAt ? ` · במחירון ${new Date(a.verifiedAt).toLocaleDateString('he-IL')}` : '', old ? el('span', { class: 'old' }, ` · מחיר מ־${monthOf(a.date)}`) : null)),
          el('span', { class: 'price' }, money(a.cost), it.qty > 1 ? el('small', {}, ltr(`${it.qty} × ${money(a.unit)}`)) : null));
        li.append(lab); return li;
      })),
      el('div', { class: 'receipt-foot' },
        copyBtn('העתק רשימה לסניף', planText(plan, items, sid)),
        s.address ? el('a', { class: 'btn quiet', target: '_blank', rel: 'noopener', href: 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(`${s.chain} ${s.address}`) }, 'פתח במפות') : null))));
  }

  // comparison
  if (r.plans.length > 1) {
    nodes.push(el('div', { class: 'compare' }, el('h3', {}, 'ומה אם בפחות או ביותר סניפים?'),
      r.plans.map((p) => el('button', { class: 'plan' + (p === plan ? ' on' : ''), 'aria-pressed': String(p === plan), onclick: () => { state.planN = p.n; schedule(); } },
        el('span', { class: 'n' }, p.n === 1 ? 'סניף אחד' : `${p.n} סניפים`),
        el('span', { class: 'w' }, p.usedStores.map((id) => { const s = storeById(id); return s ? storeLabel(s) : id; }).join(' + '), p === r.recommended && p.assign.filter(Boolean).length === requested ? ' · מומלץ' : ''),
        el('span', { class: 't' }, money(p.total), p.assign.filter(Boolean).length < requested ? el('small', {}, `חלקי · ${p.assign.filter(Boolean).length}/${requested}`) : p.n > 1 && basketSaving(single, p, requested) > 0 ? el('small', {}, `חוסך ${money(basketSaving(single, p, requested))}`) : null)))));
  }
  nodes.push(el('p', { class: 'fine' }, preview?.isOfficial() ? ['מחירי אריזות לפי קובצי הרשתות. מבצעים, מועדון ומוצרים במשקל אינם בחישוב. ', el('a', { href: 'https://prices.shufersal.co.il/', target: '_blank', rel: 'noopener' }, 'שופרסל'), ' · ', el('a', { href: 'https://prices.carrefour.co.il/', target: '_blank', rel: 'noopener' }, 'קרפור'), ' · ', el('a', { href: 'https://www.over.org.il/api', target: '_blank', rel: 'noopener' }, 'ארכיון גרסאות לעם')] : 'המחירים מגיעים מקובצי "שקיפות מחירים" שהרשתות מפרסמות, דרך Price-IL API. הם לא כוללים מבצעים ומועדון, ועלולים לפגר אחרי המדף.'));
  out.replaceChildren(...nodes);
}

// ---------- settings + boot ----------
document.querySelector('.seg').onclick = (e) => {
  const n = +e.target.dataset?.n; if (!n) return;
  state.maxStores = n; ls.set('maxStores', n); state.planN = null; syncSeg(); schedule();
};
const syncSeg = () => { document.querySelectorAll('.seg button').forEach((b) => { const on = +b.dataset.n === state.maxStores; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }); tuneText(); };
function tuneText() {
  const age = $('maxAge').selectedOptions[0]?.textContent || '';
  $('tuneSum').textContent = `עד ${state.maxStores === 1 ? 'סניף אחד' : state.maxStores + ' סניפים'}, עצירה נוספת ₪${+$('extraCost').value || 0}, ${age}`;
}

// ---------- phone: one step per screen, bottom tab bar ----------
const phone = matchMedia('(max-width: 900px)');
let tabTouched = false;
function setTab(t) {
  document.body.dataset.tab = t;
  document.querySelectorAll('.tabbar button').forEach((b) => (b.dataset.go === t ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')));
  if (phone.matches) scrollTo(0, 0);
}
function updateTabs() {
  const sel = state.stores.length ? state.stores.filter((s) => state.selected.has(s.id)).length : state.selected.size;
  $('tabStores').textContent = sel ? `${sel} מסומנים` : 'בחירה';
  $('tabList').textContent = state.items.length ? (state.items.length === 1 ? 'מוצר אחד' : `${state.items.length} מוצרים`) : 'ריקה';
  $('tabResult').textContent = state.lastTotal != null ? money(state.lastTotal) : state.busy ? 'מחשב…' : 'עוד אין';
}
document.addEventListener('click', (e) => { const go = e.target.closest('[data-go]')?.dataset.go; if (go) { tabTouched = true; setTab(go); } });
const syncTune = () => { $('tune').open = !phone.matches; };
phone.addEventListener('change', syncTune);
$('extraCost').onchange = () => { ls.set('extraCost', $('extraCost').value); state.planN = null; tuneText(); schedule(); };
$('maxAge').onchange = () => {
  ls.set('maxAge', $('maxAge').value); state.planN = null; tuneText();
  for (const it of state.items) if (!it.pending && !it.cands.some((c) => c.checked)) autoPick(it);
  renderItems(); schedule();
};

(async function boot() {
  if (preview) {
    $('city').closest('.field-row').hidden = true;
    $('addr').closest('.field-row').hidden = true;
    const currentSource = ls.get('catalogSource', preview.previousSelection([...state.selected]) ? 'legacy' : 'official');
    preview.useSource(currentSource);
    if (preview.isOfficial() && ls.get('pilotStoreIds', null) === null) {
      ls.set('pilotStoreIds', [...state.selected]);
    }
    $('sourcePicker').hidden = false;
    $('catalogSource').value = currentSource;
    $('catalogSource').onchange = () => {
      const next = $('catalogSource').value;
      const list = $('list').value;
      ls.set('source:' + currentSource, { list: ls.get('list', ''), items: ls.get('items', []), sel: [...state.selected], ticks: [...state.ticks] });
      const saved = ls.get('source:' + next, {});
      preview.useSource(next);
      ls.set('catalogSource', next);
      ls.set('sel', saved.sel || (next === 'official' ? ls.get('pilotStoreIds', []) : preview.catalog.stores.map(s => s.id)));
      ls.set('items', saved.list === list ? saved.items || [] : []);
      ls.set('ticks', saved.list === list ? saved.ticks : []);
      ls.set('list', list);
      ls.set('rematch', !!list && saved.list !== list);
      location.reload();
    };
    const params = new URLSearchParams(location.search);
    let shared = params.get('pilot') === 'ashkelon' && params.has('branches')
      ? params.get('branches').split(',').map(Number) : null;
    const openPilot = async () => {
      if (state.busy || document.querySelector('.pilot-dialog[open]')) return;
      const { choosePilot } = await import('./pilot-picker.js');
      const previous = ls.get('pilotStoreIds', preview.isOfficial() ? [...state.selected] : ls.get('source:official', {}).sel || []);
      if (document.querySelector('.pilot-dialog[open]')) return;
      const initial = shared ?? previous;
      shared = null;
      choosePilot(preview.pilotDirectory, initial, ids => {
        const list = $('list').value;
        if (!preview.isOfficial()) {
          ls.set('source:legacy', { list: ls.get('list', ''), items: ls.get('items', []), sel: [...state.selected], ticks: [...state.ticks] });
        }
        const needsMatching = list !== ls.get('list', '') || !preview.isOfficial() || !state.items.length;
        const rematch = Boolean(list.trim() && ids.length && needsMatching);
        const branchesChanged = ids.length !== state.selected.size || ids.some(id => !state.selected.has(id));
        ls.set('refreshCandidates', branchesChanged && !needsMatching && ids.length > 0);
        ls.set('pilotStoreIds', ids);
        ls.set('catalogSource', 'official');
        ls.set('sel', ids);
        ls.set('list', list);
        ls.set('rematch', rematch);
        if (needsMatching) ls.set('items', []);
        location.reload();
      });
    };
    $('editPilot').hidden = false;
    $('editPilot').onclick = openPilot;
    $('previewInfo').replaceChildren(preview.isOfficial()
      ? 'מחירוני הסניפים · אשקלון וירושלים '
      : 'מדגם PriceIL היסטורי ',
      el('button', { class: 'link', type: 'button', onclick: openPilot }, 'עריכת הפיילוט שלי'));
    if (preview.isOfficial()) {
      if (preview.savedCopy) $('previewInfo').append(' · מחירי אשקלון מעותק שמור');
      let lastCheck = Date.now();
      const checkPublication = async () => {
        if (document.hidden || Date.now() - lastCheck < 30 * 60000) return;
        lastCheck = Date.now();
        try {
          if (!await preview.hasNewPrices() || $('newPrices')) return;
          $('previewInfo').append(' · ', el('button', { id: 'newPrices', class: 'link', type: 'button', onclick: () => {
            if (state.busy) return;
            const list = $('list').value;
            if (list !== ls.get('list', '')) {
              ls.set('list', list); ls.set('items', []); ls.set('rematch', Boolean(list.trim() && state.selected.size));
            }
            location.reload();
          } }, 'מחירון אשקלון חדש זמין · טעינה'));
        } catch { /* Existing prices remain available offline. */ }
      };
      document.addEventListener('visibilitychange', checkPublication);
      setInterval(checkPublication, 30 * 60000);
    }
    if (!preview.isOfficial()) {
      $('previewInfo').append(' ', el('button', { class: 'link', type: 'button', onclick: () => {
        if (state.busy) return;
        $('catalogSource').value = 'official';
        $('catalogSource').dispatchEvent(new Event('change'));
      } }, 'מעבר למחירוני הרשתות'));
    }
    $('geoStatus').textContent = preview.isOfficial() ? '' : 'אפשר לסנן את הסניפים לפי שם.';
    $('list').placeholder = preview.isOfficial() ? 'מוצר בכל שורה, למשל חלב, אורז בסמטי או פסטה' : 'חלב, לחם, קוטג׳ וטחינה';
    $('rate').hidden = true;
  }
  $('city').value = ls.get('city', 'ירושלים');
  $('addr').value = ls.get('addr', '');
  $('list').value = ls.get('list', '');
  $('extraCost').value = ls.get('extraCost', '15');
  $('maxAge').value = ls.get('maxAge', '240');
  syncSeg(); syncTune(); setTab('stores');
  if (state.me) $('geoStatus').textContent = `מיקום: ${state.me.label || 'המיקום שלך'}`;
  renderResult();
  await loadStores();
  // bring back the last list; prices come from the server cache
  const saved = ls.get('items', []);
  if (saved.length) {
    state.items = saved.map((i) => ({ more: [], ...i, pending: false }));
    renderItems();
    try { await ensurePrices(state.items.flatMap((i) => i.cands.map((c) => c.barcode))); } catch {}
    if (preview?.isOfficial() && ls.get('refreshCandidates', false)) {
      const unresolved = state.items.filter(item => !item.cands.some(candidate => candidate.checked));
      for (const item of unresolved) await findProducts(item);
      persistItems();
      ls.set('refreshCandidates', false);
    }
    renderItems(); schedule();
  }
  if (preview && ls.get('rematch', false)) {
    ls.set('rematch', false);
    await analyze();
    if (new URLSearchParams(location.search).get('pilot') !== 'ashkelon') return;
  }
  if (preview && new URLSearchParams(location.search).get('pilot') === 'ashkelon') {
    const url = new URL(location.href);
    url.searchParams.delete('pilot');
    url.searchParams.delete('branches');
    history.replaceState(null, '', url);
    $('editPilot').click();
  }
  // open on the step that needs attention
  if (!tabTouched) setTab(!state.selected.size ? 'stores' : !state.items.length ? 'list' : 'result');
})();

// ---------- hooks for the personal area ----------
export const app = {
  listText: () => $('list').value,
  loadList(text) { $('list').value = text; ls.set('list', text); analyze(); },
  matches: () => state.matches,
  forgetMatch(k) { delete state.matches[k]; ls.set('matches', state.matches); for (const it of state.items) if (key(it.name) === k) it.fromMemory = false; renderItems(); },
};
