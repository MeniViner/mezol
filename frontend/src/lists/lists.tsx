import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { parseShoppingText } from '../../../sdk/client.mjs';
import { useApp, type Draft, type Need } from '../app';
import { Button, ButtonLink, Card, Icon, Money, Notice, Page, ProductThumb, Sheet, TopBar, countLabel } from '../ui';
import { OpenShoppingContexts, shoppingPath } from '../shopping/contexts';
import { usePlanningQuote } from '../shopping/planning-quote';
import { categoryFor, needStatuses, readQuantity, units } from './model';
import { GettingStarted } from './getting-started';
import { regionLabel } from './nearby-region';

export type Announce = (message: string) => void;
export const defaultDraftName = 'קנייה שבועית';
export const newDraft = (name = defaultDraftName): Draft => ({ id: crypto.randomUUID(), name, items: [] });
const itemCount = (count: number) => countLabel(count, 'פריט אחד', 'פריטים');

export function targetPath(path: string, target?: string, extra: Record<string, string> = {}) {
  const params = new URLSearchParams(extra);
  if (target) params.set('target', target);
  return params.size ? path + '?' + params : path;
}

export function makeNeed(value: Omit<Need, 'id'>): Need {
  return { ...value, id: crypto.randomUUID() };
}

export function useListTarget(id?: string) {
  const app = useApp();
  const list = app.lists.find(row => row.id === id);
  const draft = id ? app.drafts.find(row => row.id === id) : app.draft;
  const target = list ?? draft ?? null;
  const unavailable = app.identity && ['unavailable', 'permission_denied'].includes(app.listSync.status);
  const missing = Boolean(unavailable || id && !target);
  async function save(items: Need[]) {
    if (missing || list?.archived) throw new Error('Target not available');
    const row = { ...(target ?? newDraft()), items };
    if (list) await app.saveList(row);
    else await app.saveDraft(row, !target || !id || app.draft?.id === id);
    return row;
  }
  const returnTo = list ? '/lists/' + list.id : targetPath('/list', target?.id);
  return { target, save, returnTo, missing };
}

export function useWrite(announce?: Announce) {
  const { getListSync } = useApp();
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(work: () => void | Promise<void>, success?: string) {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      await work();
      if (success) announce?.(getListSync().pendingCount ? 'השינוי שמור במכשיר וממתין לסנכרון.' : success);
      return true;
    } catch (reason) {
      const e = reason as { status?: number; code?: string; message?: string };
      setError(e.status === 409 || e.message === 'local_conflict' || e.code === 'local_conflict'
        ? 'הרשימה השתנתה. פתחו את הרשימה המעודכנת ובדקו שוב את הפעולה.'
        : 'השינוי לא נשמר. הקלט נשאר ואפשר לנסות שוב.');
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return { busy, error, run };
}

function QuickAdd({ target, announce, placeholder }: {
  target?: string; announce: Announce; placeholder: string;
}) {
  const navigate = useNavigate();
  const { target: destination, save, missing } = useListTarget(target);
  const { identity, storageError } = useApp();
  const [text, setText] = useState('');
  const write = useWrite(announce);
  async function submit(event: FormEvent) {
    event.preventDefault();
    const raw = text.trim();
    if (!raw) return navigate(targetPath('/add', target));
    let rows: Omit<Need, 'id'>[];
    try { rows = parseShoppingText(raw).rows as Omit<Need, 'id'>[]; }
    catch { return navigate(targetPath('/add', target), { state: { text: raw } }); }
    const first = rows[0];
    const intent = first?.intent as { action?: string; status?: string } | undefined;
    if (rows.length !== 1 || intent?.action !== 'add' || intent.status !== 'open' ||
        destination?.items.some(row => row.name === first.name)) {
      return navigate(targetPath('/add', target), { state: { text: raw } });
    }
    const saved = await write.run(async () => {
      await save([...(destination?.items ?? []), makeNeed(first)]);
    }, 'המוצר נוסף לרשימה');
    if (saved) setText('');
  }
  return <div className="mz-list-stack-8">
    <form className="mz-quick" onSubmit={submit}>
      <input value={text} onChange={event => setText(event.target.value)} placeholder={placeholder} aria-label={placeholder} maxLength={400}
        onPaste={event => {
          const raw = event.clipboardData.getData('text/plain');
          if (raw.length <= 400 && !/[\r\n]/u.test(raw)) return;
          event.preventDefault();
          navigate(targetPath('/add', target), { state: { text: raw } });
        }} />
      <Button aria-label="הוספת מוצר" disabled={write.busy || missing || Boolean(storageError && !identity)} tone="secondary" type="submit"><Icon name="add" /></Button>
    </form>
    {write.error && <Notice tone="error">{write.error}</Notice>}
  </div>;
}

export function ChevronLink({ to, title, subtitle, badge }: {
  to: string; title: string; subtitle?: string; badge?: string;
}) {
  return <Link to={to} className="mz-list-link">
    <span className="grow"><strong>{title}</strong>{badge && <small className="mz-tag mz-tag-green">{badge}</small>}
      {subtitle && <small className="subtle">{subtitle}</small>}</span>
    <Icon name="chevron_left" />
  </Link>;
}

export function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return <section className="mz-list-section">
    <header className="mz-section-head"><h2>{title}</h2>{aside}</header>
    {children}
  </section>;
}

