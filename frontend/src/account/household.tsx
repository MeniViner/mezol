import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button, ButtonLink, Money, Notice } from '../ui';
import { householdClient, offlineVisit } from '../../../sdk/client.mjs';
import { AccountFrame, ActionRow, Section, type AccountSession } from './account-session';
import { accountError, type AccountServices, type DirectoryStore, type FirebaseBinding, type QueueState } from './contracts';

const roleLabels = { member: 'חבר/ה', viewer: 'צפייה בלבד', limited: 'חבר/ה מוגבל/ת', guest: 'אורח/ת' };
type Role = keyof typeof roleLabels;
type Timestamp = { timestampValue: string };
type Member = { id: string; role: Role; state: 'invited' | 'active'; issuedAt: Timestamp; expiresAt: Timestamp };
type Home = { id: string; name: string; ownerUid: string };
type SharedList = { id: string; name: string; visibility: 'household' | 'restricted'; createdBy: string };
type Item = { id: string; name: string; quantity: number; unit: 'package' | 'g' | 'piece' | 'ml'; revision: number; removed: boolean };
type Trip = { id: string; createdBy: string };
type Visit = { id: string; storeId: string; state: 'open' | 'closed'; paidCents: number | null; revision: number; collectedLines: number };
type Pick = { id: string; quantity: number; needRevision: number; name?: string };
type VisitState = { visit: Omit<Visit, 'id'>; picks: Pick[]; undoPick?: unknown };
type VisitCommand = { revision: number; operationId: string } & (
  { kind: 'pick'; needId: string; needRevision: number; quantity: number; excessConfirmed: boolean } |
  { kind: 'close'; paidCents: number | null }
);
type Remainder = { paidCents: number | null; lines: { needId: string; name: string; remaining: number; unit: string }[] };
type Paged<T> = { rows: T[]; nextCursor: string | null };
type Doc<T> = { data: T; version: string };
type HomeClient = {
  readHome(): Promise<Doc<Omit<Home, 'id'>>>;
  createHome(name: string): Promise<unknown>;
  invitation(): Promise<Doc<Omit<Member, 'id'>>>;
  invite(uid: string, role: Role, expiresAt: string): Promise<unknown>;
  accept(issuedAt: Timestamp): Promise<unknown>;
  leave(): Promise<unknown>;
  revoke(uid: string): Promise<unknown>;
  offerOwnership(uid: string, command: { operationId: string; expiresAt: string }): Promise<unknown>;
  ownershipOffer(): Promise<Doc<{ toUid: string; operationId: string; expiresAt: Timestamp }>>;
  acceptOwnership(operationId: string): Promise<unknown>;
  ownedLists(options: { size: number; cursor?: string }): Promise<Paged<SharedList>>;
  householdLists(options: { size: number; cursor?: string }): Promise<Paged<SharedList>>;
  scopedLists(options: { size: number; cursor?: string }): Promise<Paged<{ id: string; mode: 'read' | 'edit' }>>;
  readList(id: string): Promise<Doc<Omit<SharedList, 'id'>>>;
  grantList(id: string, uid: string, mode: 'read' | 'edit'): Promise<unknown>;
  createList(id: string, name: string, visibility: SharedList['visibility']): Promise<unknown>;
  items(id: string, options: { size: number; cursor?: string }): Promise<Paged<Item>>;
  putItem(id: string, needId: string, command: Omit<Item, 'id'> & { operationId: string }): Promise<unknown>;
  sessions(id: string, options: { size: number; cursor?: string }): Promise<Paged<Trip>>;
  createSession(listId: string, id: string): Promise<unknown>;
  visits(listId: string, tripId: string, options: { size: number; cursor?: string }): Promise<Paged<Visit>>;
  visit(listId: string, tripId: string, id: string): { create(storeId: string): Promise<unknown>; assign(uid: string): Promise<unknown> };
  reviewRemainder(listId: string, tripId: string): Promise<Remainder>;
  carryRemainder(review: Remainder, needId: string, toId: string, operationId: string): Promise<unknown>;
};
type VisitClient = {
  refresh(): Promise<QueueState<VisitState>>;
  read(): Promise<QueueState<VisitState>>;
  review(): Promise<VisitState>;
  enqueue(input: VisitCommand, localRevision: number): Promise<unknown>;
  undo(input: { localRevision: number; operationId: string; undoOf: string }): Promise<unknown>;
  synchronize(): Promise<{ status: string }>;
  resolve(input: { localRevision: number; operationId: string; remoteRevision: number; replacement: VisitCommand | null }): Promise<unknown>;
};
const idPattern = '^[A-Za-z0-9_-]{1,80}$';

async function pages<T>(read: (options: { size: number; cursor?: string }) => Promise<Paged<T>>) {
  const values: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await read({ size: 50, cursor });
    values.push(...page.rows);
    cursor = page.nextCursor ?? undefined;
    if (values.length >= 1000 && cursor) throw Object.assign(new Error('collection_limit'), { status: 422 });
  } while (cursor);
  return values;
}

