// Local consent-controlled counters for MZ-08-04. The caller supplies its own
// owner-scoped storage; no product names, searches, identifiers or network calls.
const fields = [
  'lists',
  'clarifications',
  'completed',
  'repeatTrips',
  'suggestionsShown',
  'suggestionsAccepted',
  'listSeconds'
];
export function localJourneyMetrics(storage, ownerScope) {
  if (!storage || typeof ownerScope !== 'string' || !ownerScope || ownerScope.length > 160)
    throw new TypeError('Invalid metrics storage scope');
  const key = 'mezol:usage:v1:' + encodeURIComponent(ownerScope);
  const fresh = () => Object.fromEntries(fields.map((k) => [k, 0]));
  function read() {
    const value = storage.getItem(key);
    if (value === null) return null;
    const stats = JSON.parse(value);
    if (
      stats?.version !== 1 ||
      fields.some((k) => !Number.isSafeInteger(stats.totals?.[k]) || stats.totals[k] < 0)
    )
      throw new Error('Invalid local usage totals');
    return stats.totals;
  }
  return {
    consent(enabled) {
      if (typeof enabled !== 'boolean') throw new TypeError('Expected explicit consent');
      if (!enabled) storage.removeItem(key);
      else if (read() === null) storage.setItem(key, JSON.stringify({ version: 1, totals: fresh() }));
    },
    record(field, amount = 1) {
      if (!fields.includes(field) || !Number.isSafeInteger(amount) || amount < 0 || amount > 86400)
        throw new TypeError('Invalid aggregate observation');
      const totals = read();
      if (!totals) return false;
      if (!Number.isSafeInteger(totals[field] + amount)) throw new RangeError('Local metric limit reached');
      totals[field] += amount;
      storage.setItem(key, JSON.stringify({ version: 1, totals }));
      return true;
    },
    read
  };
}