function FixedLists({ lists, active, planning }: { lists: Draft[]; active?: boolean; planning: boolean }) {
  const visible = lists.filter(row => !row.archived).slice(0, planning ? 3 : 2);
  return <Section title={active ? 'רשימות אחרות' : 'רשימות קבועות'}
    aside={!active && <Link to="/lists" className="mz-quiet-link">לכל הרשימות</Link>}>
    {visible.length ? <div className={planning && !active ? 'mz-template-links' : 'mz-hairline'}>
      {visible.map(row => <ChevronLink key={row.id} to={'/lists/' + row.id} title={row.name}
        subtitle={itemCount(row.items.length) + ' · תבנית'} />)}
    </div> : <div className="mz-hairline"><ChevronLink to="/lists" title="עדיין אין רשימות קבועות"
      subtitle="ליצירת רשימה לשימוש חוזר" /></div>}
  </Section>;
}

function HomePlanning({ draft, unresolved, announce }: { draft: Draft; unresolved: number; announce: Announce }) {
  const { mode, setMode, online } = useApp();
  const { grouped, directory, error, loading, stale, retry, retryAfterSeconds, settings } = usePlanningQuote({ enabled: !unresolved });
  const quote = grouped?.result;
  const route = quote?.recommended;
  const total = route?.complete ? route.product_estimate_cents : route?.known_estimate_cents;
  const covered = route?.assignments.reduce((count, row) => count + (grouped?.groups[row.line_index]?.length ?? 0), 0) ?? 0;
  const issues = unresolved ? itemCount(unresolved) + ' לבירור' : stale && route ? 'מוצג אומדן קודם · נדרש רענון'
    : error || !online ? 'המחירים לא זמינים כרגע'
      : route?.complete ? (draft.items.length === 1 ? 'נמצא מחיר לפריט' : 'נמצא מחיר לכל ' + draft.items.length + ' הפריטים')
      : route ? 'מידע חלקי · נמצא מחיר ל־' + covered + ' מתוך ' + draft.items.length : 'הרשימה מוכנה להשוואה';
  return <>
    <section className="mz-list-stack-12">
      <div className="mz-section-head"><h1><bdi>{draft.name}</bdi></h1><small className="subtle">{countLabel(draft.items.length, 'צורך אחד', 'צרכים')}</small></div>
      <div className="mz-mode" role="group" aria-label="מצב תכנון הקנייה">
        <button type="button" aria-pressed={mode === 'convenience'} onClick={() => setMode('convenience')}>נוחות</button>
        <button type="button" aria-pressed={mode === 'split'} onClick={() => setMode('split')}>פיצול</button>
      </div>
      <small className="subtle">{mode === 'split' ? 'קנייה בכמה סופרים · עד ' + settings.max + ' עצירות' : 'קנייה בסופר אחד'}</small>
    </section>
    <Card>
      <div className="mz-list-stack-12">
        <div className="mz-section-head">
          <span className={'mz-tag mz-fit ' + (unresolved || error || stale || route && !route.complete ? 'mz-tag-amber' : 'mz-tag-green')}>
            <Icon name={unresolved ? 'tune' : route?.complete ? 'verified' : 'shopping_basket'} />{issues}
          </span>
          {route && <small className="subtle">{countLabel(route.stop_count, 'סניף אחד', 'סניפים')}</small>}
        </div>
        {typeof total === 'number' ? <div className="mz-list-stack-4">
          <div className="mz-inline-wrap"><Money className="mz-price-display" cents={total} />
            <span className="subtle">{route?.complete ? 'מחיר מוצרים משוער' : 'סכום חלקי'}</span>
          </div>
          {route?.complete && !stale && quote?.savings && quote.savings.shelf_cents > 0 && <small className="mz-green">
            חיסכון משוער <Money cents={quote.savings.shelf_cents} /> מול קנייה בסופר אחד
          </small>}
          {Boolean(route?.additional_stop_cost_cents) && <small className="subtle">
            שווי טרחה לפי ההעדפה <Money cents={route?.additional_stop_cost_cents} />
          </small>}
          {stale && quote?.as_of && <small className="subtle">מבדיקה שנערכה ב־{new Date(quote.as_of).toLocaleString('he-IL')}</small>}
        </div> : <p className="subtle" role={loading && online ? 'status' : undefined}>{loading && online
          ? 'בודקים מחירים לסל…' : 'המחירים יוצגו אחרי בחירת סניפים והשוואת הקנייה.'}</p>}
        {error && online && !unresolved && <Notice tone="warning">
          {error}
          <Button tone="quiet" disabled={loading || retryAfterSeconds > 0} onClick={retry}>
            {retryAfterSeconds ? 'אפשר לרענן בעוד ' + retryAfterSeconds + ' שניות' : 'רענון מחירים'}
          </Button>
        </Notice>}
        {directory?.coverageNotice && <Notice tone="warning">{directory.coverageNotice}</Notice>}
        <details className="mz-list-details"><summary>{route ? 'איך הגענו לסכום הזה?' : 'איך מחושב המחיר?'}</summary>
          <p>ההשוואה מבוססת על מחירים מדווחים לסניפים שנבחרו ועל הכמות המבוקשת. מחיר חסר מוצג בנפרד.</p>
          {quote?.best_complete_single && <p>השוואה לסל המלא בסניף אחד: <Money cents={quote.best_complete_single.shelf_total_cents} /></p>}
        </details>
        <ButtonLink to={unresolved ? '/clarify' : '/compare'} tone="primary">
          {unresolved ? 'השלמת הבחירות' : covered ? 'צפייה בתוכנית' : 'השוואת הקנייה'}
        </ButtonLink>
      </div>
    </Card>
    <QuickAdd announce={announce} placeholder="מה חסר בבית? (הוספה לקנייה השבועית)" />
  </>;
}

