import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { IScannerControls } from '@zxing/browser';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useApp } from '../app';
import { Button, ButtonLink, Card, Icon, Money, Notice, Page, ProductThumb, Sheet, TopBar } from '../ui';
import { shoppingScanSession } from '../../../sdk/client.mjs';
import { shoppingPath } from './contexts';
import { formatQuantity, friendlyError, localDate } from './Planning';
import { PromotionReview } from './promotion-review';
import { openStores, scopedLines, shelfLine, type Device } from './journal';
import { aggregateEstimate, moneyInput } from './model';
import type { Decision, Estimate, Line, Receipt, Session, SessionCommand, Visit } from './model';
import { useVisitLayout, useVisitWakeLock } from './visit-preferences';

type Execute = (command: SessionCommand) => Promise<Session | null>;
type Reallocation = (row: Line, store: string, quantity: number, product?: { productId: string; name: string; approval: Line['approval']; packageTarget: NonNullable<Line['packageTarget']> }) => Promise<boolean>;
type Props = {
  page: string;
  device: Device | null;
  session: Session;
  busy: boolean;
  execute: Execute;
  storeName: (id: string | null) => string;
  chooseStore: (id: string | null) => Promise<boolean>;
  currentStore: string | null;
  reallocation: Reallocation;
  addNeed: (name: string, quantity: number, unit: 'piece' | 'package' | 'g' | 'ml') => Promise<boolean>;
  pending?: ReactNode;
};
type Candidate = {
  product: { id: string; name: string };
  decision: string;
  quantity?: { commercial_quantity: number | string; commercial_unit: 'package' | 'kg'; excess: number };
  approval_lookup?: { product_id: string; regions: string[] };
};

const categories = [
  [/חלב|גבינ|יוגורט/, 'מוצרי חלב'],
  [/ביצ/, 'ביצים'],
  [/עוף|בשר|דג/, 'בשר ועוף'],
  [/ירק|עגבנ|מלפפון|תפוח|פרי/, 'ירקות ופירות'],
  [/ניקוי|נייר|היגיינ|גליל/, 'ניקיון וטואלטיקה'],
  [/לחם|חלה|מאפ/, 'לחם ומאפים'],
] as const;
const unclassified = 'טרם סווג';
const departmentOptions = [...categories.map(([, label]) => label), unclassified];
function department(name: string) { return categories.find(([pattern]) => pattern.test(name))?.[1] ?? unclassified; }
function unitName(unit: Line['unit']) { return unit === 'g' ? 'גרם' : unit === 'ml' ? 'מ״ל' : unit === 'package' ? 'אריזות' : 'יחידות'; }
function moneyOrUnknown(cents: number | null) { return cents == null ? 'לא הוזן סכום' : <Money cents={cents}/>; }
const emptyEstimate: Estimate = {totalCents:null,knownSubtotalCents:null,lines:0,priced:0};
function meaningfulAmount(estimate: Estimate) { return estimate.lines ? estimate.totalCents ?? estimate.knownSubtotalCents : null; }

function AmountHero({ cents, label, children, green = false }: { cents: number | null; label: string; children?: ReactNode; green?: boolean }) {
  return <section className={'shopping-editorial ' + (green ? 'shopping-green-text' : '')}>
    {children}
    <div className="shopping-amount-label"><span className="shopping-hero-money"><Money cents={cents}/></span><span className="subtle">{label}</span></div>
  </section>;
}

export function PaymentDifference({ session }: { session: Session }) {
  const paid = session.totals.actualPaidCents;
  const planned = session.totals.original.totalCents;
  if (!session.finished || session.remaining.lines.length || paid == null || planned == null ||
      !session.original.lines.length || session.receipts.some(receipt => receipt.items.length &&
        (receipt.paymentScope !== 'collected_items' || receipt.paidCents == null ||
         ('privateEligibilityUsed' in receipt && receipt.privateEligibilityUsed)))) return null;
  const tally = new Map<string, number>();
  const key = (line: Line) => JSON.stringify([line.needId ?? line.id, line.productId, line.unit,
    line.requirements ?? null, line.condition ?? null, line.packageTarget ?? null]);
  for (const line of session.original.lines) {
    if (!line.productId || line.estimateCents == null) return null;
    tally.set(key(line), (tally.get(key(line)) ?? 0) + line.quantity);
  }
  for (const line of session.receipts.flatMap(receipt => receipt.items)) {
    const left = tally.get(key(line));
    if (left == null || line.quantity > left) return null;
    tally.set(key(line), left - line.quantity);
  }
  if ([...tally.values()].some(value => value !== 0)) return null;
  if (paid === planned) return <p>התשלום המדווח תואם לתכנון המקורי</p>;
  return <p>התשלום המדווח {paid > planned ? 'גבוה' : 'נמוך'} מהתכנון המקורי ב־<Money cents={Math.abs(paid - planned)}/></p>;
}

function Receipts({ receipts, storeName }: { receipts: Receipt[]; storeName: Props['storeName'] }) {
  return <div className="shopping-paper">
    {receipts.map((receipt, index) => <div className="shopping-line shopping-between" key={receipt.storeId ?? index}>
      <div><strong>{storeName(receipt.storeId)}</strong><div className="subtle">{receipt.items.length} צרכים נקנו · אומדן <Money cents={meaningfulAmount(receipt.estimate)}/></div></div>
      <div><strong>{moneyOrUnknown(receipt.paidCents)}</strong>
        {receipt.paidCents != null && receipt.paymentScope === 'includes_other_items' && <div className="subtle">כלל מוצרים אחרים</div>}
        {receipt.paidCents != null && receipt.paymentScope === 'collected_items' && <div className="subtle">רק הפריטים שנאספו</div>}
      </div>
    </div>)}
  </div>;
}

function QuantitySheet({ row, quantity, close, submit, busy }: { row: Line; quantity: number; close: () => void; submit: (value: number) => Promise<void>; busy: boolean }) {
  const [value, setValue] = useState(String(quantity || row.quantity));
  const [excess, setExcess] = useState(false);
  const [verified, setVerified] = useState(false);
  const requiresCheck = Boolean(row.condition || row.requirements && !row.approval);
  const [validation, setValidation] = useState('');
  const max = row.unit === 'g' ? 999999 : row.quantity;
  return <Sheet title={'כמות שנאספה · ' + row.name} onClose={close}>
    <form className="shopping-stack" onSubmit={event => {
      event.preventDefault();
      const parsed = Number(value);
      if (!value || !Number.isInteger(parsed) || parsed < 0 || parsed > max || (parsed > row.quantity && !excess) || (requiresCheck && parsed > 0 && !verified)) {
        setValidation('יש להזין כמות שלמה בתחום המותר ולאשר כל עודף משקל.');
        return;
      }
      void submit(parsed);
    }}>
      <p>תוכננו {formatQuantity(row)}. איסוף חלקי משאיר את הכמות שלא נאספה פתוחה.</p>
      <label>כמה נאסף ({unitName(row.unit)})<input type="number" inputMode="numeric" min={0} max={max} step={1} dir="ltr" value={value} onChange={event => { setValue(event.target.value); setExcess(false); }}/></label>
      {Number(value) > row.quantity && <label className="shopping-check-label"><input type="checkbox" checked={excess} onChange={e => setExcess(e.target.checked)}/> אישור עודף המשקל · {formatQuantity({ ...row, quantity: Number(value) - row.quantity })}</label>}
      {requiresCheck && <label className="shopping-check-label"><input type="checkbox" checked={verified} onChange={e => setVerified(e.target.checked)}/>
        {row.condition ? 'בדקתי שהתנאי לרכישה מתקיים' : 'בדקתי שהמוצר עומד בדרישות שבחרתי'}</label>}
      {validation && <Notice tone="error">{validation}</Notice>}
      <Button disabled={busy} type="submit">שמירת הכמות</Button>
    </form>
  </Sheet>;
}

