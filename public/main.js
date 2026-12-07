// Entry point: session → landing (signed out) or the app + personal area (signed in).
import { $, el, api, ls, preview } from './core.js';

if (preview) {
  $('sallyOpen').href = '/sally.html';
  $('sallyOpen').textContent = 'פתיחת חשבון MeZol ורשימת סאלי';
  $('previewInfo').textContent = 'בחירת סניפים והשוואת סל לפי מחירוני הרשתות';
  $('previewInfo').hidden = false;
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(console.error);
  const openBasket = async (example = true) => {
    try { localStorage.setItem('mezol:preview:opened', '1'); } catch {}
    $('landing').hidden = true;
    const data = preview.initialBasket();
    if (!example) { data.items = []; data.list = ''; data.sel = []; }
    await startApp({ user: { name: 'preview-guest' }, data });
  };
  let returning = false;
  try { returning = localStorage.getItem('mezol:preview:opened') === '1'; } catch {}
  if (new URLSearchParams(location.search).get('sally') === '1') {
    try {
      const { connectSally } = await import('./sally-firebase.js');
      const { auth, db, authSdk, dbSdk } = await connectSally();
      await auth.authStateReady();
      const user = auth.currentUser;
      if (!user) location.replace('/sally.html');
      else {
        authSdk.onAuthStateChanged(auth, next => {
          if (next?.uid !== user.uid) { $('app').hidden = true; location.replace('/sally.html'); }
        });
        const doc = await dbSdk.getDoc(dbSdk.doc(db, 'sallyLists', user.uid));
        const saved = doc.data();
        if (!saved?.items) location.replace('/sally.html');
        else if (auth.currentUser?.uid === user.uid) {
          await startApp({ user: { name: 'sally:' + encodeURIComponent(user.uid) },
            data: { sel: [], items: [], list: '' }, imported: saved });
        }
      }
    } catch {
      $('previewInfo').replaceChildren('טעינת הרשימה מהחשבון נכשלה. ', el('a', { href: '/sally.html' }, 'חזרה לרשימת סאלי'));
    }
  } else if (returning || new URLSearchParams(location.search).get('pilot') === 'ashkelon') await openBasket(false);
  else {
    const personal = el('button', { class: 'btn wide', type: 'button', onclick: async () => { await openBasket(false); $('editPilot').click(); } }, 'בחירת סניפים לפיילוט');
    const button = el('button', { class: 'btn quiet wide', type: 'button', onclick: () => openBasket() }, 'פתיחת סל לדוגמה');
    $('authForm').replaceWith(el('div', { class: 'auth' },
      el('p', {}, 'אפשר לבחור סניפים באשקלון ובירושלים ולהדביק את רשימת הקניות שלך. הבחירה והרשימות נשמרות במכשיר הזה.'), personal, button));
    $('landing').querySelector('.how li').replaceChildren(el('span', {}, el('b', {}, 'בוחרים סופרים. '), 'מסמנים אילו סניפים לכלול בהשוואה.'));
    $('landing').hidden = false;
  }
} else {
  const session = await api('/api/session');
  if (!session.user) showLanding(session);
  else await startApp(session);
}

// ---------- signed out ----------
function showLanding({ inviteRequired }) {
  $('landing').hidden = false;
  let mode = 'login';
  const setMode = (m) => {
    mode = m;
    $('tabLogin').setAttribute('aria-selected', String(m === 'login'));
    $('tabRegister').setAttribute('aria-selected', String(m === 'register'));
    $('inviteRow').hidden = !(m === 'register' && inviteRequired);
    $('authSubmit').textContent = m === 'login' ? 'כניסה' : 'הרשמה';
    $('authPass').autocomplete = m === 'login' ? 'current-password' : 'new-password';
    $('authNote').textContent = m === 'login' ? 'פעם ראשונה כאן? עבור ל"הרשמה".'
      : inviteRequired ? 'הכלי פרטי, לחברים. קוד ההזמנה נמצא אצל מי ששלח לך את הקישור.' : 'בוחרים שם משתמש וסיסמה של 6 תווים לפחות.';
    $('authErr').textContent = '';
  };
  $('tabLogin').onclick = () => setMode('login');
  $('tabRegister').onclick = () => setMode('register');
  setMode('login');
  $('authForm').onsubmit = async (e) => {
    e.preventDefault();
    const body = { username: $('authUser').value.trim(), password: $('authPass').value, invite: $('authInvite').value.trim() };
    if (!body.username || !body.password) { $('authErr').textContent = 'צריך שם משתמש וסיסמה.'; return; }
    $('authSubmit').disabled = true;
    try { await api('/api/auth/' + mode, { method: 'POST', body }); location.reload(); }
    catch (err) { $('authErr').textContent = err.message; $('authSubmit').disabled = false; }
  };
}

