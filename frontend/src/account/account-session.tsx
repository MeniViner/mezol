import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Icon, Notice, Page, TopBar } from '../ui';
import { offlineAccount } from '../../../sdk/client.mjs';
import { accountError, type AccountAction, type AccountServices, type Profile, type QueueState } from './contracts';

type Input = Record<string, unknown>;
type AccountQueue = {
  read(): Promise<QueueState<Profile>>;
  refresh(): Promise<QueueState<Profile>>;
  enqueue(action: string, input: Input, options: { localRevision: number; operationId: string }): Promise<QueueState<Profile>>;
  synchronize(): Promise<{ status: string }>;
  review(): Promise<Profile>;
  resolve(options: { localRevision: number; operationId: string; remoteRevision: number;
    replacement: { action: string; input: Input; operationId: string } | null }): Promise<unknown>;
};
const queuedActions = new Set<AccountAction>(['consents', 'notifications', 'preference', 'remove-preference', 'stores', 'loyalty', 'reset-learning']);

async function getQueue(services: AccountServices, scope: string) {
  const device = await services.getAccountDevice(scope);
  return offlineAccount(device, async (path: string, body?: Input) => {
    const url = new URL(path, location.origin);
    const action = url.pathname.split('/').at(-1)!;
    return body
      ? services.api.mutate('account', action as AccountAction, body)
      : services.api.read('account', action, Object.fromEntries(url.searchParams));
  }) as unknown as AccountQueue;
}