function Inspection({ row, session, storeId, execute, busy }: { row: Line; session: Session; storeId: string | null; execute: Execute; busy: boolean }) {
  const navigate = useNavigate();
  const initial = session.shelfObservations?.find(observation => observation.id === row.id && observation.storeId === storeId)?.unitCents;
  const [value, setValue] = useState(initial == null ? '' : String(initial / 100));
  const [error, setError] = useState('');
  const price = moneyInput(value);
  const basis = row.unit === 'g' ? 'kg' : row.unit === 'ml' ? 'litre' : row.unit;
  const valid = price != null && Number.isSafeInteger(price) && price > 0;
  const observations = valid ? [{ id: row.id, storeId, unitCents: price, basis }, ...(session.shelfObservations ?? [])] : [];
  const observed = valid ? shelfLine(row, observations).estimateCents : null;
  const difference = observed != null && row.estimateCents != null ? observed - row.estimateCents : null;
  const projected = valid ? aggregateEstimate(session.remaining.lines.map(line => shelfLine(line, observations))).totalCents : null;
  async function save(event: FormEvent) {
    event.preventDefault();
    if (price != null && !valid) { setError('יש להזין מחיר חיובי עם עד שתי ספרות אחרי הנקודה.'); return; }
    const checked = await execute({ action: 'observe-shelf', observation: { id: row.id, storeId, unitCents: price, basis } });
    if (checked) navigate(shoppingPath('/shop', session.sessionId));
  }
  return <form className="shopping-stack" onSubmit={save}>
    <div className="shopping-rule"><p className="subtle">תצפית מדף · נשמרת לקנייה הזו</p><h1>{row.name}</h1><p>כמות בתוכנית {formatQuantity(row)}</p></div>
    <label className="shopping-input-card">המחיר שראית על המדף ({row.unit === 'g' ? 'לק״ג' : row.unit === 'ml' ? 'לליטר' : 'ליחידה'})
      <input inputMode="decimal" dir="ltr" placeholder="0.00 ₪" value={value} onChange={event => setValue(event.target.value)}/></label>
    <div className="shopping-paper">
      <div className="shopping-line shopping-between"><span>מחיר ליחידה במחירון המקורי</span><strong><Money cents={row.unitCents}/></strong></div>
      <div className="shopping-line shopping-between"><span>המחיר על המדף</span><strong><Money cents={Number.isFinite(price) ? price : null}/></strong></div>
      {observed != null && <div className="shopping-line shopping-between"><span>לכמות בתוכנית</span><strong><Money cents={observed}/></strong></div>}
      {difference != null && <div className="shopping-line shopping-between"><span>{difference < 0 ? 'הפחתה' : 'תוספת'} לעומת מחיר השורה</span><strong><Money cents={Math.abs(difference)}/></strong></div>}
      {projected != null && <div className="shopping-line shopping-between"><span>אומדן יתרת הקנייה לפי המדף</span><strong><Money cents={projected}/></strong></div>}
    </div>
    <Notice tone="warning">מחיר מדף מדווח אינו תשלום בפועל. תנאי מבצע תלויי כמות ומדף ייבדקו בסיכום.</Notice>
    {error && <Notice tone="error">{error}</Notice>}
    <Button disabled={busy || !value && initial == null} type="submit">{value ? 'שמירת מחיר מדף לקנייה זו' : 'הסרת תצפית מחיר המדף'}</Button>
  </form>;
}

