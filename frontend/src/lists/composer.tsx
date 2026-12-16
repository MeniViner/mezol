import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { activeSallyItems } from '../../../hosting/sally-items.js';
import { chooseNeed, clarificationQueue, parseShoppingText } from '../../../sdk/client.mjs';
import { useApp, type Need } from '../app';
import { approveDraft, proposeDraft } from './resolve-draft.mjs';
import { excludedStores, readPolicy, reviewRequiredPreferences } from '../shopping/preferences';
import { Button, ButtonLink, Icon, Notice, Page, Sheet, TopBar } from '../ui';
import { ItemEditor, makeNeed, Section, targetPath, useListTarget, useWrite, type Announce } from './lists';
import { needStatuses, normalizeLabel, readQuantity, units } from './model';
import { VoiceInput } from './voice-input';

type Intent = {
  raw: string;
  status: keyof typeof needStatuses;
  action: 'add' | 'remove' | 'suggest';
  condition?: 'promotion' | 'preference' | 'other' | null;
  reference?: 'usual' | null;
  approximate?: boolean;
};
type Proposal = { policyKey: string; product: { id: string }; pricedStores: string[]; release: string; regions: string[]; label: string };
type PreviewRow = { proposal?: Proposal; declined?: boolean; need: Need; action: 'add' | 'exclude' | 'merge' | 'remove'; targetId?: string };
const readIntent = (need: Need): Intent => need.intent as Intent;

function parse(raw: string): PreviewRow[] {
  const parsed = parseShoppingText(raw).rows as Omit<Need, 'id'>[];
  return parsed.map(row => ({
    need: makeNeed(row),
    action: (row.intent as Intent).action === 'add' ? 'add' : 'exclude',
  }));
}

function duplicateOf(need: Need, existing: Need[]) {
  const intent = readIntent(need);
  if (need.productId || need.note || intent.action !== 'add' || intent.condition || intent.reference || intent.status !== 'open') return;
  return existing.find(row => !row.productId && !row.note && row.unit === need.unit &&
    normalizeLabel(row.name) === normalizeLabel(need.name) &&
    readIntent(row)?.action === 'add' && readIntent(row)?.status === 'open' &&
    !readIntent(row)?.condition && !readIntent(row)?.reference);
}

function removalOptions(need: Need, existing: Need[]) {
  const target = normalizeLabel(need.name);
  const label = (text: string) => normalizeLabel(text).replace(/^ה(?=\p{Script=Hebrew})/u, '');
  return existing.filter(row => target === normalizeLabel(row.name) || label(target) === label(row.name));
}

function applyRows(rows: PreviewRow[], existing: Need[]) {
  let result = existing.slice();
  for (const { need, action, targetId } of rows) {
    if (action === 'exclude') continue;
    if (action === 'add') {
      if (!need.name.trim() || need.name.length > 180 || readQuantity(String(need.quantity), need.unit) === null)
        throw new Error('Invalid list row');
      result.push(need);
      continue;
    }
    const current = result.find(item => item.id === targetId);
    if (!current) throw new Error('Review changed row');
    if (action === 'remove') {
      result = result.filter(item => item.id !== targetId);
    } else {
      if (!duplicateOf(need, [current])) throw new Error('Merge basis changed');
      const sum = Math.round((current.quantity + need.quantity) * 1000) / 1000;
      const quantity = readQuantity(String(sum), current.unit);
      if (quantity === null) throw new Error('Invalid merged quantity');
      result = result.map(item => item.id === targetId ? { ...item, quantity } : item);
    }
  }
  return result;
}

function combinedQuantity(existing: Need, rows: PreviewRow[]) {
  const changes = rows.filter(row => row.targetId === existing.id && row.action === 'merge');
  try {
    const [result] = applyRows(changes, [existing]);
    const parts = [existing.quantity, ...changes.map(row => row.need.quantity)];
    return <small className="subtle">כמות לאחר איחוד · <bdi dir="ltr">{parts.join(' + ')} = {result.quantity}</bdi> {units[result.unit]}</small>;
  } catch {
    return <small>יש לבדוק את הכמות לפני האיחוד.</small>;
  }
}

