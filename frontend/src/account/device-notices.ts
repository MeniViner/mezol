import { useEffect, useRef, useState } from 'react';
import type { NoticeKind } from './contracts';

type Candidate = { candidateId: string; kind: NoticeKind; expiresAt?: string };

export function useDeviceNotices(scope: string | undefined, kinds: NoticeKind[]) {
  const key = scope && 'mezol-v07:device-notices:' + scope;
  const supported = typeof Notification !== 'undefined' && 'serviceWorker' in navigator;
  const [choice, setChoice] = useState<{ key: string; value: boolean }>();
  const [error, setError] = useState('');
  const allowed = Boolean(supported && key && choice?.key === key && choice.value && Notification.permission === 'granted');
  const latest = useRef({ key, allowed, kinds });
  latest.current = { key, allowed, kinds };

  useEffect(() => {
    if (!key) return;
    let optedIn = false;
    try { optedIn = localStorage.getItem(key) === 'allowed'; }
    catch { /* A device without local storage can still show offers in the app. */ }
    setChoice({ key, value: optedIn });
    setError('');
  }, [key]);

  useEffect(() => () => { latest.current = { key: undefined, allowed: false, kinds: [] }; }, []);

  async function toggle() {
    if (!supported || !key) return;
    setError('');
    try {
      let accepted = false;
      if (!allowed) {
        const permission = Notification.permission;
        accepted = (permission === 'default' ? await Notification.requestPermission() : permission) === 'granted';
      }
      if (latest.current.key !== key) return;
      localStorage.setItem(key, accepted ? 'allowed' : 'off');
      setChoice({ key, value: accepted });
      if (!accepted && !allowed) setError('הדפדפן לא אישר התראות במכשיר. העדכונים ימשיכו להופיע כאן.');
      if (allowed) {
        const worker = await navigator.serviceWorker.getRegistration();
        const open = await worker?.getNotifications() ?? [];
        open.filter(notice => notice.tag.startsWith(key + ':')).forEach(notice => notice.close());
      }
    } catch {
      setError('לא ניתן לעדכן התראות במכשיר הזה. העדכונים ימשיכו להופיע כאן.');
    }
  }

  async function deliver(candidates: Candidate[]) {
    if (!key || !latest.current.allowed || latest.current.key !== key) return;
    const worker = await navigator.serviceWorker.getRegistration();
    if (!worker?.active || latest.current.key !== key) return;
    for (const candidate of candidates) {
      if (latest.current.key !== key || !latest.current.allowed || Notification.permission !== 'granted') return;
      if (!latest.current.kinds.includes(candidate.kind) ||
          candidate.expiresAt && !(Date.parse(candidate.expiresAt) > Date.now())) continue;
      const tag = key + ':' + candidate.candidateId;
      try {
        if (localStorage.getItem(tag)) continue;
        await worker.showNotification('MeZol', {
          tag, body: 'יש עדכון מהבדיקה שביקשת.', data: { url: '/account/notifications' },
        });
        localStorage.setItem(tag, 'shown');
      } catch { /* The foreground result remains available if device delivery fails. */ }
    }
  }

  return { supported, allowed, error, toggle, deliver };
}
