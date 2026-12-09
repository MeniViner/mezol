import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Button, ButtonLink, Icon, Notice } from '../ui';
import { itemToWire, type Need } from '../library';
import { AccountFrame, ActionRow, Section, type AccountSession } from './account-session';
import { accountError, type AccountServices, type GuestLibrarySnapshot, type MigrationReview, type MigrationSelection, type SourceList } from './contracts';

export function Welcome({ services }: { services: AccountServices }) {
  return <div className="ac-welcome">
    <header className="ac-welcome-head"><strong dir="ltr">MeZol</strong><span className="ac-tag ac-tag-warm">התחלה כאורח</span></header>
    <div className="ac-welcome-intro">
      <h1>קניות חכמות, בלי להתאמץ</h1>
      <p>אפשר להכין רשימה, לסרוק מוצרים ולהשוות סלים מיד, בלי לפתוח חשבון ובלי לשתף מיקום. הנתונים שלך נשמרים במכשיר.</p>
      <ButtonLink to="/">להכין רשימת קניות</ButtonLink>
    </div>
    <Section title="אפשר גם להתחיל מ־" quiet>
      <div className="ac-group">
        <ActionRow to="/search" title="לבדוק מחיר של מוצר" detail="חיפוש או ברקוד · המצלמה נפתחת לפי בקשה" icon="barcode_scanner" />
        {!services.hostedFixture && (services.firebase || services.identity) && <ActionRow to="/account/household" title="להצטרף למשק בית" detail="חיבור לרשימה משותפת בחשבון" icon="group_add" />}
      </div>
    </Section>
    <footer className="ac-welcome-footer">
      <div className="ac-row">
        <span className="ac-row-icon"><Icon name="shield" /></span>
        <div className="ac-row-copy"><strong>שליטה בפרטיות כברירת מחדל</strong><small>מיקום מדויק לא נאסף ברקע. הצעות מותאמות זמינות לאחר אישור בהגדרות.</small></div>
      </div>
      <Link className="ac-text-button" to="/">המשך ללא הרשמה</Link>
    </footer>
  </div>;
}

function safeNext(raw: string | null) {
  return raw && /^\/(?:account(?:\/[a-z-]+)?|history|search|shop)(?:\?[a-zA-Z0-9_=&%.-]*)?$/.test(raw) ? raw : '/account';
}

export function SignIn({ services }: { services: AccountServices }) {
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  const navigate = useNavigate();
  const [register, setRegister] = useState(false);
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!services.signIn || busy) return;
    setBusy(true);
    setError('');
    try {
      await services.signIn({ account: account.trim(), password, register });
      setPassword('');
      let local: GuestLibrarySnapshot['library'] | undefined;
      try {
        local = (await (await services.getGuestLibrary()).read()).library;
      } catch {
        // Authentication already succeeded. The migration can be opened separately.
      }
      const hasData = local && [local.lists, local.drafts, local.purchases, local.preferences].some(rows => rows.length > 0);
      navigate(hasData ? '/account/migrate?next=' + encodeURIComponent(next) : next, { replace: true });
    } catch (failure) {
      const code = (failure as { code?: string }).code;
      setError(code === 'auth/email-already-in-use'
        ? 'כבר קיים חשבון לכתובת הזו. אפשר לעבור להתחברות.'
        : code === 'auth/invalid-credential'
          ? 'כתובת הדוא״ל או הסיסמה אינן תואמות.'
          : accountError(failure));
    } finally {
      setBusy(false);
    }
  }

  return <AccountFrame title={services.hostedFixture ? 'התחברות לחשבון בדיקה' : 'התחברות או יצירת חשבון'} back="/account">
    <div className="ac-intro"><h2>{register ? 'יצירת חשבון' : 'התחברות לחשבון'}</h2>
      <p>{services.hostedFixture ? 'הכניסה בסביבת הבדיקה זמינה לחשבונות שקיבלו גישה.' : 'חשבון מאפשר לסנכרן את הרשימות בין מכשירים ולהצטרף למשק בית. אפשר להמשיך בקנייה גם כאורח.'}</p>
    </div>
    {services.identity ? <ButtonLink to={next}>המשך לחשבון שלך</ButtonLink> : services.signIn ? <>
      <form className="ac-form" onSubmit={submit}>
        <label>דוא״ל<input type="email" dir="ltr" autoComplete="email" required value={account} onChange={e => setAccount(e.target.value)} /></label>
        <label>סיסמה<input type="password" dir="ltr" autoComplete={register ? 'new-password' : 'current-password'} minLength={register ? 6 : undefined} required value={password} onChange={e => setPassword(e.target.value)} /></label>
        {error && <Notice tone="error">{error}</Notice>}
        <Button type="submit" disabled={busy}>{busy ? 'מתחברים…' : register ? 'יצירת חשבון' : 'התחברות'}</Button>
      </form>
      {!services.hostedFixture && <button className="ac-text-button" type="button" onClick={() => { setRegister(!register); setError(''); }}>{register ? 'יש לי חשבון' : 'יצירת חשבון חדש'}</button>}
    </> : <Notice tone="info">שירות החשבון עדיין אינו מחובר בסביבה הזו.</Notice>}
    <Link className="ac-text-button ac-centered" to="/">המשך כאורח</Link>
  </AccountFrame>;
}

