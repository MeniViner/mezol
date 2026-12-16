import { useEffect, useState } from 'react';
import { useApp } from '../app';
import { Button, Money, Notice, Sheet } from '../ui';
import { formatQuantity, localDate } from './Planning';
import type { Estimate, Line, Session, Visit } from './model';

type Adjustment = {
  id: string;
  storeId: string;
  sourceRef?: string;
  thresholdCents?: number;
  qualifyingCents?: number;
  shortfallCents?: number;
  missingPackages?: { productId: string; packages: number }[];
};
type PublishedPromotion = { id: string; endsAt: string; validThrough?: number | null; membershipRequired?: boolean };
type Transfer = {
  promotionId: string; row: Line; storeId: string; quantity: number;
};
type Reason = { id: string; label: string; text: string; shortfallCents?: number; source?: string };
const amount = (estimate: Estimate) => estimate.lines ? estimate.totalCents ?? estimate.knownSubtotalCents : null;

function readAdjustments(estimate: Estimate, storeId: string) {
  const rows = (estimate as Estimate & { basketAdjustments?: unknown }).basketAdjustments;
  return Array.isArray(rows) ? rows.filter((entry): entry is Adjustment =>
    entry && typeof entry.id === 'string' && entry.storeId === storeId) : [];
}

function promotionOf(line: Line) {
  return (line as Line & { promotion?: PublishedPromotion | null }).promotion;
}

// Campaign end is exclusive, source freshness is inclusive (as in itemEstimate).
export function nextPromotionBoundary(session: Session, storeId: Visit['storeId'], now: number) {
  let boundary = Infinity;
  if (session.finished || !storeId || session.receipts.some(row => row.storeId === storeId)) return boundary;
  for (const line of session.remaining.lines) {
    if (line.storeId !== storeId) continue;
    const term = promotionOf(line);
    if (!term) continue;
    const end = Date.parse(term.endsAt);
    if (end > now) boundary = Math.min(boundary, end);
    if (Number.isSafeInteger(term.validThrough) && term.validThrough! >= now)
      boundary = Math.min(boundary, term.validThrough! + 1);
  }
  return boundary;
}

export function promotionChanges(session: Session, visit: Visit, now: number) {
  const reasons = new Map<string, Reason>();
  const transfers: Transfer[] = [];
  const storeId = visit.storeId;
  if (session.finished || !storeId || session.receipts.some(row => row.storeId === storeId)) return { reasons: [], transfers };
  const cart = session.cart ?? [];
  const openLines = session.remaining.lines.filter(row => row.storeId === storeId);
  const choices = visit.promotionReview ?? [];
  for (const adjustment of readAdjustments(visit.cart, storeId)) {
    const shortfall = adjustment.shortfallCents;
    const missing = Array.isArray(adjustment.missingPackages) ? adjustment.missingPackages : [];
    const quantities = missing.filter(row => row && typeof row.productId === 'string' && Number.isSafeInteger(row.packages) && row.packages > 0);
    const threshold = typeof shortfall === 'number' && Number.isSafeInteger(shortfall) && shortfall > 0;
    if (!threshold && !quantities.length) continue;
    reasons.set(adjustment.id, {
      id: adjustment.id, label: 'תנאי המבצע טרם מתקיימים',
      text: threshold ? 'הסכום של הפריטים המזכים עדיין מתחת לסף.' : 'חלק מהאריזות הדרושות למבצע חסרות.',
      ...(threshold && Number.isSafeInteger(adjustment.qualifyingCents) && adjustment.qualifyingCents! >= 0 &&
        Number.isSafeInteger(adjustment.thresholdCents) && adjustment.thresholdCents! - adjustment.qualifyingCents! === shortfall &&
        { shortfallCents: shortfall }),
      ...(typeof adjustment.sourceRef === 'string' && { source: adjustment.sourceRef }),
    });
  }
  for (const line of openLines) {
    const term = promotionOf(line);
    if (!term || typeof term.id !== 'string') continue;
    const expiry = Date.parse(term.endsAt);
    const quantity = cart.find(row => row.id === line.id && row.storeId === storeId)?.quantity ?? 0;
    const observation = session.shelfObservations?.some(row => row.id === line.id && row.storeId === storeId);
    const source = line.sourceTimestamp ? localDate(line.sourceTimestamp) : undefined;
    const text = expiry <= now ? 'תוקף תנאי המבצע הסתיים ב־' + localDate(term.endsAt) + '.'
      : !Number.isFinite(expiry) || !Number.isSafeInteger(term.validThrough) || term.validThrough! < now ? 'האימות האחרון של נתוני המבצע פג.'
      : observation ? 'נרשמה תצפית מדף חדשה. התצפית אינה מאמתת את המבצע.'
      : quantity !== line.quantity ? 'הכמות שנאספה שונה מהכמות שנבדקה בתכנון.'
      : term.membershipRequired ? 'ההנחה מותנית בזכאות במועדון בזמן הקנייה.' : null;
    if (text) reasons.set(term.id + ':' + line.id, { id: term.id + ':' + line.id, label: line.name, text, source });
  }
  for (const choice of choices) {
    if (typeof choice.promotionId !== 'string') continue;
    const promotionId = choice.promotionId;
    if (choice.action === 'continue_without_promotion' && !reasons.has(promotionId)) {
      reasons.set(promotionId, { id: promotionId, label: 'המבצע דורש בדיקה', text: 'השרת דיווח שהתנאים לא אומתו עבור הכמות שנאספה.' });
    }
    if (choice.action !== 'preview_existing_transfer' || choice.targetStoreId !== storeId || choice.requiresQuote !== true) continue;
    const line = session.remaining.lines.find(row => row.id === choice.allocationId && row.storeId === choice.sourceStoreId && row.unit === choice.unit);
    if (!line || line.storeId === storeId || session.receipts.some(row => row.storeId === line.storeId) ||
      line.lockedStoreId && line.lockedStoreId !== storeId || cart.some(row => row.id === line.id)) continue;
    // The current allocation contract moves a complete untouched line. A cap
    // smaller than that line does not authorize the UI to split or move extras.
    const max = choice.maxOpenQuantity;
    if (typeof max !== 'number' || !Number.isSafeInteger(max) || line.quantity > max || line.quantity <= 0) continue;
    transfers.push({ promotionId, row: line, storeId, quantity: line.quantity });
  }
  return { reasons: [...reasons.values()], transfers };
}

