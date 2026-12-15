import { useEffect, useState, type FormEvent } from 'react';
import { Button, ButtonLink, Notice, ProductThumb } from '../ui';
import { AccountFrame, ActionRow, Section, type AccountSession } from './account-session';
import { accountError, type AccountServices, type DirectoryStore, type Loyalty, type Preference, type Profile, type SourceList, type StorePreference, type StoreRole } from './contracts';

const kindLabels = { required: 'מחייב', preferred: 'מועדף', flexible: 'גמיש' };
const attributeLabels: Record<Preference['attribute'], string> = {
  brand: 'מותג', package: 'אריזה', quantity: 'כמות', diet: 'תזונה', kosher: 'כשרות',
  variant: 'גרסה', allergen: 'אלרגן', other: 'העדפה אחרת',
};
const storeLabels: Record<StoreRole, string> = { primary: 'מועדף', additional: 'נוסף', excluded: 'מוחרג' };
type CatalogCandidate = {
  product: { id: string; title?: string; name?: string };
  catalog_profile?: { suggested_family?: { family_id?: string; family?: string } };
};

export function Preferences({ services, session }: { services: AccountServices; session: AccountSession }) {
  const [filter, setFilter] = useState<'all' | Preference['kind']>('all');
  const [text, setText] = useState('');
  const [editing, setEditing] = useState<Preference | 'new' | null>(null);
  const [adopt, setAdopt] = useState<Preference | null>(null);
  const [replacement, setReplacement] = useState('');
  const [labels, setLabels] = useState<Record<string, string>>({});
  const savedProfile = session.profile?.profile;
  useEffect(() => {
    if (!savedProfile) return;
    let valid = true;
    async function labelsFor() {
      const ids = [...new Set(savedProfile!.preferences.filter(row => row.targetKind === 'sku').map(row => row.targetId))];
      const productLabels: Record<string, string> = {};
      for (let index = 0; valid && index < ids.length; index += 4) {
        await Promise.allSettled(ids.slice(index, index + 4).map(async id => {
          const reply = await services.api.catalog({ operation: 'product', ident: id, ...(services.region && { regions: [services.region] }) }) as {
            product: { name?: string; title?: string } | null;
          };
          const label = reply.product?.title ?? reply.product?.name;
          if (label) productLabels[id] = label;
        }));
        if (valid) setLabels(current => ({ ...current, ...productLabels }));
      }
    }
    void labelsFor();
    return () => { valid = false; };
  }, [services.api, services.region, savedProfile?.preferences.length]);
  const preferences = session.profile?.profile.preferences ?? [];
  const valueFor = (row: Preference) => row.targetKind === 'sku' && row.value === row.targetId
    ? labels[row.targetId] ?? '' : row.value;
  const suggestions = session.profile?.guestPreferenceReview.filter(row => (row as Preference & { state?: string }).state !== 'adopted') ?? [];
  const rows = preferences.filter(row => (filter === 'all' || row.kind === filter) &&
    [labels[row.targetId] ?? row.targetId, row.value, attributeLabels[row.attribute]].some(value => value.toLowerCase().includes(text.trim().toLowerCase())));
  return <AccountFrame title="המוצרים שלי ואילוצים" back="/account" subtitle={services.identity ? `${preferences.length} העדפות שמורות` : 'העדפות אישיות בחשבון'}>
    {!services.identity ? <div className="ac-group"><ActionRow to="/account/sign-in?next=%2Faccount%2Fproducts" title="התחברות להגדרת העדפות" detail="העדפות בחשבון מופיעות בהצעות ובתכנון הקנייה" /></div> : <>
      <label className="ac-sr-only" htmlFor="ac-pref-filter">חיפוש העדפות</label>
      <input id="ac-pref-filter" className="ac-field" type="search" placeholder="חיפוש לפי מוצר, מותג או אילוץ…" value={text} onChange={e => setText(e.target.value)} />
      <div className="ac-chips" role="group" aria-label="סינון העדפות">
        {(['all', 'required', 'preferred', 'flexible'] as const).map(key => <button key={key} type="button" aria-pressed={filter === key}
          onClick={() => setFilter(key)}>{key === 'all' ? 'הכל' : kindLabels[key]} ({preferences.filter(row => key === 'all' || row.kind === key).length})</button>)}
      </div>
      <Section title="העדפות לפי מוצר ומשפחה" action={session.profile && <button className="ac-text-button" onClick={() => setEditing('new')}>הוספת מוצר</button>}>
        <div className="ac-group">
          {editing === 'new' && <PreferenceEditor services={services} session={session} onClose={() => setEditing(null)} />}
          {rows.map(row => <div className="ac-group-item" key={row.id}>
            <ActionRow title={labels[row.targetId] ?? attributeLabels[row.attribute]}
              detail={`${valueFor(row) || attributeLabels[row.attribute]} · ${kindLabels[row.kind]} · ${row.targetKind === 'sku' ? 'מוצר מדויק' : row.targetKind === 'family' ? 'משפחת מוצרים' : 'צורך ברשימה'}`}
              leading={<ProductThumb name={labels[row.targetId] ?? row.value} />}
              onClick={() => setEditing(editing === row ? null : row)} end={<span className={`ac-tag ${row.kind === 'required' ? 'ac-tag-warm' : ''}`}>{kindLabels[row.kind]}</span>} />
            {editing === row && <PreferenceEditor services={services} session={session} initial={{...row, value: valueFor(row)}} onClose={() => setEditing(null)} />}
          </div>)}
          {!rows.length && !editing && session.profile && <ActionRow title={text || filter !== 'all' ? 'אין העדפות שתואמות לסינון' : 'טרם נשמרו העדפות'} />}
        </div>
      </Section>
      {suggestions.length > 0 && <Section title="העדפות שהועברו מהמכשיר"><div className="ac-group">
        {suggestions.map(row => <ActionRow title={row.value} detail={kindLabels[row.kind]} key={row.id}
          onClick={() => { setAdopt(row); setReplacement(''); }} end={<span className="ac-row-link">סקירה</span>} />)}
      </div></Section>}
      {adopt && <div className="ac-inline-editor">
        <p>אימוץ ההעדפה מהמכשיר <strong>{adopt.value}</strong></p>
        {preferences.some(row => row.targetId === adopt.targetId && row.targetKind === adopt.targetKind && row.attribute === adopt.attribute) &&
          <label>בחירת ההעדפה שתוחלף<select required value={replacement} onChange={e => setReplacement(e.target.value)}>
            <option value="">בחירה</option>
            {preferences.filter(row => row.targetId === adopt.targetId && row.targetKind === adopt.targetKind && row.attribute === adopt.attribute)
              .map(row => <option key={row.id} value={row.id}>{row.value}</option>)}
          </select></label>}
        <Button onClick={() => void session.run(async () => {
          await session.write('adopt-guest-preference', { guestPreferenceId: adopt.id, ...(replacement && { replacePreferenceId: replacement }) });
          setAdopt(null);
        })}>אימוץ ההעדפה</Button>
        <Button tone="quiet" onClick={() => setAdopt(null)}>ביטול</Button>
      </div>}
      <Section title="מידע שנלמד ופרטיות"><div className="ac-group">
        <ActionRow title="הצעות מקניות קודמות" to="/account/suggestions" />
        <ActionRow title="צפייה בעיבוד הנתונים ואיפוס" to="/account/privacy" />
      </div></Section>
    </>}
  </AccountFrame>;
}