const migrationCollections = [
  ['lists', 'listIds', 'רשימות שמורות'],
  ['drafts', 'draftIds', 'טיוטות קנייה'],
  ['purchases', 'purchaseIds', 'קניות שדווחו במכשיר'],
  ['preferences', 'preferenceIds', 'העדפות'],
] as const;

export function Migrate({ services, session }: { services: AccountServices; session: AccountSession }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  const [source, setSource] = useState<GuestLibrarySnapshot['library']>();
  const [destination, setDestination] = useState<SourceList[]>([]);
  const [review, setReview] = useState<MigrationReview | null>(null);
  const [pending, setPending] = useState(false);
  const [selection, setSelection] = useState<MigrationSelection>({ listIds: [], draftIds: [], purchaseIds: [], preferenceIds: [], activateDraft: false });
  const [status, setStatus] = useState('');
  const [initialized, setInitialized] = useState(false);
  const [committed, setCommitted] = useState(false);
  const profile = session.profile;
  const servicesLatest = useState(() => ({ current: services }))[0];
  servicesLatest.current = services;

  useEffect(() => {
    if (!profile) return;
    let active = true;
    void (async () => {
      try {
        const current = servicesLatest.current;
        const guest = await current.getGuestLibrary();
        const [data, saved, dest] = await Promise.all([guest.read(), guest.pending(), current.api.read('lists', 'index')]);
        if (!active) return;
        setSource(data.library);
        setDestination((dest as { lists: SourceList[] }).lists);
        if (saved) {
          if (saved.preview.targetScope === profile.scope) {
            setReview(saved.preview);
            setPending(saved.attempted && !saved.ack);
            setCommitted(Boolean(saved.ack));
            setSelection(saved.preview.selection);
          } else if (saved.attempted && !saved.ack) {
            setStatus('יש העברה שממתינה לאישור בחשבון היעד המקורי. צריך להתחבר אליו כדי להשלים אותה.');
          }
        }
      } catch (failed) {
        if (active) setStatus(accountError(failed));
      } finally {
        if (active) setInitialized(true);
      }
    })();
    return () => { active = false; };
  }, [profile?.scope]);

  const total = source ? migrationCollections.reduce((sum, [key]) => sum + source[key].length, 0) : 0;
  const count = migrationCollections.reduce((sum, [, key]) => sum + selection[key].length, 0);

  function toggle(key: typeof migrationCollections[number][1], id: string, value: boolean) {
    setSelection(current => ({
      ...current,
      [key]: value ? [...current[key], id] : current[key].filter(item => item !== id),
      ...(key === 'draftIds' && !value && source?.activeDraftId === id && { activateDraft: false }),
    }));
  }
  async function loadReview() {
    if (!profile || count === 0 || count > 50) return;
    const guest = await services.getGuestLibrary();
    const verified = await services.api.read('account', 'profile') as typeof profile;
    if (verified.scope !== profile.scope) throw Object.assign(new Error('identity_changed'), { status: 401 });
    setReview(await guest.review(verified, selection));
  }
  async function confirm() {
    if (!review || !profile || review.targetScope !== profile.scope) return;
    const guest = await services.getGuestLibrary();
    try {
      await guest.confirm(review, request => {
        const lists = (request.lists as { id: string; name: string; items: Need[] }[])
          .map(row => ({ ...row, items: row.items.map(itemToWire) }));
        const drafts = (request.drafts as { id: string; items: Need[] }[])
          .map(row => ({ ...row, items: row.items.map(itemToWire) }));
        return services.api.mutate('account', 'import-guest', { ...request, lists, drafts });
      });
    } catch (failed) {
      const state = await guest.pending();
      if (!state) { setReview(null); setPending(false); }
      else setPending(Boolean(state.attempted && !state.ack));
      throw failed;
    }
    setCommitted(true);
    setPending(false);
    await services.refreshLibrary?.();
  }

  return <AccountFrame title="חיבור נתוני המכשיר לחשבון" back={next}
    subtitle="סקירה לפני שמירה">
    {!services.identity && <ButtonLink to="/account/sign-in?next=%2Faccount%2Fmigrate">התחברות לחשבון</ButtonLink>}
    {status && <Notice tone="warning">{status}</Notice>}
    {profile && !initialized && <Notice tone="info">בודקים את הרשומות במכשיר ובחשבון…</Notice>}
    {committed ? <>
      <Notice tone="success">הנתונים שנבחרו נשמרו בחשבון. העותקים במכשיר נשארו זמינים לאורח.</Notice>
      <ButtonLink to={next}>המשך לחשבון</ButtonLink>
    </> : source && <>
      <div className="ac-intro"><h2>{total ? `מצאנו ${total} רשומות במכשיר` : 'אין רשומות להעברה'}</h2>
        <p>אפשר לבחור מה להעביר לחשבון ומה להשאיר במכשיר. חשבון יעד <bdi>{services.identity?.name}</bdi>.</p>
      </div>
      {total > 0 && !review && migrationCollections.map(([kind, key, title]) => source[kind].length > 0 && <Section key={kind} title={title}>
        <div className="ac-group">
          {source[kind].map((item, index) => {
            const row = item as { id: string; name?: string; value?: string; items?: unknown[]; receipts?: unknown[] };
            const duplicate = kind === 'lists' && destination.some(list => !list.archived && list.name === row.name);
            return <label key={row.id} className="ac-row">
              <span className="ac-row-copy"><strong>{row.name ?? row.value ?? (kind === 'drafts' && row.id === source.activeDraftId ? 'קנייה שבועית' : `${title} ${index + 1}`)}</strong>
                {row.items && <small>{row.items.length} צרכים</small>}
                {duplicate && <small>בחשבון יש רשימה בשם הזה. הרשימה מהמכשיר תישמר בנפרד.</small>}</span>
              <input type="checkbox" checked={selection[key].includes(row.id)} onChange={e => toggle(key, row.id, e.target.checked)} />
            </label>;
          })}
        </div>
      </Section>)}
      {source.activeDraftId && selection.draftIds.includes(source.activeDraftId) && !review && <label className="ac-row">
        <span className="ac-row-copy"><strong>להפעיל בחשבון את הטיוטה הפעילה במכשיר</strong></span>
        <input type="checkbox" checked={selection.activateDraft} onChange={e => setSelection(current => ({ ...current, activateDraft: e.target.checked }))} />
      </label>}
      {review && <div className="ac-group">
        <ActionRow title="סקירת הרשומות שנבחרו" detail={`${count} רשומות יועתקו לחשבון. ייתכן שצריך לבחור מחדש אריזות ומוצרים ברשימות.`} />
        {migrationCollections.map(([, key, label]) => review.selection[key].length > 0 &&
          <ActionRow key={key} title={label} detail={`${review.selection[key].length} רשומות להעברה`} />)}
      </div>}
      {pending && <Notice tone="warning">העברה קודמת ממתינה לאישור. ניסיון חוזר ימשיך את אותה הפעולה.</Notice>}
      {total > 0 && <div className="ac-actions">
        <Button onClick={() => void session.run(review ? confirm : loadReview)} disabled={session.busy || pending && !review || !review && (count < 1 || count > 50)}>
          {review ? (pending ? 'בדיקת העברה קודמת' : 'שמירה בחשבון') : 'סקירת העברה'}
        </Button>
        {review && !pending && <Button tone="quiet" onClick={() => setReview(null)}>חזרה לבחירת רשומות</Button>}
        {count > 50 && <Notice tone="warning">אפשר להעביר עד 50 רשומות בפעולה אחת.</Notice>}
      </div>}
      <button className="ac-text-button ac-centered" type="button" onClick={() => navigate(next)}>לא עכשיו</button>
    </>}
  </AccountFrame>;
}
