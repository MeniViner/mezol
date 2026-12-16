import { expect, test, vi } from 'vitest';
import { aggregateEstimate, commercialLines, groupNeeds, guestPlan, moneyInput, unpriced } from './model';
import { readGuest, scopedLines, writeGuest, type Device } from './journal';
import { checkPriorMemberships, reviewRequiredPreferences, scopedComparison, type Policy } from './preferences';
import type { Api } from '../api';
import type { Need, Plan } from './model';

const planned: Need[] = [
  { id: 'milk', name: 'חלב', productId: null, quantity: 2, unit: 'package' },
  { id: 'bread', name: 'לחם', productId: null, quantity: 1, unit: 'piece' },
];
const manual = guestPlan({ changes: planned });
const quote = { plan: manual, estimate: aggregateEstimate(manual.lines) };

function localDevice() {
  let state: unknown = null;
  let localRevision = 0;
  let fail = false;
  const device: Device = {
    scope: 'guest-test',
    read: async () => ({ state: structuredClone(state), localRevision, queue: [], blocked: false }),
    commit: async (_key, record) => {
      if (fail) throw new Error('storage blocked');
      if (record.localRevision !== localRevision) throw new Error('revision conflict');
      state = structuredClone(record.state);
      localRevision++;
    },
    flush: async () => ({ status: 'synced' }),
    resolve: async () => {},
    revoke: async () => {},
  };
  return { device, failWrites: () => { fail = true; } };
}

test('partial pick stays open and a failed storage transaction cannot acknowledge a visit', async () => {
  const { device, failWrites } = localDevice();
  const id = 'test-trip';
  const initial = await writeGuest(device, id, 0, { action: 'confirm', basket: {} }, quote);
  expect(initial.totals.original.totalCents).toBeNull();
  const picked = await writeGuest(device, id, initial.revision, { action: 'collect', pick: { id: 'milk', storeId: null, quantity: 1 } });
  expect(picked.visits?.[0]).toMatchObject({ allocatedNeeds: 2, fullyCollectedNeeds: 0, cart: { totalCents: null } });
  expect(picked.receipts).toEqual([]);
  failWrites();
  await expect(writeGuest(device, id, picked.revision, { action: 'close-stop', stop: { storeId: null, paidCents: null } })).rejects.toThrow('storage blocked');
  expect((await readGuest(device)).sessions[id].receipts).toEqual([]);
});

test('closing a visit keeps original quantities and carries only unpaid remainder into a new context', async () => {
  const { device } = localDevice();
  const id = 'test-trip';
  const stores = [{ id: 'branch-a', region: 'region' }, { id: 'branch-b', region: 'region' }];
  const plan: Plan = {
    ...manual, settings: { stores, maxStops: 2, extraStopCents: 0 },
    plannedStoreIds: stores.map(row => row.id), storeOrder: stores.map(row => row.id),
    lines: [
      { ...unpriced(planned[0]), storeId: 'branch-a', estimateCents: 1600 },
      { ...unpriced(planned[1]), storeId: 'branch-b', estimateCents: 700 },
    ],
  };
  await writeGuest(device, id, 0, { action: 'confirm', basket: {} }, { plan, estimate: aggregateEstimate(plan.lines) });
  const picked = await writeGuest(device, id, 1, { action: 'collect', pick: { id: 'milk', storeId: 'branch-a', quantity: 1 } });
  expect(scopedLines(picked, 'branch-a').map(row => row.id)).toEqual(['milk']);
  const paid = await writeGuest(device, id, 2, { action: 'close-stop', stop: { storeId: 'branch-a', paidCents: 800 } });
  expect(paid.original.lines[0]).toMatchObject({ quantity: 2, estimateCents: 1600 });
  expect(paid.receipts[0].items[0]).toMatchObject({ quantity: 1, estimateCents: null });
  expect(paid.remaining.lines[0]).toMatchObject({ quantity: 1, estimateCents: null, storeId: null });
  expect(paid.totals.projectedTotalCents).toBeNull();
  const finished = await writeGuest(device, id, 3, {
    action: 'finish', decisions: [{ id: 'milk', action: 'next_trip' }, { id: 'bread', action: 'skip' }], nextSessionId: 'next',
  });
  expect(finished.receipts).toEqual(paid.receipts);
  expect(finished.totals.actualPaidCents).toBe(800);
  expect((await readGuest(device)).sessions.next.original.lines).toMatchObject([{ name: 'חלב', quantity: 1, estimateCents: null }]);
});

test('commercial quantities combine one SKU without erasing unresolved needs', () => {
  const productId = 'b'.repeat(32);
  const rows = [{ ...planned[0], productId, unit: 'g' as const, quantity: 1250 },
    { ...planned[0], productId, id: 'more', unit: 'g' as const, quantity: 250 }, planned[1]];
  expect(commercialLines(groupNeeds(rows))).toEqual([
    { product_id: productId, quantity: '1.5', unit: 'kg' }, { product_id: null, quantity: 1, unit: 'piece' },
  ]);
  expect(moneyInput('')).toBeNull();
  expect(moneyInput('0')).toBe(0);
  expect(moneyInput('8,90')).toBe(890);
  expect(moneyInput('8.901')).toBeNaN();
});