// ---------- signed in ----------
async function startApp({ user, data, imported }) {
  ls.init(user.name, data, Boolean(imported));
  if (imported && (ls.get('sallySource', '') !== imported.items || ls.get('sallyListId', '') !== imported.listId)) {
    ls.set('sallySource', imported.items);
    ls.set('sallyListId', imported.listId);
    ls.set('list', imported.items);
    ls.set('items', []);
    ls.set('ticks', []);
    ls.set('rematch', Boolean(ls.get('sel', []).length));
  }
  if (!preview) initSally(user);
  $('app').hidden = false;
  const { app } = await import('./app.js');
  const btn = $('accountBtn'), dlg = $('account');
  btn.hidden = false; btn.textContent = preview ? 'הרשימות שלי' : `${user.name} · האזור האישי`;
  btn.onclick = () => { renderAccount(user, app); dlg.showModal(); };
  $('accClose').onclick = () => dlg.close();
  dlg.onclick = (e) => { if (e.target === dlg) dlg.close(); };
}

function initSally(user) {
  const form = $('sallyForm'), field = $('sallyUrl'), open = $('sallyOpen');
  const remove = $('sallyRemove'), status = $('sallyStatus');
  const show = (url) => {
    open.href = url || 'https://app.heysally.co.il/';
    open.textContent = url ? 'פתיחת הרשימה שלי בסאלי' : 'פתיחת סאלי';
    field.value = url;
    remove.hidden = !url;
  };
  const save = async (url) => {
    for (const control of form.elements) control.disabled = true;
    status.className = 'hint';
    status.textContent = 'שומר…';
    try {
      const result = await api('/api/me/sally', { method: 'PUT', body: { url, account: user.name } });
      show(result.url);
      status.textContent = result.url ? 'הקישור נשמר בחשבון שלך.' : 'הקישור הוסר מהחשבון שלך.';
    } catch (error) {
      status.className = 'hint err';
      status.textContent = error.message;
    } finally {
      for (const control of form.elements) control.disabled = false;
    }
  };
  show(user.sallyUrl || '');
  form.onsubmit = (event) => { event.preventDefault(); save(field.value.trim()); };
  remove.onclick = () => save('');
  form.hidden = false;
}

const STATE = { ok: 'פעיל', cooling: 'בהמתנה', disabled: 'נדחה' };