export function Home({ announce }: { announce: Announce }) {
  const { draft, identity, lists, listSync, trip, storageError, regions } = useApp();
  const [areaOpen, setAreaOpen] = useState(false);
  const unavailable = identity && ['unavailable', 'permission_denied'].includes(listSync.status);
  const planning = draft && draft.items.length > 0;
  const active = trip;
  const items = draft?.items ?? [];
  const unresolved = items.filter(row => {
    const status = (row.intent as { status?: string } | undefined)?.status;
    return status === 'requires_review' || status === 'conditional';
  }).length;
  const total = Math.max(0, active?.total ?? 0);
  const collected = Math.max(0, Math.min(total, active?.collected ?? 0));
  return <>
    <TopBar brand><Link className="mz-icon-link" aria-label="סריקת ברקוד" to="/scan"><Icon name="barcode_scanner" /></Link></TopBar>
    <Page className={'mz-lists-page mz-home-page' + (planning ? ' mz-home-planning' : '')}>
      {storageError && <Notice tone="error">האחסון המקומי אינו זמין כרגע. לא ניתן לשמור שינויים במכשיר.</Notice>}
      {active ? <>
        <div className="mz-list-stack-4"><span className="mz-tag mz-tag-green mz-fit">בקנייה עכשיו</span><h1>{active.title}</h1></div>
        <div className="mz-hairline mz-active-progress">
          <div className="row"><h2 className="grow">{active.store || 'קנייה פעילה'}</h2>
            {total > 0 && <strong className="mz-green">{collected} מתוך {total} נאספו</strong>}</div>
          {total > 0 && <progress value={collected} max={total} aria-label="התקדמות בסניף הפעיל" />}
          <ButtonLink to={shoppingPath('/shop', active.id)} tone="primary">{active.store ? 'המשך קנייה ב' + active.store : 'להמשך הקנייה'}</ButtonLink>
          <ButtonLink to={shoppingPath('/plan', active.id, { replan: true })} tone="quiet">מעבר לתכנון היתרה</ButtonLink>
        </div>
        <div className="mz-list-stack-4">
          <Link className="mz-quick mz-active-add" to={shoppingPath('/shop/add', active.id)}><span className="grow">הוספה ספונטנית לקנייה הפעילה…</span>
            <span className="mz-result-icon"><Icon name="add" /></span></Link>
          <small className="subtle">הפריט ייכנס לסקירת היתרה לפני האישור.</small>
        </div>
      </> : planning ? <HomePlanning draft={draft} unresolved={unresolved} announce={announce} />
        : unavailable ? <h1>רשימת הקנייה אינה זמינה כרגע</h1> : <section className="mz-list-stack-12">
        <div className="mz-list-stack-4">
          <h1>מה צריך לקנות היום?</h1>
          <p className="subtle">כתבו מוצר ראשון, למשל 2 חלב. הרשימה תיווצר כשתוסיפו אותו.</p>
        </div>
        <QuickAdd announce={announce} placeholder="מה חסר בבית? (למשל: 2 חלב, ביצים)" />
        <div className="mz-home-add-actions">
          <ButtonLink to="/add" tone="quiet">הוספה מרובה</ButtonLink>
          <ButtonLink to="/search" tone="quiet"><Icon name="search" /> חיפוש בקטלוג</ButtonLink>
        </div>
      </section>}
      {!active && <button type="button" className="mz-home-area" onClick={() => setAreaOpen(true)} aria-haspopup="dialog">
        <span className="mz-home-area-icon"><Icon name="storefront" /></span>
        <span className="mz-home-area-copy"><strong>סופרים באזור שלי</strong>
          <small>{regions[0] ? regionLabel({ id: regions[0] }) : 'זיהוי מיקום או בחירה ידנית'}</small>
        </span>
        <Icon name="chevron_left" />
      </button>}
      <OpenShoppingContexts />
      {!unavailable && <FixedLists lists={lists} active={Boolean(active)} planning={Boolean(planning)} />}
      {!active && !planning && <nav className="mz-home-shortcuts" aria-label="פעולות מהירות">
        <Link to="/history"><Icon name="history" /><span className="grow">הוספה מהירה מקניות קודמות</span><Icon name="chevron_left" /></Link>
      </nav>}
    </Page>
    {areaOpen && <GettingStarted onClose={() => setAreaOpen(false)} />}
  </>;
}

