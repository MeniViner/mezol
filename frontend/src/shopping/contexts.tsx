import { useEffect, useState } from 'react';
import { useApp, type Trip } from '../app';
import { ButtonLink, Notice } from '../ui';
import type { Device } from './journal';
import type { SessionCommand } from './model';

export type PendingPurchase = {
  id: string;
  title: string;
  operationId?: string;
  action?: SessionCommand['action'];
  storeId?: string | null;
  start?: boolean;
};

export type ShoppingContext = Trip & {
  revision: number;
  storeId?: string | null;
  storeNames?: Record<string, string>;
  finished?: boolean;
  finishedAt?: string;
  sourceSessionId?: string;
  pending?: PendingPurchase;
};

export type ShoppingContexts = {
  activeId: string | null;
  summaryId: string | null;
  byId: Record<string, ShoppingContext>;
};

const directory = 'purchase-contexts-v2';
const validId = /^[A-Za-z0-9][A-Za-z0-9:._|-]{0,179}$/;
export function shoppingSessionId(value: string | null) {
  return value && validId.test(value) ? value : null;
}

export function shoppingPath(path: string, sessionId: string, { replan = false } = {}) {
  const [pathname, search] = path.split('?', 2);
  const params = new URLSearchParams(search);
  params.set('session', sessionId);
  if (replan) params.set('replan', '1');
  return pathname + '?' + params.toString();
}

async function initialContexts(device: Device): Promise<ShoppingContexts> {
  const snapshots = await Promise.all([device.read('purchase-active'), device.read('purchase-pending')]);
  const legacy = snapshots[0].state as Trip | null;
  const staged = snapshots[1].state as PendingPurchase | null;
  const activeId = shoppingSessionId(legacy?.id ?? null);
  const byId: Record<string, ShoppingContext> = {};
  if (legacy && activeId) byId[activeId] = { ...legacy, revision: 0 };
  if (staged && shoppingSessionId(staged.id)) {
    const previous = byId[staged.id];
    byId[staged.id] = { ...previous, id: staged.id, title: previous?.title ?? staged.title, revision: previous?.revision ?? 0, pending: staged };
  }
  return { activeId, summaryId: null, byId };
}

export async function readShoppingContexts(device: Device) {
  const snapshot = await device.read(directory);
  return (snapshot.state as ShoppingContexts | null) ?? initialContexts(device);
}

export async function writeLocalShoppingValue(device: Device, key: string, value: unknown) {
  const snapshot = await device.read(key);
  await device.commit(key, {
    localRevision: snapshot.localRevision, operationId: crypto.randomUUID(),
    action: 'purchase-pointer', payload: { value }, state: value, localOnly: true,
  });
}

export async function updateShoppingContexts(device: Device, update: (value: ShoppingContexts) => ShoppingContexts) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const snapshot = await device.read(directory);
    const before = (snapshot.state as ShoppingContexts | null) ?? await initialContexts(device);
    const next = update(before);
    if (next === before) return next;
    try {
      await device.commit(directory, {
        localRevision: snapshot.localRevision, operationId: crypto.randomUUID(),
        action: 'purchase-contexts', payload: { revision: snapshot.localRevision }, state: next, localOnly: true,
      });
      return next;
    } catch (error) {
      if ((error as {code?: string}).code !== 'local_conflict' || attempt === 3) throw error;
    }
  }
  throw new Error('לא ניתן לשמור את מצב הקניות המקומי.');
}

export function OpenShoppingContexts() {
  const { actorKey, offline, trip } = useApp();
  const [view, setView] = useState<{ scope: string; data?: ShoppingContexts }>({ scope: '' });
  useEffect(() => {
    if (!offline || actorKey === 'guest:unavailable' || actorKey.startsWith('verifying:')) return;
    let valid = true;
    const refresh = () => void offline.activate(actorKey).then(device => {
      if (!valid) return;
      return readShoppingContexts(device as unknown as Device).then(data => {
        if (valid) setView({ scope: actorKey, data });
      });
    }).catch(() => {
      if (valid) setView({ scope: actorKey });
    });
    refresh();
    window.addEventListener('focus', refresh);
    return () => { valid = false; window.removeEventListener('focus', refresh); };
  }, [actorKey, offline, trip]);

  const contexts = view.scope === actorKey ? view.data : undefined;
  if (!contexts) return null;
  const entries = Object.values(contexts.byId).filter(row => !row.finished && row.id !== trip?.id);
  if (!entries.length) return null;
  return <section className="mz-list-section">
    <h2>קניות פתוחות</h2>
    <div className="stack">
      {entries.map(entry => <ButtonLink key={entry.id} to={shoppingPath('/shop', entry.id)} tone="secondary">
        {entry.sourceSessionId ? 'המשך יתרה · ' : 'המשך קנייה · '}{entry.title}
      </ButtonLink>)}
    </div>
    {entries.some(entry => entry.pending) && <Notice>יש פעולות קנייה שממתינות לסנכרון.</Notice>}
  </section>;
}
