import { describe, expect, it } from 'vitest';
import type { Estimate, Line, Plan, Session, Visit } from './model';
import { nextPromotionBoundary, promotionChanges } from './promotion-review';

function total(totalCents: number): Estimate {
  return { totalCents, knownSubtotalCents: totalCents, priced: 1, lines: 1 };
}

function line(id: string, storeId: string, quantity: number): Line {
  return { id, storeId, quantity, name: id, productId: 'demo-item', unit: 'package',
    unitCents: 1000, estimateCents: quantity * 1000, sourceTimestamp: '2026-12-08T12:00:00Z' };
}

function trip(open: Line[]): Session {
  const plan: Plan = { lines: open, releaseId: 'demo-r7',
    settings: { stores: [], maxStops: 2, extraStopCents: 0 }, storeOrder: [] };
  return { sessionId: 'trip', revision: 3, finished: false, original: plan, remaining: plan,
    receipts: [{ storeId: 'previous', closedAt: '2026-12-08T13:00:00Z', paidCents: 1200, items: [line('paid', 'previous', 1)], estimate: total(1000) }],
    totals: { original: total(2500), remaining: total(2000), actualPaidCents: 1200, knownPaidCents: 1200,
      receiptsWithoutAmount: 0, projectedTotalCents: 3200, needs: { requested: 2, fullyPurchased: 1, partiallyPurchased: 0 } } };
}

describe('verified visit promotion review', () => {
  it('explains expired line terms, only offers an untouched whole-line transfer, and preserves the sealed receipt', () => {
    const expiredLine = { ...line('Milk', 'current', 3), promotion: { id: 'expiring', endsAt: '2026-12-08T14:00:00Z' } };
    const session = { ...trip([expiredLine, line('eligible', 'next', 1), line('too-large', 'next', 2), line('already-collected', 'next', 1), line('sealed', 'previous', 1)]),
      cart: [{ id: 'Milk', storeId: 'current', quantity: 2 }, { id: 'already-collected', storeId: 'next', quantity: 1 }] };
    const suggest = (allocationId: string, sourceStoreId = 'next') => ({
      action: 'preview_existing_transfer', promotionId: 'bundle', allocationId, sourceStoreId,
      targetStoreId: 'current', unit: 'package', maxOpenQuantity: 1, requiresQuote: true,
    });
    const visit = { storeId: 'current', allocatedNeeds: 1, fullyCollectedNeeds: 0, cart: {
      ...total(2000), basketAdjustments: [{ id: 'bundle', storeId: 'current', sourceRef: 'published offer', missingPackages: [{ productId: 'demo-item', packages: 1 }] }],
    }, promotionReview: [suggest('eligible'), suggest('too-large'), suggest('already-collected'), suggest('sealed', 'previous')] } satisfies Visit & { cart: Estimate & Record<string, unknown> };
    const result = promotionChanges(session, visit, Date.parse('2026-12-08T14:10:00Z'));
    expect(result.reasons.map(reason => reason.text)).toEqual([
      'חלק מהאריזות הדרושות למבצע חסרות.',
      expect.stringContaining('תוקף תנאי המבצע הסתיים'),
    ]);
    expect(result.reasons[0].source).toBe('published offer');
    expect(result.transfers.map(transfer => [transfer.row.id, transfer.quantity])).toEqual([['eligible', 1]]);
    expect(session.cart[0]).toEqual({ id: 'Milk', storeId: 'current', quantity: 2 });
    expect(session.receipts[0].paidCents).toBe(1200);
  });

  it('does not propose changes to a sealed store or a finished purchase', () => {
    const session = trip([line('need', 'previous', 1)]);
    const visit: Visit = { storeId: 'previous', allocatedNeeds: 1, fullyCollectedNeeds: 1, cart: total(1000),
      promotionReview: [{ action: 'continue_without_promotion', promotionId: 'demo' }] };
    expect(promotionChanges(session, visit, 0)).toEqual({ reasons: [], transfers: [] });
    expect(promotionChanges({ ...session, finished: true }, { ...visit, storeId: 'open' }, 0)).toEqual({ reasons: [], transfers: [] });
  });
});

it('rechecks source freshness independently of campaign end and keeps eligibility conditional', () => {
  const now = Date.parse('2026-12-08T10:00:00Z');
  const promotion = { id: 'member', membershipRequired: true, endsAt: new Date(now + 9000).toISOString(), validThrough: now + 2000 };
  const milk = { ...line('milk', 'current', 1), promotion };
  const session = { ...trip([milk]), cart: [{id: 'milk', storeId: 'current', quantity: 1}] };
  const visit: Visit = { storeId: 'current', allocatedNeeds: 1, fullyCollectedNeeds: 1, cart: total(500) };
  expect(nextPromotionBoundary(session, 'current', now)).toBe(now + 2001);
  expect(promotionChanges(session, visit, now + 2000).reasons[0].text).toContain('במועדון');
  expect(promotionChanges(session, visit, now + 2001).reasons[0].text).toContain('האימות');
  expect(nextPromotionBoundary(session, 'current', now + 2001)).toBe(now + 9000);
  expect(promotionChanges(session, visit, now + 9000).reasons[0].text).toContain('הסתיים');
  expect(nextPromotionBoundary(session, 'previous', now)).toBe(Infinity);
});

it('EX-08 distinguishes a verified ₪15 threshold gap from a ₪5 estimate change', () => {
  const session = trip([line('food', 'current', 1)]);
  session.totals.original = total(18000);
  const review = (qualifyingCents: number) => {
    const visit = { storeId:'current', allocatedNeeds:2, fullyCollectedNeeds:1,
      cart:{ ...total(18500), basketAdjustments:[{ id:'threshold', storeId:'current', thresholdCents:20000, qualifyingCents, shortfallCents:1500 }] } };
    return promotionChanges(session,visit,Date.now());
  };
  expect(review(18500).reasons[0].shortfallCents).toBe(1500);
  expect(review(17000).reasons[0].shortfallCents).toBeUndefined();
  expect(review(18500).transfers).toEqual([]);
  expect(session.totals.original.totalCents).toBe(18000);
});
