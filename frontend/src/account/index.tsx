import { useMemo, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useApp } from '../app';
import type { ServingRequest } from '../api';
import { Button, ButtonLink, Notice } from '../ui';
import { AccountFrame, ActionRow, Section, SessionStatus, ToggleRow, useAccountSession, type AccountSession } from './account-session';
import { Migrate, SignIn, Welcome } from './access';
import { Household } from './household';
import { Preferences, StoreSettings, Suggestions } from './personalization';
import { Notifications, Privacy } from './privacy';
import type { AccountServices, GuestSdk } from './contracts';
import './account.css';

function accountUnavailable() {
  return Object.assign(new Error('Local storage is unavailable'), { status: 507 });
}

export default function AccountFeature() {
  const app = useApp();
  const hostedFixture = app.hostedFixture;
  const { pathname } = useLocation();
  const latest = useRef(app);
  latest.current = app;
  const firebase = useMemo((): AccountServices['firebase'] => {
    if (!app.firebase) return undefined;
    const config = app.firebase;
    return {
      project: config.projectId, authApiKey: config.apiKey,
      authEmulatorHost: config.authEmulator ? new URL(config.authEmulator).host.replace('localhost:', '127.0.0.1:') : undefined,
      firestoreEmulatorHost: config.firestoreEmulator?.replace('localhost:', '127.0.0.1:'),
      async getIdentity() {
        const current = latest.current.identity;
        if (!current) return null;
        const idToken = await current.getIdToken();
        return latest.current.identity === current ? { uid: current.uid, idToken } : null;
      },
    };
  }, [app.firebase]);
  const api = useMemo((): AccountServices['api'] => ({
    catalog: payload => app.api.catalog(payload as ServingRequest),
    read: (domain, action, query) => domain === 'account'
      ? app.api.read('account', action as 'profile' | 'suggestions' | 'export' | 'planning-context' | 'guest-history' | 'private-data', query)
      : app.api.read('lists', action as 'index' | 'list' | 'draft', query),
    mutate: (_domain, action, body) => app.api.mutate('account', action, body),
    erasePrivateData: input => app.api.erasePrivateData(input),
  }), [app.api]);
  const identity = useMemo((): AccountServices['identity'] => app.identity && ({
    uid: app.identity.uid, name: app.identity.displayName || app.identity.email || 'חשבון אישי', kind: 'firebase',
  }), [app.identity]);
  const services: AccountServices = {
    api, identity, firebase, scope: app.scope, hostedFixture,
    region: app.regions[0] ?? '', setRegion: region => app.setRegions(region ? [region] : []),
    signIn: app.firebase ? async ({ account, password, register }) => {
      if (register && hostedFixture) throw Object.assign(new Error('registration_unavailable'), { status: 403 });
      if (register) await app.signUp(account, password);
      else await app.signIn(account, password);
    } : undefined,
    signOut: app.signOut,
    reauthenticate: app.reauthenticate,
    eraseGuestData: app.eraseGuestData,
    refreshLibrary: app.refreshLibrary,
    async getGuestLibrary() {
      if (!latest.current.library) throw accountUnavailable();
      return latest.current.library as unknown as GuestSdk;
    },
    async getAccountDevice(scope) {
      const current = latest.current;
      if (!current.offline || !current.identity) throw accountUnavailable();
      if (current.scope !== scope) {
        const owner = await current.api.read<{ scope: string }>('account', 'private-data');
        if (owner.scope !== scope || latest.current.identity !== current.identity) throw accountUnavailable();
      }
      return current.offline.activate(scope);
    },
  };
  const session = useAccountSession(services);
  const props = { services, session };
  const route = pathname.replace(/\/$/, '');
  const frame = route === '/welcome' ? <Welcome services={services} /> :
    route === '/account/sign-in' ? <SignIn services={services} /> :
    route === '/account/migrate' ? <Migrate {...props} /> :
    route === '/account/products' ? <Preferences {...props} /> :
    route === '/account/stores' ? <StoreSettings {...props} /> :
    route === '/account/privacy' ? <Privacy {...props} /> :
    route === '/account/notifications' ? <Notifications {...props} /> :
    route === '/account/suggestions' ? <Suggestions {...props} /> :
    route === '/account/household' ? <Household {...props} /> :
    route === '/account' ? <AccountHome {...props} theme={app.theme} setTheme={app.setTheme} /> :
    <AccountFrame title="העמוד לא נמצא" back="/account"><ButtonLink to="/account">חזרה לאישי</ButtonLink></AccountFrame>;
  const showStatus = route !== '/welcome' && route !== '/account/sign-in';
  return <>{frame}{showStatus && services.identity && !services.scope && app.storageError &&
    <div className="ac-status-page page"><Notice tone="warning">אימות החשבון טרם הושלם. הרשומות המקומיות עדיין זמינות במכשיר.
      <Button tone="quiet" onClick={() => location.reload()}>טעינה מחדש</Button>
    </Notice></div>}
    {showStatus && (session.error || session.notice || session.busy || session.record?.queue.length) ?
      <div className="ac-status-page page" aria-live="polite"><SessionStatus session={session} /></div> : null}</>;
}

