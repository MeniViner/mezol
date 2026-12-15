import { Component, lazy, Suspense, useEffect, useRef, useState, type FocusEvent, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, useLocation } from 'react-router-dom';
import '@fontsource-variable/heebo';
import './theme.css';
import { AppProvider, createAuth, useApp } from './app';
import { loadRuntimeConfig, type RuntimeConfig } from './runtime';
import { makeApi, type IntegrationSession } from './api';
import { Button, ButtonLink, Notice, Page, TopBar, Navigation, errorMessage } from './ui';

const Lists = lazy(() => import('./lists'));
const Shopping = lazy(() => import('./shopping'));
const Account = lazy(() => import('./account'));

function Routes() {
  const app = useApp();
  const { pathname } = useLocation();
  if (!app.ready) return <Page role="status">פותחים את MeZol…</Page>;

  if (/^\/(account|welcome)(\/|$)/.test(pathname)) return <Account key={app.actorKey} />;
  if (/^\/(compare|plan|review|shop|checkout|transition|summary|history|offline)(\/|$)/.test(pathname)) {
    return <Shopping key={app.actorKey} />;
  }
  if (pathname === '/' || /^\/(list|lists|add|search|scan|product|clarify)(\/|$)/.test(pathname)) {
    return <Lists key={app.actorKey} />;
  }
  return <><TopBar title="העמוד לא נמצא" back="/" /><Page className="stack"><h1>העמוד לא נמצא</h1><ButtonLink to="/">חזרה לבית</ButtonLink></Page></>;
}

class ScreenBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed
      ? <Page className="stack">
          <Notice tone="error">תקלה בפתיחת המסך.</Notice>
          <Button onClick={() => location.reload()}>טעינה מחדש</Button>
          <ButtonLink to="/" tone="secondary">חזרה לבית</ButtonLink>
        </Page>
      : this.props.children;
  }
}

function keepFocusAboveNavigation(event: FocusEvent<HTMLElement>) {
  const { target, currentTarget } = event;
  const navigation = currentTarget.nextElementSibling;
  if (target === currentTarget || !target.matches(':focus-visible') || !navigation?.matches('.bottom-nav')) return;
  requestAnimationFrame(() => {
    if (document.activeElement === target && navigation.isConnected &&
        target.getBoundingClientRect().bottom > navigation.getBoundingClientRect().top) {
      // Tab can leave a partly visible target behind a fixed bar even with scroll padding.
      target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  });
}

function Shell() {
  const { pathname } = useLocation();
  const app = useApp();
  const main = useRef<HTMLElement>(null);
  const lastPath = useRef(pathname);
  useEffect(() => {
    if (lastPath.current === pathname) return;
    lastPath.current = pathname;
    window.scrollTo(0, 0);
    main.current?.focus({ preventScroll: true });
  }, [pathname]);

  return (
    <>
      <a className="skip-link" href="#content">דילוג לתוכן</a>
      <main className="app-main" id="content" tabIndex={-1} ref={main} onFocusCapture={keepFocusAboveNavigation}>
        {app.storageError && app.ready && <Page><Notice tone="error">{errorMessage(app.storageError)}</Notice></Page>}
        <ScreenBoundary key={app.actorKey}>
          <Suspense fallback={<Page role="status">טוענים את המסך…</Page>}><Routes /></Suspense>
        </ScreenBoundary>
      </main>
      <Navigation />
    </>
  );
}

function HostGate({ config, auth }: { config: RuntimeConfig; auth: ReturnType<typeof createAuth> }) {
  const [session, setSession] = useState<IntegrationSession>();
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const origin = config.hostedIntegration!.origin;

  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const value = key.trim();
    if (!/^[A-Za-z0-9_-]{43,128}$/.test(value)) {
      setError('מפתח הבדיקה אינו תקין.');
      return;
    }
    const candidate = { origin, key: value };
    setBusy(true);
    setError('');
    try {
      await makeApi('fixture', async () => null, candidate).catalog({ operation: 'regions' });
      setKey('');
      setSession(candidate);
    } catch {
      setError('החיבור לסביבת הבדיקה לא אושר. בדקו את המפתח ואת כתובת סביבת התצוגה.');
    } finally { setBusy(false); }
  }

  if (session) return <AppProvider config={config} auth={auth} integration={session}><Shell /></AppProvider>;
  return <main className="app-main">
    <Page className="stack">
      <h1>כניסה לסביבת בדיקה</h1>
      <p>הסביבה משתמשת בנתוני דוגמה. הזינו את מפתח הבדיקה שקיבלתם.</p>
      <form className="stack" onSubmit={connect}>
        <label className="stack">מפתח בדיקה
          <input autoComplete="off" autoCapitalize="off" spellCheck={false} type="password" dir="ltr"
            value={key} maxLength={128} onChange={event => setKey(event.target.value)} required />
        </label>
        {error && <Notice tone="error">{error}</Notice>}
        <Button type="submit" disabled={busy || !key.trim()}>{busy ? 'מתחברים…' : 'פתיחת סביבת הבדיקה'}</Button>
      </form>
    </Page>
  </main>;
}

const root = createRoot(document.getElementById('root')!);
root.render(<main className="page" role="status">פותחים את MeZol…</main>);
const config = await loadRuntimeConfig();
let auth: ReturnType<typeof createAuth> = null;
try { auth = createAuth(config); } catch { config.firebase = undefined; }
root.render(<BrowserRouter>
  {config.hostedIntegration
    ? <HostGate config={config} auth={auth} />
    : <AppProvider config={config} auth={auth}><Shell /></AppProvider>}
</BrowserRouter>);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/offline-shell.js').catch(() => {
    // IndexedDB remains available even when the browser declines service-worker installation.
  });
}