function NamedListForm({ name = '', submit, busy }: {
  name?: string; submit: (name: string) => Promise<void>; busy: boolean;
}) {
  const [title, setTitle] = useState(name);
  return <form className="stack" onSubmit={event => {
    event.preventDefault();
    if (title.trim()) void submit(title.trim());
  }}>
    <label className="mz-list-stack-4">שם הרשימה<input className="mz-input" value={title} onChange={event => setTitle(event.target.value)} maxLength={150} required /></label>
    <Button disabled={busy || !title.trim()} type="submit">שמירה</Button>
  </form>;
}

export function Library({ announce }: { announce: Announce }) {
  const { lists, draft, drafts, identity, listSync, saveList, saveDraft, composeDraft, storageError } = useApp();
  const unavailable = identity && ['unavailable', 'permission_denied'].includes(listSync.status);
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const [composing, setComposing] = useState(false);
  const [sources, setSources] = useState<string[]>([]);
  const write = useWrite(announce);
  const remaining = drafts.filter(row => row.id !== draft?.id);
  async function create(name: string) {
    const row = newDraft(name);
    const ok = await write.run(() => saveList(row), 'הרשימה נוצרה');
    if (ok) {
      setCreating(false);
      navigate('/lists/' + row.id);
    }
  }
  if (unavailable) return <><TopBar brand /><Page><h1>הרשימות שלי</h1></Page></>;
  return <>
    <TopBar brand><Button tone="quiet" onClick={() => setCreating(true)}><Icon name="add" /> רשימה חדשה</Button></TopBar>
    <Page className="mz-lists-page">
      <h1>הרשימות שלי</h1>
      {storageError && <Notice tone="error">לא הצלחנו לפתוח את הרשימות השמורות.</Notice>}
      <Section title="הקנייה הנוכחית">
        <div className="mz-hairline">
          {draft ? <ChevronLink title={draft.name} badge="בתכנון" subtitle={draft.items.length + ' צרכים'} to={targetPath('/list', draft.id)} />
            : <ChevronLink title="אין קנייה פעילה" to="/add" subtitle="הכנת רשימת קניות" />}
        </div>
      </Section>
      <Section title="רשימות קבועות" aside={<small className="subtle">תבניות לשימוש חוזר</small>}>
        <div className="mz-hairline">
          {!lists.length && <p className="mz-empty">הרשימות שתיצרו יופיעו כאן.</p>}
          {lists.map(row => <ChevronLink key={row.id} title={row.name} to={'/lists/' + row.id}
            subtitle={itemCount(row.items.length)} badge={row.archived ? 'בארכיון' : undefined} />)}
        </div>
      </Section>
      {lists.filter(row => !row.archived && row.items.length).length > 1 &&
        <Button tone="secondary" onClick={() => { setSources([]); setComposing(true); }}>
          <Icon name="library_add" /> הכנת קנייה מכמה רשימות
        </Button>}
      <Section title="טיוטות">
        <div className="mz-hairline">
          {!remaining.length && <p className="mz-empty">אין טיוטות נוספות כרגע.</p>}
          {remaining.map(row => <ChevronLink key={row.id} to={targetPath('/list', row.id)} title={row.name}
            subtitle={itemCount(row.items.length)} />)}
        </div>
        <Button tone="quiet" disabled={write.busy} onClick={async () => {
          const row = newDraft();
          if (await write.run(() => saveDraft(row, false), 'טיוטה חדשה נשמרה')) navigate(targetPath('/list', row.id));
        }}><Icon name="add" /> טיוטה חדשה</Button>
      </Section>
      {write.error && !creating && <Notice tone="error">{write.error}</Notice>}
    </Page>
    {composing && <Sheet title="הכנת קנייה מכמה רשימות" onClose={() => setComposing(false)}>
      <div className="stack">
        {lists.filter(row => !row.archived && row.items.length).map(row => <label className="mz-choice-check" key={row.id}>
          <input type="checkbox" checked={sources.includes(row.id)} onChange={event => setSources(old =>
            event.target.checked ? [...old, row.id] : old.filter(id => id !== row.id)
          )} />
          <span><bdi>{row.name}</bdi> <small className="subtle">{itemCount(row.items.length)}</small></span>
        </label>)}
        {write.error && <Notice tone="error">{write.error}</Notice>}
        <Button disabled={!sources.length || write.busy} onClick={async () => {
          const id = crypto.randomUUID();
          const selection = lists.filter(row => sources.includes(row.id)).map(row => ({ listId: row.id, itemIds: row.items.map(item => item.id) }));
          if (await write.run(() => composeDraft(id, selection), 'נוצרה קנייה חדשה מהרשימות שנבחרו')) {
            setComposing(false);
            navigate(targetPath('/list', id));
          }
        }}>הכנת קנייה חדשה</Button>
      </div>
    </Sheet>}
    {creating && <Sheet title="רשימה חדשה" onClose={() => setCreating(false)}>
      <NamedListForm submit={create} busy={write.busy} />
      {write.error && <Notice tone="error">{write.error}</Notice>}
    </Sheet>}
  </>;
}

