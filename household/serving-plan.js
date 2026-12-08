import { weighted } from "./measure.js";

function assignment(lines, ids) {
  const covered = [], missing = [];
  const used = new Set();
  for (const line of lines) {
    const candidates = ids.flatMap((id, i) => line.cells[id]
      ? [{ i, sid: id, ...line.cells[id] }] : []);
    if (!candidates.length) {
      missing.push(line.id);
      continue;
    }
    candidates.sort((a, b) => a.sum - b.sum || a.i - b.i);
    used.add(candidates[0].i);
    covered.push({ line, candidates });
  }
  let winners = covered.map(({ candidates }) => candidates[0]);
  if (used.size !== ids.length && ids.length > 1) {
    if (covered.length < ids.length) return null;
    // Minimize the subtotal with at least one line at each selected stop.
    // The state is the bit mask of stops used so far (at most eight states).
    const all = (1 << ids.length) - 1;
    let layer = [{ cost: 0, prev: null }];
    for (const { candidates } of covered) {
      const next = [];
      for (const [mask, previous] of layer.entries()) {
        if (!previous) continue;
        for (const candidate of candidates) {
          const key = mask | 1 << candidate.i;
          const cost = previous.cost + candidate.sum;
          if (!next[key] || cost < next[key].cost) next[key] = { cost, previous, candidate };
        }
      }
      layer = next;
    }
    if (!layer[all]) return null;
    winners = [];
    for (let node = layer[all]; node?.candidate; node = node.previous) winners.push(node.candidate);
    winners.reverse();
  }
  const rows = covered.map(({ line }, index) => {
    const { i, ...winner } = winners[index];
    return { id: line.id, qty: line.qty, ...(weighted(line) && { basis: 1000 }), ...winner };
  });
  const complete = lines.length > 0 && missing.length === 0;
  const total = rows.reduce((sum, row) => sum + row.sum, 0);
  const allShelfPricesKnown = complete && rows.every((row) => Number.isSafeInteger(row.shelfSum));
  const shelfTotal = allShelfPricesKnown ? rows.reduce((sum, row) => sum + row.shelfSum, 0) : null;
  return { ids, used: ids.filter((id) => rows.some((row) => row.sid === id)), rows, missing,
    total, shelfTotal, promotionSavings: shelfTotal === null ? null : shelfTotal - total,
    complete, serving: true };
}

export function nationalPlans(lines, ids, { cost, stops, mode, base }) {
  const groups = [[], [], []];
  const order = (a, b) => a.missing.length - b.missing.length || a.total - b.total;
  const max = Math.min(3, Math.max(1, stops || 1));
  function visit(prefix, start) {
    for (let i = start; i < ids.length; i++) {
      const selected = [...prefix, ids[i]];
      const result = assignment(lines, selected);
      if (result) groups[prefix.length].push(result);
      if (selected.length < max) visit(selected, i + 1);
    }
  }
  visit([], 0);
  for (const group of groups) group.sort(order);
  const [singles, pairs, triples] = groups;
  const options = groups.map((group) => group[0]);
  const [single] = options;
  const rank = (a, b) => a.missing.length - b.missing.length ||
    a.total + Math.max(0, a.used.length - 1) * cost -
      b.total - Math.max(0, b.used.length - 1) * cost ||
    a.used.length - b.used.length;
  const best = options.filter(Boolean).sort(rank)[0];
  const candidates = options.slice(1).filter(Boolean).sort(rank);
  const split = candidates.find((p) => !single || p.missing.length <= single.missing.length);
  return {
    o: { lines: lines.length, singles, pairs, triples, bestCoverage: best },
    choices: { single, options, best, split,
      selected: mode === "best" ? best : mode === "split" && split ? split : single },
    ref: singles.find((p) => p.complete && p.ids[0] === base),
  };
}

export function comparablePlans(a, b) {
  if (!a?.complete || !b?.complete) return false;
  if (!a.serving && !b.serving) return true;
  return a.serving && b.serving && [...a.rows, ...b.rows].every(
    (row) => row.freshness === "fresh" && !row.fallback && !row.substitute
  );
}
