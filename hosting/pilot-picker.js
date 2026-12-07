import { priceStatus, savedCopy } from './daily-prices.js';
import { el } from './core.js';

const normalize = text => text.toLowerCase().replace(/["'׳״]/g, '').replace(/[-–]/g, ' ');

export function choosePilot(directory, selected, onSave) {
  const draft = new Set([...selected].filter(id => directory.some(s => s.id === id && !s.unavailable)));
  const picker = el('dialog', { class: 'pilot-dialog', 'aria-labelledby': 'pilotTitle' });
  const city = el('select', { 'aria-label': 'עיר' }, ...['אשקלון', 'ירושלים', 'כל הערים'].map(s => el('option', { value: s }, s)));
  const chain = el('select', { 'aria-label': 'רשת' }, el('option', { value: '' }, 'כל הרשתות'),
    ...[...new Set(directory.map(s => s.parent))].sort().map(s => el('option', { value: s }, s)));
  const search = el('input', { type: 'search', placeholder: 'שם הסניף, שכונה או רחוב', 'aria-label': 'חיפוש סניף' });
  const rows = el('div', { class: 'pilot-results' });
  const chosen = el('div', { class: 'pilot-chosen' });
  const count = el('strong', { 'aria-live': 'polite' });
  const clear = el('button', { class: 'link', type: 'button', onclick: () => { draft.clear(); render(); } }, 'ניקוי הבחירה');
  const shareStatus = el('small', { role: 'status' });
  const shareLink = el('input', { type: 'url', readOnly: true, hidden: true, dir: 'ltr', 'aria-label': 'קישור לבחירת הסניפים' });
  const share = el('button', { class: 'link', type: 'button', onclick: async () => {
    const url = new URL('/', location.origin);
    url.searchParams.set('pilot', 'ashkelon');
    url.searchParams.set('branches', [...draft].join(','));
    try {
      await navigator.clipboard.writeText(url.href);
      shareStatus.textContent = 'הקישור לבחירת הסניפים הועתק';
    } catch {
      shareLink.value = url.href;
      shareLink.hidden = false;
      shareLink.select();
    }
  } }, 'העתקת קישור לסניפים');
  const save = el('button', { class: 'btn', type: 'button', onclick: () => {
    onSave([...draft]); picker.close();
  } }, 'שמירת הפיילוט');
  function render() {
    const terms = normalize(search.value.trim()).split(/\s+/).filter(Boolean);
    const matches = directory.filter(s => (city.value === 'כל הערים' || s.city === city.value)
      && (!chain.value || s.parent === chain.value)
      && terms.every(term => normalize([s.name, s.address, s.chain, s.parent, s.city].join(' ')).includes(term)))
      .sort((a, b) => a.parent.localeCompare(b.parent, 'he') || a.name.localeCompare(b.name, 'he'));
    rows.replaceChildren(...matches.map(store => {
      const check = el('input', { type: 'checkbox', checked: draft.has(store.id), disabled: !!store.unavailable, onchange: () => {
        if (check.checked) draft.add(store.id); else draft.delete(store.id);
        renderChosen();
      } });
      return el('label', { class: 'pilot-option' }, check, el('span', {}, el('b', {}, store.name),
        el('small', {}, store.chain + ' · ' + store.address),
        priceStatus(store).map(text => el('small', {}, text))));
    }));
    if (!matches.length) rows.append(el('p', { class: 'hint' }, 'לא נמצא סניף עם מחירון שמתאים לחיפוש הזה.'));
    renderChosen();
  }
  function renderChosen() {
    clear.disabled = share.disabled = !draft.size;
    shareStatus.textContent = '';
    shareLink.hidden = true;
    count.textContent = draft.size ? `נבחרו ${draft.size} סניפים` : 'טרם נבחרו סניפים';
    chosen.replaceChildren(...directory.filter(s => draft.has(s.id)).map(s => el('button', {
      class: 'chip', type: 'button', 'aria-label': 'הסרת ' + s.name,
      onclick: () => { draft.delete(s.id); render(); }
    }, s.name + ' ×')));
  }
  for (const input of [city, chain, search]) input.addEventListener('input', render);
  picker.append(el('div', { class: 'dlg-head' }, el('h2', { id: 'pilotTitle' }, 'הסניפים בפיילוט שלי'),
    el('button', { class: 'icon', type: 'button', 'aria-label': 'סגירה ללא שמירה', onclick: () => picker.close() }, '✕')),
    el('div', { class: 'pilot-body' },
      el('div', { class: 'pilot-filters' }, el('label', {}, 'עיר', city), el('label', {}, 'רשת', chain)),
      search, el('small', { class: 'hint' }, (savedCopy ? 'מוצג עותק שמור. ' : '') + 'השעות לפי שעון ישראל.'), rows),
    el('div', { class: 'pilot-footer' }, el('div', { class: 'pilot-actions' }, count, clear, share), chosen, shareStatus, shareLink, save));
  picker.addEventListener('close', () => picker.remove(), { once: true });
  document.body.append(picker); render(); picker.showModal();
}
