export type Unit = 'package' | 'piece' | 'g' | 'ml';
export type Need = {
  id: string;
  name: string;
  productId: string | null;
  quantity: number;
  unit: Unit;
  lockedStoreId?: string;
  requirements?: Record<string, unknown>;
  approval?: { releaseId: string; lookup: Record<string, unknown> };
  condition?: { type: 'maximum_unit_price' | 'verified_promotion'; maxCents?: number };
  packageTarget?: { unit: 'g' | 'ml' | 'piece'; quantity: number; allowExcess: boolean };
};
export type Store = { id: string; region: string; name: string; chain?: string; address?: string };
export type CommercialLine = {
  product_id: string | null;
  quantity: string | number;
  unit: 'package' | 'piece' | 'kg' | 'ml';
  locked_store_id?: string;
};
export type PlanInput = {
  release_id: string;
  store_ids: string[];
  regions: string[];
  max_stops: number;
  extra_stop_cost_cents: number;
  lines: CommercialLine[];
};
export type Assignment = {
  line_index: number;
  store_id: string;
  shelf_cents: number;
  unit_price_cents: number;
  estimate_cents?: number;
  source_timestamp: string;
};
export type Route = {
  store_ids: string[];
  stop_count: number;
  covered_count: number;
  complete: boolean;
  known_subtotal_cents: number | null;
  shelf_total_cents: number | null;
  product_estimate_cents: number | null;
  known_estimate_cents: number | null;
  effective_total_cents: number | null;
  additional_stop_cost_cents: number;
  assignments: Assignment[];
  missing: { line_index: number; reasons: string[] }[];
};
export type Comparison = {
  state: 'complete' | 'partial' | 'unpriced' | 'review_release';
  release_id: string;
  as_of?: string;
  generated_at?: string;
  approval_id?: string;
  source_context?: { kind: string };
  inputs?: PlanInput;
  recommended?: Route;
  best_complete_single?: Route;
  best_complete_split?: Route;
  best_by_stop_count?: Record<string, Route | null>;
  single_store_options?: Route[];
  savings?: { shelf_cents: number; net_cents: number } | null;
  optimization?: { optimality: string };
};
export type RouteKey = 'recommended' | 'best_complete_single' | 'best_complete_split' | { storeId: string } | { stopCount: number };
export type Basket = {
  settings?: { clubMemberships?: {storeId:string; clubId:string}[]; stores: {id: string; region: string}[]; maxStops: number; extraStopCents: number };
  changes?: Need[];
  priceMode?: 'list_only';
  storeOrder?: string[];
  selection?: { approvalId: string; inputs: PlanInput; route: RouteKey };
};
export type Line = Need & {
  needId?: string;
  storeId: string | null;
  unitCents: number | null;
  estimateCents: number | null;
  sourceTimestamp: string | null;
  packageMatch?: { unit: 'g' | 'ml' | 'piece'; perPackage: number; packages: number; excess: number };
  retainedInCart?: boolean;
  reason?: string;
};
export type Plan = {
  lines: Line[];
  releaseId: string | null;
  settings: NonNullable<Basket['settings']>;
  plannedStoreIds?: string[];
  storeOrder: string[];
  heldCart?: (Pick & { fromAllocationId?: string })[];
};
export type Estimate = {
  totalCents: number | null;
  knownSubtotalCents: number | null;
  priced: number;
  lines: number;
  promotionExplanation?: { text: string };
};
export type Visit = {
  storeId: string | null;
  allocatedNeeds: number;
  fullyCollectedNeeds: number;
  cart: Estimate;
  promotionReview?: Record<string, unknown>[];
};
export type Pick = { id: string; storeId: string | null; quantity: number };
export type Shelf = { id: string; storeId: string | null; unitCents: number | null; basis: string };
export type Receipt = {
  storeId: string | null;
  closedAt: string;
  paidCents: number | null;
  paymentScope?: "unknown" | "collected_items" | "includes_other_items";
  items: Line[];
  estimate: Estimate;
};
export type Decision = 'keep' | 'defer' | 'skip' | 'next_trip';
export type RemainderDecision = { id: string; action: Decision };
export type Session = {
  sessionId: string;
  revision: number;
  original: Plan;
  remaining: Plan;
  cart?: Pick[];
  shelfObservations?: Shelf[];
  receipts: Receipt[];
  visits?: Visit[];
  finished: boolean;
  finishedAt?: string;
  remainderDecisions?: RemainderDecision[];
  remainderSessionId?: string;
  undoableOperationId?: string | null;
  totals: {
    original: Estimate;
    remaining: Estimate;
    knownPaidCents: number | null;
    actualPaidCents: number | null;
    receiptsWithoutAmount: number;
    projectedTotalCents: number | null;
    needs: { requested: number; fullyPurchased: number; partiallyPurchased: number };
    reportedComparison?: { differenceCents: number } | null;
  };
};
export type Review = { token?: string; plan: Plan; estimate: Estimate; lostPromotions?: unknown[] };
export type SessionCommand =
  | { action: 'confirm'; basket: Basket; token?: string }
  | { action: 'collect'; pick: Pick }
  | { action: 'observe-shelf'; observation: Shelf }
  | { action: 'close-stop'; stop: { storeId: string | null; paidCents: number | null; paymentScope?: 'collected_items' | 'unknown' | 'includes_other_items' } }
  | { action: 'undo'; undoOf: string }
  | { action: 'finish'; decisions: RemainderDecision[]; nextSessionId?: string }
  | { action: 'restore'; sourceSessionId: string; basis: 'original' | 'purchased' | 'remaining' };
export type HistoryRow = { sessionId: string; finishedAt: string; completedVisits: number; remainingAllocations: number };
export type History = { items: HistoryRow[]; nextCursor: string | null };

