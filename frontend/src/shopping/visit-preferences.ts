import { useEffect, useState } from 'react';
import type { Device } from './journal';

type VisitLayout = { previous?: string[]; order: string[]; departments: Record<string, string> };
const defaultLayout: VisitLayout = { order: [], departments: {} };

export function useVisitLayout(device: Device | null, key: string) {
  const [checked, setChecked] = useState<{ device: Device; key: string; layout: VisitLayout }>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!device) return;
    let current = true;
    setError('');
    void device.read(key).then(record => {
      if (current) setChecked({ device, key, layout: (record.state as VisitLayout | null) ?? defaultLayout });
    }).catch(() => {
      if (current) setError('לא ניתן לקרוא את סדר המחלקות שנשמר במכשיר.');
    });
    return () => { current = false; };
  }, [device, key]);
  const layout = checked?.device === device && checked.key === key ? checked.layout : defaultLayout;

  async function save(change: (current: VisitLayout) => VisitLayout) {
    setError('');
    try {
      if (!device) throw new Error('Local storage unavailable');
      const record = await device.read(key);
      const next = change((record.state as VisitLayout | null) ?? defaultLayout);
      await device.commit(key, { localRevision: record.localRevision, operationId: crypto.randomUUID(),
        action: 'visit-layout', payload: next, state: next, localOnly: true });
      setChecked({ device, key, layout: next });
      return true;
    } catch {
      setError('לא ניתן לשמור את סדר המחלקות. אפשר לנסות שוב.');
      return false;
    }
  }
  return { layout, save, error };
}

export function useVisitWakeLock(visit: string | null) {
  const [wanted, setWanted] = useState<string>();
  const [error, setError] = useState('');
  const supported = typeof navigator.wakeLock?.request === 'function';
  const enabled = supported && Boolean(visit && wanted === visit);
  useEffect(() => {
    if (!enabled) return;
    let suspended = false;
    let generation = 0;
    let sentinel: WakeLockSentinel | undefined;

    function release() {
      generation += 1;
      if (sentinel) void sentinel.release().catch(() => {});
      sentinel = undefined;
    }

    async function visibilityChanged() {
      release();
      if (document.visibilityState !== 'visible') return;
      const attempt = generation;
      try {
        const next = await navigator.wakeLock.request('screen');
        if (suspended || attempt !== generation) await next.release();
        else sentinel = next;
      } catch {
        if (!suspended && attempt === generation) {
          setWanted(undefined);
          setError('המכשיר לא אפשר להשאיר את המסך דולק.');
        }
      }
    }

    void visibilityChanged();
    document.addEventListener('visibilitychange', visibilityChanged);
    return () => {
      suspended = true;
      document.removeEventListener('visibilitychange', visibilityChanged);
      release();
    };
  }, [enabled, visit]);

  useEffect(() => {
    setWanted(undefined);
    setError('');
  }, [visit]);

  return { supported, enabled, error, toggle: () => { setError(''); setWanted(enabled ? undefined : visit ?? undefined); } };
}