export function PromotionReview({ session, visit, busy, onTransfer }: {
  session: Session; visit: Visit; busy: boolean; onTransfer?(line: Line, storeId: string, quantity: number): Promise<boolean>;
}) {
  const { online } = useApp();
  const [open, setOpen] = useState(false);
  const [accepted, setAccepted] = useState('');
  const [, refresh] = useState(0);
  const now = Date.now();
  const boundary = nextPromotionBoundary(session, visit.storeId, now);
  useEffect(() => {
    if (!Number.isFinite(boundary)) return;
    const wake = () => refresh(n => n + 1);
    const timer = setTimeout(wake, Math.max(0, Math.min(2_147_483_647, boundary - Date.now())));
    document.addEventListener('visibilitychange', wake);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [boundary, now]);
  const { reasons, transfers } = promotionChanges(session, visit, now);
  const identity = JSON.stringify([session.sessionId, session.revision, visit.storeId, reasons.map(row => [row.id, row.text, row.shortfallCents])]);
  if (!reasons.length || accepted === identity) return null;
  return <>
    <Notice tone="warning">
      <strong>יש לבדוק את המבצע לפני סיום הביקור</strong>
      <p>{reasons[0].text}</p>
      <Button tone="quiet" disabled={busy} onClick={() => setOpen(true)}>בדיקת אפשרויות מבצע</Button>
    </Notice>
    {open && <Sheet title="בדיקת שינוי במבצע" onClose={() => setOpen(false)}>
      <div className="shopping-stack">
        {reasons.map(row => <div key={row.id}>
          <strong>{row.label}</strong>
          <p>{row.text}</p>
          {row.shortfallCents != null && <p>חסרים לסף המבצע <Money cents={row.shortfallCents}/></p>}
          {row.source && <p className="subtle">מקור · {row.source}</p>}
        </div>)}
        <div className="shopping-paper">
          <p className="shopping-line shopping-between"><span>אומדן מקורי לכל הקנייה</span><Money cents={amount(session.totals.original)}/></p>
          <p className="shopping-line shopping-between"><span>{online ? 'אומדן עדכני למה שנאסף בסניף' : 'אומדן שמור למה שנאסף בסניף'}</span><Money cents={amount(visit.cart)}/></p>
          <p className="shopping-line shopping-between"><span>{online ? 'אומדן עדכני ליתרה שלא שולמה' : 'אומדן שמור ליתרה שלא שולמה'}</span><Money cents={amount(session.totals.remaining)}/></p>
        </div>
        <p className="subtle">הסכומים מתייחסים לכמויות שונות. ביקורים שסגרתם ותשלומים שדיווחתם נשארים כפי שנרשמו.</p>
        {onTransfer && transfers.map(({ promotionId, row, storeId, quantity }) =>
          <Button key={promotionId + ':' + row.id} tone="secondary" disabled={busy || !online} onClick={async () => {
            if (await onTransfer(row, storeId, quantity)) setOpen(false);
          }}>בדיקת העברה של {row.name} · {formatQuantity({ ...row, quantity })}</Button>)}
        <Button disabled={busy} onClick={() => { setAccepted(identity); setOpen(false); }}>להמשיך בלי להסתמך על המבצע</Button>
        <Button tone="quiet" onClick={() => setOpen(false)}>חזרה לאיסוף</Button>
      </div>
    </Sheet>}
  </>;
}