test('required account scope holds unverified products, and excluded locks require reconsideration', async () => {
  const productId = 'b'.repeat(32);
  const release = 'c'.repeat(64);
  const api = { catalog: vi.fn(async () => ({ release_id: release, state: 'needs_clarification', candidates: [] })) } as unknown as Api;
  const policy: Policy = {
    scope: 'owner', revision: 1, consentRevision: 0, contextRef: null, memberships: [],
    preferences: [{ id: 'req', targetKind: 'sku', targetId: productId, attribute: 'kosher', value: 'תעודה', kind: 'required' }],
    stores: [{ storeId: 'branch-a', role: 'excluded' }],
  };
  const held = await reviewRequiredPreferences(api, policy, [{ ...planned[0], productId }], release, ['region']);
  expect(held.held).toEqual(['חלב']);
  expect(held.rows[0].productId).toBeNull();
  const scope = {
    operation: 'plan_basket' as const, release_id: release, regions: ['region'],
    store_ids: ['branch-a', 'branch-b'], max_stops: 2, extra_stop_cost_cents: 0, lines: [{ product_id: productId, quantity: 1, unit: 'package' as const }],
  };
  expect(scopedComparison(scope, ['branch-a'])).toMatchObject({ store_ids: ['branch-b'], max_stops: 1 });
  expect(scopedComparison({ ...scope, lines: [{ ...scope.lines[0], locked_store_id: 'branch-a' }] }, ['branch-a'])).toBeNull();
});

test('mandatory variants require fresh explicit evidence and cannot override the original constraint', async () => {
  const productId = 'a'.repeat(32);
  const release = 'b'.repeat(64);
  const catalog = vi.fn().mockResolvedValue({ state: 'confirmed', release_id: release, selected_product_id: productId });
  const api = {catalog} as unknown as Api;
  const policy: Policy = {
    scope: 'owner', revision: 1, consentRevision: 0, contextRef: null, memberships: [], stores: [],
    preferences: [{id: 'p', targetKind: 'sku', targetId: productId, attribute: 'variant', value: '3% שומן', kind: 'required'}],
  };
  const review = (requirements = {}) => reviewRequiredPreferences(api, policy,
    [{...planned[0], productId, requirements}, planned[1]], release, ['region']);
  expect((await review()).rows[0].requirements).toEqual({fat_percent: 3});
  expect((await review({fat_percent: 1})).held).toEqual(['חלב']);
  expect(catalog).toHaveBeenCalledTimes(1);
  catalog.mockResolvedValueOnce({state: 'confirmed', release_id: release, selected_product_id: productId, delivery: {mode: 'cached'}});
  expect((await review()).held).toEqual(['חלב']);
  policy.preferences[0].value = 'במים';
  expect((await review()).rows[0].requirements).toEqual({tuna_medium: 'water'});
  expect((await review({tuna_medium: 'oil'})).held).toEqual(['חלב']);
});

test('grouped guest lines preserve whole agorot without sharing a conditional discount', () => {
  const changes = ['first','second'].map(id => ({...planned[0], id, quantity: 500, unit: 'g' as const, productId: 'b'.repeat(32)}));
  const plan = (estimate_cents: number) => guestPlan({changes}, undefined, {
    assignments: [{line_index: 0, store_id: 'a', unit_price_cents: 999, shelf_cents: 999, estimate_cents, source_timestamp: '2026-12-01T12:00:00Z'}],
  } as import('./model').Route);
  expect(plan(999).lines.map(line => line.estimateCents)).toEqual([500,499]);
  expect(plan(899).lines.map(line => line.estimateCents)).toEqual([null,null]);
});

test('replanning never carries a revoked club or another chain into the remaining visit', () => {
  const policy: Policy = {scope:'owner',revision:3,consentRevision:1,contextRef:null,preferences:[],stores:[],
    memberships:[{retailerId:'7290027600007',clubId:'11',membershipState:'declared'}]};
  const saved = [{storeId:'mezol:store:v1:7290027600007:2:14',clubId:'11'}];
  expect(() => checkPriorMemberships(policy,saved)).not.toThrow();
  expect(() => checkPriorMemberships(policy,[{...saved[0],storeId:'mezol:store:v1:7290058140886:1:56'}])).toThrow();
  for (const state of ['unknown','notDeclared'] as const) {
    policy.memberships[0].membershipState = state;
    expect(() => checkPriorMemberships(policy,saved)).toThrow(/יתרת הקנייה/);
  }
  expect(() => checkPriorMemberships(policy,[])).not.toThrow();
});