export function groupNeeds(needs: Need[]) {
  const locks = new Map<string, Set<string>>();
  for (const need of needs) {
    if (!need.productId || !need.lockedStoreId) continue;
    const stores = locks.get(need.productId) ?? new Set<string>();
    stores.add(need.lockedStoreId);
    locks.set(need.productId, stores);
  }
  const groups = new Map<string, Need[]>();
  for (const need of needs) {
    const split = (locks.get(need.productId ?? '')?.size ?? 0) > 1;
    if (split && !need.lockedStoreId) throw new Error('יש לבחור סניף לכל השורות של אותו מוצר לפני פיצולן.');
    const key = JSON.stringify([need.productId ?? need.id, split ? need.lockedStoreId : null]);
    const group = groups.get(key) ?? [];
    if (group[0] && group[0].unit !== need.unit) throw new Error('יחידות הקנייה של אותו מוצר אינן תואמות.');
    group.push(need);
    groups.set(key, group);
  }
  return Array.from(groups.values());
}

export function commercialLines(groups: Need[][]): CommercialLine[] {
  return groups.map((group) => {
    const [first] = group;
    const quantity = group.reduce((total, need) => total + need.quantity, 0);
    const lock = group.find((row) => row.lockedStoreId)?.lockedStoreId;
    return {
      product_id: first.productId,
      quantity: first.unit === 'g' ? String(quantity / 1000) : quantity,
      unit: first.unit === 'g' ? 'kg' : first.unit,
      ...(lock && { locked_store_id: lock }),
    };
  });
}

export function chooseRoute(comparison: Comparison, key: RouteKey): Route | undefined {
  if (typeof key === 'string') return comparison[key];
  if ('storeId' in key) return comparison.single_store_options?.find((route) => route.store_ids[0] === key.storeId);
  return comparison.best_by_stop_count?.[key.stopCount] ?? undefined;
}

export function planBasket(stores: Store[], maxStops: number, extraStopCents: number, changes: Need[]): Basket {
  return { settings: { stores: stores.map(({ id, region }) => ({id, region})), maxStops, extraStopCents }, changes };
}

export function aggregateEstimate(lines: { estimateCents: number | null }[]): Estimate {
  const priced = lines.filter((line) => line.estimateCents != null);
  const cents = priced.reduce((sum, line) => sum + (line.estimateCents ?? 0), 0);
  return {
    priced: priced.length,
    lines: lines.length,
    knownSubtotalCents: priced.length ? cents : null,
    totalCents: lines.length && lines.length === priced.length ? cents : null,
  };
}

export function unpriced(need: Need): Line {
  return { ...need, unitCents: null, estimateCents: null, sourceTimestamp: null, storeId: null };
}

// Match the private planner's cumulative rounding only for a proven shelf
// total. A discount, conditional line or missing rate is not an item price.
function groupShelf(group: Need[], quote?: Assignment) {
  if (!quote || group.length === 1) return [quote?.shelf_cents ?? null];
  const unknown = group.map(() => null);
  if (!group[0].productId || !['g', 'package'].includes(group[0].unit) ||
      group.some(row => row.condition || (row.requirements && !row.approval) ||
        !Number.isSafeInteger(row.quantity) || row.quantity <= 0) ||
      !Number.isSafeInteger(quote.unit_price_cents) || quote.unit_price_cents <= 0 ||
      !Number.isSafeInteger(quote.shelf_cents) || quote.shelf_cents < 0 ||
      (quote.estimate_cents != null && quote.estimate_cents !== quote.shelf_cents)) return unknown;
  const units = group.reduce((sum, row) => sum + BigInt(row.quantity), 0n);
  const basis = group[0].unit === 'g' ? 1000n : 1n;
  const total = BigInt(quote.shelf_cents);
  if ((2n * units * BigInt(quote.unit_price_cents) + basis) / (2n * basis) !== total) return unknown;
  let used = 0n, assigned = 0n;
  return group.map(row => {
    used += BigInt(row.quantity);
    const cumulative = (2n * total * used + units) / (2n * units);
    const amount = Number(cumulative - assigned);
    assigned = cumulative;
    return amount;
  });
}

export function guestPlan(basket: Basket, comparison?: Comparison, route?: Route): Plan {
  const settings = basket.settings ?? { stores: [], maxStops: 1, extraStopCents: 0 };
  const groups = groupNeeds(basket.changes ?? []);
  const assignments = new Map(route?.assignments.map(assignment => [assignment.line_index, assignment]));
  const amounts = groups.map((group, index) => groupShelf(group, assignments.get(index)));
  const plan = groups.flatMap((group, index) => group.map((need, part): Line => {
    const quoted = assignments.get(index);
    if (!quoted || need.condition || need.requirements && !need.approval)
      return { ...unpriced(need), storeId: need.lockedStoreId ?? null };
    return {
      ...need,
      storeId: quoted.store_id,
      unitCents: quoted.unit_price_cents,
      estimateCents: amounts[index][part],
      sourceTimestamp: quoted.source_timestamp,
    };
  }));
  return {
    settings,
    lines: plan,
    releaseId: comparison?.release_id ?? null,
    plannedStoreIds: route?.store_ids ?? settings.stores.map(store => store.id),
    storeOrder: basket.storeOrder ?? route?.store_ids ?? settings.stores.map(store => store.id),
  };
}

export function moneyInput(raw: string): number | null {
  if (!raw.trim()) return null;
  const normalized = raw.trim().replace(',', '.');
  if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(normalized)) return NaN;
  const [major, minor = ''] = normalized.split('.');
  const cents = Number(major) * 100 + Number(minor.padEnd(2, '0'));
  return cents <= 1_000_000_000 ? cents : NaN;
}