function describe(row: Need) {
  const intent = readIntent(row);
  if (intent.action === 'remove') return 'בקשת הסרה · בחרו פריט קיים לאישור';
  if (intent.action === 'suggest') return 'בקשת הצעה · אפשר לערוך אותה לצורך מסוים';
  if (intent.condition === 'promotion') return 'רק אם יש מבצע מתאים';
  if (intent.reference) return 'דורש זיהוי של המוצר הקבוע';
  return (intent.approximate ? 'בערך ' : '') + row.quantity + ' ' + units[row.unit];
}

export function Composer({ initial, target, announce }: { initial: string; target?: string; announce: Announce }) {
  const navigate = useNavigate();
  const { target: destination, save, returnTo, missing } = useListTarget(target);
  const [text, setText] = useState(initial);
  const [rows, setRows] = useState<PreviewRow[]>(() => { try { return parse(initial); } catch { return []; } });
  const [error, setError] = useState(initial.length > 12000 ? 'הטקסט ארוך מדי. אפשר לפצל אותו לכמה רשימות קצרות.' : '');
  const [editing, setEditing] = useState<Need>();
  const [sallySource, setSallySource] = useState(false);
  const [closing, setClosing] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const write = useWrite(announce);
  const count = rows.filter(row => row.action === 'add' || row.action === 'merge').length;
  const removals = rows.filter(row => row.action === 'remove').length;
  const existing = destination?.items ?? [];
  const selectedNeeds = rows.filter(row => row.action !== 'exclude').map(row => row.need);
  const openReviews: Need[] = clarificationQueue(selectedNeeds).flatMap((item: { index: number }) => {
    const row = selectedNeeds[item.index];
    return row && readIntent(row).action === 'add' ? [row] : [];
  });
  const pending = openReviews.length;
  const selected = rows.some(row => row.action !== 'exclude');
  const title = destination?.name ?? 'קנייה שבועית';

  const { api, regions, online, preferredStores, identity, scope, actorKey } = useApp();
  const [resolving, setResolving] = useState(false);
  const lookup = useRef<AbortController | null>(null);
  const context = JSON.stringify([actorKey, regions, preferredStores, target, online]);
  useEffect(() => {
    setRows(current => current.map(row => ({ ...row, proposal: undefined })));
    setResolving(false);
    return () => lookup.current?.abort();
  }, [context]);

  async function suggest(preview: PreviewRow[]) {
    if (!online || !regions.length || sallySource || !preview.length || preview.length > 50) return;
    const controller = new AbortController();
    lookup.current?.abort();
    lookup.current = controller;
    const { signal } = controller;
    setResolving(true);
    const timer = setTimeout(() => {
      if (signal.aborted) return;
      controller.abort();
      setResolving(false);
      setError('בדיקת המחירים התעכבה. אפשר לשמור את הצרכים ללא התאמה.');
    }, 30000);
    try {
      if (identity && !scope) return;
      const policy = identity && scope ? await readPolicy(api, scope, destination?.id, signal) : null;
      const required = policy?.preferences.filter(p => p.kind === 'required') ?? [];
      const review = required.length ? async (needs: Parameters<typeof reviewRequiredPreferences>[2], release: string) =>
        (await reviewRequiredPreferences(api, policy, needs, release, regions, signal)).rows : undefined;
      const preferred = policy?.preferences.filter(p => p.kind === 'preferred' && p.targetKind === 'sku').map(p => p.targetId);
      const selectedStores = regions.includes(preferredStores.region) ? preferredStores.ids : [];
      const suggestions = await proposeDraft(preview.map(row => row.need), api.catalog, regions,
        selectedStores, signal, preferred, excludedStores(policy), review);
      if (!signal.aborted) setRows(prior => prior.map((row,i) => row.need === preview[i]?.need && suggestions[i]
        ? { ...row, proposal: { ...suggestions[i], policyKey: JSON.stringify(required) } } : row));
    } catch {
      if (!signal.aborted) setError('התאמת המוצרים אינה זמינה כרגע. אפשר לשמור את הצרכים כפי שנכתבו.');
    } finally {
      clearTimeout(timer);
      if (controller === lookup.current) setResolving(false);
    }
  }

  function updateText(value: string) {
    lookup.current?.abort();
    setResolving(false);
    setText(value);
    setRows([]);
    setError('');
  }
  function parseText(event: FormEvent) {
    event.preventDefault();
    if (!text.trim()) return;
    try {
      if (sallySource && /https?:\/\//i.test(text)) {
        setError('הדביקו את טקסט הרשימה שהעתקתם מסאלי. אי אפשר לייבא קישור.');
        return;
      }
      const preview = parse(sallySource ? activeSallyItems(text) : text);
      setRows(preview);
      void suggest(preview);
      setError(preview.length ? '' : 'לא נמצאו פריטים בטקסט. אפשר לערוך ולנסות שוב.');
    } catch {
      setError('לא הצלחנו להכין תצוגה מקדימה. נסו עד 100 שורות, או הוסיפו פריט ידנית.');
    }
  }
  async function commit() {
    let next: Need[];
    try {
      next = applyRows(rows, existing);
    } catch {
      setError('אחת הכמויות או ההסרות דורשת בדיקה. ערכו את השורה או בטלו את סימונה.');
      return;
    }
    const result = await write.run(async () => {
      const proposed = new Map(rows.flatMap(row => row.proposal && !row.declined && row.action === 'add'
        ? [[row.need.id, row.proposal] as const] : []));
      if (proposed.size) {
        const controller = new AbortController();
        lookup.current = controller;
        const deadline = setTimeout(() => controller.abort(), 30000);
        try {
          if (identity) {
            if (!scope) throw new Error('scope_changed');
            const policy = await readPolicy(api, scope, destination?.id, controller.signal);
            const blocked = new Set(excludedStores(policy));
            const policyKey = JSON.stringify(policy.preferences.filter(p => p.kind === 'required'));
            if ([...proposed.values()].some(p => p.policyKey !== policyKey) ||
                [...proposed.values()].some(p => p.pricedStores.every(id => blocked.has(id))))
              throw new Error('review_policy');
          }
          next = await approveDraft(next, proposed, api.catalog, controller.signal) as Need[];
          controller.signal.throwIfAborted();
        } catch {
          setRows(current => current.map(row => ({ ...row, proposal: undefined })));
          throw new Error('לא ניתן לאמת את ההתאמות. אפשר לשמור ללא בחירת מוצרים או לבצע סקירה מחדש.');
        } finally {
          clearTimeout(deadline);
        }
      }
      await save(next);
      navigate(returnTo);
    }, 'הרשימה עודכנה');
    if (result) setText('');
  }
  function patch(id: string, change: Partial<PreviewRow>) {
    setRows(prior => prior.map(row => row.need.id === id ? { ...row, ...change } : row));
  }

  return <>
    <TopBar title="הוספת מוצרים">
      <Button tone="quiet" aria-label="סגירת הוספת מוצרים" onClick={() => text.trim() ? setClosing(true) : navigate(returnTo)}><Icon name="close" /></Button>
    </TopBar>
    <Page className="mz-lists-page mz-composer-page">
      {missing ? <Notice tone="warning">יעד ההוספה אינו זמין. חזרו ובחרו רשימה קיימת.</Notice>
        : <span className="subtle mz-composer-destination">יעד: {title}</span>}
      <form className="mz-list-stack-12" onSubmit={parseText}>
        <div className="mz-composer-input">
          <textarea ref={composerInput} value={text} rows={3} maxLength={12000} onChange={event => updateText(event.target.value)}
            onPaste={event => {
              const field = event.currentTarget;
              const replaced = field.selectionEnd - field.selectionStart;
              if (text.length - replaced + event.clipboardData.getData('text/plain').length > 12000) {
                event.preventDefault();
                setError('הטקסט המודבק ארוך מדי. חלקו אותו למקטעים קצרים יותר.');
              }
            }}
            aria-label="מה צריך לקנות?" placeholder="מה צריך לקנות? אפשר להקליד או להדביק רשימה שלמה…" />
          <div className="mz-composer-tools">
            {!text.trim() && <ButtonLink tone="quiet" to={targetPath('/scan', destination?.id)}><Icon name="barcode_scanner" /> סריקה</ButtonLink>}
            <Button type="button" tone="quiet" onClick={async () => {
              try {
                const value = await navigator.clipboard.readText();
                if (value.length > 12000) setError('הטקסט המודבק ארוך מדי. חלקו אותו למקטעים קצרים יותר.');
                else updateText(value);
              }
              catch { composerInput.current?.focus(); setError('הדביקו את הטקסט ישירות בשדה.'); }
            }}><Icon name="content_paste" /> הדבקה</Button>
            <VoiceInput onError={setError} onTranscript={value => {
              const combined = text.trim() ? text.trimEnd() + '\n' + value : value;
              if (combined.length > 12000) {
                setError('ההכתבה חורגת ממגבלת הטקסט. אפשר לערוך את הקלט ולהמשיך להקליד.');
                return;
              }
              updateText(combined);
              composerInput.current?.focus();
            }} />
            <Button tone="quiet" type="button" onClick={() => fileInput.current?.click()}><Icon name="upload_file" /> ייבוא</Button>
            <Button tone="quiet" type="button" disabled={!text} onClick={() => updateText('')}>ניקוי</Button>
            <input hidden ref={fileInput} type="file" accept=".txt,text/plain" onChange={async event => {
              const input = event.currentTarget;
              const file = input.files?.[0];
              input.value = '';
              if (!file) return;
              if (file.size > 48_000) {
                setError('בחרו קובץ טקסט קצר יותר, עד 12,000 תווים.');
                return;
              }
              try {
                const value = await file.text();
                if (value.length > 12000) setError('הקובץ ארוך מדי. אפשר לפצל אותו לקבצים קטנים יותר.');
                else updateText(value);
              } catch {
                setError('קריאת הקובץ נכשלה. אפשר להדביק את הטקסט במקום זאת.');
              }
            }} />
          </div>
        </div>
        {!rows.length && <label className="row">
          <input type="checkbox" checked={sallySource} onChange={event => { setSallySource(event.target.checked); setError(''); }} />
          הטקסט הועתק מסאלי
        </label>}
        {sallySource && <small className="subtle">פריטים שסומנו כאסופים יישארו ברשימה המקורית.</small>}
        {!rows.length && <Button disabled={!text.trim()} type="submit">סקירת רשימת המוצרים</Button>}
      </form>
      {(error || write.error) && <Notice tone="error">{error || write.error}</Notice>}
      {!!rows.length && <Section title="טיוטת פענוח" aside={<small className="subtle">{count} להוספה · {removals} להסרה{pending ? ' · ' + pending + ' לבירור' : ''}</small>}>
        <div className="mz-hairline">
          {rows.map(({ need, action, targetId, proposal, declined }) => {
            const intent = readIntent(need);
            const duplicate = duplicateOf(need, existing);
            const removals = intent.action === 'remove' ? removalOptions(need, existing) : [];
            return <div key={need.id} className="mz-preview-row">
              <div className="mz-section-head">
                <div className="mz-list-stack-4">
                  <strong>{need.name} {duplicate && <small className="mz-tag mz-tag-amber">כבר ברשימה</small>}</strong>
                  <span className="subtle">{describe(need)}</span>
                  {action === 'merge' && duplicate && targetId === duplicate.id && combinedQuantity(duplicate, rows)}
                </div>
                <div className="row">
                  <button type="button" className="mz-list-icon-button" aria-label={'עריכת ' + need.name} onClick={() => setEditing(need)}><Icon name="edit" /></button>
                  <button type="button" className="mz-list-icon-button" aria-label={action === 'exclude' ? 'החזרת ' + need.name : 'החרגת ' + need.name}
                    disabled={action === 'exclude' && intent.action !== 'add'}
                    onClick={() => patch(need.id, { action: action === 'exclude' ? 'add' : 'exclude', targetId: undefined })}>
                    <Icon name={action === 'exclude' ? 'undo' : 'close'} />
                  </button>
                </div>
              </div>
              {proposal && action === 'add' && <label className="row">
                <input type="checkbox" checked={!declined} disabled={write.busy}
                  onChange={event => patch(need.id, { declined: !event.target.checked })}/>
                <span>בחירת {proposal.label}</span>
              </label>}
              {duplicate && action !== 'exclude' && <div className="mz-choice-row">
                <button type="button" aria-pressed={action === 'add'} onClick={() => patch(need.id, { action: 'add', targetId: undefined })}>פריט נפרד</button>
                <button type="button" aria-pressed={action === 'merge'} onClick={() => patch(need.id, { action: 'merge', targetId: duplicate.id })}>הוספה לכמות הקיימת</button>
              </div>}
              {intent.action === 'remove' && (removals.length ? <label className="mz-list-stack-4">
                להסיר מהרשימה<select className="mz-input" value={targetId ?? ''} onChange={event => patch(need.id, {
                  action: event.target.value ? 'remove' : 'exclude', targetId: event.target.value || undefined,
                })}><option value="">בלי שינוי</option>
                  {removals.map(item => <option value={item.id} key={item.id}>{item.name} · {item.quantity} {units[item.unit]}</option>)}</select>
              </label> : <small className="subtle">לא נמצא פריט מתאים להסרה.</small>)}
              {intent.action === 'suggest' && <Button tone="quiet" onClick={() => setEditing({
                ...need, intent: { ...intent, action: 'add', status: 'requires_review' },
              })}>הפיכה לצורך שאפשר לערוך</Button>}
            </div>;
          })}
        </div>
      </Section>}
      {pending > 0 && <Section title="בירורים מרוכזים" aside={<span className="mz-tag mz-tag-amber">{pending} לבחירה</span>}>
        <div className="mz-hairline">{openReviews.map(row => <div className="mz-preview-row" key={row.id}>
          <strong>{row.name}</strong>
          <span className="subtle">{readIntent(row).condition
            ? 'נשמור את התנאי עד שיהיה מידע על המבצע.' : 'אפשר לדייק את הצורך או להחליט בהמשך.'}</span>
          <div className="mz-choice-row">
            <Button tone="secondary" onClick={() => setEditing(row)}>עריכת הצורך</Button>
            <Button tone="quiet" onClick={() => {
              patch(row.id, { proposal: undefined, need: chooseNeed(row, 'defer') as Need });
            }}>אחליט בהמשך</Button>
          </div>
        </div>)}</div>
      </Section>}
      {!!rows.length && <div className="action-bar mz-list-actions">
        {resolving && <Button tone="quiet" onClick={() => { lookup.current?.abort(); setResolving(false); }}>המשך בלי התאמות</Button>}
        <Button disabled={resolving || !selected || missing || write.busy} onClick={commit}>
          {resolving ? 'בודקים התאמה בסניפים…' : removals && count ? 'אישור הוספות והסרות' : removals ? 'אישור הסרת פריטים' : 'הוספת ' + count + ' פריטים לרשימה'}
        </Button>
      </div>}
    </Page>
    {editing && <Sheet title="עריכת שורה בטיוטה" onClose={() => setEditing(undefined)}>
      <ItemEditor key={editing.id} row={editing} busy={false} onSave={row => {
        patch(editing.id, { proposal: undefined, need: row, action: readIntent(row).action === 'add' ? 'add' : 'exclude', targetId: undefined });
        setEditing(undefined);
      }} />
    </Sheet>}
    {closing && <Sheet title="טיוטה לא שמורה" onClose={() => setClosing(false)}>
      <div className="stack"><Button onClick={() => setClosing(false)}>המשך עריכה</Button>
        <Button tone="danger" onClick={() => navigate(returnTo)}>יציאה בלי לשמור</Button></div>
    </Sheet>}
  </>;
}

