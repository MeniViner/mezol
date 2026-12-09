import { useState, type FormEvent } from 'react';
import { Button, ButtonLink, Money, Notice } from '../ui';
import { householdClient } from '../../../sdk/client.mjs';
import { AccountFrame, ActionRow, Section, ToggleRow, type AccountSession } from './account-session';
import type { AccountServices, ConsentKey, Device, DirectoryStore, NoticeKind, SourceList } from './contracts';
import { useDeviceNotices } from './device-notices';

const permissionLabels: { key: ConsentKey; title: string; detail: string }[] = [
  { key: 'learning', title: 'למידה מתוך קניות', detail: 'הצעות למוצרים שחזרו בקניות סגורות' },
  { key: 'personalization', title: 'התאמה אישית', detail: 'אפשר להציג הצעות המבוססות על הדפוסים שלך' },
  { key: 'location', title: 'מיקום נקודתי', detail: 'לחיפוש סניפים לפי בקשה, ללא מעקב ברקע' },
  { key: 'measurement', title: 'שיפור השירות', detail: 'שמירת מדדים גולמיים על שימוש, בלי שמות מוצרים' },
];
const noticeLabels: Record<NoticeKind, string> = { recurring: 'השלמת מוצרים חוזרים', promotion: 'מבצעים רלוונטיים', 'price-drop': 'ירידת מחיר', household: 'פעילות משק הבית' };
const exportLabels = { lists: 'רשימות שמורות', drafts: 'טיוטות קנייה', preferences: 'הגדרות והעדפות', purchases: 'קניות והיסטוריה' };
const allScopes = Object.keys(exportLabels) as (keyof typeof exportLabels)[];
type LifecycleReview = { stage: string; scope: string; operationId: string | null; localPending: number | null; ownedHouseholds: { id: string; name: string }[]; moreHouseholds: boolean };

type Lifecycle = {
  review(input: { origin: string; device?: Device }): Promise<LifecycleReview>;
  close(input: {
    origin: string; device?: Device; reviewed: LifecycleReview; operationId: string; confirm: string;
    authApiKey: string; authEmulatorHost?: string; discardLocalPending: boolean;
  }): Promise<{ state: 'confirmed' | 'pending'; identityDeleted?: boolean }>;
};