// The SDK owns writes and role enforcement. The API does not expose a member-list
// convenience method, so this read uses the same verified Firebase principal and rules.
async function ownerMembers(firebase: FirebaseBinding, uid: string, homeId: string): Promise<Member[]> {
  const origin = firebase.firestoreEmulatorHost ? 'http://' + firebase.firestoreEmulatorHost : 'https://firestore.googleapis.com';
  const target = new URL(`/v1/projects/${firebase.project}/databases/(default)/documents/sharedHouseholds/${homeId}/members`, origin);
  target.searchParams.set('pageSize', '50');
  const rows: Member[] = [];
  let token: string | undefined;
  do {
    if (token) target.searchParams.set('pageToken', token);
    const identity = await firebase.getIdentity();
    if (!identity || identity.uid !== uid) throw Object.assign(new Error('identity_changed'), { status: 401 });
    const response = await fetch(target, {
      headers: { authorization: 'Bearer ' + identity.idToken }, signal: AbortSignal.timeout(10000), cache: 'no-store', redirect: 'error',
    });
    if (!response.ok) throw Object.assign(new Error('member_list_unavailable'), { status: response.status });
    const result = await response.json() as { documents?: { name: string; fields: Record<string, { stringValue?: string; timestampValue?: string }> }[]; nextPageToken?: string };
    rows.push(...(result.documents ?? []).map(row => ({
      id: row.name.split('/').at(-1)!,
      role: row.fields.role.stringValue as Role,
      state: row.fields.state.stringValue as Member['state'],
      issuedAt: { timestampValue: row.fields.issuedAt.timestampValue! },
      expiresAt: { timestampValue: row.fields.expiresAt.timestampValue! },
    })));
    token = result.nextPageToken;
    if (rows.length >= 1000 && token) throw Object.assign(new Error('collection_limit'), { status: 422 });
  } while (token);
  return rows;
}

function readInviteDate(expiresAt: Timestamp) {
  return new Date(expiresAt.timestampValue).toLocaleString('he-IL');
}

