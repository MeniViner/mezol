import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { initializeApp } from 'firebase/app';
import {
  connectAuthEmulator, createUserWithEmailAndPassword, EmailAuthProvider, initializeAuth,
  indexedDBLocalPersistence, browserSessionPersistence, inMemoryPersistence, onAuthStateChanged, reauthenticateWithCredential,
  signInWithEmailAndPassword, signOut as firebaseSignOut, type Auth, type User,
} from 'firebase/auth';
import { guestLibrary, openOfflineShopping } from '../../sdk/client.mjs';
import { makeApi, type Api, type IntegrationSession } from './api';
import { emptyLibrary, itemToWire, readRemoteLibrary, type Draft, type LibraryView } from './library';
import {
  discardAccountListConflict, listContext, queueAccountListChange, readAccountLists, reconcileAccountLists, unavailableList,
  type ListChange, type ListSync,
} from './account/list-sync';
import type { RuntimeConfig, FirebaseConfig } from './runtime';

export type { Draft, Need } from './library';
export type { Api, ServingRequest, ServingReply } from './api';

export type Trip = { id: string; title: string; store?: string; collected?: number; total?: number };
type Theme = 'system' | 'light' | 'dark';
type Mode = 'convenience' | 'split';
type Offline = Awaited<ReturnType<typeof openOfflineShopping>>;
type GuestLibrary = Awaited<ReturnType<typeof guestLibrary>>;

type AppState = {
  api: Api;
  dataMode: RuntimeConfig['dataMode'];
  hostedFixture: boolean;
  firebase?: FirebaseConfig;
  identity: User | null;
  actorKey: string;
  scope: string | null;
  signIn(email: string, password: string): Promise<void>;
  signUp(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  reauthenticate(password: string): Promise<void>;
  eraseGuestData(): Promise<void>;
  regions: string[];
  setRegions(regions: string[]): void;
  preferredStores: { region: string; ids: string[] };
  setPreferredStores(value: { region: string; ids: string[] }): void;
  theme: Theme;
  setTheme(theme: Theme): void;
  online: boolean;
  ready: boolean;
  storageError: Error | null;
  library: GuestLibrary | null;
  offline: Offline | null;
  lists: Draft[];
  drafts: Draft[];
  draft: Draft | null;
  saveDraft(row: Draft, activate?: boolean): Promise<void>;
  composeDraft(draftId: string, selections: { listId: string; itemIds: string[] }[]): Promise<void>;
  saveList(row: Draft): Promise<void>;
  undo(): Promise<void>;
  moveItem(sourceListId: string, targetListId: string, itemId: string): Promise<void>;
  changeList(listId: string, action: 'archive' | 'restore' | 'delete'): Promise<void>;
  refreshLibrary(): Promise<void>;
  listSync: ListSync;
  getListSync(): ListSync;
  retryListSync(): Promise<void>;
  discardListConflict(): Promise<void>;
  trip: Trip | null;
  setTrip(trip: Trip | null): void;
  mode: Mode;
  setMode(mode: Mode): void;
};

const AppContext = createContext<AppState | null>(null);
export function useApp() {
  const state = useContext(AppContext);
  if (!state) throw new Error('Missing MeZol app provider');
  return state;
}

async function verifyProfile(api: Api, signal: AbortSignal) {
  let lastError: unknown;
  for (const delay of [0, 250, 800]) {
    signal.throwIfAborted();
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    signal.throwIfAborted();
    try {
      return await api.read<{ scope: string }>('account', 'profile', {}, { signal });
    } catch (error) {
      if (![0, 502, 503, 504].includes((error as { status?: number }).status ?? -1)) throw error;
      lastError = error;
    }
  }
  throw lastError;
}

function readPreference<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') as T ?? fallback; }
  catch { return fallback; }
}
function storePreference(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Preferences may be session-only. */ }
}
function authFor(value: FirebaseConfig, hosted: boolean): Auth {
  const { authEmulator, firestoreEmulator: _firestore, ...options } = value;
  const firebase = initializeApp(options, hosted ? 'mezol-hosted-fixture' : 'mezol-consumer');
  const auth = initializeAuth(firebase, {
    persistence: hosted ? inMemoryPersistence : [indexedDBLocalPersistence, browserSessionPersistence],
  });
  if (authEmulator) connectAuthEmulator(auth, authEmulator, { disableWarnings: true });
  return auth;
}