export function useAccountSession(services: AccountServices) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [record, setRecord] = useState<QueueState<Profile> | null>(null);
  const [conflict, setConflict] = useState<Profile | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const queue = useRef<AccountQueue | null>(null);
  const latest = useRef(services);
  latest.current = services;

  const load = useCallback(async () => {
    const source = latest.current;
    if (!source.identity || !source.scope) return;
    const controller = await getQueue(source, source.scope);
    queue.current = controller;
    try {
      let snapshot = await controller.refresh();
      if (!snapshot.blocked && snapshot.queue[0]?.status === 'pending' && navigator.onLine) {
        await controller.synchronize();
        snapshot = await controller.read();
      }
      setRecord(snapshot);
      setProfile(snapshot.blocked ? null : snapshot.state);
    } catch (failed) {
      const { status, code } = failed as { status?: number; code?: string };
      if (status === 401 || status === 403 || status === 410) {
        setProfile(null);
        setRecord(null);
      } else {
        const saved = await controller.read();
        setRecord(saved);
        setProfile(saved.blocked ? null : saved.state);
        if (saved.state && (code === 'review_profile' || code === 'local_conflict')) return;
      }
      throw failed;
    }
  }, []);

  async function run(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (failure) {
      setError(accountError(failure));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  async function syncNow() {
    const controller = queue.current;
    if (!controller) {
      await load();
      return;
    }
    if (!navigator.onLine) return;
    const outcome = await controller.synchronize();
    const updated = await controller.read() as QueueState<Profile>;
    setRecord(updated);
    setProfile(updated.blocked ? null : updated.state);
    if (outcome.status !== 'synced') return;
    setNotice('ההגדרות מסונכרנות.');
  }

  useEffect(() => {
    if (!services.identity || !services.scope) return;
    void run(load);
    const reconnect = () => { void run(syncNow); };
    window.addEventListener('online', reconnect);
    return () => window.removeEventListener('online', reconnect);
  }, [load, services.identity, services.scope]);

  // Never copy profile data across tabs. The receiving view must check its
  // own scoped queue before displaying a delayed recommendation.
  function invalidateLearning() {
    if (typeof BroadcastChannel === 'undefined' || !services.scope) return;
    const channel = new BroadcastChannel('mezol-consent:' + services.scope);
    channel.postMessage('invalidate');
    channel.close();
  }

  async function stillConsented(scope: string, revision: number) {
    const controller = queue.current;
    if (!controller || latest.current.scope !== scope || !navigator.onLine) return false;
    const remote = await latest.current.api.read('account', 'profile') as Profile;
    const local = await controller.read();
    return controller === queue.current && latest.current.scope === scope && !local.blocked &&
      !local.queue.length && [local.state, remote].every(value => value?.scope === scope &&
        value.profile.consentRevision === revision && value.profile.consents.learning && value.profile.consents.personalization);
  }

  async function write(action: AccountAction, input: Input, expected?: Profile) {
    if (!profile || !queue.current) throw new Error('profile_unavailable');
    const controller = queue.current;
    const current = await controller.read() as QueueState<Profile>;
    if (queuedActions.has(action)) {
      if (current.state?.revision !== profile.revision || current.localRevision !== record?.localRevision) {
        setRecord(current);
        setProfile(current.state);
        throw Object.assign(new Error('review_profile'), { status: 409 });
      }
      const observed = await controller.enqueue(action, input, {
        localRevision: current.localRevision, operationId: crypto.randomUUID(),
      }) as QueueState<Profile>;
      if (action === 'consents' || action === 'reset-learning') invalidateLearning();
      setRecord(observed);
      setProfile(observed.state);
      if (navigator.onLine) await syncNow();
      else setNotice('השינוי נשמר במכשיר וממתין לסנכרון.');
      return;
    }
    if (current.queue.length || current.blocked) throw Object.assign(new Error('review_profile'), { status: 409 });
    const operationId = crypto.randomUUID();
    const base = expected ?? await services.api.read('account', 'profile') as Profile;
    const data = await services.api.mutate('account', action, { ...input, operationId, scope: base.scope, revision: base.revision }) as {
      scope: string; operationId: string; appliedRevision: number;
    };
    if (data.scope !== base.scope || data.operationId !== operationId || data.appliedRevision !== base.revision + 1) {
      throw new Error('unmatched_account_receipt');
    }
    await load();
    setNotice('השינוי נשמר.');
  }

  async function resolve(replace: boolean) {
    const controller = queue.current;
    const head = record?.queue[0];
    if (!controller || !record || !head || !conflict) return;
    const { scope: _scope, revision: _revision, operationId: _operationId, ...input } = head.payload;
    await controller.resolve({
      localRevision: record.localRevision,
      operationId: head.operationId,
      remoteRevision: conflict.revision,
      replacement: replace ? { action: head.action, input, operationId: crypto.randomUUID() } : null,
    });
    setConflict(null);
    await syncNow();
  }

  async function reviewConflict() {
    if (!queue.current) return;
    setConflict(await queue.current.review() as Profile);
  }

  return {
    profile, record, conflict, error, notice, busy, setNotice, stillConsented, load, run, syncNow, write, reviewConflict, resolve,
  };
}
export type AccountSession = ReturnType<typeof useAccountSession>;

export function AccountFrame({ title, back, children, subtitle, className = '' }: {
  title: string; back?: string; children: ReactNode; subtitle?: string; className?: string;
}) {
  return <>
    <TopBar title={title} back={back} />
    <Page className={`ac-page ${className}`}>
      <h1 className="ac-sr-only">{title}</h1>
      {subtitle && <p className="ac-subtitle">{subtitle}</p>}
      {children}
    </Page>
  </>;
}

export function Section({ title, children, action, description, quiet = false }: {
  title: string; children: ReactNode; action?: ReactNode; description?: string; quiet?: boolean;
}) {
  return <section className={`ac-section${quiet ? ' ac-section-quiet' : ''}`}>
    <header className="ac-section-heading"><h2>{title}</h2>{action}</header>
    {description && <p className="ac-description">{description}</p>}
    {children}
  </section>;
}

export function ActionRow({ title, detail, to, onClick, icon, leading, end }: {
  title: string; detail?: string; to?: string; onClick?: () => void; icon?: string; leading?: ReactNode; end?: ReactNode;
}) {
  const content = <>
    {leading ?? (icon && <span className="ac-row-icon"><Icon name={icon} /></span>)}
    <span className="ac-row-copy"><strong>{title}</strong>{detail && <small>{detail}</small>}</span>
    {end ?? ((to || onClick) && <span className="ac-chevron" aria-hidden="true">‹</span>)}
  </>;
  if (to) return <Link className="ac-row" to={to}>{content}</Link>;
  if (onClick) return <button className="ac-row" type="button" onClick={onClick}>{content}</button>;
  return <div className="ac-row">{content}</div>;
}

export function ToggleRow({ title, detail, checked, disabled, onChange }: {
  title: string; detail?: string; checked: boolean; disabled?: boolean; onChange: (next: boolean) => void;
}) {
  return <label className="ac-row">
    <span className="ac-row-copy"><strong>{title}</strong>{detail && <small>{detail}</small>}</span>
    <input className="ac-switch" role="switch" type="checkbox" checked={checked} disabled={disabled}
      onChange={event => onChange(event.target.checked)} />
  </label>;
}

export function SessionStatus({ session }: { session: AccountSession }) {
  const { error, notice, busy, profile, record, conflict } = session;
  const head = record?.queue[0];
  return <>
    {error && <Notice tone="error">{error}</Notice>}
    {notice && <Notice tone="success">{notice}</Notice>}
    {!profile && !error && busy && <Notice tone="info">טוענים את פרטי החשבון…</Notice>}
    {!profile && error && <button className="ac-text-button" onClick={() => void session.run(session.load)}>ניסיון חוזר</button>}
    {!!record?.queue.length && <Notice tone="warning">
      <p>{record.queue.length} שינויים ממתינים לסנכרון.</p>
      {head?.status === 'pending' && <button className="ac-text-button" onClick={() => void session.run(session.syncNow)}>סנכרון עכשיו</button>}
      {(head?.status === 'conflict' || head?.status === 'rejected') && <>
        <p>יש שינוי בחשבון ממכשיר אחר.</p>
        <button className="ac-text-button" onClick={() => void session.run(session.reviewConflict)}>סקירת הגרסה בחשבון</button>
      </>}
      {head?.status === 'rejected' && <p>השרת דחה את הפעולה. צריך לבדוק את ההרשאה ואת ההגדרות לפני ניסיון נוסף.</p>}
      {conflict && <div className="ac-conflict">
        <p>גרסת החשבון <bdi>{conflict.revision}</bdi>. השינוי מהמכשיר עדיין בתור.</p>
        {head?.action === 'consents' && <p>
          בחשבון, הלמידה {conflict.profile.consents.learning ? 'פועלת' : 'כבויה'}.
          במכשיר, הלמידה {profile?.profile.consents.learning ? 'פועלת' : 'כבויה'}.
        </p>}
        <button className="ac-text-button" onClick={() => void session.run(() => session.resolve(false))}>להשתמש בגרסת החשבון</button>
        <button className="ac-text-button" onClick={() => void session.run(() => session.resolve(true))}>לאשר שוב את השינוי שלי</button>
      </div>}
    </Notice>}
  </>;
}
