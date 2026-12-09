// Per-process admission for the frontend API. Only the connected transport peer
// identifies a bucket. A deployment can additionally rate-limit at its trusted edge.
export function requestBudget(limit = 240, clock = Date.now, maxPeers = 4096) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100000)
    throw new Error('Invalid API request budget');
  const peers = new Map();
  let sweepAt = 0;
  return function admit(peer) {
    const now = clock();
    if (now >= sweepAt) {
      for (const [key, value] of peers) if (value.until <= now) peers.delete(key);
      sweepAt = now + 10000;
    }
    let bucket = peers.get(peer);
    if (!bucket || bucket.until <= now) {
      if (!bucket && peers.size >= maxPeers) return false;
      bucket = { remaining: limit, until: now + 60000 };
      peers.set(peer, bucket);
    }
    if (!bucket.remaining) return false;
    bucket.remaining--;
    return true;
  };
}
