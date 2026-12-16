import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../app';
import type { Api } from '../api';
import type { components } from '../contract';
import type { Draft } from '../library';
import { commercialLines, groupNeeds, moneyInput } from './model';
import type { Comparison, Need, Session, Store } from './model';
import { excludedStores, readPolicy, reviewRequiredPreferences, scopedComparison, type Policy } from './preferences';

type Settings = { max: number; charges: string; verifiedTerms: boolean; applyLoyalty: boolean; loyaltyRevision?: number };
type Selection = { exception?: { revision: number; ids: string[] }; settings: Settings; regions: string[]; stores: string[] | null };
type Availability = components['schemas']['RetailerPartitionAvailability'];
type Directory = { release: string; stores: Store[]; unresolved: number; cursor: string | null; coverageNotice: string };
type DirectoryReply = { release_id: string; stores: { id: string | null; name?: string; address?: string; gln?: string | null; region: string }[];
  next_cursor: string | null; scope_availability?: Availability[] };
type Region = { id: string; name?: string; label?: string };
type PricingContext = { key: string; policy: Policy | null; directory: Directory | null; availableRegions: Region[]; regions: string[] };
type Grouped = { groups: Need[][]; result: Comparison };
type RequestStatus = { key: string; busy: boolean; error: string; stale: boolean };
const defaultSettings: Settings = { max: 2, charges: '0', verifiedTerms: false, applyLoyalty: false };
const noLocks: Record<string, string> = {};
const rateLimits = new WeakMap<Api, number>();

export function storeLabel(value: string, fixture: boolean) {
  const labels: Record<string, string> = { 'demo-a': 'סניף א׳', 'demo-b': 'סניף ב׳', 'demo-c': 'סניף ג׳' };
  return fixture ? labels[value] ?? value : value;
}

export function friendlyError(error: unknown) {
  const status = (error as { status?: number })?.status;
  if (status === 409) return 'הנתונים השתנו מאז הסקירה. יש לבדוק אותם שוב לפני אישור.';
  if (status === 401 || status === 403 || status === 410) return 'הפעולה דורשת גישה תקפה לחשבון הזה.';
  if (status === 0 || status === 503) return 'השירות אינו זמין כרגע. אפשר לנסות שוב.';
  if (status === 429) return 'השירות עמוס כרגע. אפשר לנסות שוב בעוד רגע.';
  if (error instanceof Error && /[\u05d0-\u05ea]/.test(error.message)) return error.message;
  return 'לא ניתן היה להשלים את הפעולה. הנתונים הקודמים נשמרו ככל שהיו זמינים.';
}

// A parsed condition is pending until the shopper explicitly changes the draft.
export function pendingCondition(row: Draft['items'][number]) {
  return Boolean((row.intent as { condition?: string } | undefined)?.condition);
}

export function fromDraft(row: Draft['items'][number]): Need {
  const unit = row.unit === 'kg' ? 'g' : row.unit === 'l' ? 'ml' : row.unit;
  const quantity = row.unit === 'kg' || row.unit === 'l' ? Math.round(row.quantity * 1000) : row.quantity;
  const rawProduct = row.productId ?? null;
  const proposed = row.condition as Need['condition'] | undefined;
  const condition = proposed?.type === 'maximum_unit_price' || proposed?.type === 'verified_promotion' ? proposed
    : row.condition === 'promotion' ? { type: 'verified_promotion' as const } : undefined;
  const isHeld = row.kind === 'conditional' || Boolean(row.condition) || !['package','g'].includes(unit)
    || Boolean(row.requirements && !row.approval)
    || Boolean((row.intent as { status?: string } | undefined)?.status === 'deferred');
  return {
    id: row.id, name: row.name, unit, quantity, productId: isHeld ? null : rawProduct,
    ...(row.requirements && { requirements: row.requirements }),
    ...(!isHeld && row.approval && { approval: row.approval }),
    ...(condition && { condition }),
    ...(!isHeld && row.packageTarget && { packageTarget: row.packageTarget }),
  };
}

