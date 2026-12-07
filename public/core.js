// Shared helpers: DOM, server calls, and per-user storage that syncs to the account.
export const $ = (id) => document.getElementById(id);
export const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'checked' || k === 'value' || k === 'disabled') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat(3)) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(k));
  return e;
};

export const preview = document.documentElement.hasAttribute('data-preview')
  ? await import('./preview.js') : null;

export async function api(path, { method = 'GET', body } = {}) {
  if (preview) return preview.catalogQuery(path);
  let res, j;
  try {
    res = await fetch(path, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
    j = await res.json();
  } catch { throw new Error('אין חיבור לשרת. בדוק את החיבור ונסה שוב.'); }
  if (res.status === 401 && !path.startsWith('/api/auth') && !path.startsWith('/api/me/password')) { location.reload(); }   // session ended
  if (!j.success) throw Object.assign(new Error(j.message || 'שגיאה'), { status: res.status });
  return j.data;
}

// Local-first: everything is kept in localStorage per user and mirrored to the account,
// so it follows you between phone and computer and survives a server restart.
let ns = 'split:anon', mem = {}, timer = null;
const saveLocal = (dirty) => { try { localStorage.setItem(ns, JSON.stringify({ data: mem, dirty })); } catch {} };
async function push() {
  if (preview) return;
  try { await api('/api/me/data', { method: 'PUT', body: mem }); saveLocal(false); } catch {}
}
export const ls = {
  init(userName, serverData, caseSensitive = false) {
    ns = 'split:' + (caseSensitive ? userName : userName.toLowerCase());
    let local = null;
    try { local = JSON.parse(localStorage.getItem(ns)); } catch {}
    if (preview) { mem = local?.data || serverData || {}; return; }
    if (serverData && !(local && local.dirty)) { const { _saved, ...d } = serverData; mem = d; saveLocal(false); }
    else { mem = local?.data || {}; if (Object.keys(mem).length) push(); }
  },
  get: (k, d) => (mem[k] ?? d),
  set(k, v) { mem[k] = v; saveLocal(!preview); if (preview) return; clearTimeout(timer); timer = setTimeout(push, 1200); },
  flush() { clearTimeout(timer); return push(); },
};
addEventListener('visibilitychange', () => { if (!preview && document.visibilityState === 'hidden' && timer) { clearTimeout(timer); timer = null;
  fetch('/api/me/data', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(mem), keepalive: true }).then(() => saveLocal(false)).catch(() => {}); } });