function VerifyBarcode({ lines, pick }: { lines: Line[]; pick: (row: Line) => Promise<void> }) {
  const { api, regions } = useApp();
  const [code, setCode] = useState('');
  const [found, setFound] = useState<{ id: string; text: string } | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [camera, setCamera] = useState(false);
  const [starting, setStarting] = useState(false);
  const container = useRef<HTMLVideoElement>(null);
  const controls = useRef<IScannerControls>(null);
  const stream = useRef<MediaStream>(null);
  const generation = useRef(0);
  const request = useRef<AbortController>(null);
  const match = lines.filter(row => row.productId && row.productId === found?.id);
  function stop(update = true) {
    generation.current += 1;
    controls.current?.stop();
    controls.current = null;
    stream.current?.getTracks().forEach(track => track.stop());
    stream.current = null;
    if (container.current) container.current.srcObject = null;
    if (update) { setCamera(false); setStarting(false); }
  }
  useEffect(() => {
    const onHide = () => { if (document.hidden) stop(); };
    document.addEventListener('visibilitychange', onHide);
    return () => { document.removeEventListener('visibilitychange', onHide); request.current?.abort(); stop(false); };
  }, []);
  async function lookup(value: string) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setFound(null);
    setMessage('');
    setBusy(true);
    try {
      const reply = await api.catalog({ operation: 'barcode', code: value, ...(regions.length && { regions }) }, { signal: controller.signal });
      if (controller.signal.aborted) return;
      const lookup = reply as unknown as { lookup_state: string; products?: { id: string; name: string }[]; release_id: string };
      if (lookup.lookup_state !== 'exact' || lookup.products?.length !== 1) {
        const states: Record<string, string> = {
          invalid: 'הברקוד אינו תקין.', ambiguous: 'הברקוד קשור לכמה אריזות. יש לבדוק את הכיתוב על המוצר.',
          unknown: 'הברקוד לא נמצא.', needs_verification: 'אי אפשר לאמת את האריזה לפי הברקוד הזה.',
        };
        setMessage(states[lookup.lookup_state] ?? 'לא התקבלה התאמה ודאית.');
        return;
      }
      const product = lookup.products[0];
      const candidate = lines.find(row => row.productId === product.id);
      if (!candidate) { setMessage('המוצר לא תואם מוצר מדויק בביקור הנוכחי.'); return; }
      const scanner = shoppingScanSession();
      const verification = scanner.observe(reply, candidate.productId);
      if (verification.state !== 'confirm') { setMessage('לא התקבלה התאמה ודאית.'); return; }
      scanner.confirm(verification.proposal, lookup.release_id);
      setFound({ id: product.id, text: product.name });
    } catch (error) { if (!controller.signal.aborted) setMessage(friendlyError(error)); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  async function openCamera() {
    if (!navigator.mediaDevices?.getUserMedia) {
      setMessage('המצלמה אינה זמינה כאן. אפשר להקליד את הברקוד.');
      return;
    }
    const cycle = ++generation.current;
    setStarting(true);
    setFound(null);
    setMessage('');
    try {
      const { BrowserMultiFormatOneDReader } = await import('@zxing/browser');
      if (cycle !== generation.current) return;
      const media = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' } } });
      if (cycle !== generation.current || !container.current) { media.getTracks().forEach(track => track.stop()); return; }
      stream.current = media;
      const reader = new BrowserMultiFormatOneDReader(undefined, { delayBetweenScanAttempts: 200 });
      const handle = await reader.decodeFromStream(media, container.current, (result, _error, handle) => {
        const value = result?.getText();
        if (cycle !== generation.current || !value || !/^(?:[0-9]{8}|[0-9]{12,14})$/.test(value)) return;
        controls.current = handle;
        stop();
        setCode(value);
        void lookup(value);
      });
      if (cycle !== generation.current) { handle.stop(); return; }
      controls.current = handle;
      setCamera(true);
      setStarting(false);
    } catch {
      if (cycle !== generation.current) return;
      stop();
      setMessage('לא ניתן לפתוח את המצלמה. אפשר להקליד את הברקוד.');
    }
  }
  return <form className="shopping-stack" onSubmit={event => { event.preventDefault(); stop(); void lookup(code); }}>
    <video className="shopping-camera" ref={container} playsInline muted hidden={!camera} aria-label="מצלמה לסריקת הברקוד"/>
    <Button tone="secondary" onClick={() => camera || starting ? stop() : void openCamera()}>
      {camera || starting ? 'עצירת מצלמה' : 'הפעלת מצלמה'}
    </Button>
    <label>הזנת ברקוד לבדיקה<input dir="ltr" autoComplete="off" inputMode="numeric" maxLength={14} required value={code}
      onChange={event => { request.current?.abort(); setBusy(false); setFound(null); setCode(event.target.value); }}/></label>
    <Button disabled={busy} type="submit">בדיקת האריזה</Button>
    {message && <Notice tone="warning">{message}</Notice>}
    {found && <div className="shopping-stack"><strong>{found.text}</strong>{match.map(row => <Button key={row.id} tone="secondary" onClick={() => void pick(row)}>בחירת הכמות עבור {row.name}</Button>)}</div>}
  </form>;
}

function Exceptions({ row, session, storeName, storeId, reallocation, busy }: {
  row: Line; session: Session; storeName: Props['storeName']; storeId: string | null; reallocation: Reallocation; busy: boolean;
}) {
  const { api, online } = useApp();
  const navigate = useNavigate();
  const [decision, setDecision] = useState('later');
  const [alternatives, setAlternatives] = useState<Candidate[]>([]);
  const [approved, setApproved] = useState('');
  const [epoch, setEpoch] = useState('');
  const [message, setMessage] = useState('');
  const [checking, setChecking] = useState(false);
  const quantity = session.cart?.find(pick => pick.id === row.id)?.quantity ?? 0;
  const remaining = Math.max(0, row.quantity - quantity);
  const next = openStores(session).filter(id => id != null && id !== storeId) as string[];
  const availableTarget = row.packageTarget && (!quantity ? row.packageTarget
    : row.packageMatch ? { ...row.packageTarget, quantity: row.packageTarget.quantity - quantity * row.packageMatch.perPackage }
    : null);
  const canSubstitute = Boolean(availableTarget && availableTarget.quantity > 0 && row.productId &&
    !row.requirements?.exact_product_id && !row.requirements?.product_id);
  async function alternativesForRemainder() {
    setDecision('alternative');
    setMessage('');
    setAlternatives([]);
    if (!canSubstitute || !online || !session.remaining.releaseId || !storeId) {
      setMessage('אין ראיה עדכנית לחלופה תואמת. אפשר לשמור את הצורך פתוח.');
      return;
    }
    setChecking(true);
    try {
      if (!availableTarget) return;
      const target = { unit: availableTarget.unit, quantity: availableTarget.quantity, allow_excess: availableTarget.allowExcess };
      const reply = await api.catalog({
        operation: 'alternatives', release_id: session.remaining.releaseId,
        source_product_id: row.productId!, mode: 'suggest', text: row.name,
        target, regions: [...new Set(session.remaining.settings.stores.map(store => store.region))], store_ids: [storeId],
        ...(row.requirements && { requirements: row.requirements }),
      }) as unknown as { candidates: Candidate[]; release_id: string };
      const matching = reply.candidates.filter(candidate => candidate.decision === 'awaiting_choice' && candidate.quantity?.commercial_unit === 'package' && candidate.approval_lookup);
      setAlternatives(matching);
      setEpoch(reply.release_id);
      if (!matching.length) setMessage('לא נמצאה חלופה מאומתת לכמות ולתנאים שנבחרו.');
    } catch (error) { setMessage(friendlyError(error)); } finally { setChecking(false); }
  }
  async function apply() {
    if (decision === 'later') { navigate(shoppingPath('/shop', session.sessionId)); return; }
    if (decision === 'summary') { navigate(shoppingPath(session.cart?.length ? '/checkout/review' : '/summary', session.sessionId)); return; }
    if (decision.startsWith('move:')) {
      await reallocation(row, decision.slice(5), remaining);
      return;
    }
    const candidate = alternatives.find(item => item.product.id === approved);
    if (!candidate?.approval_lookup || !candidate.quantity || !storeId || !availableTarget) return;
    setChecking(true);
    try {
      const confirmed = await api.catalog({
        operation: 'resolve_intent', lookup: candidate.approval_lookup,
        ...(row.requirements && { requirements: row.requirements }),
        approval: { product_id: candidate.product.id, release_id: epoch },
      }) as unknown as { state: string; selected_product_id?: string };
      if (confirmed.state !== 'confirmed' || confirmed.selected_product_id !== candidate.product.id) throw new Error('יש לבדוק את החלופה מחדש.');
      await reallocation(row, storeId, Number(candidate.quantity.commercial_quantity), {
        productId: candidate.product.id, name: candidate.product.name, approval: { lookup: candidate.approval_lookup, releaseId: epoch },
        packageTarget: availableTarget,
      });
    } catch (error) { setMessage(friendlyError(error)); } finally { setChecking(false); }
  }
  return <div className="shopping-stack">
    <div className="shopping-identity shopping-rule"><ProductThumb name={row.name}/><div><h1>{row.name}</h1><p>נדרש {formatQuantity(row)} · נאסף <bdi>{quantity}</bdi> · נותר <bdi>{remaining}</bdi></p></div></div>
    <fieldset className="shopping-paper shopping-fieldset"><legend>מה לעשות עם הכמות שלא נמצאה?</legend>
      {canSubstitute && <label className="shopping-choice"><input type="radio" name="resolution" checked={decision === 'alternative'} onChange={() => void alternativesForRemainder()}/><span><strong>למצוא חלופה בסניף זה</strong><small>אישור נפרד לאריזה מתאימה</small></span></label>}
      {next.map(store => <label className="shopping-choice" key={store}><input type="radio" name="resolution" checked={decision === 'move:' + store} onChange={() => setDecision('move:' + store)}/><span><strong>להעביר ל{storeName(store)}</strong><small>רק הכמות שלא נאספה תיכלל בתיקון</small></span></label>)}
      <label className="shopping-choice"><input type="radio" name="resolution" checked={decision === 'later'} onChange={() => setDecision('later')}/><span><strong>להשאיר פתוח</strong><small>אפשר להמשיך לאסוף ולבחור בהמשך</small></span></label>
      <label className="shopping-choice"><input type="radio" name="resolution" checked={decision === 'summary'} onChange={() => setDecision('summary')}/><span><strong>להמשיך לסיום ולבחירת יתרה</strong><small>אפשר להעביר לקנייה הבאה או לוותר במפורש</small></span></label>
    </fieldset>
    {decision === 'alternative' && alternatives.map(candidate => <Button tone="secondary" key={candidate.product.id} aria-pressed={approved === candidate.product.id} onClick={() => setApproved(candidate.product.id)}>
      {candidate.product.name} · {candidate.quantity?.commercial_quantity} אריזות</Button>)}
    {checking && <p role="status">בודקים את האריזה…</p>}
    {message && <Notice tone="warning">{message}</Notice>}
    <div className="action-bar shopping-actions"><Button disabled={busy || checking || decision === 'alternative' && !approved || decision.startsWith('move:') && remaining === 0} onClick={() => void apply()}>
      {decision === 'alternative' ? 'לסקירת החלופה' : decision.startsWith('move:') ? 'לסקירת ההעברה' : 'המשך'}
    </Button></div>
  </div>;
}

function AddNeed({ add, busy }: { add: Props['addNeed']; busy: boolean }) {
  const [name, setName] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [unit, setUnit] = useState<'piece' | 'package' | 'g' | 'ml'>('piece');
  return <form className="shopping-stack" onSubmit={event => {
    event.preventDefault();
    const count = Number(quantity);
    if (name.trim() && Number.isInteger(count) && count > 0 && count <= 999999) void add(name.trim(), count, unit);
  }}>
    <label>שם המוצר<input value={name} required maxLength={150} onChange={event => setName(event.target.value)}/></label>
    <label>כמות<input type="number" dir="ltr" inputMode="numeric" min={1} max={999999} required value={quantity} onChange={event => setQuantity(event.target.value)}/></label>
    <label>יחידת קנייה<select value={unit} onChange={event => setUnit(event.target.value as typeof unit)}><option value="piece">יחידות</option><option value="package">אריזות</option><option value="g">גרמים</option><option value="ml">מ״ל</option></select></label>
    <Notice>המוצר יתווסף כצורך פתוח ללא מחיר. פריטים שכבר נקנו יישארו כפי שנרשמו.</Notice>
    <Button disabled={busy || !name.trim()} type="submit">לסקירת היתרה המעודכנת</Button>
  </form>;
}

function StopCheckout({ session, store, name, picked, estimate, pending, busy, execute }: {
  session: Session; store: string | null; name: string; picked: Line[]; estimate: Estimate; pending?: ReactNode;
  busy: boolean; execute: Execute;
}) {
  const [amount, setAmount] = useState('');
  const [confirmZero, setConfirmZero] = useState(false);
  const [scope, setScope] = useState<'collected_items' | 'unknown' | 'includes_other_items'>('unknown');
  const [validation, setValidation] = useState('');
  const cents = moneyInput(amount);
  const original = aggregateEstimate(session.original.lines.filter(row => row.storeId === store));
  async function close(event: FormEvent) {
    event.preventDefault();
    if (Number.isNaN(cents) || cents === 0 && !confirmZero || !picked.length && cents) {
      setValidation('יש לבדוק את התשלום. סכום אפס דורש אישור, וניתן להזין סכום חיובי רק כשנאספו פריטים.');
      return;
    }
    await execute({ action: 'close-stop', stop: { storeId: store, paidCents: cents, paymentScope: scope } });
  }
  return <Page className="shopping-page shopping-task-page">
    <TopBar title={'סיום ב' + name} back={shoppingPath('/checkout/review', session.sessionId)}/>
    <form className="shopping-stack" onSubmit={close}>
      {pending}
      <div className="shopping-dual">
        <Card><small>מה תוכנן לקנות</small><div className="shopping-tile-money"><Money cents={meaningfulAmount(original)}/></div><small>לפי התכנון המקורי</small></Card>
        <Card><small>מה שנמצא בעגלה</small><div className="shopping-tile-money shopping-green-text"><Money cents={meaningfulAmount(estimate)}/></div><small>{picked.length} פריטים נאספו · אומדן</small></Card>
      </div>
      <Card className="shopping-stack">
        <label><strong>כמה שילמת בסניף? (לא חובה)</strong><input dir="ltr" inputMode="decimal" placeholder="הסכום הכולל בקופה ₪" value={amount} onChange={event => { setAmount(event.target.value); setConfirmZero(false); }}/></label>
        <small className="subtle">אפשר לסיים בלי להזין סכום. אומדן העגלה יישמר בנפרד.</small>
        {cents === 0 && <label className="shopping-check-label"><input type="checkbox" checked={confirmZero} onChange={event => setConfirmZero(event.target.checked)}/> שילמתי ₪0 בפועל</label>}
        {cents != null && Number.isFinite(cents) && <label>מה כלל התשלום?<select value={scope} onChange={event => setScope(event.target.value as typeof scope)}>
          <option value="unknown">לא סומן</option><option value="collected_items">רק הפריטים שנאספו</option><option value="includes_other_items">כלל מוצרים אחרים</option>
        </select></label>}
      </Card>
      <section><h2>פריטים שיירשמו כנקנו ({picked.length})</h2><div className="shopping-paper">
        {picked.map(row => <div key={row.id} className="shopping-line shopping-between"><strong>{row.name}</strong><span>{formatQuantity(row)}</span></div>)}
        {!picked.length && <p className="shopping-line">לא נמצאו פריטים בעגלה.</p>}
      </div></section>
      {validation && <Notice tone="error">{validation}</Notice>}
      <div className="action-bar shopping-actions"><Button type="submit" disabled={busy}>אישור סיום בסניף</Button><ButtonLink tone="secondary" to={shoppingPath('/shop', session.sessionId)}>חזרה לאיסוף</ButtonLink></div>
    </form>
  </Page>;
}

export function VisitScreens({ page, device, session, currentStore, chooseStore, storeName, execute, busy, reallocation, addNeed, pending }: Props) {
  const navigate = useNavigate();
  const [query] = useSearchParams();
  const [quantity, setQuantity] = useState<Line | null>(null);
  const [menu, setMenu] = useState<Line | null>(null);
  const [hideCollected, setHideCollected] = useState(false);
  const [globalMenu, setGlobalMenu] = useState(false);
  const [filter, setFilter] = useState('');
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});
  const [reorder, setReorder] = useState(false);
  const [skipping, setSkipping] = useState(false);
  const [retained, setRetained] = useState<string[]>([]);
  const [orderDraft, setOrderDraft] = useState<string[] | null>(null);
  const [departmentDraft, setDepartmentDraft] = useState<{ item: Line; value: string } | null>(null);
  const [haptics, setHaptics] = useState(false);
  const visitMenuTrigger = useRef<HTMLButtonElement>(null);
  const forSession = (path: string) => shoppingPath(path, session.sessionId);
  const stores = openStores(session);
  const store = stores.includes(currentStore) ? currentStore : stores[0] ?? null;
  const name = storeName(store);
  const visitKey = JSON.stringify([session.sessionId, store]);
  const wake = useVisitWakeLock(page === '/shop' && stores.length && !session.finished ? visitKey : null);
  const visitLayout = useVisitLayout(device, 'visit-layout:' + (store ?? 'manual:' + session.sessionId));
  // Only picks observed after explicit opt-in in this visit. Persist a layout only on Save.
  const [learning, setLearning] = useState<{ key: string; picks: string[] }>();
  const learningHere = learning?.key === visitKey;
  useEffect(() => setLearning(undefined), [visitKey, device]);
  const groupOf = (item: Line) => visitLayout.layout.departments[item.productId ?? item.id] ?? department(item.name);
  const requestedVisit = query.get('visit');
  const closedVisit = page === '/checkout/close' && requestedVisit !== null && session.receipts.some(receipt =>
    (receipt.storeId ?? 'manual') === requestedVisit);
  useEffect(() => {
    if (closedVisit) navigate(shoppingPath(stores.length && session.remaining.lines.length ? '/transition' : '/summary', session.sessionId), { replace: true });
  }, [closedVisit, navigate, session.sessionId, session.remaining.lines.length, stores.length]);
  const baseLines = scopedLines(session, store);
  const pickedById = new Map(session.cart?.filter(row => row.storeId === store).map(row => [row.id, row.quantity]));
  const picked = baseLines.flatMap(row => pickedById.has(row.id) ? [{ ...row, quantity: pickedById.get(row.id)! }] : []);
  const unpicked = baseLines.filter(row => (pickedById.get(row.id) ?? 0) < row.quantity);
  const openUnallocated = session.remaining.lines.filter(row => row.storeId === null && store !== null && !session.cart?.some(pick => pick.id === row.id));
  const available = [...new Set(baseLines.map(groupOf))];
  const groups = [...new Set([...visitLayout.layout.order.filter(group => available.includes(group)), ...available])];
  const observed = [...new Set((learningHere ? learning.picks : []).flatMap(id => {
    const row = baseLines.find(item => item.id === id);
    return row && pickedById.has(id) ? [groupOf(row)] : [];
  }))];
  const visit: Visit = session.visits?.find(value => value.storeId === store) ?? { storeId: store, allocatedNeeds: baseLines.length, fullyCollectedNeeds: 0, cart: emptyEstimate };
  const estimate = visit.cart;
  const row = session.remaining.lines.find(value => value.id === query.get('need'));
  const done = session.totals.needs.fullyPurchased;
  const requested = session.totals.needs.requested;
  const planned = aggregateEstimate(session.remaining.lines.filter(value => value.storeId === store).map(line => shelfLine(line, session.shelfObservations)));
  useEffect(() => {
    setGlobalMenu(false);
    setMenu(null);
  }, [page, visitKey]);
  const percent = visit.allocatedNeeds ? 100 * visit.fullyCollectedNeeds / visit.allocatedNeeds : 0;
  useEffect(() => {
    setFilter('');
    setOrderDraft(null);
    setDepartmentDraft(null);
    setHaptics(false);
    setSkipping(false);
    setHideCollected(false);
    setRetained([]);
  }, [store, session.sessionId]);

  async function collect(row: Line, quantity: number) {
    const result = await execute({ action: 'collect', pick: { id: row.id, quantity, storeId: store } });
    if (result) {
      setQuantity(null);
      if (learningHere) setLearning(previous => {
        if (!previous || previous.key !== visitKey) return previous;
        const picks = quantity > 0 ? [...new Set([...previous.picks, row.id])] : previous.picks.filter(id => id !== row.id);
        return { ...previous, picks };
      });
      if (haptics && quantity > 0) {
        try { navigator.vibrate?.(24); }
        catch { /* Collection is already saved if device feedback is unavailable. */ }
      }
    }
  }
  function moveGroup(index: number, direction: number) {
    setOrderDraft(previous => {
      if (!previous) return previous;
      const next = [...previous];
      const target = index + direction;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }
  function closeOrder() {
    setOrderDraft(null);
    requestAnimationFrame(() => visitMenuTrigger.current?.focus());
  }
  function closeDepartment(item: Line) {
    setDepartmentDraft(null);
    requestAnimationFrame(() => document.getElementById('shopping-actions-' + item.id)?.focus());
  }
  async function endTrip() {
    const choices = session.remaining.lines.map(value => ({ id: value.id, action: decisions[value.id] }));
    if (choices.some(value => !value.action)) return;
    const nextSessionId = choices.some(value => value.action === 'next_trip') ? crypto.randomUUID() : undefined;
    await execute({ action: 'finish', decisions: choices, nextSessionId });
  }
  function allocationLine(item: Line, actions?: ReactNode) {
    return <div className="shopping-line shopping-between" key={item.id}><div className="shopping-identity"><ProductThumb name={item.name} category={department(item.name) === 'ניקיון וטואלטיקה' ? 'ניקוי' : department(item.name)}/>
      <div><strong>{item.name}</strong><div className="subtle">{formatQuantity(item)}</div></div>
    </div>{actions ?? <strong><Money cents={item.estimateCents}/></strong>}</div>;
  }
  async function skipVisit() {
    if (picked.length || baseLines.some(item => !retained.includes(item.id))) return;
    await execute({ action: 'close-stop', stop: { storeId: store, paidCents: null } });
  }

  const quantitySheet = quantity && <QuantitySheet key={quantity.id} row={quantity} quantity={pickedById.get(quantity.id) ?? 0}
    busy={busy} close={() => setQuantity(null)} submit={value => collect(quantity, value)}/>;
  const picksCount = Math.min(visit.fullyCollectedNeeds, visit.allocatedNeeds);

  if (page === '/shop/add') return <Page className="shopping-page"><TopBar title="הוספת צורך לקנייה" back={forSession('/shop')}/>{pending}
    <AddNeed add={addNeed} busy={busy}/></Page>;
  if (page === '/shop/shelf' && row) return <Page className="shopping-page"><TopBar title="עדכון מחיר מדף" back={forSession('/shop')}/>{pending}
    <Inspection key={row.id} row={row} session={session} storeId={store} execute={execute} busy={busy}/></Page>;
  if (page === '/shop/missing' && row) return <Page className="shopping-page shopping-task-page"><TopBar title="לא מצאת את המוצר?" back={forSession('/shop')}/>{pending}
    <Exceptions key={row.id} row={row} session={session} storeName={storeName} storeId={store} reallocation={reallocation} busy={busy}/></Page>;
  if (page === '/shop/verify') return <Page className="shopping-page"><TopBar title="בדיקת ברקוד בסניף" back={forSession('/shop')}/>{pending}
    <VerifyBarcode lines={baseLines} pick={async item => { navigate(forSession('/shop')); setQuantity(item); }}/>{quantitySheet}</Page>;
  if (closedVisit) return <Page role="status">פותחים את המשך הקנייה…</Page>;
  if (page === '/checkout/close' && stores.length && !session.finished) return <StopCheckout key={store} session={session} store={store} name={name} picked={picked} pending={pending} estimate={estimate} busy={busy} execute={execute}/>;
  if (page === '/checkout' || page === '/checkout/review') return <Page className="shopping-page">
    <TopBar title="סיכום לפני הקופה" back={forSession('/shop')}/><div className="shopping-stack">
      {pending}
      <AmountHero cents={meaningfulAmount(estimate)} label={estimate.totalCents == null ? 'אומדן חלקי בעגלה' : 'אומדן בעגלה'}><strong className="shopping-green-text">{picksCount} מתוך {visit.allocatedNeeds} צרכים נאספו</strong></AmountHero>
      {estimate.promotionExplanation && <Notice>{estimate.promotionExplanation.text}</Notice>}
      <PromotionReview session={session} visit={visit} busy={busy} onTransfer={reallocation}/>
      <section><h2>בעגלה כרגע ({picked.length})</h2><div className="shopping-paper">
        {!picked.length && <p className="shopping-line">אין פריטים בעגלה.</p>}
        {picked.map(item => allocationLine(item, <div className="shopping-row-actions"><Button tone="quiet" disabled={busy} onClick={() => setQuantity(baseLines.find(line => line.id === item.id) ?? item)}>עריכה</Button><Button tone="quiet" disabled={busy} onClick={() => void collect(item, 0)}>החזרה למדף</Button></div>))}
      </div></section>
      {unpicked.length > 0 && <section><h2>נותרו לאיסוף ({unpicked.length})</h2><div className="shopping-paper">{unpicked.map(item =>
        allocationLine({ ...item, quantity: item.quantity - (pickedById.get(item.id) ?? 0) }, <span className="shopping-tag shopping-warning">יישאר ביתרה פתוחה</span>))}</div></section>}
      {session.undoableOperationId && <Button tone="quiet" disabled={busy} onClick={() => void execute({ action: 'undo', undoOf: session.undoableOperationId! })}>ביטול שינוי אחרון</Button>}
      <ButtonLink to={forSession('/checkout/close?visit=' + encodeURIComponent(store ?? 'manual'))}>המשך לסיום ב{name}</ButtonLink>
      <ButtonLink to={forSession('/shop')} tone="quiet">חזרה לאיסוף</ButtonLink>
    </div>{quantitySheet}
  </Page>;
  if (page === '/transition') return <Page className="shopping-page">
    <TopBar title="ממשיכים לקנייה הבאה" back="/"/><div className="shopping-stack">
      {pending}
      {session.receipts.length > 0 && <details className="shopping-paper shopping-offer"><summary><strong>הביקור ב{storeName(session.receipts.at(-1)!.storeId)} הסתיים</strong></summary><Receipts receipts={session.receipts} storeName={storeName}/></details>}
      <AmountHero cents={meaningfulAmount(session.totals.remaining)} label={'אומדן לצרכים שנותרו'}><strong className="subtle">מה נשאר בקנייה</strong></AmountHero>
      {stores.length > 0 && <section><h2>הבא בתור · {name}</h2><div className="shopping-paper">
        {baseLines.map(item => allocationLine(item))}
        {!baseLines.length && <p className="shopping-line">אין כרגע צרכים ששויכו לסניף זה.</p>}
      </div></section>}
      {openUnallocated.length > 0 && <Notice tone="warning">{openUnallocated.length} צרכים נותרו ללא סניף או מחיר.</Notice>}
      {stores.length > 0 && <Button disabled={busy} onClick={async () => {
        if (await chooseStore(store)) navigate(forSession('/shop'));
      }}>פתיחת {name}</Button>}
      <div className="shopping-dual"><Button tone="secondary" onClick={() => setReorder(true)}>שינוי או דילוג</Button><ButtonLink tone="secondary" to={forSession('/summary')}>סיום הקנייה</ButtonLink></div>
      {reorder && <Sheet title="בחירת המשך לקנייה" onClose={() => setReorder(false)}><div className="shopping-stack">
        {stores.map(value => <Button tone="secondary" key={value ?? 'manual'} disabled={busy} onClick={async () => {
          if (await chooseStore(value)) setReorder(false);
        }}>{storeName(value)}</Button>)}
        {store !== null && <Button tone="secondary" onClick={() => { setReorder(false); setSkipping(true); }}>דילוג על {name}</Button>}
        <ButtonLink to={shoppingPath('/plan', session.sessionId, { replan: true })}>חישוב מחדש ליתרה</ButtonLink>
        <ButtonLink tone="quiet" to="/">השהיה וחזרה לבית</ButtonLink>
      </div></Sheet>}
      {skipping && <Sheet title={'דילוג על ' + name} onClose={() => setSkipping(false)}>
        <div className="shopping-stack">
          {picked.length > 0 ? <Notice tone="warning">יש לסגור את הקנייה של הפריטים שכבר נאספו או להחזיר אותם למדף לפני דילוג.</Notice> : <>
            <Notice>הצרכים מהסניף יישארו פתוחים לתכנון מחדש. לא יירשם סכום לתשלום.</Notice>
            {baseLines.map(item => <label className="shopping-check-label" key={item.id}>
              <input type="checkbox" checked={retained.includes(item.id)} onChange={event =>
                setRetained(previous => event.target.checked ? [...previous, item.id] : previous.filter(id => id !== item.id))}/>
              להשאיר ביתרה: {item.name} · {formatQuantity(item)}
            </label>)}
            <Button disabled={busy || baseLines.some(item => !retained.includes(item.id))} onClick={() => void skipVisit()}>אישור דילוג ושמירת היתרה</Button>
          </>}
          <Button tone="quiet" onClick={() => { setSkipping(false); setRetained([]); }}>חזרה לבחירת סניף</Button>
        </div>
      </Sheet>}
    </div>
  </Page>;
  if (page === '/summary') {
    const paid = session.totals.actualPaidCents;
    const balance = session.remaining.lines;
    return <Page className="shopping-page"><TopBar title={session.finished ? 'סיכום קנייה' : 'סקירת סיום הקנייה'} back={session.finished ? '/history' : forSession('/transition')}/>
      <div className="shopping-stack">
        {pending}
        <section className="shopping-editorial">
          <strong className="shopping-green-text">{done} מתוך {requested} צרכים נקנו · {session.receipts.length} סניפים</strong>
          <div className="shopping-amount-label"><span className="shopping-hero-money">{moneyOrUnknown(paid)}</span>{paid !== null && <span className="subtle">שולם לפי דיווח</span>}</div>
          {session.totals.receiptsWithoutAmount > 0 && <p className="subtle">{session.totals.receiptsWithoutAmount} ביקורים ללא תשלום מדווח{session.totals.knownPaidCents != null && <> · דווח חלקית <Money cents={session.totals.knownPaidCents}/></>}.</p>}
          <PaymentDifference session={session}/>
          {session.finishedAt && <p className="subtle">{localDate(session.finishedAt)}</p>}
          {session.totals.reportedComparison?.differenceCents != null && session.totals.reportedComparison.differenceCents > 0
            ? <p>הפרש מול אומדן לסל שקול <Money cents={session.totals.reportedComparison.differenceCents}/></p>
            : <p className="subtle">אין השוואת חיסכון מלאה לקנייה זו.</p>}
        </section>
        {session.receipts.length > 0 && <section><h2>ביקורים שנסגרו</h2><Receipts receipts={session.receipts} storeName={storeName}/></section>}
        {balance.length > 0 && <section><h2>מה נשאר ({balance.length})</h2><div className="shopping-paper">
          {balance.map(item => <fieldset className="shopping-fieldset shopping-line" key={item.id}>
            <legend><strong>{item.name}</strong> · {formatQuantity(item)}</legend>
            <div className="shopping-pills">
              {([['next_trip','להעביר לקנייה הבאה'],['defer','להשאיר למועד מאוחר'],['skip','לוותר בקנייה הזאת']] as const).map(([decision, label]) =>
                session.finished ? session.remainderDecisions?.find(row => row.id === item.id)?.action === decision && <span className="shopping-tag" key={decision}>{label}</span>
                  : <button key={decision} type="button" aria-pressed={decisions[item.id] === decision}
                    onClick={() => setDecisions({ ...decisions, [item.id]: decision })}>{label}</button>)}
            </div>
          </fieldset>)}
        </div></section>}
        {session.cart?.length ? <Notice tone="warning">יש לסגור את הביקור או להחזיר את הפריטים שבעגלה לפני סיום הקנייה.</Notice> : null}
        {session.finished
          ? <>{session.remainderSessionId && <ButtonLink to={shoppingPath('/shop', session.remainderSessionId)}>פתיחת הקנייה הבאה</ButtonLink>}<ButtonLink to="/history">להיסטוריית הקניות</ButtonLink></>
          : <><Button disabled={busy || Boolean(session.cart?.length) || balance.some(row => !decisions[row.id])} onClick={() => void endTrip()}>סיום קנייה ושמירה בהיסטוריה</Button>
              <ButtonLink tone="quiet" to={forSession(session.cart?.length ? '/checkout/review' : '/transition')}>להמשיך לקנות</ButtonLink></>}
      </div>
    </Page>;
  }
  if (!stores.length || session.finished) return <Page><TopBar title="מצב קנייה" back="/"/>{pending}<ButtonLink to={forSession('/summary')}>לסיכום הקנייה</ButtonLink></Page>;
  return <Page className="shopping-page shopping-task-page">
    <TopBar title={name} back="/"><button ref={visitMenuTrigger} className="shopping-icon" type="button" aria-label="אפשרויות קנייה" onClick={() => setGlobalMenu(true)}><Icon name="more_horiz"/></button></TopBar>
    <div className="shopping-stack">
      {pending}
      <Card className="shopping-progress">
        <div className="shopping-between"><strong>נאספו {picksCount} מתוך {visit.allocatedNeeds} צרכים</strong><strong className="shopping-green-text">בעגלה <Money cents={meaningfulAmount(estimate)}/></strong></div>
        <div className="shopping-progress-track" role="progressbar" aria-label="התקדמות בסניף" aria-valuenow={picksCount} aria-valuemax={visit.allocatedNeeds || 1} aria-valuemin={0}><span style={{ inlineSize: percent + '%' }}/></div>
        <div className="subtle">אומדן לסניף <Money cents={meaningfulAmount(planned)}/> {estimate.totalCents == null && picked.length > 0 && '· אומדן עגלה חלקי'}</div>
      </Card>
      <PromotionReview session={session} visit={visit} busy={busy} onTransfer={reallocation}/>
      <div className="shopping-pills shopping-department-filters" role="group" aria-label="סינון לפי מחלקה">
        <button type="button" aria-pressed={filter === ''} onClick={() => setFilter('')}>הכל ({baseLines.length})</button>
        {groups.map(group => <button type="button" key={group} aria-pressed={filter === group} onClick={() => setFilter(group)}>{group}</button>)}
      </div>
      {groups.filter(group => !filter || filter === group).map(group => {
        const groupLines = baseLines.filter(item => groupOf(item) === group);
        const left = groupLines.filter(item => (pickedById.get(item.id) ?? 0) < item.quantity).length;
        return <section key={group} className="shopping-department">
          <div className="shopping-between"><h2>{group}</h2><small>{left ? 'נותרו ' + left : 'הושלם'}</small></div>
          {groupLines.map(item => {
            const count = pickedById.get(item.id) ?? 0;
            const complete = count >= item.quantity;
            if (complete && hideCollected) return null;
            return <div className="shopping-line shopping-pick" key={item.id}>
              <button type="button" className="shopping-collect-button" aria-label={(complete ? 'החזרה למדף: ' : 'סימון איסוף: ') + item.name} aria-pressed={complete} disabled={busy}
                onClick={() => (item.unit === 'g' || item.condition || item.requirements && !item.approval) && !complete ? setQuantity(item) : void collect(item, complete ? 0 : item.quantity)}>
                <Icon name={complete ? 'check_circle' : 'radio_button_unchecked'} filled={complete}/>
              </button>
              <div className="shopping-identity"><ProductThumb name={item.name} category={group === 'ניקיון וטואלטיקה' ? 'ניקוי' : group}/><div>
                <strong className={complete ? 'shopping-collected' : undefined}>{item.name}</strong>
                {complete && <span className="shopping-tag shopping-positive">נאסף</span>}
                <div className="subtle">{count > item.quantity && 'בתכנון '}{formatQuantity(item)} · אומדן <Money cents={shelfLine(item, session.shelfObservations).estimateCents}/></div>
                {count > 0 && !complete && <div className="shopping-warning-text">{formatQuantity({ ...item, quantity: count })} נאספו, היתרה פתוחה · {formatQuantity({ ...item, quantity: item.quantity - count })}</div>}
                {count > item.quantity && <div className="shopping-warning-text">נאספו {formatQuantity({ ...item, quantity: count })} · עודף {formatQuantity({ ...item, quantity: count - item.quantity })}</div>}
              </div></div>
              <button id={'shopping-actions-' + item.id} type="button" aria-label={'פעולות עבור ' + item.name} className="shopping-icon" onClick={() => setMenu(item)}><Icon name="more_horiz"/></button>
            </div>;
          })}
        </section>;
      })}
      {openUnallocated.length > 0 && <section className="shopping-department"><h2>צרכים פתוחים בלי שיוך</h2>
        {openUnallocated.map(item => allocationLine(item, <Button tone="quiet" disabled={busy || Boolean(item.lockedStoreId && item.lockedStoreId !== store)} onClick={() => setQuantity(item)}>כמות לאיסוף כאן</Button>))}
      </section>}
      {session.undoableOperationId && <Button tone="quiet" disabled={busy} onClick={() => void execute({ action: 'undo', undoOf: session.undoableOperationId! })}>ביטול הפעולה האחרונה</Button>}
    </div>
    <div className="action-bar shopping-onehand">
      <ButtonLink to={forSession('/shop/add')} tone="secondary" aria-label="הוספת צורך לקנייה"><Icon name="add"/></ButtonLink>
      <ButtonLink to={forSession('/shop/verify')} tone="secondary" aria-label="בדיקת ברקוד"><Icon name="barcode_scanner"/></ButtonLink>
      <ButtonLink to={forSession('/checkout/review')}>סיום בסניף</ButtonLink>
    </div>
    {menu && <Sheet title={menu.name} onClose={() => setMenu(null)}><div className="shopping-stack">
      <Button tone="secondary" disabled={busy} onClick={() => { setQuantity(menu); setMenu(null); }}>עדכון כמות</Button>
      <ButtonLink tone="secondary" to={forSession('/shop/missing?need=' + encodeURIComponent(menu.id))} onClick={() => setMenu(null)}>המוצר חסר</ButtonLink>
      <ButtonLink tone="secondary" to={forSession('/shop/shelf?need=' + encodeURIComponent(menu.id))} onClick={() => setMenu(null)}>עדכון מחיר מדף</ButtonLink>
      <Button tone="secondary" onClick={() => { setDepartmentDraft({ item: menu, value: groupOf(menu) }); setMenu(null); }}>שינוי מחלקה</Button>
    </div></Sheet>}
    {globalMenu && <Sheet title="אפשרויות בסניף" onClose={() => setGlobalMenu(false)}><div className="shopping-stack">
      <ButtonLink tone="secondary" to={forSession('/transition')}>סניפים ויתרה</ButtonLink>
      <ButtonLink tone="secondary" to={shoppingPath('/plan', session.sessionId, { replan: true })}>תכנון יתרה</ButtonLink>
      <Button tone="secondary" aria-pressed={hideCollected} onClick={() => { setHideCollected(!hideCollected); setGlobalMenu(false); }}>
        {hideCollected ? 'הצגת פריטים שנאספו' : 'הסתרת פריטים שנאספו'}
      </Button>
      {groups.length > 1 && <Button tone="secondary" onClick={() => { setOrderDraft(groups); setGlobalMenu(false); }}>סדר מחלקות</Button>}
      {wake.supported && <Button tone="secondary" aria-pressed={wake.enabled} onClick={wake.toggle}>שמירת המסך דולק</Button>}
      {typeof navigator.vibrate === 'function' && <Button tone="secondary" aria-pressed={haptics} onClick={() => setHaptics(value => !value)}>רטט קצר אחרי איסוף</Button>}
      {wake.error && <Notice tone="warning">{wake.error}</Notice>}
      <ButtonLink tone="quiet" to="/">השהיה וחזרה לבית</ButtonLink>
    </div></Sheet>}
    {orderDraft && <Sheet title="סדר מחלקות" onClose={closeOrder}><div className="shopping-stack">
      {store && <label className="shopping-check-label"><input type="checkbox" checked={learningHere}
        onChange={event => {
          setLearning(event.target.checked ? { key: visitKey, picks: [] } : undefined);
          if (!event.target.checked) setOrderDraft(groups);
        }}/>הצעת סדר לפי האיסוף מעכשיו בביקור הזה בלבד</label>}
      {learningHere && observed.length > 1 && <Button tone="secondary" onClick={() =>
        setOrderDraft([...observed, ...groups.filter(group => !observed.includes(group))])}>
        הצעת סדר לפי האיסוף · {observed.join(' ← ')}
      </Button>}
      {visitLayout.layout.previous && <Button tone="quiet" onClick={async () => {
        const snapshot = visitLayout.layout;
        if (await visitLayout.save(current => {
          if (JSON.stringify(snapshot) !== JSON.stringify(current)) throw Error('layout_changed');
          const { previous, ...rest } = current;
          return { ...rest, order: previous ?? current.order };
        })) closeOrder();
      }}>ביטול שינוי הסדר האחרון</Button>}
      {orderDraft.map((group, index) => <div key={group} className="shopping-line shopping-between">
        <strong>{group}</strong><div className="shopping-row-actions">
          <Button tone="quiet" disabled={index === 0} aria-label={'מעלה · ' + group} onClick={() => moveGroup(index, -1)}>מעלה</Button>
          <Button tone="quiet" disabled={index === orderDraft.length - 1} aria-label={'מטה · ' + group} onClick={() => moveGroup(index, 1)}>מטה</Button>
        </div>
      </div>)}
      {visitLayout.error && <Notice tone="warning">{visitLayout.error}</Notice>}
      <Button onClick={async () => {
        if (await visitLayout.save(current => ({ ...current, previous: current.order, order: [...orderDraft, ...current.order.filter(group => !orderDraft.includes(group))] }))) {
          closeOrder();
        }
      }}>שמירת הסדר</Button>
    </div></Sheet>}
    {departmentDraft && <Sheet title="שינוי מחלקה" onClose={() => closeDepartment(departmentDraft.item)}><div className="shopping-stack">
      <label htmlFor="visit-department">מחלקה</label>
      <select id="visit-department" value={departmentDraft.value} onChange={event => setDepartmentDraft({ ...departmentDraft, value: event.target.value })}>
        {departmentOptions.map(value => <option key={value}>{value}</option>)}
      </select>
      {visitLayout.error && <Notice tone="warning">{visitLayout.error}</Notice>}
      <Button onClick={async () => {
        const { item, value } = departmentDraft;
        if (await visitLayout.save(current => ({ ...current, departments: { ...current.departments, [item.productId ?? item.id]: value } }))) {
          setFilter('');
          closeDepartment(item);
        }
      }}>שמירת המחלקה</Button>
    </div></Sheet>}
    {quantitySheet}
  </Page>;
}

export { Receipts };