export function Clarifications({ target }: { target?: string }) {
  const { target: destination, save, returnTo, missing } = useListTarget(target);
  const write = useWrite();
  const items = destination?.items ?? [];
  const [review, setReview] = useState<Need>();
  const open = items.filter(row => !row.productId && (readIntent(row)?.condition || !['deferred', 'flexible'].includes(readIntent(row)?.status)));
  async function confirmChange() {
    if (!review || !items.includes(review)) return;
    const updated: Need = { ...review, condition: null, kind: 'unresolved',
      intent: { ...readIntent(review), condition: null, status: 'open' } };
    if (await write.run(async () => { await save(items.map(item => item === review ? updated : item)); })) setReview(undefined);
  }
  async function decide(row: Need, decision: 'defer' | 'flexible') {
    await write.run(async () => {
      const input = row.intent ? row : { ...row, intent: { raw: row.name, status: 'open', action: 'add' } };
      await save(items.map(item => item.id === row.id ? chooseNeed(input, decision) as Need : item));
    });
  }
  return <>
    <TopBar title="בירורים מרוכזים" back={returnTo} />
    <Page className="mz-lists-page">
      {missing ? <Notice tone="warning">לא נמצאה הרשימה.</Notice> : <Section title="בחירת מוצרים" aside={<span className="mz-tag mz-tag-amber">נותרו {open.length} לבחירה</span>}>
        <div className="mz-hairline">
          {!open.length && <p className="mz-empty">אין פריטים פתוחים לבירור.</p>}
          {open.map(row => <article className="mz-preview-row" key={row.id}>
            <div className="mz-list-stack-4"><strong>{row.name}</strong>
              <span className="subtle">{readIntent(row)?.condition ? (readIntent(row).status === 'deferred' ? 'התנאי נדחה או אינו מתקיים. מחוץ לתוכנית.' : readIntent(row).condition === 'promotion' ? 'הצורך מותנה, ונדרש מידע על המבצע לפני השוואה.' : 'התנאי לא אומת. מחוץ לתוכנית.') : 'לבחור אריזה מדויקת או להשאיר את הבחירה להמשך?'}</span>
            </div>
            <div className="mz-choice-row">
              {readIntent(row)?.condition === 'promotion' && <ButtonLink tone="secondary" to={targetPath('/search', destination?.id, { q: row.name, need: row.id })}>בדיקת מבצעים בסניפים</ButtonLink>}
              {!readIntent(row)?.condition && <ButtonLink tone="secondary" to={targetPath('/search', destination?.id, { q: row.name, need: row.id })}>חיפוש מוצר</ButtonLink>}
              {!readIntent(row)?.condition && !readIntent(row)?.reference && <Button tone="secondary" disabled={write.busy} onClick={() => decide(row, 'flexible')}>גמיש</Button>}
              {readIntent(row)?.condition && readIntent(row).action === 'add' && <Button tone="secondary" disabled={write.busy} onClick={() => setReview(row)}>בדקתי שהתנאי מתקיים</Button>}
              {readIntent(row)?.status !== 'deferred' && <Button tone="quiet" disabled={write.busy} onClick={() => decide(row, 'defer')}>{readIntent(row)?.condition ? 'התנאי לא מתקיים' : 'אחליט בהמשך'}</Button>}
            </div>
          </article>)}
        </div>
      </Section>}
      {write.error && <Notice tone="error">{write.error}</Notice>}
      {review && <Sheet title="אישור שינוי התנאי" onClose={() => setReview(undefined)}>
        <p>{readIntent(review).raw}</p>
        <p>האישור יסיר את התנאי מהרשימה ויכלול את {review.name} כצורך רגיל. אין כאן אימות של הנחה או סימון איסוף.</p>
        <Button disabled={write.busy || !items.includes(review)} onClick={() => void confirmChange()}>אישור הסרת התנאי</Button>
        <Button tone="quiet" onClick={() => setReview(undefined)}>ביטול</Button>
      </Sheet>}
      <ButtonLink tone="primary" to={returnTo}>חזרה לרשימה</ButtonLink>
    </Page>
  </>;
}