export function Household({ services, session }: { services: AccountServices; session: AccountSession }) {
  const [params, setParams] = useSearchParams();
  const homeId = params.get('home') ?? '';
  const listId = params.get('list') ?? '';
  const tripId = params.get('trip') ?? '';
  const visitId = params.get('visit') ?? '';
  const [data, setData] = useState<{ home: Home; owner: boolean; member: Member | null; members: Member[]; lists: SharedList[]; grants: Record<string, string> } | null>(null);
  const [owned, setOwned] = useState<Home[]>([]);
  const [invitation, setInvitation] = useState<Member | null>(null);
  const [offer, setOffer] = useState<{ operationId: string; toUid: string } | null>(null);
  const [error, setError] = useState('');
  const [state, setState] = useState<'loading' | 'ready' | 'pending'>('loading');
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<'private' | 'shared'>('shared');
  const [newHome, setNewHome] = useState('');
  const [openHome, setOpenHome] = useState('');
  const [target, setTarget] = useState('');
  const [role, setRole] = useState<Role>('member');
  const [selected, setSelected] = useState<Member | null>(null);
  const [confirm, setConfirm] = useState<'revoke' | 'leave' | 'offer' | null>(null);
  const [newList, setNewList] = useState('');
  const [creatingList, setCreatingList] = useState(false);
  const [visibility, setVisibility] = useState<SharedList['visibility']>('household');
  const [grantId, setGrantId] = useState('');
  const [grantMode, setGrantMode] = useState<'read' | 'edit'>('read');
  const [retry, setRetry] = useState(0);
  const [note, setNote] = useState('');
  const [shareUrl, setShareUrl] = useState('');
  const [inviting, setInviting] = useState(false);
  const creation = useRef<{ uid: string; name: string; id: string } | null>(null);
  const lock = useRef(false);
  const firebase = services.hostedFixture ? undefined : services.firebase;
  const uid = services.identity?.uid;
  const bind = useMemo(() => {
    if (!uid || !firebase) return null;
    return householdClient({ project: firebase.project, getIdentity: firebase.getIdentity, emulatorHost: firebase.firestoreEmulatorHost });
  }, [firebase, uid]);
  const client = useMemo(() => bind && uid && new RegExp(idPattern).test(homeId) ? bind(uid, homeId) as unknown as HomeClient : null,
    [bind, uid, homeId]);

  async function act(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true); setError(''); setNote('');
    try { await action(); } catch (failed) { setError(accountError(failed)); }
    finally { setBusy(false); lock.current = false; }
  }
  function open(query: Record<string, string>) {
    setConfirm(null); setSelected(null); setShareUrl(''); setInviting(false); setCreatingList(false);
    setParams(query);
  }
  const reload = () => setRetry(current => current + 1);

  useEffect(() => {
    if (!bind || !uid) return;
    let valid = true;
    setState('loading');
    setError('');
    setData(null); setInvitation(null); setOffer(null);
    void (async () => {
      try {
        if (!client || !firebase) {
          const personal = bind(uid) as unknown as { ownedHomes(options: { size: number; cursor?: string }): Promise<Paged<Home>> };
          const homes = await pages(personal.ownedHomes);
          if (valid) { setOwned(homes); setState('ready'); }
          return;
        }
        let home: Home;
        const getMember = async () => ({ id: uid, ...(await client.invitation()).data });
        try {
          home = { id: homeId, ...(await client.readHome()).data };
        } catch (failed) {
          let member: Member;
          try { member = await getMember(); } catch { throw failed; }
          if (member.state !== 'invited') throw failed;
          if (valid) { setInvitation(member); setState('pending'); }
          return;
        }
        const owner = home.ownerUid === uid;
        const member = owner ? null : await getMember();
        const [members, grants, visible, handover] = await Promise.all([
          owner ? ownerMembers(firebase, uid, homeId) : Promise.resolve([]),
          owner ? Promise.resolve([]) : pages(client.scopedLists),
          owner ? pages(client.ownedLists) : (member?.role === 'member' || member?.role === 'viewer')
            ? pages(client.householdLists) : Promise.resolve([]),
          client.ownershipOffer().then(row => row.data).catch(failed => {
            if ([403, 404].includes((failed as { status: number }).status)) return null;
            throw failed;
          }),
        ]);
        const visibleById = new Map(visible.map(list => [list.id, list]));
        for (const { id } of grants) {
          if (!visibleById.has(id)) visibleById.set(id, { id, ...(await client.readList(id)).data });
        }
        if (valid) {
          setData({ home, owner, member, members, lists: [...visibleById.values()], grants: Object.fromEntries(grants.map(grant => [grant.id, grant.mode])) });
          setOffer(handover);
          setState('ready');
        }
      } catch (failed) {
        if (valid) { setError(accountError(failed)); setState('ready'); }
      }
    })();
    return () => { valid = false; };
  }, [bind, client, uid, firebase, homeId, retry]);

  const next = '/account/household' + (homeId ? '?home=' + encodeURIComponent(homeId) : '');
  const activeList = data?.lists.find(row => row.id === listId);
  const canEdit = Boolean(activeList && (data?.owner || data?.grants[activeList.id] === 'edit' ||
    data?.member?.role === 'member' && activeList.visibility === 'household'));

  return <AccountFrame title="משק בית וסנכרון" back="/account">
    {services.hostedFixture ? <Notice tone="info">בדיקת משקי בית זמינה בסביבת האימות המקומית.</Notice> :
      !services.identity ? <div className="ac-group">
      <ActionRow title="שיתוף עם משק הבית" detail="כדי לפתוח רשימות משותפות או לטפל בהזמנה יש להתחבר לחשבון." />
      {firebase && <ActionRow title="התחברות לחשבון" to={'/account/sign-in?next=' + encodeURIComponent(next)} />}
    </div> : !bind ? <Notice tone="info">משקי בית זמינים כששירות Firebase מחובר בסביבה הזו.</Notice> : <>
      <div className="ac-segment" role="group" aria-label="מרחב קנייה">
        <button type="button" aria-pressed={tab === 'private'} onClick={() => setTab('private')}>פרטי</button>
        <button type="button" aria-pressed={tab === 'shared'} onClick={() => setTab('shared')}>{data?.home.id === homeId ? data.home.name : 'משק בית'}</button>
      </div>
      {tab === 'private' ? <Section title="מרחב פרטי">
        <div className="ac-group">
          <ActionRow title="הרשימות שלי" detail="רשימות שנשמרו במרחב הפרטי" to="/lists" />
          <ActionRow title="היסטוריית קניות" detail="קניות פרטיות" to="/history" />
        </div>
      </Section> : <>
        {state === 'loading' && <Notice tone="info">טוענים את המרחב המשותף…</Notice>}
        {error && <Notice tone="error">{error} <button type="button" className="ac-text-button" onClick={reload}>ניסיון חוזר</button></Notice>}
        {note && <Notice tone="success">{note}</Notice>}
        <p className="ac-status">{navigator.onLine ? 'חיבור לרשת פעיל' : 'אין חיבור · שינויים מאיסוף עשויים להמתין במכשיר'}</p>
        {!homeId && state !== 'loading' && <>
          <Section title="משקי הבית שלי">
            <div className="ac-group">
              {owned.map(home => <ActionRow key={home.id} title={home.name} detail="ניהול משק בית" onClick={() => open({ home: home.id })} />)}
              {!owned.length && <ActionRow title="אין משקי בית בניהולך" detail="אפשר ליצור משק בית או לפתוח הזמנה שקיבלת." />}
            </div>
          </Section>
          <form className="ac-form ac-inline-editor" onSubmit={e => {
            e.preventDefault();
            const name = newHome.trim();
            if (!uid || !name) return;
            void act(async () => {
              // Reuse the document key when the first commit lost its acknowledgement.
              if (creation.current?.uid !== uid || creation.current.name !== name)
                creation.current = { uid, name, id: crypto.randomUUID() };
              const { id } = creation.current;
              await (bind(uid, id) as unknown as HomeClient).createHome(name);
              creation.current = null;
              setNewHome('');
              open({ home: id });
            });
          }}>
            <label>שם משק הבית<input value={newHome} onChange={e => setNewHome(e.target.value)} maxLength={80} required /></label>
            <Button type="submit" disabled={busy || !newHome.trim()}>יצירת משק בית</Button>
          </form>
          <form className="ac-form ac-inline-editor" onSubmit={e => { e.preventDefault(); open({ home: openHome.trim() }); }}>
            <label>קוד משק בית שקיבלת<input dir="ltr" value={openHome} pattern={idPattern} onChange={e => setOpenHome(e.target.value)} required /></label>
            <Button tone="secondary" type="submit">פתיחת משק בית או הזמנה</Button>
          </form>
          <div className="ac-intro"><small>מזהה החשבון שלך להזמנה <bdi dir="ltr">{uid}</bdi></small></div>
        </>}
        {homeId && !data && invitation && <Section title="הזמנה למשק בית">
          <div className="ac-group"><ActionRow title={`תפקיד ${roleLabels[invitation.role]}`} detail={`ההזמנה בתוקף עד ${readInviteDate(invitation.expiresAt)}`} /></div>
          {Date.parse(invitation.expiresAt.timestampValue) > Date.now()
            ? <Button disabled={busy} onClick={() => void act(async () => { await client!.accept(invitation.issuedAt); reload(); })}>אישור הצטרפות</Button>
            : <Notice tone="warning">תוקף ההזמנה פג. אפשר לבקש הזמנה חדשה ממנהל משק הבית.</Notice>}
          <Button tone="quiet" onClick={() => open({})}>ביטול</Button>
        </Section>}
        {data && client && <>
          <div className="ac-inline-actions">
            <button className="ac-text-button" onClick={() => open({})}>בחירת משק בית</button>
            <button className="ac-text-button" onClick={reload}>רענון</button>
          </div>
          {!activeList ? <>
            <Section title={data.owner ? `חברים והרשאות (${data.members.length + 1})` : 'חברות והרשאות'} quiet>
              <div className="ac-group">
                <ActionRow title={data.owner ? 'ניהול משק הבית' : 'ההרשאה שלי'} detail={data.owner ? 'בעלות והרשאות' : roleLabels[data.member?.role ?? 'guest']} icon="person" />
                {data.members.map(member => <ActionRow key={member.id} title={member.id}
                  detail={`${roleLabels[member.role]} · ${member.state === 'active' ? 'פעיל' : 'מוזמן'}`} onClick={() => { setSelected(member); setConfirm(null); }}
                  end={<span className="ac-row-link">הרשאות</span>} />)}
                {data.owner && <ActionRow title="הזמנת חבר למשק הבית" icon="group_add" onClick={() => setInviting(!inviting)} />}
              </div>
            </Section>
            {offer && offer.toUid === uid && !data.owner && <Notice tone="info">קיבלת הצעה לנהל את משק הבית.
              <Button disabled={busy} onClick={() => void act(async () => { await client.acceptOwnership(offer.operationId); reload(); })}>קבלת הבעלות</Button>
            </Notice>}
            {data.owner && inviting && <form className="ac-form ac-inline-editor" onSubmit={e => {
              e.preventDefault();
              void act(async () => {
                await client.invite(target.trim(), role, new Date(Date.now() + 7 * 86400000).toISOString());
                setShareUrl(location.origin + '/account/household?home=' + encodeURIComponent(homeId));
                setTarget(''); setNote('ההזמנה נשמרה. אפשר להעביר את הקישור לנמען.'); reload();
              });
            }}>
              <label>מזהה חשבון להזמנה<input dir="ltr" maxLength={128} value={target} onChange={e => setTarget(e.target.value)} required /></label>
              <label>תפקיד<select value={role} onChange={e => setRole(e.target.value as Role)}>
                {Object.entries(roleLabels).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
              </select></label>
              <Button type="submit" tone="secondary" disabled={busy}>יצירת הזמנה</Button>
              {shareUrl && <label>קישור להזמנה<input readOnly dir="ltr" value={shareUrl} onFocus={e => e.currentTarget.select()} /></label>}
            </form>}
            {selected && data.owner && <div className="ac-inline-editor">
              <strong>הרשאות עבור <bdi>{selected.id}</bdi></strong>
              {selected.state === 'active' && data.lists.length > 0 && <form className="ac-form" onSubmit={e => {
                e.preventDefault();
                void act(async () => { await client.grantList(grantId, selected.id, grantMode); setNote('הרשאת הרשימה נשמרה.'); });
              }}>
                <label>רשימה<select required value={grantId} onChange={e => setGrantId(e.target.value)}>
                  <option value="">בחירה</option>{data.lists.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
                </select></label>
                <label>גישה<select value={grantMode} onChange={e => setGrantMode(e.target.value as 'read' | 'edit')}>
                  <option value="read">צפייה</option><option value="edit">עריכה</option>
                </select></label>
                <Button type="submit" disabled={busy}>שמירת הרשאה</Button>
              </form>}
              <div className="ac-inline-actions">
                <Button tone="quiet" onClick={() => setConfirm('revoke')}>הסרת הגישה</Button>
                {selected.state === 'active' && selected.role === 'member' && <Button tone="quiet" onClick={() => setConfirm('offer')}>הצעת העברת ניהול</Button>}
                <Button tone="quiet" onClick={() => { setSelected(null); setConfirm(null); }}>סגירה</Button>
              </div>
              {(confirm === 'offer' || confirm === 'revoke') && <div className="ac-inline-actions">
                <p>{confirm === 'offer' ? 'הבעלות תוחלף לאחר אישור החבר.' : 'המשתמש יאבד את הגישה לרשימות ולביקורים המשותפים.'}</p>
                <Button tone={confirm === 'revoke' ? 'danger' : 'primary'} disabled={busy} onClick={() => void act(async () => {
                  if (confirm === 'offer') await client.offerOwnership(selected.id, { operationId: crypto.randomUUID(), expiresAt: new Date(Date.now() + 7 * 86400000).toISOString() });
                  else await client.revoke(selected.id);
                  setSelected(null); setConfirm(null); setNote(confirm === 'offer' ? 'הצעת הבעלות נשלחה לחבר.' : 'הגישה הוסרה.'); reload();
                })}>אישור</Button>
                <Button tone="quiet" onClick={() => setConfirm(null)}>ביטול</Button>
              </div>}
            </div>}
            <Section title="רשימות וקניות משותפות" quiet
              action={(data.owner || data.member?.role === 'member') && <button className="ac-text-button" type="button"
                aria-expanded={creatingList} onClick={() => setCreatingList(!creatingList)}>רשימה חדשה</button>}>
              <div className="ac-group">
              {data.lists.map(row => <ActionRow key={row.id} title={row.name} detail={row.visibility === 'restricted' ? 'הרשאה מפורשת' : 'רשימת משק בית'}
                onClick={() => open({ home: homeId, list: row.id })} />)}
              {!data.lists.length && <ActionRow title="אין רשימות זמינות" detail="רשימות יופיעו כאן לאחר יצירה או קבלת הרשאה." />}
            </div></Section>
            {creatingList && (data.owner || data.member?.role === 'member') && <form className="ac-form ac-inline-editor" onSubmit={e => {
              e.preventDefault();
              void act(async () => {
                await client.createList(crypto.randomUUID(), newList.trim(), visibility);
                setNewList(''); setCreatingList(false); reload();
              });
            }}>
              <label>שם רשימה משותפת<input required maxLength={150} value={newList} onChange={e => setNewList(e.target.value)} /></label>
              {data.owner && <label>חשיפה<select value={visibility} onChange={e => setVisibility(e.target.value as SharedList['visibility'])}>
                <option value="household">לחברי משק הבית</option><option value="restricted">רק לבעלי הרשאה מפורשת</option>
              </select></label>}
              <Button type="submit" tone="secondary" disabled={busy}>יצירת רשימה משותפת</Button>
            </form>}
            {data.owner ? <div className="ac-inline-actions">
              {confirm !== 'leave' ? <Button tone="quiet" onClick={() => setConfirm('leave')}>יציאה ממשק הבית</Button> :
                <Notice tone="warning">לפני היציאה יש להעביר את ניהול משק הבית לחבר פעיל ולהמתין לאישורו.
                  <Button tone="quiet" onClick={() => setConfirm(null)}>ביטול</Button>
                </Notice>}
            </div> : (<div className="ac-inline-actions">
              {confirm !== 'leave' ? <Button tone="quiet" onClick={() => setConfirm('leave')}>יציאה ממשק הבית</Button> :
                <><Button tone="danger" disabled={busy} onClick={() => void act(async () => { await client.leave(); open({}); })}>אישור יציאה</Button>
                  <Button tone="quiet" onClick={() => setConfirm(null)}>ביטול</Button></>}
            </div>)}
          </> : <SharedListPanel key={activeList.id} client={client} homeId={homeId} list={activeList} services={services}
            session={session} uid={uid!} editable={canEdit} owner={data.owner} members={data.members} tripId={tripId} visitId={visitId} open={open} />}
        </>}
        {homeId && !data && <button className="ac-text-button" onClick={() => open({})}>חזרה לבחירת משק בית</button>}
        <p className="ac-household-footnote">היסטוריה, העדפות אישיות וחברות במועדונים נשארות במרחב הפרטי.</p>
      </>}
    </>}
  </AccountFrame>;
}

function SharedListPanel({ client, homeId, list, services, session, uid, editable, owner, members, tripId, visitId, open }: {
  client: HomeClient; homeId: string; list: SharedList; services: AccountServices; session: AccountSession; uid: string;
  editable: boolean; owner: boolean; members: Member[]; tripId: string; visitId: string;
  open: (params: Record<string, string>) => void;
}) {
  const [items, setItems] = useState<Item[]>([]);
  const [trips, setTrips] = useState<Trip[]>([]);
  const [visits, setVisits] = useState<Visit[]>([]);
  const [stores, setStores] = useState<DirectoryStore[]>([]);
  const [name, setName] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [unit, setUnit] = useState<Item['unit']>('package');
  const [edit, setEdit] = useState<Item | null>(null);
  const [storeId, setStoreId] = useState('');
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [remainder, setRemainder] = useState<Remainder | null>(null);
  const [remainderTarget, setRemainderTarget] = useState('');
  const [targets, setTargets] = useState<SharedList[]>([]);
  const listId = list.id;
  const base = { home: homeId, list: listId };
  const scope = session.profile?.scope;

  useEffect(() => {
    let valid = true;
    void (async () => {
      try {
        const [needs, shopping, stops] = await Promise.all([
          pages(options => client.items(listId, options)),
          pages(options => client.sessions(listId, options)),
          tripId ? pages(options => client.visits(listId, tripId, options)) : Promise.resolve([]),
        ]);
        if (valid) { setItems(needs.filter(row => !row.removed)); setTrips(shopping); setVisits(stops); setError(''); }
      } catch (failed) {
        if (valid) {
          if ([401, 403, 404].includes((failed as { status?: number }).status ?? 0)) { setItems([]); setTrips([]); setVisits([]); }
          setError(accountError(failed));
        }
      }
    })();
    return () => { valid = false; };
  }, [client, listId, tripId, reload]);

  useEffect(() => {
    if (!tripId || !services.region) return;
    let valid = true;
    void services.api.catalog({ operation: 'stores', regions: [services.region], limit: 100 }).then(reply => {
      if (valid) setStores((reply as { stores: DirectoryStore[] }).stores.filter(row => row.id));
    }).catch(() => { if (valid) setStores([]); });
    return () => { valid = false; };
  }, [tripId, services.api, services.region]);
  function submitItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const item = { name: name.trim(), quantity: Number(quantity), unit, revision: edit?.revision ?? 0, removed: false };
    const id = edit?.id ?? crypto.randomUUID();
    void session.run(async () => {
      await client.putItem(listId, id, { ...item, operationId: crypto.randomUUID() });
      setEdit(null); setName(''); setQuantity('1'); setReload(reload + 1);
    });
  }
  const activeTrip = trips.find(row => row.id === tripId);
  const activeVisit = visits.find(row => row.id === visitId);

  return <>
    <div className="ac-inline-actions">
      <button className="ac-text-button" onClick={() => open({ home: homeId })}>לרשימות משק הבית</button>
      <button className="ac-text-button" onClick={() => setReload(reload + 1)}>רענון הרשימה</button>
    </div>
    {error && <Notice tone="error">{error}</Notice>}
    {activeVisit && activeTrip && scope ?
      <SharedVisitPanel key={activeVisit.id} {...{ services, client, scope, homeId, listId, tripId, uid, owner, members, items, session }} visit={activeVisit} />
      : activeTrip ? <Section title="ביקורים בקנייה המשותפת">
        <div className="ac-group">
          {visits.map(row => <ActionRow key={row.id} title={stores.find(store => store.id === row.storeId)?.name ?? 'סניף בקנייה'}
            detail={row.state === 'closed' ? 'הביקור הסתיים' : `נאספו פריטים ב־${row.collectedLines} שורות`}
            onClick={() => open({ ...base, trip: tripId, visit: row.id })} />)}
          {!visits.length && <ActionRow title="אין ביקורים בקנייה" />}
        </div>
        {editable && <form className="ac-form ac-inline-editor" onSubmit={e => {
          e.preventDefault();
          const id = crypto.randomUUID();
          void session.run(async () => {
            await client.visit(listId, tripId, id).create(storeId);
            setReload(reload + 1);
            open({ ...base, trip: tripId, visit: id });
          });
        }}>
          <label>סניף לביקור<select required value={storeId} onChange={e => setStoreId(e.target.value)}>
            <option value="">בחירה</option>{stores.map(row => <option value={row.id} key={row.id}>{row.name ?? row.id}</option>)}
          </select></label>
          {!stores.length && <Link className="ac-text-button" to="/account/stores">בחירת אזור קנייה</Link>}
          <Button type="submit" disabled={!storeId || session.busy}>פתיחת ביקור</Button>
        </form>}
        {visits.length > 0 && visits.every(row => row.state === 'closed') && <div className="ac-inline-editor">
          <Button tone="secondary" onClick={() => void session.run(async () => {
            setRemainder(await client.reviewRemainder(listId, tripId));
            if (owner) setTargets((await pages(client.ownedLists)).filter(row => row.id !== listId));
          })}>סקירת יתרה מהביקורים</Button>
          {remainder && <>
            <p>שולם בפועל {remainder.paidCents === null ? '· אין סכום מלא' : <Money cents={remainder.paidCents} />}</p>
            {owner && targets.length > 0 && <label>רשימת יעד ליתרה<select value={remainderTarget} onChange={e => setRemainderTarget(e.target.value)}>
              <option value="">בחירה</option>{targets.map(row => <option value={row.id} key={row.id}>{row.name}</option>)}
            </select></label>}
            {remainder.lines.filter(row => row.remaining > 0).map(row => <ActionRow key={row.needId} title={row.name}
              detail={`נותרו ${row.remaining} ${row.unit === 'g' ? 'גרם' : 'יחידות'}`}
              {...(remainderTarget && { onClick: () => void session.run(async () => {
                await client.carryRemainder(remainder, row.needId, remainderTarget, crypto.randomUUID());
                session.setNotice('יתרת הפריט נשמרה ברשימת היעד.');
              }), end: <span className="ac-row-link">העברת יתרה</span> })} />)}
          </>}
        </div>}
      </Section> : <Section title={list.name}>
        <div className="ac-group">
          {items.map(row => <ActionRow key={row.id} title={row.name} detail={`${row.quantity} ${row.unit === 'g' ? 'גרם' : 'יחידות'}`}
            {...(editable && { onClick: () => { setEdit(row); setName(row.name); setQuantity(String(row.quantity)); setUnit(row.unit); }, end: <span className="ac-row-link">עריכה</span> })} />)}
          {!items.length && !error && <ActionRow title="אין פריטים ברשימה" />}
        </div>
        {editable && <form className="ac-form ac-inline-editor" onSubmit={submitItem}>
          <label>{edit ? 'עריכת פריט' : 'פריט חדש'}<input required maxLength={180} value={name} onChange={e => setName(e.target.value)} /></label>
          <div className="ac-inline-actions">
            <label>כמות<input type="number" min={1} max={999999} required value={quantity} onChange={e => setQuantity(e.target.value)} /></label>
            <label>יחידה<select value={unit} onChange={e => setUnit(e.target.value as Item['unit'])}>
              <option value="package">אריזה</option><option value="g">גרם</option><option value="piece">יחידה</option><option value="ml">מ״ל</option>
            </select></label>
          </div>
          <div className="ac-inline-actions">
            <Button type="submit" disabled={session.busy}>{edit ? 'שמירת פריט' : 'הוספת פריט'}</Button>
            {edit && <Button tone="quiet" onClick={() => { setEdit(null); setName(''); setQuantity('1'); }}>ביטול</Button>}
          </div>
        </form>}
        <Section title="קניות משותפות"><div className="ac-group">
          {trips.map((row, index) => <ActionRow title={`קנייה ${index + 1}`} key={row.id} onClick={() => open({ ...base, trip: row.id })} />)}
          {!trips.length && <ActionRow title="אין קניות משותפות ברשימה" />}
        </div></Section>
        {editable && <Button onClick={() => void session.run(async () => {
          const id = crypto.randomUUID();
          await client.createSession(listId, id);
          setReload(reload + 1);
          open({ ...base, trip: id });
        })} disabled={session.busy}>התחלת קנייה משותפת</Button>}
      </Section>}
    {activeTrip && <button className="ac-text-button" onClick={() => open(visitId ? { ...base, trip: tripId } : base)}>
      {visitId ? 'חזרה לביקורים' : 'חזרה לרשימה'}
    </button>}
  </>;
}

