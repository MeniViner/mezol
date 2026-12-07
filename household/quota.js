// Rules validate the rolling clock windows against server time for every transaction.
export function nextCount(start, count, limit, windowMs, now) {
  if (start == null || now - start >= windowMs) {
    return { reset: true, count: 1 };
  }
  if (count >= limit) throw Error("ai-quota");
  return { reset: false, count: count + 1 };
}
export async function reserveAI(services) {
  const { dbApi: a, db, auth } = services;
  if (!auth.currentUser) throw Error("ai-login");
  const ref = a.doc(db, "aiBudget", "household");
  await a.runTransaction(db, async (transaction) => {
    const snap = await transaction.get(ref),
      record = snap.data() || {},
      now = Date.now();
    const minute = nextCount(
      record.minuteStart?.toMillis(),
      record.minuteCount || 0,
      15,
      60000,
      now,
    );
    const day = nextCount(
      record.dayStart?.toMillis(),
      record.dayCount || 0,
      500,
      86400000,
      now,
    );
    transaction.set(ref, {
      minuteStart: minute.reset ? a.serverTimestamp() : record.minuteStart,
      minuteCount: minute.count,
      dayStart: day.reset ? a.serverTimestamp() : record.dayStart,
      dayCount: day.count,
    });
  });
}