function saveExport(value: unknown) {
  const file = new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' });
  const href = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = href;
  link.download = 'mezol-personal-data.json';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

export function Privacy({ services, session }: { services: AccountServices; session: AccountSession }) {
  const [panel, setPanel] = useState<'export' | 'reset' | 'erase-guest' | 'erase-private' | 'close' | null>(null);
  const [scopes, setScopes] = useState(allScopes);
  const [confirmed, setConfirmed] = useState(false);
  const [closure, setClosure] = useState<LifecycleReview | null>(null);
  const [password, setPassword] = useState('');
  const [discard, setDiscard] = useState(false);
  const profile = session.profile;
  const signed = Boolean(services.identity);

  function selectPanel(next: typeof panel) {
    setPanel(panel === next ? null : next);
    setConfirmed(false);
    setClosure(null);
    setPassword('');
    setDiscard(false);
  }

  async function download() {
    if (scopes.length === 0) return;
    if (signed) {
      const payload = await services.api.read('account', 'export', { scopes: scopes.join(',') }) as { scope: string };
      if (!profile || payload.scope !== profile.scope) throw Object.assign(new Error('identity_changed'), { status: 401 });
      saveExport(payload);
    } else {
      const { library } = await (await services.getGuestLibrary()).read();
      saveExport(Object.fromEntries(scopes.map(key => [key, library[key]])));
    }
    setPanel(null);
  }

  async function householdLifecycle() {
    if (services.hostedFixture || !services.firebase || !services.identity?.uid) throw new Error('firebase_unavailable');
    return householdClient({
      project: services.firebase.project,
      getIdentity: services.firebase.getIdentity,
      emulatorHost: services.firebase.firestoreEmulatorHost,
    })(services.identity.uid) as unknown as Lifecycle;
  }

  async function reviewClosure() {
    const lifecycle = await householdLifecycle();
    const info = await services.api.read('account', 'private-data') as { scope: string; state: string };
    const device = await services.getAccountDevice(info.scope);
    setClosure(await lifecycle.review({ origin: location.origin, device }) as LifecycleReview);
  }

  function closeAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!services.firebase || !closure || !password || !confirmed || !services.reauthenticate) return;
    const operationId = closure.operationId ?? crypto.randomUUID();
    void session.run(async () => {
      const config = services.firebase!;
      await services.reauthenticate!(password);
      setPassword('');
      const lifecycle = await householdLifecycle();
      const device = await services.getAccountDevice(closure.scope);
      const result = await lifecycle.close({ origin: location.origin, device, reviewed: closure, operationId,
        confirm: 'erase-account-and-private-data', authApiKey: config.authApiKey,
        authEmulatorHost: config.authEmulatorHost, discardLocalPending: discard });
      if (result.state === 'confirmed' && result.identityDeleted) {
        await services.signOut?.();
        selectPanel(null);
        session.setNotice('החשבון והמידע הפרטי נמחקו.');
      } else {
        setClosure({ ...closure, operationId });
        session.setNotice('המחיקה התחילה. יש להמשיך את אותה פעולת מחיקה כדי לסיים.');
      }
    });
  }

  return <AccountFrame title="פרטיות ולמידה" back="/account"
    subtitle={signed ? 'מידע פרטי בחשבון' : 'נשמר במכשיר · מצב אורח'}>
    <Section title="בקרות הסכמה"><div className="ac-group">
      {profile ? permissionLabels.map(row => <ToggleRow key={row.key} title={row.title} detail={row.detail}
        checked={profile.profile.consents[row.key]} disabled={session.busy}
        onChange={value => void session.run(() => session.write('consents', { settings: { [row.key]: value } }))} />) :
        !signed && <ActionRow title="למידה והתאמה אישית כבויות באורח" detail="אפשר לשלוט בהסכמות בחשבון" to="/account/sign-in?next=%2Faccount%2Fprivacy" />}
      {profile && <ActionRow title="התראות באפליקציה" detail="בחירת סוגי עדכונים וסף לירידת מחיר" to="/account/notifications" />}
    </div></Section>
    <Section title="מה MeZol למדה עליי"><div className="ac-group">
      {profile?.profile.consents.learning && profile.profile.consents.personalization && !session.record?.queue.length
        ? <ActionRow title="מוצרים שחוזרים בקניות" detail="אפשר לאשר או לדחות הצעות לפני ההוספה" to="/account/suggestions" />
        : <ActionRow title="הלמידה כבויה כרגע" detail="הגדרות והעדפות שבחרת ידנית נשארות זמינות." />}
      <ActionRow title="העדפות שנשמרו במפורש" detail={profile ? `${profile.profile.preferences.length} העדפות` : undefined} to="/account/products" />
    </div></Section>
    <Section title="ניהול המידע שלי"><div className="ac-group">
      <ActionRow title="ייצוא המידע שלי" detail="אפשר לבחור מה ייכלל בקובץ" onClick={() => selectPanel('export')} end={<span aria-hidden="true">↓</span>} />
      {profile && !services.hostedFixture && <ActionRow title="איפוס דפוסים שנלמדו" detail="הרשימות וההעדפות הידניות נשארות" onClick={() => selectPanel('reset')} />}
      {!signed && services.eraseGuestData && <ActionRow title="מחיקת נתוני אורח במכשיר" detail="דורש סקירה ואישור מפורש" onClick={() => selectPanel('erase-guest')} />}
      {profile && !services.hostedFixture && <ActionRow title="מחיקת מידע פרטי" detail="רשימות, טיוטות, העדפות והיסטוריה בחשבון" onClick={() => selectPanel('erase-private')} />}
      {!services.hostedFixture && services.firebase && services.identity?.uid && <ActionRow title="סגירת החשבון" detail="סקירה, אימות מחדש ומחיקת זהות החשבון" onClick={() => selectPanel('close')} />}
    </div></Section>
    {panel === 'export' && <section className="ac-inline-editor" aria-label="בחירת מידע לייצוא">
      <h2>מה לכלול בקובץ?</h2>
      {allScopes.map(key => <label className="ac-check" key={key}>
        <input type="checkbox" checked={scopes.includes(key)} onChange={e => setScopes(current => e.target.checked ? [...current, key] : current.filter(value => value !== key))} />
        {exportLabels[key]}
      </label>)}
      <div className="ac-inline-actions">
        <Button onClick={() => void session.run(download)} disabled={session.busy || scopes.length === 0 || signed && !profile}>ייצוא לקובץ</Button>
        <Button tone="quiet" onClick={() => selectPanel(null)}>ביטול</Button>
      </div>
    </section>}
    {(panel === 'erase-guest' || !services.hostedFixture && (panel === 'reset' || panel === 'erase-private')) && <section className="ac-inline-editor" aria-label="סקירה לפני שינוי מידע">
      <h2>{panel === 'reset' ? 'איפוס דפוסי קנייה' : panel === 'erase-guest' ? 'מחיקת נתוני אורח' : 'מחיקת מידע פרטי בחשבון'}</h2>
      <p>{panel === 'reset' ? 'הצעות ודפוסים שנאספו יאופסו. רשימות והעדפות ידניות יישארו.' :
        panel === 'erase-guest' ? 'הרשימות, הטיוטות והקניות במרחב האורח יימחקו מהמכשיר הזה.' :
        'המידע הפרטי בחשבון יימחק. חשבון הכניסה ורשומות משותפות של משקי בית נשארים.'}</p>
      <label className="ac-check"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />אני מאשר/ת את הפעולה</label>
      <div className="ac-inline-actions">
        <Button tone="danger" disabled={!confirmed || session.busy} onClick={() => void session.run(async () => {
          if (panel === 'reset') await session.write('reset-learning', {});
          if (panel === 'erase-guest' && services.eraseGuestData) {
            await services.eraseGuestData();
            session.setNotice('נתוני האורח נמחקו מהמכשיר.');
          }
          if (panel === 'erase-private' && profile) {
            const device = await services.getAccountDevice(profile.scope);
            if (await device.pendingCount()) throw Object.assign(new Error('pending_work'), { code: 'pending_work' });
            await services.api.erasePrivateData({ confirm: 'erase-private-shopping-data', scope: profile.scope });
            await device.eraseLocal({ confirmScope: profile.scope });
            await services.signOut?.();
          }
          selectPanel(null);
        })}>{panel === 'reset' ? 'איפוס' : 'מחיקה'}</Button>
        <Button tone="quiet" onClick={() => selectPanel(null)}>ביטול</Button>
      </div>
    </section>}
    {!services.hostedFixture && panel === 'close' && <section className="ac-inline-editor" aria-label="סקירת סגירת חשבון">
      <h2>סקירת סגירת חשבון</h2>
      {!closure ? <Button tone="secondary" onClick={() => void session.run(reviewClosure)} disabled={session.busy}>בדיקת היקף המחיקה</Button> :
        <form className="ac-form" onSubmit={closeAccount}>
          <p>המחיקה כוללת את זהות החשבון, רשימות, העדפות והיסטוריה פרטיים. רשומות משותפות נשארות.</p>
          {(closure.ownedHouseholds.length > 0 || closure.moreHouseholds) && <Notice tone="warning">
            העבירו את הבעלות על משקי הבית לפני הסגירה.
            <ul>{closure.ownedHouseholds.map(home => <li key={home.id}>{home.name}</li>)}</ul>
            <ButtonLink to="/account/household" tone="secondary">ניהול משקי בית</ButtonLink>
          </Notice>}
          {Boolean(closure.localPending) && <label className="ac-check"><input type="checkbox" checked={discard} onChange={e => setDiscard(e.target.checked)} />מחיקת שינויים שטרם סונכרנו מהמכשיר</label>}
          <label>סיסמת החשבון לאימות מחדש<input type="password" autoComplete="current-password" dir="ltr" required value={password} onChange={e => setPassword(e.target.value)} /></label>
          <label className="ac-check"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />אני מאשר/ת לסגור את החשבון ולמחוק מידע פרטי</label>
          <Button tone="danger" type="submit" disabled={!confirmed || session.busy || closure.ownedHouseholds.length > 0 || closure.moreHouseholds || Boolean(closure.localPending) && !discard}>
            {closure.operationId ? 'המשך סגירת החשבון' : 'סגירת החשבון'}
          </Button>
        </form>}
      <Button tone="quiet" onClick={() => selectPanel(null)}>ביטול</Button>
    </section>}
  </AccountFrame>;
}