function SharedVisitPanel({ services, client, scope, homeId, listId, tripId, visit, uid, owner, members, items, session }: {
  services: AccountServices; client: HomeClient; scope: string; homeId: string; listId: string; tripId: string; visit: Visit; uid: string;
  owner: boolean; members: Member[]; items: Item[]; session: AccountSession;
}) {
  const [controller, setController] = useState<VisitClient | null>(null);
  const [cache, setCache] = useState<QueueState<VisitState> | null>(null);
  const [conflict, setConflict] = useState<VisitState | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [amount, setAmount] = useState('');
  const [assignee, setAssignee] = useState('');
  const [picking, setPicking] = useState<Item | null>(null);
  const [quantity, setQuantity] = useState('');
  const [overage, setOverage] = useState(false);
  const getDevice = useRef(services.getAccountDevice);
  getDevice.current = services.getAccountDevice;
  const visitId = visit.id;

  useEffect(() => {
    let valid = true;
    let sdk: VisitClient | undefined;
    let refreshing = false;
    async function refresh() {
      if (refreshing) return;
      refreshing = true;
      try {
        const device = await getDevice.current(scope);
        sdk = await offlineVisit(device, client, { actorUid: uid, homeId, listId, sessionId: tripId, visitId }) as unknown as VisitClient;
        if (!valid) return;
        setController(sdk);
        const existing = await sdk.read();
        if (!navigator.onLine && existing.state && !existing.blocked) { setCache(existing); return; }
        if (navigator.onLine && existing.queue.length) await sdk.synchronize();
        const snapshot = await sdk.refresh();
        if (valid) { setCache(snapshot); setError(''); }
      } catch (failed) {
        if (!valid) return;
        setError(accountError(failed));
        const snapshot = await sdk?.read().catch(() => null);
        if (valid) setCache((failed as { status?: number }).status === 403 ? null : snapshot ?? null);
      } finally {
        refreshing = false;
      }
    }
    void refresh();
    window.addEventListener('online', refresh);
    return () => { valid = false; window.removeEventListener('online', refresh); };
  }, [client, scope, uid, homeId, listId, tripId, visitId, retry]);

  const current = cache?.blocked ? null : cache?.state;
  const queue = cache?.queue ?? [];
  const head = queue[0];
  async function synchronize() {
    if (!controller) return;
    if (navigator.onLine) await controller.synchronize();
    setCache(await controller.read());
  }
  async function commit(command: Omit<Extract<VisitCommand, { kind: 'pick' }>, 'revision' | 'operationId'> |
    Omit<Extract<VisitCommand, { kind: 'close' }>, 'revision' | 'operationId'>) {
    if (!controller || !current || !cache) return;
    await controller.enqueue({ ...command, revision: current.visit.revision, operationId: crypto.randomUUID() }, cache.localRevision);
    setCache(await controller.read());
    setPicking(null);
    await synchronize();
  }

  const [actual, setActual] = useState('');
  const [confirmedExtra, setConfirmedExtra] = useState(false);
  const disputed = head?.action === 'pick' && conflict?.visit.state === 'open'
    ? items.find(row => row.id === head.payload.needId && row.revision === head.payload.needRevision) : undefined;
  const entered = Number(actual);
  const validActual = disputed && actual !== '' && Number.isSafeInteger(entered) && entered >= 0 &&
    entered <= 999999 && (entered <= disputed.quantity || confirmedExtra);

  async function resolve(keep: boolean, manual = false) {
    if (!controller || !head || !cache || !conflict) return;
    const remoteRevision = conflict.visit.revision;
    const need = items.find(row => row.id === head.payload.needId && row.revision === head.payload.needRevision);
    if (manual && !validActual) return;
    if (keep && (!need || head.action !== 'pick' || conflict.visit.state !== 'open')) {
      throw Object.assign(new Error('review_current_need'), { status: 409 });
    }
    const replacement: VisitCommand | null = keep && need ? {
      kind: 'pick', operationId: crypto.randomUUID(), revision: remoteRevision, needId: need.id,
      needRevision: need.revision, quantity: manual ? entered : Number(head.payload.quantity),
      excessConfirmed: manual ? confirmedExtra : head.payload.excessConfirmed === true,
    } : null;
    await controller.resolve({ localRevision: cache.localRevision, operationId: head.operationId, remoteRevision, replacement });
    setConflict(null);
    await synchronize();
  }

  return <Section title="איסוף בקנייה משותפת">
    {error && <Notice tone="error">{error} <button className="ac-text-button" onClick={() => setRetry(retry + 1)}>ניסיון חוזר</button></Notice>}
    {cache?.blocked && <Notice tone="warning">ההרשאה לביקור אינה זמינה. פרטי הביקור הוסרו מהמכשיר.</Notice>}
    {!current && !error && !cache?.blocked && <Notice tone="info">טוענים את מצב הביקור…</Notice>}
    {head && <Notice tone="warning">
      <p>{queue.length} פעולות ממתינות לסנכרון. {head.status === 'conflict' ? 'יש שינוי נוסף בביקור.' : ''}</p>
      {head.status === 'pending' ?
        <button className="ac-text-button" onClick={() => void session.run(synchronize)}>סנכרון עכשיו</button> :
        <button className="ac-text-button" onClick={() => void session.run(async () => {
          if (!controller) return;
          setActual('');
          setConfirmedExtra(false);
          setConflict(await controller.review());
        })}>סקירת גרסת הביקור בחשבון</button>}
      {conflict && <div className="ac-conflict">
        {head.action === 'pick' ? <p>כמות במכשיר <bdi>{Number(head.payload.quantity)}</bdi> · כמות בחשבון <bdi>{conflict.picks.find(row => row.id === head.payload.needId)?.quantity ?? 0}</bdi></p> :
          <p>סטטוס בחשבון {conflict.visit.state === 'open' ? 'ביקור פתוח' : 'ביקור סגור'}</p>}
        <Button tone="secondary" onClick={() => void session.run(() => resolve(false))}>שמירת הגרסה בחשבון</Button>
        {conflict.visit.state === 'open' && head.action === 'pick' && items.some(row => row.id === head.payload.needId && row.revision === head.payload.needRevision) &&
          <Button onClick={() => void session.run(() => resolve(true))}>אישור מחדש של הכמות במכשיר</Button>}
        {disputed && <div className="ac-form ac-inline-editor">
          <label>כמות כוללת שנאספה בפועל · {disputed.name}
            <input type="number" min={0} max={999999} step={1} value={actual}
              onChange={event => { setActual(event.target.value); setConfirmedExtra(false); }}/>
          </label>
          {entered > disputed.quantity && <label className="ac-check">
            <input type="checkbox" checked={confirmedExtra} onChange={event => setConfirmedExtra(event.target.checked)}/>
            הכמות הכוללת גבוהה מהכמות המבוקשת
          </label>}
          <Button disabled={!validActual || session.busy} onClick={() => void session.run(() => resolve(true, true))}>
            אישור הכמות הכוללת
          </Button>
        </div>}
      </div>}
    </Notice>}
    {current && <>
      <div className="ac-intro"><p>{current.visit.state === 'closed' ? 'הביקור נסגר' : `${current.visit.collectedLines} שורות עם איסוף`}</p></div>
      <div className="ac-group">
        {current.visit.state === 'closed' ? current.picks.map(row => <ActionRow key={row.id} title={row.name ?? 'פריט בקנייה'} detail={`נאסף ${row.quantity}`} />) :
          items.map(row => {
            const picked = current.picks.find(value => value.id === row.id && value.needRevision === row.revision);
            return <ActionRow key={row.id} title={row.name} detail={`נאסף ${picked?.quantity ?? 0} מתוך ${row.quantity}`}
              {...(!head || head.status === 'pending' ? { onClick: () => { setPicking(row); setQuantity(String(picked?.quantity ?? row.quantity)); setOverage(false); }, end: <span className="ac-row-link">עדכון כמות</span> } : {})} />;
          })}
      </div>
      {picking && current.visit.state === 'open' && <form className="ac-form ac-inline-editor" onSubmit={e => {
        e.preventDefault();
        void session.run(() => commit({ kind: 'pick', needId: picking.id, needRevision: picking.revision, quantity: Number(quantity), excessConfirmed: overage }));
      }}>
        <label>כמות שנאספה · {picking.name}<input type="number" min={0} max={999999} step={1} required value={quantity} onChange={e => { setQuantity(e.target.value); setOverage(false); }} /></label>
        {Number(quantity) > picking.quantity && <label className="ac-check"><input type="checkbox" checked={overage} onChange={e => setOverage(e.target.checked)} required />הכמות שנאספה גבוהה מהכמות המבוקשת</label>}
        <div className="ac-inline-actions"><Button type="submit" disabled={session.busy}>שמירת האיסוף</Button><Button tone="quiet" onClick={() => setPicking(null)}>ביטול</Button></div>
      </form>}
      {current.visit.state === 'open' && current.undoPick && cache && controller && <Button tone="quiet" onClick={() => void session.run(async () => {
        const previous = current.undoPick as { operationId: string; excessConfirmed: boolean };
        if (previous.excessConfirmed) return;
        await controller.undo({ localRevision: cache.localRevision, operationId: crypto.randomUUID(), undoOf: previous.operationId });
        await synchronize();
      })} disabled={(current.undoPick as { excessConfirmed: boolean }).excessConfirmed}>ביטול סימון אחרון</Button>}
      {current.visit.state === 'open' ? <form className="ac-form ac-inline-editor" onSubmit={e => {
        e.preventDefault();
        void session.run(() => commit({ kind: 'close', paidCents: amount === '' ? null : Math.round(Number(amount) * 100) }));
      }}>
        <label>תשלום בפועל בשקלים · אופציונלי<input type="number" min={0} max={10000000} step="0.01" value={amount} onChange={e => setAmount(e.target.value)} /></label>
        <Button type="submit" disabled={session.busy || Boolean(head && head.status !== 'pending')}>סיום ביקור משותף</Button>
      </form> : <p>תשלום בפועל {current.visit.paidCents === null ? 'לא דווח' : <Money cents={current.visit.paidCents} />}</p>}
      {owner && current.visit.state === 'open' && members.some(member => member.state === 'active') &&
        <form className="ac-form ac-inline-editor" onSubmit={e => {
          e.preventDefault();
          void session.run(async () => {
            await client.visit(listId, tripId, visitId).assign(assignee);
            session.setNotice('הרשאת איסוף נשמרה.');
          });
        }}>
          <label>קונה משויך<select value={assignee} required onChange={e => setAssignee(e.target.value)}>
            <option value="">בחירה</option>{members.filter(member => member.state === 'active').map(member => <option value={member.id} key={member.id}>{member.id}</option>)}
          </select></label>
          <Button tone="secondary" type="submit" disabled={session.busy}>שיוך לביקור</Button>
        </form>}
    </>}
  </Section>;
}