export function ItemEditor({ row, onSave, onDelete, busy }: {
  row: Need; onSave: (row: Need) => void; onDelete?: () => void; busy: boolean;
}) {
  const [name, setName] = useState(row.name);
  const [quantityText, setQuantity] = useState(String(row.quantity));
  const [unit, setUnit] = useState(row.unit);
  const [note, setNote] = useState(row.note ?? '');
  const [category, setCategory] = useState(row.category ?? '');
  const quantity = readQuantity(quantityText, unit);
  const exact = Boolean(row.productId);
  return <form className="stack" onSubmit={event => {
    event.preventDefault();
    if (quantity !== null && name.trim()) onSave({ ...row, name: name.trim(), quantity, unit, note: note.trim(), category: category.trim() });
  }}>
    <label className="mz-list-stack-4">שם המוצר<input className="mz-input" value={name} onChange={event => setName(event.target.value)} maxLength={180} readOnly={exact} required /></label>
    <div className="mz-fields-pair">
      <label className="mz-list-stack-4">כמות<input className="mz-input mz-num" dir="ltr" inputMode="decimal" value={quantityText} onChange={event => setQuantity(event.target.value)} required /></label>
      <label className="mz-list-stack-4">יחידה<select className="mz-input" value={unit} onChange={event => setUnit(event.target.value as Need['unit'])} disabled={exact}>
        {Object.entries(units).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
      </select></label>
    </div>
    {quantity === null && <small className="subtle">יש להזין כמות חיובית המתאימה ליחידה.</small>}
    <label className="mz-list-stack-4">קטגוריה<input className="mz-input" value={category} onChange={event => setCategory(event.target.value)} maxLength={100} /></label>
    <label className="mz-list-stack-4">הערה<textarea className="mz-input" value={note} onChange={event => setNote(event.target.value)} maxLength={400} rows={2} /></label>
    <Button disabled={!name.trim() || quantity === null || busy} type="submit">שמירת הפריט</Button>
    {onDelete && <Button tone="danger" disabled={busy} type="button" onClick={onDelete}>הסרת הפריט</Button>}
  </form>;
}

function displayQuantity(item: Need) {
  if (item.unit === 'g' && item.quantity >= 1000) return item.quantity / 1000 + ' ' + units.kg;
  if (item.unit === 'ml' && item.quantity >= 1000) return item.quantity / 1000 + ' ' + units.l;
  return item.quantity + ' ' + units[item.unit];
}

export function ListDetail({ target, template, announce }: { target?: string; template?: boolean; announce: Announce }) {
  const { draft, lists, listSync, identity, saveDraft, saveList, composeDraft, changeList, moveItem, undo, mode, trip } = useApp();
  const navigate = useNavigate();
  const { target: row, save, missing } = useListTarget(target);
  const [editing, setEditing] = useState<Need>();
  const [renaming, setRenaming] = useState(false);
  const [moveTarget, setMoveTarget] = useState('');
  const [shownUndo, setShownUndo] = useState(false);
  const [selected, setSelected] = useState<string[]>(() => row?.items.map(item => item.id) ?? []);
  const write = useWrite(announce);
  const items = row?.items ?? [];
  const otherLists = lists.filter(list => list.id !== row?.id && !list.archived);
  const groups = new Map<string, { category: ReturnType<typeof categoryFor>; items: Need[] }>();
  for (const item of items) {
    const category = categoryFor(item.name, item.category);
    const group = groups.get(category.id) ?? { category, items: [] };
    group.items.push(item);
    groups.set(category.id, group);
  }
  const open = items.filter(item => !item.productId && (item.intent as { status?: string } | undefined)?.status !== 'flexible').length;
  const selectedCount = items.filter(item => selected.includes(item.id)).length;
  async function modify(item: Need | null) {
    if (!editing) return;
    const saved = await write.run(() => save(item
      ? items.map(existing => existing.id === item.id ? item : existing)
      : items.filter(existing => existing.id !== editing.id)).then(() => {}), item ? 'הפריט נשמר' : 'הפריט הוסר');
    if (saved) {
      setEditing(undefined);
      setShownUndo(true);
    }
  }
  async function copyToDraft() {
    if (!row) return;
    const itemIds = items.filter(item => selected.includes(item.id)).map(item => item.id);
    if (!itemIds.length) return;
    const draftId = crypto.randomUUID();
    const saved = await write.run(async () => { await composeDraft(draftId, [{ listId: row.id, itemIds }]); }, 'נוצרה קנייה חדשה מהבחירה');
    if (saved) navigate(targetPath('/list', draftId));
  }
  return <>
    <TopBar title={row?.name ?? defaultDraftName} titleAs="h1" back={template ? '/lists' : '/'}>
      {row && <Button tone="quiet" aria-label="ניהול רשימה" onClick={() => setRenaming(true)}><Icon name="more_horiz" /></Button>}
    </TopBar>
    <Page className="mz-lists-page">
      {missing && <Notice tone="warning">הרשימה הזאת אינה זמינה בהקשר הנוכחי.</Notice>}
      {row?.archived && <Notice tone="warning">הרשימה בארכיון. אפשר לשחזר אותה מתפריט הרשימה.</Notice>}
      {template && !row?.archived ? <div className="mz-section-head">
        <Button tone="quiet" onClick={() => setSelected(selectedCount === items.length ? [] : items.map(item => item.id))}>
          <Icon name="done_all" /> {selectedCount === items.length ? 'ביטול בחירת הכול' : 'בחירת כל הפריטים'}
        </Button>
        <small className="subtle">נבחרו {selectedCount} מתוך {items.length}</small>
      </div> : <p className="subtle">{itemCount(items.length)} · {countLabel(groups.size, 'קטגוריה אחת', 'קטגוריות')} · מצב תכנון: {mode === 'split' ? 'פיצול' : 'נוחות'}</p>}
      {!template && open > 0 && <Notice tone="warning"><div className="mz-section-head">
        <span><Icon name="tune" /> {itemCount(open)} בלי בחירת מוצר מדויק</span>
        <Link to={targetPath('/clarify', row?.id)} className="mz-quiet-link">לבחירה</Link>
      </div></Notice>}
      {!missing && !items.length && <div className="mz-hairline"><p className="mz-empty">הרשימה עדיין ריקה. אפשר להוסיף פריט ראשון.</p></div>}
      {[...groups.values()].map(({ category, items: group }) => <Section key={category.id} title={category.name}
        aside={!template && <small className="subtle">{itemCount(group.length)}</small>}>
        <div className={template ? 'mz-hairline' : 'mz-item-list'}>
          {group.map(item => {
            const status = (item.intent as { status?: keyof typeof needStatuses } | undefined)?.status ?? (item.productId ? 'confirmed' : 'open');
            return <div className="mz-item-row" key={item.id}>
              {template && !row?.archived && <label className="mz-check-target">
                <input type="checkbox" aria-label={'בחירת ' + item.name} checked={selected.includes(item.id)}
                  onChange={event => setSelected(old => event.target.checked ? [...old, item.id] : old.filter(id => id !== item.id))} />
              </label>}
              <ProductThumb name={item.name} category={category.id} />
              <div className="grow mz-list-stack-4">
                <strong>{item.name}</strong>
                <small className="subtle">{item.note || needStatuses[status] || 'צורך פתוח'}</small>
              </div>
              <button type="button" className="mz-quantity-label" aria-label={'עריכת כמות ' + item.name}
                onClick={() => { setMoveTarget(''); setEditing(item); }} disabled={row?.archived}><bdi>{displayQuantity(item)}</bdi></button>
              {!template && <button type="button" className="mz-list-icon-button" aria-label={'אפשרויות ' + item.name} onClick={() => { setMoveTarget(''); setEditing(item); }}><Icon name="more_horiz" /></button>}
            </div>;
          })}
        </div>
      </Section>)}
      {template && !row?.archived && !missing && <QuickAdd target={row?.id} announce={announce} placeholder={'הוספת פריט ל' + (row?.name ?? 'רשימה')} />}
      {shownUndo && <Notice tone={listSync.pendingCount ? 'info' : 'success'}><div className="mz-section-head">
        <span>{listSync.pendingCount ? 'השינוי שמור במכשיר וממתין לסנכרון' : 'השינוי נשמר'}</span><Button tone="quiet" disabled={write.busy} onClick={async () => {
          if (await write.run(undo, 'השינוי בוטל')) setShownUndo(false);
        }}>ביטול השינוי</Button>
      </div></Notice>}
      {write.error && !editing && !renaming && <Notice tone="error">{write.error}</Notice>}
      {!missing && !row?.archived && <div className="action-bar mz-list-actions">
        {template ? <Button disabled={!selectedCount || write.busy} onClick={copyToDraft}>
          {selectedCount === 1 ? 'הכנת קנייה מפריט אחד' : `הכנת קנייה מ־${itemCount(selectedCount)}`}
        </Button> : <>
          <ButtonLink to={targetPath('/add', row?.id)} tone="secondary" aria-label="הוספת מוצרים"><Icon name="add" /></ButtonLink>
          <ButtonLink to={targetPath('/scan', row?.id)} tone="secondary" aria-label="סריקת ברקוד"><Icon name="barcode_scanner" /></ButtonLink>
          {trip && <ButtonLink to={shoppingPath('/shop', trip.id)} tone="secondary">המשך קנייה</ButtonLink>}
          <Button disabled={!items.length || write.busy} onClick={async () => {
            if (!row) return;
            if (draft?.id === row.id || await write.run(() => saveDraft(row, true))) {
              navigate(trip ? '/compare?new=1' : '/compare');
            }
          }}>{trip ? 'תכנון קנייה חדשה' : 'השוואת הקנייה'}</Button>
        </>}
      </div>}
    </Page>
    {editing && <Sheet title={editing.name} onClose={() => setEditing(undefined)}>
      {write.error && <Notice tone="error">{write.error}</Notice>}
      <ItemEditor key={editing.id} row={editing} onSave={item => void modify(item)} onDelete={() => void modify(null)} busy={write.busy} />
      {template && row && otherLists.length > 0 && (identity
        ? <p className="subtle">העברת פריטים בין רשימות זמינה כרגע רק לרשימות מקומיות.</p>
        : <div className="stack">
          <label className="mz-list-stack-4">העברה לרשימה אחרת<select className="mz-input" value={moveTarget} onChange={event => setMoveTarget(event.target.value)}>
            <option value="">בחירת רשימה</option>{otherLists.map(list => <option key={list.id} value={list.id}>{list.name}</option>)}
          </select></label>
          <Button tone="quiet" disabled={write.busy || !moveTarget} onClick={async () => {
            if (await write.run(() => moveItem(row.id, moveTarget, editing.id), 'הפריט הועבר')) {
              setEditing(undefined);
              setShownUndo(true);
            }
          }}>העברת הפריט</Button>
        </div>)}
      {!editing.productId && <ButtonLink tone="quiet" to={targetPath('/search', row?.id, { q: editing.name, need: editing.id })}>בחירת מוצר מהקטלוג</ButtonLink>}
    </Sheet>}
    {renaming && row && <Sheet title="ניהול רשימה" onClose={() => setRenaming(false)}>
      {write.error && <Notice tone="error">{write.error}</Notice>}
      {!row.archived && <NamedListForm name={row.name} busy={write.busy} submit={async name => {
        const updated = { ...row, name };
        const ok = await write.run(() => template ? saveList(updated) : saveDraft(updated, draft?.id === row.id), 'שם הרשימה נשמר');
        if (ok) setRenaming(false);
      }} />}
      {template && !row.archived && <Button tone="secondary" disabled={write.busy} onClick={async () => {
        const copy = newDraft(('עותק של ' + row.name).slice(0, 150));
        copy.items = row.items.map(item => ({ ...item, id: crypto.randomUUID() }));
        if (await write.run(() => saveList(copy), 'הרשימה שוכפלה')) {
          setRenaming(false);
          navigate('/lists/' + copy.id);
        }
      }}>שכפול הרשימה</Button>}
      {template && <Button tone="quiet" disabled={write.busy} onClick={async () => {
        if (await write.run(() => Promise.resolve(changeList(row.id, row.archived ? 'restore' : 'archive')), row.archived ? 'הרשימה שוחזרה' : 'הרשימה הועברה לארכיון')) setRenaming(false);
      }}>{row.archived ? 'שחזור מהארכיון' : 'העברה לארכיון'}</Button>}
    </Sheet>}
  </>;
}