function renderAccount(user, app) {
  const body = $('accBody');
  const again = () => renderAccount(user, app);
  const msg = (text, cls = 'hint') => el('p', { class: cls, role: 'status' }, text);

  // --- saved lists ---
  const lists = ls.get('lists', []);
  const listName = el('input', { type: 'text', placeholder: 'שם לרשימה, למשל: קנייה שבועית', 'aria-label': 'שם הרשימה' });
  const listsSec = el('section', { class: 'sec' }, el('h3', {}, 'רשימות שמורות'),
    el('p', {}, 'שומרים רשימה שחוזרת על עצמה וטוענים אותה בלחיצה.'),
    el('div', { class: 'field-row' }, el('label', { class: 'grow' }, listName),
      el('button', { class: 'btn', onclick: () => {
        const text = app.listText().trim(), name = listName.value.trim();
        if (!text) { listName.placeholder = 'קודם כתוב רשימה בשלב 2'; return; }
        if (!name) { listName.focus(); return; }
        ls.set('lists', [{ name, text, saved: Date.now() }, ...lists.filter((l) => l.name !== name)]); again();
      } }, 'שמור את הרשימה הנוכחית')),
    lists.length ? el('ul', { class: 'rows' }, lists.map((l) => el('li', {},
      el('span', {}, l.name, el('small', {}, `${l.text.split('\n').filter((x) => x.trim()).length} מוצרים`)),
      el('button', { class: 'btn', onclick: () => { app.loadList(l.text); $('account').close(); } }, 'טען'),
      el('button', { class: 'btn quiet', onclick: () => { ls.set('lists', lists.filter((x) => x !== l)); again(); } }, 'מחק'))))
      : msg('עוד אין רשימות שמורות.'));

  // --- remembered products ---
  const matches = Object.entries(app.matches());
  const memSec = el('section', { class: 'sec' }, el('h3', {}, 'המוצרים שלך'),
    el('p', {}, 'כשבחרת מוצר לשורה ברשימה, הוא נבחר אוטומטית גם בפעם הבאה.'),
    matches.length ? el('ul', { class: 'rows' }, matches.map(([k, cands]) => el('li', {},
      el('span', {}, k, el('small', {}, cands.map((c) => c.name).join(' / '))),
      el('button', { class: 'btn quiet', onclick: () => { app.forgetMatch(k); again(); } }, 'שכח'))))
      : msg('עוד לא נשמרו בחירות. הן נשמרות כשמסמנים מוצר בשלב 2.'));

  if (preview) {
    body.replaceChildren(el('a', { href: '/sally.html' }, 'החשבון שלי ורשימת סאלי'), listsSec, memSec, msg('הרשימות והבחירות נשמרות בדפדפן במכשיר הזה.'));
    return;
  }

  // --- Price-IL access ---
  const keyIn = el('input', { type: 'text', placeholder: user.hasKey ? `מפתח שמור: ${user.keyMask}` : 'הדבק כאן את המפתח', autocomplete: 'off', 'aria-label': 'מפתח API אישי' });
  const keyMsg = el('p', { class: 'hint', role: 'status' });
  const saveKey = async (key) => {
    keyMsg.className = 'hint'; keyMsg.textContent = 'בודק מול Price-IL…';
    try { const r = await api('/api/me/key', { method: 'PUT', body: { key } }); Object.assign(user, r.user); again(); }
    catch (e) { keyMsg.className = 'hint err'; keyMsg.textContent = e.message; }
  };
  const srcList = el('ul', { class: 'srcs' }, el('li', {}, el('span', {}, 'טוען…')));
  const usageLine = el('p', { class: 'hint' });
  const keySec = el('section', { class: 'sec' }, el('h3', {}, 'חיבור למחירים'),
    el('p', {}, 'המחירים מגיעים מ־Price-IL. בלי מפתח, כל המשתמשים באתר חולקים 20 בקשות בדקה, ולכן רשימה ארוכה מתעכבת. מפתח אישי חינמי (5,000 בקשות בחודש) נכנס לפעולה רק כשהמכסה המשותפת מלאה. ',
      el('a', { href: 'https://priceil.dev/developers', target: '_blank', rel: 'noopener' }, 'מקבלים מפתח באתר Price-IL'), '.'),
    el('div', { class: 'field-row' }, el('label', { class: 'grow' }, keyIn),
      el('button', { class: 'btn', onclick: () => (keyIn.value.trim() ? saveKey(keyIn.value.trim()) : keyIn.focus()) }, 'שמור מפתח'),
      user.hasKey ? el('button', { class: 'btn quiet', onclick: () => saveKey('') }, 'הסר') : null),
    keyMsg, usageLine,
    el('p', { style: 'margin-top:12px' }, 'סדר המקורות לכל בקשה. מקור מלא או חסום מדולג, והבא בתור נכנס:'), srcList);
  api('/api/me/usage').then(({ usage, pool }) => {
    srcList.replaceChildren(...pool.slots.map((s) => el('li', {},
      el('span', {}, s.label, s.key ? [' ', el('bdi', { dir: 'ltr' }, `(${s.key})`)] : '', el('small', { style: 'display:block;color:var(--ink-2);font-size:14px' },
        `${s.usedInWindow}/${s.limit} בקשות בדקה האחרונה` + (s.note ? ` · ${s.note}` : '') + (s.state === 'cooling' ? ` · חוזר בעוד ${Math.ceil(s.coolSec / 60)} דק׳` : ''))),
      el('span', { class: 'st ' + s.state }, STATE[s.state]))));
    if (usage && typeof usage === 'object') {
      const flat = Object.entries(usage).filter(([, v]) => ['number', 'string'].includes(typeof v)).map(([k, v]) => `${k}: ${v}`).slice(0, 6).join(' · ');
      if (flat) usageLine.textContent = 'שימוש במפתח שלך לפי Price-IL: ' + flat;
    }
  }).catch(() => srcList.replaceChildren(el('li', {}, el('span', { class: 'err' }, 'לא ניתן לטעון את מצב המקורות.'))));

  // --- account ---
  const cur = el('input', { type: 'password', autocomplete: 'current-password' }), next = el('input', { type: 'password', autocomplete: 'new-password' });
  const pwMsg = el('p', { class: 'hint', role: 'status' });
  const accSec = el('section', { class: 'sec' }, el('h3', {}, `החשבון של ${user.name}`),
    el('p', {}, 'הסופרים, הרשימות והבחירות שלך נשמרים בחשבון ומחכים לך בכל מכשיר.'),
    el('div', { class: 'field-row' }, el('label', { class: 'grow' }, 'סיסמה נוכחית', cur), el('label', { class: 'grow' }, 'סיסמה חדשה', next),
      el('button', { class: 'btn quiet', onclick: async () => {
        try { await api('/api/me/password', { method: 'PUT', body: { current: cur.value, next: next.value } }); cur.value = next.value = ''; pwMsg.className = 'hint ok'; pwMsg.textContent = 'הסיסמה הוחלפה.'; }
        catch (e) { pwMsg.className = 'hint err'; pwMsg.textContent = e.message; }
      } }, 'החלף סיסמה')),
    pwMsg,
    el('div', { class: 'field-row', style: 'margin-top:14px' },
      el('button', { class: 'btn', onclick: async () => { await ls.flush(); await api('/api/auth/logout', { method: 'POST' }); location.reload(); } }, 'התנתק'),
      el('button', { class: 'btn quiet danger', onclick: async (e) => {
        if (e.target.dataset.sure !== '1') { e.target.dataset.sure = '1'; e.target.textContent = 'לחץ שוב למחיקה סופית של החשבון והנתונים'; return; }
        await api('/api/me', { method: 'DELETE' }); try { localStorage.removeItem('split:' + user.name.toLowerCase()); } catch {} location.reload();
      } }, 'מחק חשבון')));

  body.replaceChildren(listsSec, memSec, keySec, accSec);
}