export function asChange(row: Need): Need {
  const { id, name, productId, quantity, unit, lockedStoreId, requirements, approval, condition, packageTarget } = row;
  return { id, name, productId, quantity, unit, lockedStoreId, requirements, approval, condition, packageTarget };
}

function savedSelection(key: string, initial: Selection): Selection {
  try {
    const stored = JSON.parse(sessionStorage.getItem(key) ?? 'null') as Partial<Selection> | null;
    const settings = stored?.settings;
    if (!settings || ![1,2,3].includes(settings.max) || typeof settings.charges !== 'string' || typeof settings.verifiedTerms !== 'boolean') return initial;
    const ids = (items: unknown) => Array.isArray(items) && items.every(value => typeof value === 'string' && value.length <= 150) ? items as string[] : null;
    const consent = stored?.exception;
    const confirmed = ids(consent?.ids);
    const exception = consent && Number.isSafeInteger(consent.revision) && confirmed
      ? { revision: consent.revision, ids: confirmed.slice(0,12) } : undefined;
    return { exception, settings: { ...settings, applyLoyalty: settings.applyLoyalty === true }, regions: ids(stored?.regions)?.slice(0, 8) ?? initial.regions, stores: ids(stored?.stores)?.slice(0, 12) ?? null };
  } catch { return initial; }
}

export function retailerForStore(id: string | null, gln?: string | null) {
  return id?.match(/^mezol:store:v1:([^:]+):/)?.[1] ?? gln ?? undefined;
}

export function declaredStoreMemberships(policy: Policy | null, stores: Store[]) {
  return stores.flatMap(store => policy?.memberships.flatMap(member =>
    member.membershipState === 'declared' && member.retailerId === store.chain && member.clubId !== '0'
      ? [{ storeId: store.id, clubId: member.clubId }] : []) ?? []);
}

function mappedDirectory(reply: DirectoryReply, fixture: boolean): Directory {
  const expired = reply.scope_availability?.some(row => row.status === 'expired');
  const unavailable = reply.scope_availability?.some(row => row.status === 'unavailable');
  const coverageNotice = expired && unavailable ? 'מחירונים שפג תוקפם ומחירונים שאינם זמינים לא נכללו בהשוואה.'
    : expired ? 'מחירונים שפג תוקפם לא נכללו בהשוואה.'
    : unavailable ? 'מחירונים שאינם זמינים כרגע לא נכללו בהשוואה.' : '';
  return {
    release: reply.release_id, cursor: reply.next_cursor,
    coverageNotice,
    stores: reply.stores.flatMap(row => row.id ? [{ id: row.id, name: storeLabel(row.name ?? row.id, fixture), address: row.address, region: row.region, chain: retailerForStore(row.id, row.gln) }] : []),
    unresolved: reply.stores.filter(row => !row.id).length,
  };
}

// Only explicitly checked branches within this purchase and policy revision.
function blockedStores(policy: Policy | null, selection: Selection) {
  const once = selection.exception;
  return excludedStores(policy).filter(id => !once || once.revision !== policy?.revision ||
    !selection.stores?.includes(id) || !once.ids.includes(id));
}

function chosenStores(directory: Directory | null, selection: Selection, policy: Policy | null, closed: readonly (string | null)[], preferred: { region: string; ids: string[] }) {
  const excluded = new Set([...blockedStores(policy, selection), ...closed]);
  const stores = (directory?.stores ?? []).filter(store => !excluded.has(store.id));
  if (selection.stores) return stores.filter(store => selection.stores!.includes(store.id));
  if (preferred.ids.length && stores.some(store => store.region === preferred.region)) {
    return stores.filter(store => store.region === preferred.region && preferred.ids.includes(store.id));
  }
  const accountPreferred = new Set(policy?.stores.filter(row => row.role !== 'excluded').map(row => row.storeId));
  const allowed = stores.filter(store => accountPreferred.has(store.id));
  return allowed.length ? allowed : stores;
}