export function createAuth(config: RuntimeConfig) {
  return config.firebase ? authFor(config.firebase, !!config.hostedIntegration) : null;
}

const fromGuest = (snapshot: Awaited<ReturnType<GuestLibrary['read']>>): LibraryView => snapshot.library as LibraryView;
const storeUnavailable = () => Object.assign(new Error('Device storage unavailable'), { code: 'storage_unavailable' });
type ScopeProof = { uid: string; scope: string };
type ListDevice = Awaited<ReturnType<Offline['activate']>>;
type AccountLists = Awaited<ReturnType<typeof readAccountLists>>;
type OwnedAccountLists = AccountLists & { uid: string; scope: string | null };
const listDenied = (error: unknown) => [401, 403, 410].includes((error as { status?: number }).status ?? -1);

function cachedScope(key: string, user: User): ScopeProof | null {
  let raw: string | null;
  try { raw = localStorage.getItem(key); }
  catch {
    try { raw = sessionStorage.getItem(key); }
    catch { return null; }
  }
  try {
    const value = JSON.parse(raw ?? 'null') as ScopeProof | null;
    return value?.uid === user.uid && /^[a-f0-9]{64}$/.test(value.scope) ? value : null;
  } catch { return null; }
}

function writeScopeProof(key: string, scope: ScopeProof | null) {
  for (const storage of [() => localStorage, () => sessionStorage]) {
    try {
      if (scope) storage().setItem(key, JSON.stringify(scope));
      else storage().removeItem(key);
    } catch { /* The server-verified session is usable without an offline reload. */ }
  }
}