function AccountHome({ services, session, theme, setTheme }: {
  services: AccountServices; session: AccountSession; theme: 'system' | 'light' | 'dark';
  setTheme: (theme: 'system' | 'light' | 'dark') => void;
}) {
  const profile = session.profile?.profile;
  const consent = Boolean(profile?.consents.learning && profile.consents.personalization);
  return <AccountFrame title="אישי">
    <div className="ac-intro ac-account-intro">
      <h2>{services.identity ? 'החשבון שלי' : 'שימוש כאורח'}</h2>
      <p>{services.identity ? <bdi>{services.identity.name}</bdi> : 'הרשימות והקניות נשמרות במכשיר זה בלבד.'}</p>
      {services.identity ? <div className="ac-inline-actions">
        <ButtonLink tone="secondary" to="/account/migrate">חיבור נתוני המכשיר</ButtonLink>
        <Button tone="quiet" onClick={() => void session.run(async () => { await services.signOut?.(); })}>יציאה מהחשבון</Button>
      </div> : services.signIn ? <ButtonLink tone="secondary" className="ac-connect" to="/account/sign-in">{services.hostedFixture ? 'התחברות לחשבון בדיקה' : 'התחברות או יצירת חשבון'}</ButtonLink> :
        <p className="ac-status">התחברות לחשבון אינה זמינה בסביבה הזו.</p>}
    </div>
    <Section title="קנייה והעדפות" quiet><div className="ac-group">
      <ActionRow title="הסופרים שלי" detail={profile ? `${profile.stores.length} סניפים שמורים` : 'בחירת אזור וסניפים'} to="/account/stores" />
      <ActionRow title="המוצרים שלי ואילוצים" detail={profile ? `${profile.preferences.length} העדפות שמורות` : 'העדפות בחשבון'} to="/account/products" />
      <ActionRow title="מועדוני לקוחות" detail={profile?.memberships.length ? `${profile.memberships.length} מועדונים` : 'לא הוגדרו מועדונים'} to="/account/stores" />
    </div></Section>
    {!services.hostedFixture && <Section title="שיתוף" quiet><div className="ac-group">
      <ActionRow title="משק בית וסנכרון" detail={services.identity ? 'הרשאות, רשימות וקניות משותפות' : 'מרחב פרטי · ללא שיתוף פעיל'} to="/account/household" />
    </div></Section>}
    <Section title="למידה ופרטיות" quiet><div className="ac-group">
      {profile ? <ToggleRow title="הצעות בהסכמה" detail="הצעת מוצרים חוזרים ללא שינוי אוטומטי"
        checked={consent} disabled={session.busy}
        onChange={value => void session.run(() => session.write('consents', { settings: { learning: value, personalization: value } }))} />
        : <ToggleRow title="הצעות בהסכמה" detail="הצעות מותאמות כבויות" checked={false} disabled onChange={() => undefined} />}
      <ActionRow title="ייצוא וניהול מידע" detail="שמירה מקומית או מחיקת נתונים" to="/account/privacy" />
    </div></Section>
    <Section title="פעולות נוספות" quiet><div className="ac-group">
      <ActionRow title="היסטוריית קניות" detail="קניות קודמות ושחזור לרשימה" to="/history" />
    <label className="ac-row">
      <span className="ac-row-copy"><strong>ערכת צבעים</strong></span>
      <select value={theme} onChange={event => setTheme(event.target.value as typeof theme)}>
        <option value="system">לפי המכשיר</option><option value="light">בהירה</option><option value="dark">כהה</option>
      </select>
    </label></div></Section>
    {!services.identity && <ButtonLink to="/welcome" tone="quiet">מסך התחלה</ButtonLink>}
  </AccountFrame>;
}