async function lookupContext(api: Api, { key, scope, draftId, regions, fixture, signal }: {
  key: string; scope: string | null; draftId?: string; regions: string[]; fixture: boolean; signal: AbortSignal;
}): Promise<PricingContext> {
  const policy = scope ? await readPolicy(api, scope, draftId, signal) : null;
  const reply = await api.catalog<{ regions: Region[] }>({ operation: 'regions', limit: 100 }, { signal });
  const target = (regions.length || !fixture ? regions : reply.regions.slice(0, 1).map(row => row.id)).slice(0, 8);
  const directory = target.length
    ? mappedDirectory(await api.catalog<DirectoryReply>({ operation: 'stores', regions: target, limit: 100 }, { signal }), fixture)
    : null;
  return { key, policy, directory, availableRegions: reply.regions, regions: target };
}

export function usePlanningQuote({ active, enabled = true, directoryOnly = false, locks = noLocks }: {
  active?: Session | null; enabled?: boolean; directoryOnly?: boolean; locks?: Record<string, string>;
} = {}) {
  const { api, draft, regions, preferredStores, identity, scope, actorKey, online, mode, dataMode } = useApp();
  const eligible = enabled && (!identity || Boolean(scope));
  const remaining = active?.remaining;
  const contextId = active?.sessionId ?? draft?.id;
  const settingsKey = ['mezol-v07:planning', dataMode, actorKey, contextId ?? 'none'].join(':');
  const initial = useMemo<Selection>(() => {
    if (!remaining) return { settings: defaultSettings, regions: [], stores: null };
    const { maxStops, extraStopCents, stores } = remaining.settings;
    return {
      settings: { max: maxStops, charges: String(extraStopCents / 100), verifiedTerms: false, applyLoyalty: false },
      regions: [...new Set(stores.map(store => store.region))],
      stores: remaining.plannedStoreIds?.length ? remaining.plannedStoreIds : remaining.storeOrder.length ? remaining.storeOrder : stores.length ? stores.map(store => store.id) : null,
    };
  }, [remaining]);
  const [stored, setStored] = useState<{ key: string; value: Selection }>();
  const selection = useMemo(() => stored?.key === settingsKey ? stored.value : savedSelection(settingsKey, initial), [initial, settingsKey, stored]);
  function update(change: Partial<Selection>) {
    const value = { ...selection, ...change };
    setStored({ key: settingsKey, value });
    try { sessionStorage.setItem(settingsKey, JSON.stringify(value)); }
    catch { /* Planning choices remain available in this tab. */ }
  }
  const requestedRegions = selection.regions.length ? selection.regions : regions;
  const contextKey = JSON.stringify([settingsKey, requestedRegions, draft?.revision]);
  const [context, setContext] = useState<PricingContext>();
  const cachedContext = useRef<PricingContext | undefined>(undefined);
  const visible = context?.key === contextKey ? context : undefined;
  const selectedStores = chosenStores(visible?.directory ?? null, selection, visible?.policy ?? null, active?.receipts.map(receipt => receipt.storeId) ?? [], preferredStores);
  // Never reuse an earlier opt-in for a changed account or branch set.
  const settings = selection.settings.applyLoyalty &&
    (!visible?.policy || selection.settings.loyaltyRevision !== visible.policy.revision)
    ? { ...selection.settings, applyLoyalty: false } : selection.settings;
  const max = mode === 'convenience' ? 1 : settings.max;
  const draftId = draft?.id;
  const items = useMemo(() => remaining ? remaining.lines.map(asChange) : (draft?.items ?? []).filter(row => !pendingCondition(row)).map(fromDraft), [remaining, draft?.items]);
  const requestKey = JSON.stringify([contextKey, items, active?.revision, directoryOnly, selection.stores, selection.exception, preferredStores, locks, max, settings]);
  const [result, setResult] = useState<{ key: string; reply: Grouped }>();
  const [holds, setHolds] = useState<{ key: string; names: string[] }>();
  const [request, setRequest] = useState<RequestStatus>();
  const [refresh, setRefresh] = useState(0);
  const [pageVersion, setPageVersion] = useState(0);
  const refreshSeen = useRef(0);
  const [retryAfter, setRetryAfter] = useState(() => rateLimits.get(api) ?? 0);
  const [clock, setClock] = useState(Date.now);
  const retryUntil = useRef(rateLimits.get(api) ?? 0);
  const retryQueued = useRef(false);
  const pageLoading = useRef(false);
  const grouped = result?.key === requestKey ? result.reply : undefined;
  const error = request?.key === requestKey ? request.error : '';
  const stale = Boolean(grouped && (!online || request?.key === requestKey && (request.busy || request.stale)));

  useEffect(() => {
    if (!retryAfter) return;
    const timer = setInterval(() => {
      const now = Date.now();
      setClock(now);
      if (now >= retryAfter) setRetryAfter(0);
    }, 250);
    return () => clearInterval(timer);
  }, [retryAfter]);

  function recordFailure(error: unknown) {
    const value = error as { status?: number; retryAfterSeconds?: number };
    if (value?.status !== 429 && value?.status !== 503) return;
    const delay = Number.isSafeInteger(value.retryAfterSeconds) ? Math.max(1, value.retryAfterSeconds!) : 1;
    const now = Date.now();
    const until = now + delay * 1000;
    retryUntil.current = Math.max(retryUntil.current, until);
    rateLimits.set(api, retryUntil.current);
    setClock(now);
    setRetryAfter(retryUntil.current);
  }

  useEffect(() => {
    if (!eligible || !items.length || !online) return;
    const controller = new AbortController();
    retryQueued.current = false;
    if (Date.now() < retryUntil.current) {
      setRequest({ key: requestKey, busy: false, error: 'השירות עמוס כרגע. אפשר לנסות שוב בעוד רגע.', stale: true });
      return;
    }
    setRequest({ key: requestKey, busy: true, error: '', stale: false });
    const force = refresh !== refreshSeen.current;
    refreshSeen.current = refresh;
    async function calculate() {
      let ctx = cachedContext.current;
      if (force || ctx?.key !== contextKey) {
        ctx = await lookupContext(api, {
          key: contextKey, scope: identity ? scope : null, draftId, regions: requestedRegions,
          fixture: dataMode === 'fixture', signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        cachedContext.current = ctx;
        setContext(ctx);
      }
      if (directoryOnly) return;
      const stores = chosenStores(ctx.directory, selection, ctx.policy, active?.receipts.map(receipt => receipt.storeId) ?? [], preferredStores);
      if (!ctx.directory || !stores.length) return;
      const storeIds = stores.map(row => row.id);
      if (storeIds.length > 12) throw new Error('יש לבחור עד 12 סניפים להשוואה.');
      const amount = moneyInput(settings.charges) ?? 0;
      if (!Number.isFinite(amount) || amount > 100_000_000) throw new Error('יש להזין סכום תקין לטרחה.');
      const proposed = items.map(row => ({ ...row, lockedStoreId: locks[row.id] === '' ? undefined : locks[row.id] ?? row.lockedStoreId }));
      if (proposed.some(row => !Number.isInteger(row.quantity) || row.quantity <= 0)) throw new Error('יש להכריע בכמויות שברשימה לפני השוואה.');
      if (proposed.length > 50) throw new Error('השוואה מאפשרת עד 50 צרכים. אפשר לפצל את הרשימה.');
      const queryRegions = [...new Set(stores.map(row => row.region))];
      const checked = await reviewRequiredPreferences(api, ctx.policy, proposed, ctx.directory.release, queryRegions, controller.signal);
      if (controller.signal.aborted) return;
      setHolds({ key: requestKey, names: checked.held });
      if (active && checked.held.length) throw new Error('יש לברר את הדרישות המחייבות לצרכים שנותרו לפני חישוב תוכנית חדשה.');
      const groups = groupNeeds(checked.rows);
      const call = scopedComparison({
        operation: 'plan_basket', release_id: ctx.directory.release,
        regions: queryRegions, store_ids: storeIds, lines: commercialLines(groups),
        max_stops: Math.min(max, storeIds.length), extra_stop_cost_cents: amount,
        ...(settings.verifiedTerms && { price_basis: 'verified_promotions' as const }),
      }, blockedStores(ctx.policy, selection));
      if (!call) throw new Error('אחד הצרכים משויך לסניף מוחרג או לא זמין. יש לבדוק את בחירת הסניפים.');
      const reply = await api.catalog<Comparison>(call, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (reply.state === 'review_release') {
        setRequest({ key: requestKey, busy: false, error: 'המחירון השתנה. יש לרענן את ההשוואה.', stale: true });
        return;
      }
      setResult({ key: requestKey, reply: { groups, result: reply } });
    }
    void calculate().then(() => {
      if (!controller.signal.aborted) setRequest(previous => previous?.key === requestKey ? { ...previous, busy: false } : previous);
    }).catch(reason => {
      if (controller.signal.aborted) return;
      recordFailure(reason);
      setRequest({ key: requestKey, busy: false, error: friendlyError(reason), stale: true });
    });
    return () => controller.abort();
  }, [api, contextKey, eligible, online, requestKey, refresh, pageVersion]);

  function retry() {
    if (!online || !eligible || request?.busy || retryQueued.current || Date.now() < retryUntil.current) return;
    retryQueued.current = true;
    setRefresh(value => value + 1);
  }

  async function moreStores() {
    if (!visible?.directory?.cursor || pageLoading.current || Date.now() < retryUntil.current) return;
    pageLoading.current = true;
    try {
      const page = visible.directory;
      const reply = mappedDirectory(await api.catalog<DirectoryReply>({
        operation: 'stores', regions: visible.regions, limit: 100, cursor: page.cursor!,
      }), dataMode === 'fixture');
      if (cachedContext.current !== visible) return;
      if (reply.release !== page.release) {
        retry();
        return;
      }
      const unique = new Map([...page.stores, ...reply.stores].map(row => [row.id, row]));
      const next = { ...visible, directory: { ...reply, stores: [...unique.values()], unresolved: page.unresolved + reply.unresolved } };
      cachedContext.current = next;
      setContext(next);
      setPageVersion(value => value + 1);
    } catch (reason) {
      if (cachedContext.current !== visible) return;
      recordFailure(reason);
      setRequest({ key: requestKey, busy: false, error: friendlyError(reason), stale: true });
    } finally { pageLoading.current = false; }
  }

  return {
    settings, max, selected: selection.stores, planningRegions: selection.regions, selectedStores,
    directory: visible?.directory, availableRegions: visible?.availableRegions ?? [], policy: visible?.policy ?? null,
    holds: holds?.key === requestKey ? holds.names : [],
    error, loading: Boolean(eligible && online && items.length && (request?.key !== requestKey || request.busy)),
    stale, grouped, retry, retryAfterSeconds: Math.max(0, Math.ceil((retryAfter - clock) / 1000)),
    setSettings: (settings: Settings) => update({ settings }),
    setRegions: (regions: string[]) => update({ regions, stores: null, exception: undefined, settings: {...settings, applyLoyalty:false} }),
    setStores: (stores: string[]) => {
      const policy = visible?.policy;
      const ids = excludedStores(policy).filter(id => stores.includes(id));
      update({ stores, settings: {...settings, applyLoyalty:false}, exception: contextId && policy && ids.length ? { revision: policy.revision, ids } : undefined });
    },
    moreStores,
  };
}