export function Notifications({ services, session }: { services: AccountServices; session: AccountSession }) {
  const saved = session.profile?.profile.notifications;
  const [drop, setDrop] = useState<number | null>(null);
  const [draft, setDraft] = useState<NoticeKind[] | null>(null);
  const kinds = draft ?? saved?.kinds ?? [];
  const device = useDeviceNotices(session.profile?.scope, session.record?.queue.length ? [] : saved?.kinds ?? []);
  return <AccountFrame title="התראות באפליקציה" back="/account/privacy">
    {!services.identity ? <ButtonLink to="/account/sign-in?next=%2Faccount%2Fnotifications">התחברות לניהול התראות</ButtonLink> :
      <form className="ac-form" onSubmit={e => {
        e.preventDefault();
        void session.run(async () => {
          await session.write('notifications', { settings: { kinds, minDropCents: Math.round((drop ?? (saved?.minDropCents ?? 0) / 100) * 100) } });
          setDraft(null);
          setDrop(null);
        });
      }}>
        <Section title="התראות שרוצים לקבל" description="עדכונים מופיעים בזמן שימוש באפליקציה כשיש מידע מתאים.">
          <div className="ac-group">
            {(Object.keys(noticeLabels) as NoticeKind[]).map(kind => <ToggleRow key={kind} title={noticeLabels[kind]}
              checked={kinds.includes(kind)} disabled={!saved || session.busy}
              onChange={value => setDraft(value ? [...kinds, kind] : kinds.filter(key => key !== kind))} />)}
          </div>
        </Section>
        <label>סף ירידת מחיר בשקלים<input type="number" min={0} max={10000000} step="0.01" dir="ltr"
          value={drop ?? (saved?.minDropCents ?? 0) / 100} onChange={e => setDrop(Number(e.target.value))} disabled={!kinds.includes('price-drop')} /></label>
        <Button type="submit" disabled={!saved || session.busy}>שמירת הגדרות</Button>
      </form>}
    {services.identity && device.supported && <Section title="התראות במכשיר">
      <p className="ac-description">אפשר לקבל התראה על תוצאות בדיקה שביקשת בזמן השימוש באפליקציה.</p>
      <Button tone="secondary" disabled={!saved} aria-pressed={device.allowed} onClick={() => void device.toggle()}>
        {device.allowed ? 'כיבוי התראות במכשיר' : 'הפעלת התראות במכשיר'}
      </Button>
      {device.error && <Notice tone="warning">{device.error}</Notice>}
    </Section>}
    <ForegroundOffers services={services} session={session} deliver={device.deliver} />
  </AccountFrame>;
}

