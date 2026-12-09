import { useState } from 'react';
import { useApp } from '../app';
import { Button, Notice, Page, Sheet, errorMessage } from '../ui';

export function ListSyncNotice() {
  const { identity, listSync, online, retryListSync, discardListConflict } = useApp();
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { status, pendingCount } = listSync;

  if (!identity || status === 'ready') return null;

  const messages = {
    cached: 'מוצג עותק שמור של הרשימות.',
    unavailable: 'אין עותק שמור של הרשימות במכשיר הזה.',
    pending: 'השינויים שמורים במכשיר וממתינים לסנכרון.',
    retryable: 'השרת טרם אישר את השינויים. הם עדיין שמורים במכשיר.',
    conflict: 'הרשימות השתנו מאז העריכה. השינויים המקומיים נשמרו ועוצרים לסקירה.',
    rejected: 'השרת דחה שינוי ברשימה. השינויים המקומיים עדיין שמורים.',
    permission_denied: 'אין כרגע הרשאה להציג את הרשימות בחשבון הזה.',
  } as const;
  const needsReview = status === 'conflict' || status === 'rejected';

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
      setReviewing(false);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return <Page>
    <Notice tone={needsReview || status === 'unavailable' || status === 'permission_denied' ? 'warning' : 'info'} role="status">
      {messages[status]}
      {pendingCount > 0 && <p>{pendingCount} פעולות בתור.</p>}
      {needsReview
        ? <Button tone="quiet" disabled={!online || busy} onClick={() => setReviewing(true)}>שימוש בגרסת השרת</Button>
        : online && <Button tone="quiet" disabled={busy} onClick={() => void run(retryListSync)}>סנכרון מחדש</Button>}
    </Notice>
    {error && !reviewing && <Notice tone="error">{error}</Notice>}
    {reviewing && <Sheet title="פתרון התנגשות ברשימות" onClose={() => setReviewing(false)}>
      <div className="stack">
        <p>בחירה בגרסת השרת תחליף את העותק המקומי ותסיר {pendingCount} פעולות שטרם אושרו. אפשר לחזור לרשימה כדי לבדוק את השינויים המקומיים לפני ההחלפה.</p>
        {error && <Notice tone="error">{error}</Notice>}
        <Button tone="secondary" onClick={() => setReviewing(false)}>חזרה לרשימה</Button>
        <Button tone="danger" disabled={busy || !online} onClick={() => void run(discardListConflict)}>החלפת הגרסה המקומית</Button>
      </div>
    </Sheet>}
  </Page>;
}
