import { connectSally } from './sally-firebase.js';
import { activeSallyItems } from './sally-items.js';
import { identifyDepartments, departments, reviewRows } from './sally-departments.js';
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(console.error);
const byId = id => document.getElementById(id);
const status = byId('status'), editor = byId('editor'), field = byId('url');
const login = byId('login'), logout = byId('logout'), retry = byId('retry');
const initialIntro = byId('identity').textContent;
const listBase = 'https://app.heysally.co.il/list/';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function displayList(id) {
  const link = byId('open');
  field.value = id && uuid.test(id) ? listBase + id : '';
  link.hidden = byId('remove').hidden = !field.value;
  if (field.value) link.href = field.value;
  else link.removeAttribute('href');
}
function notice(message, error = false) {
  status.textContent = message;
  status.className = error ? 'hint err' : 'hint';
}
function failed(message) { notice(message, true); retry.hidden = false; }
retry.onclick = () => location.reload();

async function init() {
  const { authSdk, dbSdk, auth, db } = await connectSally();
  auth.useDeviceLanguage();
  const provider = new authSdk.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const record = user => dbSdk.doc(db, 'sallyLists', user.uid);
  login.onclick = async () => {
    login.disabled = true;
    try { await authSdk.signInWithPopup(auth, provider); }
    catch (err) {
      const message = err.code === 'auth/popup-blocked' ? 'יש לאפשר חלונות קופצים לאתר ולנסות שוב.'
        : err.code === 'auth/popup-closed-by-user' ? 'חלון הכניסה נסגר.' : 'הכניסה נכשלה. נסו שוב.';
      notice(message, true);
    } finally { login.disabled = false; }
  };
  logout.onclick = async () => {
    try { await authSdk.signOut(auth); }
    catch { failed('היציאה נכשלה. נסו שוב.'); }
  };
  let currentId = '';
  const importer = byId('importer'), items = byId('items');
  const identify = byId('identify'), review = byId('review');
  let rows = null, revision = 0;
  function renderReview(focusId) {
    review.replaceChildren();
    review.hidden = !rows;
    byId('aiControls').hidden = !!rows;
    if (!rows) return;
    departments.forEach((name, department) => {
      const group = rows.filter(row => row.department === department);
      if (!group.length) return;
      const title = document.createElement('h2');
      title.textContent = name + ' · ' + group.length;
      review.append(title);
      for (const row of group) {
        const label = document.createElement('label'), select = document.createElement('select');
        label.className = 'review-row';
        label.append(document.createTextNode(row.text), select);
        select.setAttribute('aria-label', 'מחלקה עבור ' + row.text);
        departments.forEach((text, id) => select.add(new Option(text, id, false, id === department)));
        select.onchange = () => {
          row.department = Number(select.value);
          byId('compare').hidden = true;
          renderReview(row.id);
        };
        review.append(label);
        if (row.id === focusId) select.focus();
      }
    });
  }
  function resetReview() {
    revision++;
    rows = null;
    identify.disabled = false;
    byId('source').open = true;
    renderReview();
  }
  identify.onclick = async () => {
    const text = activeSallyItems(items.value);
    if (!text) { notice('הדביקו רשימה עם מוצרים שטרם נקנו.'); return; }
    const lines = text.split('\n');
    if (text.length > 20000 || lines.length > 500) { notice('הזיהוי תומך בעד 500 שורות ו־20,000 תווים בכל רשימה.', true); return; }
    const request = ++revision;
    identify.disabled = true;
    notice('מזהה מחלקות לכל הרשימה…');
    try {
      const result = await identifyDepartments(auth.app, lines);
      if (request !== revision) return;
      rows = result;
      byId('source').open = false;
      byId('compare').hidden = true;
      renderReview();
      const unsure = rows.filter(row => !row.department).length;
      notice(unsure ? 'פריטים לבדיקה: ' + unsure + '. אפשר לבחור להם מחלקה או לשמור כפי שהם.' : 'המחלקות מוכנות לבדיקה ולשמירה.');
    } catch (error) {
      if (request !== revision) return;
      const quota = /429|quota|resource.exhausted/i.test(String(error));
      notice(quota ? 'מכסת הזיהוי הזמינה מוצתה. אפשר לשמור את הרשימה ולנסות בהמשך.' : 'זיהוי המחלקות לא הושלם. אפשר לשמור את הרשימה או לנסות שוב.', true);
    } finally { if (request === revision) identify.disabled = false; }
  };
  function showRecord(data = {}) {
    resetReview();
    currentId = data.listId || '';
    displayList(currentId);
    byId('connection').hidden = editor.hidden;
    byId('connection').open = !currentId;
    importer.hidden = !currentId;
    items.value = data.items || '';
    byId('compare').hidden = !items.value;
    if (items.value && Array.isArray(data.departments) && data.departments.length === items.value.split('\n').length) {
      rows = reviewRows(items.value.split('\n'), data.departments.map((department, id) => ({ id, department })));
      byId('source').open = false;
      renderReview();
    }
  }
  authSdk.onAuthStateChanged(auth, async user => {
    editor.hidden = true;
    showRecord();
    retry.hidden = true;
    login.disabled = false;
    login.hidden = !!user;
    logout.hidden = !user;
    byId('identity').textContent = user ? 'מחובר לחשבון ' + (user.email || user.displayName || 'Google') : initialIntro;
    if (!user) { notice(''); return; }
    notice('טוען את הקישור מהחשבון…');
    try {
      const snapshot = await dbSdk.getDoc(record(user));
      if (auth.currentUser !== user) return;
      editor.hidden = false;
      showRecord(snapshot.data());
      notice(field.value ? '' : 'עדיין לא נשמרה רשימה בחשבון הזה.');
    } catch { if (auth.currentUser === user) failed('טעינת הקישור נכשלה. בדקו את החיבור ונסו שוב.'); }
  });
  async function save(id) {
    const user = auth.currentUser;
    if (!user || editor.hidden) return;
    if (id && id === currentId) { displayList(id); notice('הקישור כבר שמור בחשבון שלך.'); return; }
    for (const control of editor.elements) control.disabled = true;
    try {
      if (id) await dbSdk.setDoc(record(user), { listId: id });
      else await dbSdk.deleteDoc(record(user));
      if (auth.currentUser === user) {
        showRecord({ listId: id });
        notice(id ? 'הקישור נשמר בחשבון שלך.' : 'הקישור הוסר מהחשבון.');
      }
    } catch { if (auth.currentUser === user) notice('השמירה נכשלה. נסו שוב.', true); }
    finally { for (const control of editor.elements) control.disabled = false; }
  }
  editor.onsubmit = event => {
    event.preventDefault();
    const url = field.value.trim();
    const id = url.startsWith(listBase) ? url.slice(listBase.length).replace(/\/$/, '') : '';
    if (!uuid.test(id)) { notice('הדביקו קישור ישיר לרשימה מ־app.heysally.co.il/list/.', true); return; }
    save(id.toLowerCase());
  };
  importer.onsubmit = async event => {
    event.preventDefault();
    const user = auth.currentUser, linked = currentId;
    if (!user || !linked) return;
    const ordered = rows && [...rows].sort((a, b) => a.department - b.department);
    const text = ordered ? ordered.map(row => row.text).join('\n') : activeSallyItems(items.value);
    if (!items.value.trim() || text.length > 20000) {
      notice('הדביקו רשימה מסאלי, עד 20,000 תווים של מוצרים להשוואה.', true);
      return;
    }
    const currentRevision = ++revision;
    const controls = Array.from(importer.elements);
    for (const control of controls) control.disabled = true;
    try {
      await dbSdk.runTransaction(db, async transaction => {
        const ref = record(user);
        const saved = await transaction.get(ref);
        if (saved.data()?.listId !== linked) throw new Error('changed');
        transaction.update(ref, { items: text, departments: ordered ? ordered.map(row => row.department) : dbSdk.deleteField() });
      });
      if (auth.currentUser === user && currentId === linked && currentRevision === revision) {
        items.value = text;
        byId('compare').hidden = !text;
        notice(text ? 'נשמרו ' + text.split('\n').length + ' שורות להשוואה.' : 'כל המוצרים סומנו כנקנו. הרשימה להשוואה ריקה.');
      }
    } catch { if (auth.currentUser === user) failed('השמירה נכשלה. טענו מחדש ובדקו את הרשימה המקושרת.'); }
    finally { for (const control of controls) control.disabled = false; }
  };
  items.oninput = () => { resetReview(); notice(''); byId('compare').hidden = true; };
  byId('remove').onclick = () => save('');
}
init().catch(() => failed('שירות הכניסה אינו זמין כרגע. בדקו את החיבור ונסו שוב.'));