type OfferLine = { id: string; name: string; unit: string; productId: string | null };
type OfferCandidate = {
  candidateId: string; kind: 'promotion' | 'price-drop'; sourceTimestamp: string;
  currentUnitCents?: number; priorUnitCents?: number; estimatedOfferCents?: number; shelfCents?: number; expiresAt?: string;
};
type OfferResult = {
  scope: string;
  state: 'disabled' | 'not_relevant' | 'source_unavailable' | 'review_release' | 'price_unavailable' | 'history_unavailable' | 'checked';
  candidates: OfferCandidate[];
};

function ForegroundOffers({ services, session, deliver }: {
  services: AccountServices; session: AccountSession; deliver: (candidates: OfferCandidate[]) => Promise<void>;
}) {
  const [lists, setLists] = useState<SourceList[]>([]);
  const [stores, setStores] = useState<DirectoryStore[]>([]);
  const [items, setItems] = useState<OfferLine[]>([]);
  const [result, setResult] = useState<OfferResult | null>(null);
  const [ready, setReady] = useState(false);
  const [list, setList] = useState('');
  const [item, setItem] = useState('');
  const [store, setStore] = useState('');
  const [release, setRelease] = useState('');
  const profile = session.profile;
  const permitted = Boolean(profile?.profile.notifications.kinds.some(kind => kind === 'promotion' || kind === 'price-drop') && !session.record?.queue.length);
  if (!permitted) return null;

  async function load() {
    const [library, directory] = await Promise.all([
      services.api.read('lists', 'index') as Promise<{ lists: SourceList[] }>,
      services.api.catalog({ operation: 'stores', regions: [services.region], limit: 100 }) as Promise<{ stores: DirectoryStore[]; release_id: string }>,
    ]);
    setLists(library.lists.filter(row => !row.archived));
    setStores(directory.stores.filter(row => row.id && !profile?.profile.stores.some(preference => preference.storeId === row.id && preference.role === 'excluded')));
    setRelease(directory.release_id);
    setStore(''); setList(''); setItem(''); setItems([]); setResult(null); setReady(true);
  }

  function chooseList(id: string) {
    setList(id); setItem(''); setItems([]); setResult(null);
    if (!id) return;
    void session.run(async () => {
      const data = await services.api.read('lists', 'list', { id }) as { items: OfferLine[] };
      setItems(data.items.filter(row => row.productId && ['package', 'g', 'kg'].includes(row.unit)));
    });
  }

  function check(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!profile || !ready || !list || !item || !store || !release) return;
    setResult(null);
    void session.run(async () => {
      const data = await services.api.mutate('account', 'check-offers', {
        scope: profile.scope, listId: list, itemId: item, region: services.region, storeId: store, releaseId: release,
      }) as OfferResult;
      if (data.scope !== profile.scope) throw Object.assign(new Error('identity_changed'), { status: 401 });
      setResult(data);
      if (data.state === 'checked') void deliver(data.candidates).catch(() => {});
    });
  }

  const stateMessages: Record<OfferResult['state'], string> = {
    disabled: 'צריך לאשר התראות מחיר או מבצע כדי לבדוק.',
    not_relevant: 'המוצר או הסניף אינם מתאימים לבדיקה.',
    source_unavailable: 'מקור המחירים אינו זמין כרגע.',
    review_release: 'המחירון השתנה. צריך לטעון מחדש את הסניפים ולבדוק שוב.',
    price_unavailable: 'אין מחיר עדכני שאפשר להציג בבדיקה הזאת.',
    history_unavailable: 'היסטוריית המחיר אינה זמינה להשוואה.',
    checked: 'אין הצעה מאומתת שתואמת את ההגדרות כרגע.',
  };

  return <Section title="בדיקת הצעות ברשימה">
    <p className="ac-description">הבדיקה מבוססת על מוצר שנבחר ברשימה ועל מחירון הסניף. היא זמינה בזמן שימוש באפליקציה.</p>
    {!services.region ? <ButtonLink tone="secondary" to="/account/stores">בחירת אזור קנייה</ButtonLink> : <>
      <Button tone="secondary" onClick={() => void session.run(load)} disabled={session.busy}>{ready ? 'רענון רשימות וסניפים' : 'בחירת פריט לבדיקה'}</Button>
      {ready && <form className="ac-form ac-inline-editor" onSubmit={check}>
        <label>רשימה פרטית<select required value={list} onChange={e => chooseList(e.target.value)} disabled={session.busy}>
          <option value="">בחירה</option>{lists.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select></label>
        <label>מוצר מדויק<select required value={item} onChange={e => { setItem(e.target.value); setResult(null); }}>
          <option value="">בחירה</option>{items.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select></label>
        {list && !items.length && !session.busy && <p>הרשימה אינה כוללת מוצרים מדויקים שאפשר לבדוק.</p>}
        <label>סניף<select required value={store} onChange={e => { setStore(e.target.value); setResult(null); }}>
          <option value="">בחירה</option>{stores.map(row => <option key={row.id} value={row.id}>{row.name ?? row.id}</option>)}
        </select></label>
        <Button type="submit" disabled={!list || !item || !store || session.busy}>בדיקת מחיר ומבצעים</Button>
      </form>}
    </>}
    {result && <>
      {(result.state !== 'checked' || !result.candidates.length) && <Notice tone="info">{stateMessages[result.state]}</Notice>}
      {result.candidates.length > 0 && <div className="ac-group">
        {result.candidates.map(row => <div className="ac-row" key={row.candidateId}>
          <div className="ac-row-copy">
            {row.kind === 'promotion' ? <>
              <strong>הצעת מבצע משוערת <Money cents={row.estimatedOfferCents} /></strong>
              <small>מחיר מדף לכמות שנבחרה <Money cents={row.shelfCents} /></small>
              {row.expiresAt && <small>בתוקף עד <time dateTime={row.expiresAt}>{new Date(row.expiresAt).toLocaleString('he-IL')}</time></small>}
            </> : <>
              <strong>ירידת מחיר ליחידה <Money cents={row.currentUnitCents} /></strong>
              <small>מחיר קודם <Money cents={row.priorUnitCents} /></small>
            </>}
            <small>מקור מתאריך <time dateTime={row.sourceTimestamp}>{new Date(row.sourceTimestamp).toLocaleDateString('he-IL')}</time></small>
          </div>
          <button className="ac-text-button" disabled={session.busy} onClick={() => void session.run(async () => {
            await session.write('dismiss-notice', { candidateId: row.candidateId });
            setResult({ ...result, candidates: result.candidates.filter(candidate => candidate.candidateId !== row.candidateId) });
          })}>הסתרה</button>
        </div>)}
      </div>}
    </>}
  </Section>;
}