export function AppProvider({ config, auth, integration, children }: {
  config: RuntimeConfig; auth: Auth | null; integration?: IntegrationSession; children: ReactNode;
}) {
  const namespace = 'mezol-v07:' + (integration ? 'hosted-fixture' : config.dataMode);
  const scopeProofKey = namespace + ':verified-scope:' + (config.firebase?.projectId ?? 'guest');
  const [identity, setIdentity] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(!auth);
  const [scoped, setScoped] = useState<ScopeProof | null>(null);
  const scope = identity && scoped?.uid === identity.uid ? scoped.scope : null;
  const [guestKey, setGuestKey] = useState<string | null>(null);
  const [guestDb, setGuestDb] = useState<Offline | null>(null);
  const [guest, setGuest] = useState<GuestLibrary | null>(null);
  const [guestShopping, setGuestShopping] = useState<Offline | null>(null);
  const [signedShopping, setSignedShopping] = useState<Offline | null>(null);
  const offline = identity ? signedShopping : guestShopping;
  const signingOut = useRef(false);
  const [guestView, setGuestView] = useState(emptyLibrary);
  const [guestRevision, setGuestRevision] = useState(0);
  function showGuest(snapshot: Awaited<ReturnType<GuestLibrary['read']>>) {
    setGuestView(fromGuest(snapshot));
    setGuestRevision(snapshot.localRevision);
  }
  const [remote, setRemote] = useState<OwnedAccountLists | null>(null);
  const remoteRef = useRef<OwnedAccountLists | null>(null);
  const mutation = useRef<Promise<unknown>>(Promise.resolve());
  const [ready, setReady] = useState(false);
  const [storageError, setStorageError] = useState<Error | null>(null);
  const reportStorage = (error: unknown) => setStorageError(error instanceof Error ? error : storeUnavailable());
  const [tripValue, setTripValue] = useState<{ actor: string; trip: Trip | null } | null>(null);
  const actorKey = identity ? scope ?? 'verifying:' + identity.uid : 'guest:' + (guestKey ?? 'unavailable');
  const [mode, setMode] = useState<Mode>('convenience');
  const [online, setOnline] = useState(navigator.onLine);
  const [theme, setTheme] = useState<Theme>(() => {
    const value = readPreference<Theme>(namespace + ':theme', 'system');
    return value === 'light' || value === 'dark' ? value : 'system';
  });
  const [regions, setRegions] = useState<string[]>(() => {
    const value = readPreference(namespace + ':regions', config.regions ?? (config.dataMode === 'fixture' ? ['demo-region'] : []));
    return Array.isArray(value) ? value.filter(entry => typeof entry === 'string').slice(0, 10) : [];
  });
  const preferredKey = namespace + ':preferred-stores:' + actorKey;
  const [preferredValue, setPreferredValue] = useState<{ key: string; value: { region: string; ids: string[] } }>();
  const preferredStores = useMemo(() => {
    if (preferredValue?.key === preferredKey) return preferredValue.value;
    const saved = readPreference<{ region?: unknown; ids?: unknown } | null>(preferredKey, null);
    return {
      region: typeof saved?.region === 'string' ? saved.region : '',
      ids: Array.isArray(saved?.ids) ? saved.ids.filter((id): id is string => typeof id === 'string' && id.length <= 150).slice(0, 12) : [],
    };
  }, [preferredKey, preferredValue]);
  function setPreferredStores(value: { region: string; ids: string[] }) {
    const next = { region: value.region, ids: [...new Set(value.ids)].slice(0, 12) };
    setPreferredValue({ key: preferredKey, value: next });
    storePreference(preferredKey, next);
  }

  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && media.matches);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0F1714' : '#F7F8F4');
    };
    apply();
    storePreference(namespace + ':theme', theme);
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [namespace, theme]);

  useEffect(() => { storePreference(namespace + ':regions', regions); }, [namespace, regions]);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    addEventListener('online', update);
    addEventListener('offline', update);
    return () => {
      removeEventListener('online', update);
      removeEventListener('offline', update);
    };
  }, []);

  useEffect(() => {
    if (!auth) return;
    return onAuthStateChanged(auth, user => {
      signingOut.current = false;
      setStorageError(null);
      setIdentity(user);
      setScoped(user && !navigator.onLine ? cachedScope(scopeProofKey, user) : null);
      if (!user) writeScopeProof(scopeProofKey, null);
      remoteRef.current = null;
      setRemote(null);
      setAuthReady(true);
      setTripValue(null);
    }, error => { reportStorage(error); setAuthReady(true); });
  }, [auth, scopeProofKey]);

  const api = useMemo(() => makeApi(config.dataMode, async () => {
    if (signingOut.current || !identity || auth?.currentUser !== identity) return null;
    const token = await identity.getIdToken();
    return !signingOut.current && auth.currentUser === identity ? token : null;
  }, integration, config.publicApi?.origin), [auth, config.dataMode, config.publicApi?.origin, identity, integration]);

  useEffect(() => () => api.clearCache(), [api]);

  useEffect(() => {
    let cancelled = false;
    let guestStore: Offline | undefined;
    let guestTripStore: Offline | undefined;
    let privateStore: Offline | undefined;
    async function start() {
      try {
        const sourceKey = namespace + ':guest';
        const prior = localStorage.getItem(sourceKey);
        const key = prior && /^[a-zA-Z0-9][a-zA-Z0-9_.:|-]{0,100}$/.test(prior) ? prior : crypto.randomUUID();
        if (prior !== key) localStorage.setItem(sourceKey, key);
        guestStore = await openOfflineShopping({ database: namespace + ':guest-library' });
        guestTripStore = await openOfflineShopping({ database: namespace + ':guest-shopping' });
        privateStore = await openOfflineShopping({ database: namespace + ':shopping' });
        const userLibrary = await guestLibrary(guestStore, key);
        const snapshot = await userLibrary.read();
        if (!cancelled) {
          setGuestKey(key);
          setGuestDb(guestStore);
          setGuest(userLibrary);
          showGuest(snapshot);
          setGuestShopping(guestTripStore);
          setSignedShopping(privateStore);
        }
      } catch (error) {
        if (!cancelled) reportStorage(error);
      } finally {
        if (!cancelled) setReady(true);
        else {
          guestStore?.close();
          guestTripStore?.close();
          privateStore?.close();
        }
      }
    }
    void start();
    return () => {
      cancelled = true;
      guestStore?.close();
      guestTripStore?.close();
      privateStore?.close();
    };
  }, [namespace]);

  function showRemote(owner: User, ownerScope: string | null, result: AccountLists) {
    if (signingOut.current || auth?.currentUser !== owner) return;
    const next = { ...result, uid: owner.uid, scope: ownerScope };
    remoteRef.current = next;
    setRemote(next);
  }

  useEffect(() => {
    if (!identity) return;
    const owner = identity;
    const invalidate = (event: StorageEvent) => {
      if (event.key !== scopeProofKey || cachedScope(scopeProofKey, owner)) return;
      setScoped(null);
      showRemote(owner, null, {view: undefined, sync: unavailableList});
    };
    addEventListener('storage', invalidate);
    return () => removeEventListener('storage', invalidate);
  }, [identity, scopeProofKey, auth]);

  function ordered<T>(operation: () => Promise<T>): Promise<T> {
    const run = mutation.current.then(operation).catch(async error => {
      if ((error as { code?: string }).code === 'local_conflict' && guest && !auth?.currentUser) showGuest(await guest.read());
      throw error;
    });
    mutation.current = run.catch(() => undefined);
    return run;
  }

  function assertCurrentAccount(owner: User) {
    if (signingOut.current || auth?.currentUser !== owner)
      throw Object.assign(new Error('Account changed'), {status: 401});
  }

  async function openListDevice(owner: User, ownerScope: string) {
    assertCurrentAccount(owner);
    if (!signedShopping) throw storeUnavailable();
    const device = await signedShopping.activate(ownerScope);
    assertCurrentAccount(owner);
    return device;
  }

  async function hideDeniedLists(owner: User, ownerScope: string | undefined, error: unknown) {
    if (auth?.currentUser !== owner || signingOut.current) return;
    writeScopeProof(scopeProofKey, null);
    setScoped(null);
    showRemote(owner, null, {view: undefined, sync: {status:'permission_denied',pendingCount:0}});
    if (ownerScope && signedShopping && [403,410].includes((error as {status?:number}).status ?? -1)) {
      try {
        const device = await openListDevice(owner, ownerScope);
        await device.revoke(listContext);
      } catch { /* The revoked view has already been hidden. */ }
    }
  }

  async function synchronizeLists(owner: User, ownerScope: string, device: ListDevice, signal?: AbortSignal) {
    try {
      const result = await reconcileAccountLists(device, api, signal);
      if (signal?.aborted) return;
      if (result.sync.status === 'permission_denied') await hideDeniedLists(owner, ownerScope, {status:403});
      else showRemote(owner, ownerScope, result);
    } catch (error) {
      if (signal?.aborted) return;
      assertCurrentAccount(owner);
      if (listDenied(error)) {
        await hideDeniedLists(owner, ownerScope, error);
        return;
      }
      const prior = await readAccountLists(device, 'retryable');
      showRemote(owner, ownerScope, prior);
    }
  }

  useEffect(() => {
    if (!identity || !ready || signingOut.current) return;
    const owner = identity;
    const controller = new AbortController();
    const signal = controller.signal;
    async function load() {
      let proof = cachedScope(scopeProofKey, owner);
      try {
        if (online) {
          const profile = await verifyProfile(api, signal);
          signal.throwIfAborted();
          if (!/^[a-f0-9]{64}$/.test(profile.scope)) throw new Error('Missing verified account scope');
          assertCurrentAccount(owner);
          proof = { uid: owner.uid, scope: profile.scope };
          writeScopeProof(scopeProofKey, proof);
          setScoped(proof);
        }
        if (!proof) {
          showRemote(owner, null, {view: undefined, sync: unavailableList});
          return;
        }

        if (!signedShopping) {
          // Account lists remain readable from the server when browser storage is denied.
          // A write still requires the durable outbox so a lost response can be replayed safely.
          const view = online ? await readRemoteLibrary(api, signal) : undefined;
          if (!signal.aborted) showRemote(owner, proof.scope, {view, sync: view ? {status:'ready',pendingCount:0} : unavailableList});
          return;
        }
        const device = await openListDevice(owner, proof.scope);
        if (signal.aborted) return;
        if (!online) showRemote(owner, proof.scope, await readAccountLists(device));
        else await synchronizeLists(owner, proof.scope, device, signal);
      } catch (error) {
        if (signal.aborted || auth?.currentUser !== owner || signingOut.current) return;
        if (listDenied(error)) {
          await hideDeniedLists(owner, proof?.scope, error);
          return;
        }
        if (proof && signedShopping) {
          setScoped(proof);
          try {
            const device = await openListDevice(owner, proof.scope);
            if (!signal.aborted) showRemote(owner, proof.scope, await readAccountLists(device, 'retryable'));
            return;
          } catch { /* Show the unavailable state without guessing at the contents. */ }
        }
        showRemote(owner, proof?.scope ?? null, {view: undefined, sync: unavailableList});
      }
    }
    void ordered(load).catch(() => { if (!signal.aborted) showRemote(owner, null, {view: undefined, sync: unavailableList}); });
    return () => controller.abort();
  }, [api, auth, identity, online, ready, signedShopping, scopeProofKey]);
  useEffect(() => {
    if (!authReady || !offline || (identity ? !scope : !guestKey)) return;
    let current = true;
    void offline.activate(actorKey).then(device => device.read('purchase-active')).then(snapshot => {
      if (!current || signingOut.current) return;
      const pointer = snapshot.state as Trip | null;
      if (pointer && typeof pointer.id === 'string' && typeof pointer.title === 'string') {
        setTripValue(value => value?.actor === actorKey ? value : { actor: actorKey, trip: pointer });
      }
    }).catch(() => { /* Shopping Mode can recover the durable journal on entry. */ });
    return () => { current = false; };
  }, [actorKey, authReady, guestKey, identity, offline, scope]);

  async function refreshGuest() {
    if (guest) showGuest(await guest.read());
  }

  async function refreshLibrary() {
    await refreshGuest();
    if (identity && scope && online) {
      await ordered(async () => synchronizeLists(identity, scope, await openListDevice(identity, scope)));
    }
  }

  const localAccount = remote?.uid === identity?.uid && remote?.scope === scope ? remote : null;
  const remoteView = localAccount?.view;
  const view = identity ? remoteView ?? emptyLibrary : guestView;
  const listSync: ListSync = identity ? localAccount?.sync ?? unavailableList :
    guest ? {status:'ready',pendingCount:0} : unavailableList;

  function getListSync(): ListSync {
    const current = remoteRef.current;
    if (!identity) return listSync;
    return current?.uid === identity.uid && current.scope === scope &&
      auth?.currentUser === identity && !signingOut.current ? current.sync : unavailableList;
  }

  function requireGuest() {
    if (!guest) throw storeUnavailable();
    return guest;
  }

  function requireAccountLists() {
    if (!identity || !scope || !remoteView) throw Object.assign(new Error('List library is unavailable'), {status: 0});
    return {owner: identity, scope, view: remoteView};
  }

  async function saveAccountChange(change: ListChange) {
    const account = requireAccountLists();
    const device = await openListDevice(account.owner, account.scope);
    try { await queueAccountListChange(device, account.view.index.revision, change); }
    catch (error) {
      showRemote(account.owner, account.scope, await readAccountLists(device, online ? 'ready' : 'cached'));
      throw error;
    }
    const queued = await readAccountLists(device);
    showRemote(account.owner, account.scope, queued);
    if (online && navigator.onLine) await synchronizeLists(account.owner, account.scope, device);
    assertCurrentAccount(account.owner);
    const state = remoteRef.current;
    const status = state?.uid === account.owner.uid && state.scope === account.scope ? state.sync.status : 'permission_denied';
    if (status === 'permission_denied') throw Object.assign(new Error('No access to these lists'), {status:403});
    if (status === 'conflict' || status === 'rejected')
      throw Object.assign(new Error('The account lists changed; review the pending operations'), {status:409});
  }

  function saveDraft(row: Draft, activate = true) {
    return ordered(async () => {
      if (identity) {
        const current = requireAccountLists().view;
        const existing = current.drafts.find(draft => draft.id === row.id);
        await saveAccountChange({ action: 'save-draft', body: {
          draftId: row.id, items: row.items.map(itemToWire),
          ...(!existing && {create: true as const}),
          ...((!existing || existing.name !== row.name) && {name: row.name}),
          ...(activate && current.activeDraftId !== row.id && {activate: true as const}),
        }});
        return;
      }
      const library = requireGuest();
      await library.save('draft', row, { localRevision: guestRevision, operationId: crypto.randomUUID(), activate });
      await refreshGuest();
    });
  }

  function composeDraft(draftId: string, selections: { listId: string; itemIds: string[] }[]) {
    return ordered(async () => {
      const sources = selections.map(selection => {
        const list = view.lists.find(row => row.id === selection.listId && !row.archived);
        if (!list || selection.itemIds.some(id => !list.items.some(row => row.id === id))) {
          throw Object.assign(new Error('Source list changed'), { status: 409 });
        }
        return { list, itemIds: selection.itemIds };
      });
      if (identity) {
        await saveAccountChange({action:'compose-draft',body:{ draftId, selections: sources.map(({ list, itemIds }) => ({
          listId: list.id, listRevision: list.revision!, itemIds,
        })) }});
        return;
      } else {
        const items = sources.flatMap(({ list, itemIds }) => list.items.filter(row => itemIds.includes(row.id))
          .map(row => ({ ...row, id: crypto.randomUUID() })));
        const library = requireGuest();
        await library.save('draft', { id: draftId, name: 'קנייה שבועית', items }, { localRevision: guestRevision, operationId: crypto.randomUUID(), activate: true });
      }
      await refreshGuest();
    });
  }

  function saveList(row: Draft) {
    return ordered(async () => {
      if (identity) {
        await saveAccountChange({action:'save-list',body:{ listId: row.id, name: row.name, items: row.items.map(itemToWire) }});
        return;
      } else {
        const library = requireGuest();
        await library.save('list', row, { localRevision: guestRevision, operationId: crypto.randomUUID() });
      }
      await refreshGuest();
    });
  }

  function changeList(listId: string, action: 'archive' | 'restore' | 'delete') {
    return ordered(async () => {
      if (identity) {
        await saveAccountChange({action:`${action}-list`,body:{ listId }});
        return;
      } else {
        if (!guestDb || !guestKey) throw storeUnavailable();
        const device = await guestDb.activate('guest:' + guestKey);
        // Use the SDK transaction for list operations the guest library does not expose.
        const snapshot = await device.read('library');
        const current = snapshot.state as (LibraryView & Record<string, unknown>) | null;
        if (!current?.lists.some(list => list.id === listId)) throw Object.assign(new Error('List not found'), { status: 404 });
        const undo = { lists: current.lists, drafts: current.drafts, activeDraftId: current.activeDraftId };
        const lists = action === 'delete'
          ? current.lists.filter(list => list.id !== listId)
          : current.lists.map(list => list.id === listId ? { ...list, archived: action === 'archive' } : list);
        await device.commit('library', {
          localRevision: guestRevision, operationId: crypto.randomUUID(), action: `${action}-list`,
          payload: { listId }, state: { ...current, lists, undo }, localOnly: true,
        });
      }
      await refreshGuest();
    });
  }

  function undo() {
    return ordered(async () => {
      if (identity) {
        const {index} = requireAccountLists().view;
        if (!index.undoable) throw Object.assign(new Error('Nothing to undo'), { status: 409 });
        await saveAccountChange({action:'undo-edit',body:{ sourceOperationId: index.undoable.sourceOperationId }});
        return;
      } else {
        const library = requireGuest();
        await library.undo({ localRevision: guestRevision, operationId: crypto.randomUUID() });
      }
      await refreshGuest();
    });
  }

  function moveItem(sourceListId: string, targetListId: string, itemId: string) {
    return ordered(async () => {
      // The server exposes per-list writes, without an atomic cross-list move.
      if (identity) throw Object.assign(new Error('Atomic move unavailable'), { status: 501, code: 'move_unavailable' });
      const library = requireGuest();
      await library.moveItem({ sourceListId, targetListId, itemId, localRevision: guestRevision, operationId: crypto.randomUUID() });
      await refreshGuest();
    });
  }

  const value: AppState = {
    api, identity, actorKey, scope, dataMode: config.dataMode, hostedFixture: !!integration, firebase: config.firebase,
    async signIn(email, password) {
      if (!auth) throw new Error('Sign-in is unavailable');
      await signInWithEmailAndPassword(auth, email, password);
    },
    async signUp(email, password) {
      if (!auth || integration) throw new Error('Sign-up is unavailable');
      await createUserWithEmailAndPassword(auth, email, password);
    },
    async signOut() {
      signingOut.current = true;
      writeScopeProof(scopeProofKey, null);
      try {
        await signedShopping?.signOut();
        if (auth) await firebaseSignOut(auth);
      } finally { signingOut.current = false; }
    },
    async reauthenticate(password) {
      if (!identity?.email || auth?.currentUser !== identity) throw new Error('Sign-in is required');
      await reauthenticateWithCredential(identity, EmailAuthProvider.credential(identity.email, password));
    },
    eraseGuestData() {
      return ordered(async () => {
        if (!guestDb || !guestKey) throw storeUnavailable();
        const guestScope = 'guest:' + guestKey;
        const device = await guestDb.activate(guestScope);
        await device.eraseLocal({ confirmScope: guestScope });
        const newLibrary = await guestLibrary(guestDb, guestKey);
        setGuest(newLibrary);
        showGuest(await newLibrary.read());
        if (guestShopping) {
          const shoppingDevice = await guestShopping.activate(guestScope);
          await shoppingDevice.eraseLocal({ confirmScope: guestScope });
          if (!identity) setTripValue(null);
        }
        const guestPreferenceKey = namespace + ':preferred-stores:guest:' + guestKey;
        try {
          localStorage.removeItem(guestPreferenceKey);
          localStorage.removeItem('mezol-v07:guide-dismissed:guest:' + guestKey);
        } catch { /* Guest data is already erased from the device store. */ }
        if (!identity) setPreferredValue({ key: guestPreferenceKey, value: { region: '', ids: [] } });
      });
    },
    theme, setTheme, regions, setRegions, preferredStores, setPreferredStores, online, ready: ready && authReady && (!identity || !!localAccount || !!storageError), storageError,
    offline, library: guest, lists: view.lists, drafts: view.drafts,
    draft: view.drafts.find(row => row.id === view.activeDraftId) ?? null,
    saveDraft, composeDraft, saveList, undo, moveItem, changeList, refreshLibrary,
    listSync, getListSync,
    retryListSync() {
      const owner = identity;
      if (!owner || !online) return Promise.resolve();
      return ordered(async () => {
        try {
          const profile = await verifyProfile(api, new AbortController().signal);
          assertCurrentAccount(owner);
          if (!/^[a-f0-9]{64}$/.test(profile.scope)) throw new Error('Missing verified account scope');
          const proof = {uid:owner.uid,scope:profile.scope};
          writeScopeProof(scopeProofKey, proof);
          setScoped(proof);
          await synchronizeLists(owner, proof.scope, await openListDevice(owner, proof.scope));
        } catch (error) {
          if (listDenied(error)) await hideDeniedLists(owner, scope ?? undefined, error);
          throw error;
        }
      });
    },
    discardListConflict() {
      const account = requireAccountLists();
      if (!online) return Promise.resolve();
      return ordered(async () => {
        try {
          const device = await openListDevice(account.owner, account.scope);
          const result = await discardAccountListConflict(device, api);
          showRemote(account.owner, account.scope, result);
        } catch (error) {
          if (listDenied(error)) await hideDeniedLists(account.owner, account.scope, error);
          throw error;
        }
      });
    },
    trip: tripValue?.actor === actorKey ? tripValue.trip : null,
    setTrip: useCallback((trip: Trip | null) => setTripValue({ actor: actorKey, trip }), [actorKey]),
    mode, setMode,
  };
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}