function PreferenceEditor({ services, session, initial, onClose }: {
  services: AccountServices; session: AccountSession; initial?: Preference; onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<CatalogCandidate[] | null>(null);
  const [selected, setSelected] = useState<CatalogCandidate | null>(null);
  const [kind, setKind] = useState<Preference['kind']>(initial?.kind ?? 'preferred');
  const [targetKind, setTargetKind] = useState<Preference['targetKind']>(initial?.targetKind ?? 'sku');
  const [attribute, setAttribute] = useState<Preference['attribute']>(initial?.attribute ?? 'brand');
  const [value, setValue] = useState(initial?.value ?? '');
  const [remove, setRemove] = useState(false);
  const family = selected?.catalog_profile?.suggested_family;
  const targetId = initial?.targetId ?? (targetKind === 'family' ? family?.family_id : selected?.product.id);
  async function find() {
    const result = await services.api.catalog({
      operation: 'discover', text: query.trim(), query_version: 1, ...(services.region && { regions: [services.region] }),
    }) as { candidates: CatalogCandidate[] };
    setResults(result.candidates?.filter(row => row.product?.id) ?? []);
  }

  return <div className="ac-inline-editor">
    <strong>עורך העדפה</strong>
    {!initial && <>
      <label>מוצר<input type="search" value={query} onChange={e => { setQuery(e.target.value); setSelected(null); setResults(null); }} /></label>
      <Button tone="secondary" onClick={() => void session.run(find)} disabled={session.busy || !query.trim()}>חיפוש בקטלוג</Button>
      {results?.length === 0 && <p>לא נמצאו מוצרים שתואמים לחיפוש.</p>}
      {results && results.length > 0 && <label>בחירת מוצר<select required value={selected?.product.id ?? ''} onChange={e => {
        const item = results.find(row => row.product.id === e.target.value) ?? null;
        setSelected(item);
        if (!item?.catalog_profile?.suggested_family?.family_id) setTargetKind('sku');
      }}>
        <option value="">בחירה</option>{results.map(row => <option value={row.product.id} key={row.product.id}>{row.product.title ?? row.product.name ?? row.product.id}</option>)}
      </select></label>}
    </>}
    <form className="ac-form" onSubmit={event => {
      event.preventDefault();
      if (!targetId || !value.trim()) return;
      void session.run(async () => {
        const preference: Preference = { id: initial?.id ?? crypto.randomUUID(), targetKind, targetId, kind, attribute, value: value.trim() };
        await session.write('preference', { preference });
        onClose();
      });
    }}>
      {!initial && <label>תחולה<select value={targetKind} onChange={e => setTargetKind(e.target.value as Preference['targetKind'])}>
        <option value="sku">מוצר מדויק</option>
        {family?.family_id && <option value="family">משפחת מוצרים · {family.family ?? family.family_id}</option>}
      </select></label>}
      <label>סוג העדפה<select value={kind} onChange={e => setKind(e.target.value as Preference['kind'])}>
        {Object.entries(kindLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>מאפיין<select value={attribute} onChange={e => setAttribute(e.target.value as Preference['attribute'])}>
        {Object.entries(attributeLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>ערך<input value={value} onChange={e => setValue(e.target.value)} maxLength={120} required /></label>
      {kind === 'required' && <p>דרישה מחייבת נשמרת בחשבון. כשאין אימות להתאמה, צריך לבדוק לפני אישור חלופה.</p>}
      <div className="ac-inline-actions">
        <Button type="submit" disabled={session.busy || !targetId}>שמירה</Button>
        <Button tone="secondary" onClick={onClose}>ביטול</Button>
        {initial && <Button tone="quiet" onClick={() => setRemove(true)}>הסרת העדפה</Button>}
      </div>
    </form>
    {remove && initial && <div className="ac-inline-actions">
      <p>להסיר את ההעדפה <strong>{initial.value}</strong>?</p>
      <Button tone="danger" onClick={() => void session.run(async () => {
        await session.write('remove-preference', { preferenceId: initial.id });
        onClose();
      })}>הסרה</Button>
      <Button tone="quiet" onClick={() => setRemove(false)}>ביטול</Button>
    </div>}
  </div>;
}

type Region = { id: string; label?: string; name?: string; display_name?: string };
export function StoreSettings({ services, session }: { services: AccountServices; session: AccountSession }) {
  const [regions, setRegions] = useState<Region[]>([]);
  const [stores, setStores] = useState<DirectoryStore[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [regionOpen, setRegionOpen] = useState(false);
  const [storeOpen, setStoreOpen] = useState(false);
  const [store, setStore] = useState('');
  const [role, setRole] = useState<StoreRole>('primary');
  const [club, setClub] = useState('');
  const [clubOpen, setClubOpen] = useState(false);
  const [retailer, setRetailer] = useState('');
  const [loyaltyState, setLoyaltyState] = useState<Loyalty['membershipState']>('declared');
  const [retry, setRetry] = useState(0);
  const preferences = session.profile?.profile.stores ?? [];
  const memberships = session.profile?.profile.memberships ?? [];
  const available = new Map(stores.map(row => [row.id, row]));
  const regionName = regions.find(row => row.id === services.region);
  const retailerFor = (row: DirectoryStore) => row.retailer_id ?? row.chain_id ?? row.id.match(/^mezol:store:v1:([^:]+)/)?.[1];
  const retailers = [...new Set(stores.map(retailerFor).filter((value): value is string => Boolean(value)))];

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setStores([]);
    setCursor(null);
    void (async () => {
      try {
        const response = await services.api.catalog({ operation: 'regions', limit: 100 }) as { regions: Region[] };
        if (active) setRegions(response.regions);
        if (!services.region || !response.regions.some(row => row.id === services.region)) return;
        const result = await services.api.catalog({ operation: 'stores', regions: [services.region], limit: 50, text: search }) as {
          stores: DirectoryStore[]; next_cursor: string | null;
        };
        if (active) { setStores(result.stores.filter(row => row.id)); setCursor(result.next_cursor); }
      } catch (failed) {
        if (active) setError(accountError(failed));
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [services.api, services.region, search, retry]);

  function updateStore(id: string, value: StoreRole | null) {
    const next: StorePreference[] = preferences.filter(row => row.storeId !== id || row.contextRef);
    if (value) next.push({ storeId: id, role: value });
    void session.run(async () => {
      await session.write('stores', { stores: next });
      setStoreOpen(false);
    });
  }

  function changeRegion(id: string) {
    setStore('');
    setRetailer('');
    services.setRegion?.(id);
    setRegionOpen(false);
  }

  return <AccountFrame title="הסופרים שלי ומועדונים" back="/account"
    subtitle={services.region ? `אזור קנייה · ${regionName?.label ?? regionName?.name ?? regionName?.display_name ?? services.region}` : undefined}>
    <div className="ac-region">
      <div><strong>אזור קנייה</strong><p>{regionName?.label ?? regionName?.name ?? regionName?.display_name ?? (services.region || 'בחירה ידנית של סניפים באזור')}</p></div>
      <Button tone="secondary" onClick={() => setRegionOpen(!regionOpen)}>{services.region ? 'שינוי אזור' : 'בחירת אזור'}</Button>
    </div>
    {regionOpen && <div className="ac-inline-editor"><label>אזור קנייה<select value={services.region} onChange={e => changeRegion(e.target.value)}>
      <option value="">בחירה ידנית</option>
      {regions.map(row => <option key={row.id} value={row.id}>{row.label ?? row.name ?? row.display_name ?? row.id}</option>)}
    </select></label></div>}
    {loading && <Notice tone="info">טוענים אזורים וסניפים…</Notice>}
    {error && <Notice tone="error">{error} <button className="ac-text-button" onClick={() => setRetry(retry + 1)}>ניסיון חוזר</button></Notice>}
    <Section title="הסופרים שלי" action={services.identity && session.profile &&
      <button className="ac-text-button" onClick={() => setStoreOpen(!storeOpen)}>הוספת סניף</button>}>
      <div className="ac-group">
        {!services.identity && <ActionRow title="לשמירת סניפים בחשבון" detail="אפשר לבחור אזור קנייה גם כאורח" to="/account/sign-in?next=%2Faccount%2Fstores" />}
        {services.identity && !preferences.length && <ActionRow title="אין סניפים שמורים" detail="אפשר לשמור סניפים מועדפים, נוספים או מוחרגים" />}
        {preferences.filter(row => !row.contextRef).map(pref => {
          const branch = available.get(pref.storeId);
          return <ActionRow key={pref.storeId} title={branch?.name ?? 'סניף שמור'} detail={[branch?.city, storeLabels[pref.role]].filter(Boolean).join(' · ')}
            onClick={() => { setStore(pref.storeId); setRole(pref.role); setStoreOpen(true); }}
            end={<span className="ac-tag"> {storeLabels[pref.role]} </span>} />;
        })}
      </div>
      {storeOpen && <div className="ac-inline-editor">
        <form className="ac-form" onSubmit={e => { e.preventDefault(); setSearch(text); }}>
          <label>חיפוש סניף<input type="search" value={text} onChange={e => setText(e.target.value)} /></label>
          <Button tone="secondary" type="submit">חיפוש</Button>
        </form>
        <label>סניף<select value={store} onChange={e => setStore(e.target.value)}>
          <option value="">בחירה</option>
          {store && !available.has(store) && <option value={store}>הסניף השמור</option>}
          {stores.map(row => <option key={row.id} value={row.id}>{[row.name, row.city, row.address].filter(Boolean).join(' · ') || row.id}</option>)}
        </select></label>
        {cursor && <button className="ac-text-button" onClick={() => void session.run(async () => {
          const page = await services.api.catalog({ operation: 'stores', regions: [services.region], limit: 50, text: search, cursor }) as { stores: DirectoryStore[]; next_cursor: string | null };
          setStores(current => [...current, ...page.stores.filter(row => row.id)]);
          setCursor(page.next_cursor);
        })}>טעינת סניפים נוספים</button>}
        {!services.region && <p>יש לבחור אזור כדי לראות סניפים מאומתים.</p>}
        <label>תפקיד הסניף<select value={role} onChange={e => setRole(e.target.value as StoreRole)}>
          {Object.entries(storeLabels).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
        </select></label>
        <div className="ac-inline-actions">
          <Button onClick={() => updateStore(store, role)} disabled={!store || session.busy}>שמירת סניף</Button>
          {preferences.some(row => row.storeId === store && !row.contextRef) &&
            <Button tone="quiet" disabled={session.busy} onClick={() => updateStore(store, null)}>הסרה מהמועדפים</Button>}
        </div>
      </div>}
    </Section>
    <Section title="מועדוני לקוחות" description="הצהרה אישית להצגת מבצעי חבר. תנאי העסקה והזכאות נבדקים לכל מבצע."
      action={services.identity && session.profile && <button className="ac-text-button" onClick={() => setClubOpen(!clubOpen)}>הוספת מועדון</button>}>
      <div className="ac-group">
        {memberships.map(row => <ActionRow key={row.retailerId + ':' + row.clubId} title={row.clubId}
          detail={row.membershipState === 'declared' ? 'חברות הוצהרה' : row.membershipState === 'notDeclared' ? 'אין חברות' : 'חברות לא ידועה'}
          onClick={() => { setClub(row.clubId); setRetailer(row.retailerId); setLoyaltyState(row.membershipState); setClubOpen(true); }} />)}
        {!memberships.length && <ActionRow title="אין מועדונים שמורים" />}
      </div>
      {services.identity && session.profile && clubOpen && <form className="ac-form ac-inline-editor" onSubmit={e => {
        e.preventDefault();
        void session.run(async () => {
          await session.write('loyalty', { retailerId: retailer, clubId: club.trim(), membershipState: loyaltyState });
          setClub(''); setClubOpen(false);
        });
      }}>
        <label>רשת<select required value={retailer} onChange={e => setRetailer(e.target.value)}>
          <option value="">בחירה</option>
          {retailer && !retailers.includes(retailer) && <option value={retailer}>{retailer}</option>}
          {retailers.map(id => <option value={id} key={id}>{stores.find(row => retailerFor(row) === id)?.name ?? id}</option>)}
        </select></label>
        <label>מזהה מועדון מתוך תנאי המבצע<input maxLength={40} required value={club} onChange={e => setClub(e.target.value)} /></label>
        <label>חברות<select value={loyaltyState} onChange={e => setLoyaltyState(e.target.value as Loyalty['membershipState'])}>
          <option value="declared">יש חברות</option><option value="notDeclared">אין חברות</option><option value="unknown">לא ידוע</option>
        </select></label>
        <Button type="submit" disabled={session.busy}>שמירת חברות</Button>
      </form>}
    </Section>
  </AccountFrame>;
}

type SuggestedItem = { productId: string; suggestionId: string; name: string; unit: 'package' | 'g'; quantity: number | null; observedPurchases: number; alreadyPresent: boolean | null; response: string | null };
type SuggestionResult = { scope: string; revision: number; listRevision: number | null; consentRevision: number; suggestions: SuggestedItem[] };
export function Suggestions({ services, session }: { services: AccountServices; session: AccountSession }) {
  const [lists, setLists] = useState<SourceList[]>([]);
  const [listId, setListId] = useState('');
  const [suggestions, setSuggestions] = useState<(SuggestionResult & { target: string }) | null>(null);
  const [selected, setSelected] = useState<Record<string, number>>({});
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [manage, setManage] = useState(false);
  const allowed = Boolean(session.profile?.profile.consents.learning && session.profile.profile.consents.personalization && !session.record?.queue.length);

  useEffect(() => {
    if (!allowed) {
      setLists([]);
      setListId('');
      return;
    }
    let valid = true;
    setError('');
    void services.api.read('lists', 'index').then(value => {
      if (!valid) return;
      const available = (value as { lists: SourceList[] }).lists.filter(row => !row.archived);
      setLists(available);
      setListId(current => available.some(row => row.id === current) ? current : available[0]?.id ?? '');
    }).catch(failure => { if (valid) setError(accountError(failure)); });
    return () => { valid = false; };
  }, [allowed, services.api, session.profile?.scope, refresh]);

  useEffect(() => {
    setSuggestions(null);
    setSelected({});
    if (!allowed) return;
    let valid = true;
    setLoading(true);
    setError('');
    const channel = typeof BroadcastChannel !== 'undefined' && session.profile?.scope
      ? new BroadcastChannel('mezol-consent:' + session.profile.scope) : null;
    const invalidate = () => {
      if (!valid) return;
      valid = false;
      setSuggestions(null);
      setSelected({});
      setLoading(false);
      setError('הרשאות הלמידה השתנו. יש לבדוק את ההגדרות מחדש.');
    };
    if (channel) channel.onmessage = invalidate;
    void services.api.read('account', 'suggestions', listId ? { listId } : {}).then(async value => {
      const result = value as SuggestionResult;
      if (!valid) return;
      if (result.scope !== session.profile?.scope || result.consentRevision !== session.profile.profile.consentRevision ||
          !await session.stillConsented(result.scope, result.consentRevision)) return invalidate();
      if (valid) setSuggestions({ ...result, target: listId });
    }).catch(failure => { if (valid) setError(accountError(failure)); }).finally(() => { if (valid) setLoading(false); });
    return () => { valid = false; channel?.close(); };
  }, [allowed, listId, refresh, services.api, session.profile?.scope, session.profile?.profile.consentRevision]);

  const rows = allowed && suggestions && suggestions.target === listId && suggestions.scope === session.profile?.scope &&
    suggestions.consentRevision === session.profile.profile.consentRevision ? suggestions.suggestions : [];
  const qty = (row: SuggestedItem) => row.quantity ?? (row.unit === 'g' ? 100 : 1);
  const count = Object.keys(selected).length;
  const validSelection = count > 0 && count <= 50 && Object.entries(selected).every(([id, quantity]) =>
    Number.isSafeInteger(quantity) && quantity > 0 && quantity <= 999999 &&
    rows.some(row => row.suggestionId === id && !row.alreadyPresent));
  const name = lists.find(row => row.id === listId)?.name;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!listId || !suggestions || suggestions.listRevision == null || !session.profile || !validSelection || !rows.length) return;
    void session.run(async () => {
      const expected = { ...session.profile, revision: suggestions.revision } as Profile;
      try {
        await session.write('apply-recurring', { listId, listRevision: suggestions.listRevision, consentRevision: suggestions.consentRevision,
          selected: Object.entries(selected).map(([suggestionId, quantity]) => ({ suggestionId, quantity })) }, expected);
      } catch (failure) {
        if ((failure as { status?: number })?.status !== 409) throw failure;
        setSelected({});
        setSuggestions(null);
        await session.load();
        setRefresh(current => current + 1);
        throw failure;
      }
      await services.refreshLibrary?.();
      setRefresh(current => current + 1);
    });
  }

  return <AccountFrame title="הוספה מקניות קודמות" back="/account/products" subtitle="הצעות מקניות סגורות · בהסכמה">
    {!allowed ? <div className="ac-group"><ActionRow title="הצעות מותאמות אינן זמינות כרגע"
      detail="אפשר לאשר למידה והתאמה אישית בהגדרות. הצעות מופיעות רק אחרי קניות מתאימות." to="/account/privacy" /></div> : <>
      <div className="ac-intro">
        <span className="ac-tag ac-tag-warm">יעד כתיבה {name ?? 'בחירת רשימה'}</span>
        <p>בחרו פריטים שחוזרים בקניות שלכם והתאימו כמות לפני ההוספה לרשימה.</p>
        <label className="ac-label">רשימת יעד<select value={listId} onChange={event => setListId(event.target.value)}>
          {lists.length === 0 && <option value="">אין רשימות זמינות</option>}
          {lists.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select></label>
      </div>
      {error && <Notice tone="error">{error} <button className="ac-text-button" onClick={() => void session.run(async () => { await session.load(); setRefresh(value => value + 1); })}>ניסיון חוזר</button></Notice>}
      {loading && <Notice tone="info">טוענים הצעות…</Notice>}
      <form onSubmit={submit}>
        <Section title="הצעות מהיסטוריית הקניות" action={!!listId && rows.some(row => !row.alreadyPresent) &&
          <button className="ac-text-button" type="button" onClick={() => setSelected(Object.fromEntries(rows.filter(row => !row.alreadyPresent).map(row => [row.suggestionId, qty(row)])))}>בחירת הכל</button>}>
          <div className="ac-group">
            {rows.map(row => <div className="ac-suggested ac-group-item" key={row.suggestionId}>
              <div className="ac-row">
                {listId && !row.alreadyPresent && <input type="checkbox" aria-label={`בחירת ${row.name}`} checked={row.suggestionId in selected}
                  onChange={e => {
                    const next = { ...selected };
                    if (e.target.checked) next[row.suggestionId] = qty(row);
                    else delete next[row.suggestionId];
                    setSelected(next);
                  }} />}
                <ProductThumb name={row.name} />
                <span className="ac-row-copy"><strong>{row.name}</strong><small>{row.alreadyPresent ? 'כבר ברשימה' : `נקנה ב־${row.observedPurchases} קניות`}</small></span>
                {row.suggestionId in selected && <div className="ac-stepper">
                  <button type="button" aria-label={`הפחתת כמות ${row.name}`} disabled={selected[row.suggestionId] <= 1}
                    onClick={() => setSelected({ ...selected, [row.suggestionId]: Math.max(1, selected[row.suggestionId] - (row.unit === 'g' ? 100 : 1)) })}>−</button>
                  <input className="ac-quantity" type="number" required min={1} max={999999}
                    aria-label={`כמות ${row.name} ב${row.unit === 'g' ? 'גרמים' : 'אריזות'}`}
                    value={selected[row.suggestionId] || ''} onChange={e => setSelected({ ...selected, [row.suggestionId]: Number(e.target.value) })} />
                  <button type="button" aria-label={`הגדלת כמות ${row.name}`} disabled={selected[row.suggestionId] >= 999999}
                    onClick={() => setSelected({ ...selected, [row.suggestionId]: Math.min(999999, selected[row.suggestionId] + (row.unit === 'g' ? 100 : 1)) })}>+</button>
                </div>}
              </div>
              {manage && suggestions && session.profile && <div className="ac-suggestion-feedback">
                {row.response !== 'accept' && !session.profile.profile.preferences.some(pref => pref.targetKind === 'sku' && pref.targetId === row.productId) &&
                  <button type="button" className="ac-text-button" disabled={session.busy} onClick={() => void session.run(async () => {
                    await session.write('feedback', { suggestionId: row.suggestionId, consentRevision: suggestions.consentRevision,
                      response: 'accept', rememberAsFavorite: true }, { ...session.profile!, revision: suggestions.revision });
                    setRefresh(current => current + 1);
                  })}>שמירה כמוצר מועדף</button>}
                {(['defer', 'reject'] as const).map(response => <button key={response} type="button" className="ac-text-button"
                  onClick={() => void session.run(async () => {
                    await session.write('feedback', { suggestionId: row.suggestionId, consentRevision: suggestions.consentRevision, response },
                      { ...session.profile!, revision: suggestions.revision });
                    setRefresh(current => current + 1);
                  })}>{response === 'defer' ? 'אולי בפעם אחרת' : 'הסרת ההצעה'}</button>)}
              </div>}
            </div>)}
            {!rows.length && !loading && !error && <ActionRow title="אין הצעות להצגה" detail={listId ? 'נדרשות לפחות שתי קניות מתאימות לאחר אישור למידה' : 'יש ליצור רשימת יעד לפני הוספת הצעות'} />}
          </div>
        </Section>
        {rows.length > 0 && <button type="button" className="ac-text-button" aria-expanded={manage} onClick={() => setManage(!manage)}>ניהול הצעות</button>}
        {count > 50 && <Notice tone="warning">אפשר לבחור עד 50 הצעות בכל הוספה.</Notice>}
        <div className="ac-sticky-actions"><Button type="submit" disabled={session.busy || !listId || !validSelection || !allowed}>{count ? `הוספה לרשימה (${count})` : 'בחרו פריטים להוספה'}</Button></div>
      </form>
    </>}
  </AccountFrame>;
}
