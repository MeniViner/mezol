import { linePrice, weighted } from "./measure.js";
export const Model = (() => {
  const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
  function options(items, quantities, branches) {
    const lines = Object.entries(quantities).filter(([id, q]) =>
      q > 0 && items[id]
    );
    function price(ids) {
      const rows = [], missing = [];
      for (const [id, qty] of lines) {
        const item = items[id];
        const eligible = ids.filter((s) => Number.isInteger(item.prices[s]))
          .sort((a, b) => item.prices[a] - item.prices[b]);
        if (!eligible.length) {
          missing.push(id);
          continue;
        }
        const sid = eligible[0], each = item.prices[sid];
        rows.push({
          id,
          qty,
          sid,
          each,
          ...(weighted(item) ? { basis: 1000 } : {}),
          sum: linePrice(each, qty, item.basis),
        });
      }
      const used = ids.filter((s) => rows.some((r) => r.sid === s));
      return {
        ids,
        used,
        rows,
        missing,
        total: rows.reduce((a, r) => a + r.sum, 0),
        complete: lines.length > 0 && missing.length === 0,
      };
    }
    const rank = (a, b) =>
      a.missing.length - b.missing.length || a.total - b.total ||
      a.used.length - b.used.length;
    const chosen = [...new Set(branches)];
    const singles = chosen.map((s) => price([s])).sort(rank),
      pairs = [],
      triples = [];
    for (let a = 0; a < chosen.length; a++) {
      for (let b = a + 1; b < chosen.length; b++) {
        const ids = [chosen[a], chosen[b]], pair = price(ids);
        if (pair.used.length === 2) pairs.push(pair);
        for (let c = b + 1; c < chosen.length; c++) {
          const triple = price([...ids, chosen[c]]);
          if (triple.used.length === 3) triples.push(triple);
        }
      }
    }
    pairs.sort(rank);
    triples.sort(rank);
    return {
      lines: lines.length,
      singles,
      pairs,
      triples,
      one: singles.find((p) => p.complete),
      two: pairs.find((p) => p.complete),
      three: triples.find((p) => p.complete),
      bestCoverage: [...singles, ...pairs, ...triples].sort(rank)[0],
    };
  }
  const stopCost = (plan, cost) =>
    Math.max(0, (plan?.used.length || 1) - 1) * (cost || 0);
  function forBasket(o, mode, cost = 0, branchOrder = []) {
    const groups = [o.singles, o.pairs, o.triples];
    const options = groups.map((group) => {
      if (!group.length) return null;
      const minimum = group[0].missing.length;
      const top = group.filter((p) => p.missing.length === minimum);
      // On different coverage, anchor on the selected branch order, not a smaller subtotal.
      const order = (a, b) => {
        for (let i = 0; i < a.ids.length; i++) {
          const d = branchOrder.indexOf(a.ids[i]) -
            branchOrder.indexOf(b.ids[i]);
          if (d) return d;
        }
        return 0;
      };
      const anchor = top.slice().sort(order)[0];
      return top.filter((p) =>
        p.missing.every((id) => anchor.missing.includes(id))
      ).sort((a, b) => a.total - b.total)[0];
    });
    const single = options[0], relevant = options.filter(Boolean);
    function choose(candidates) {
      let best = null;
      for (const p of candidates) {
        if (!best || p.missing.length < best.missing.length) {
          best = p;
          continue;
        }
        if (
          p.missing.length === best.missing.length && p.missing.every((id) =>
            best.missing.includes(id)
          ) &&
          p.total + stopCost(p, cost) < best.total + stopCost(best, cost)
        ) best = p;
      }
      return best;
    }
    const best = choose(relevant),
      multi = choose(relevant.filter((p) => p.used.length > 1));
    const split =
      multi && (!single || multi.missing.length <= single.missing.length)
        ? multi
        : null;
    return {
      single,
      options,
      best,
      split,
      selected: mode === "best" ? best : mode === "split" && split ? split : single,
    };
  }
  function tripRows(plan, items, quantities, base) {
    const rows = [
      ...plan.rows,
      ...plan.missing.map((id) => ({
        id,
        qty: quantities[id],
        sid: null,
        each: null,
        sum: null,
        unpriced: true,
      })),
    ];
    return rows.map((r) => ({
      ...r,
      ...(weighted(items[r.id]) ? { basis: 1000 } : {}),
      name: items[r.id].name,
      pack: items[r.id].pack || "",
      ref: base ? (items[r.id].prices[base] ?? null) : null,
    }));
  }
  function decide(o, pref) {
    const { one, two } = o;
    if (!one && !two) return null;
    if (!one) return pref.stops === 2 ? two : null;
    if (!two || pref.stops === 1 || pref.mode === "comfort") return one;
    const gain = one.total - two.total - pref.cost;
    return gain > 0 && gain >= (pref.mode === "balance" ? pref.threshold : 0)
      ? two
      : one;
  }
  function baseline(o, pref) {
    return o.singles.find((p) => p.ids[0] === pref.base && p.complete);
  }
  function nextDate(iso, cadence) {
    if (cadence === "flex") return null;
    const [year, month, day] = iso.split("-").map(Number);
    const d = new Date(Date.UTC(year, month - 1, day, 12));
    if (cadence === "month") {
      d.setUTCDate(1);
      d.setUTCMonth(d.getUTCMonth() + 1);
      const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0))
        .getUTCDate();
      d.setUTCDate(Math.min(day, end));
    } else d.setUTCDate(day + (cadence === "week" ? 7 : 14));
    return d.toISOString().slice(0, 10);
  }
  function collectedCount(trip, row) {
    if (trip.flags[row.id] !== "yes") return 0;
    const picked = trip.taken?.[row.id];
    return Number.isSafeInteger(picked)
      ? Math.max(0, weighted(row) ? picked : Math.min(row.qty, picked))
      : row.qty;
  }
  function collected(trip) {
    return trip.rows.map((r) => {
      const qty = collectedCount(trip, r);
      return {
        ...r,
        qty,
        sum: r.promotion && qty === r.qty
          ? r.sum
          : Number.isInteger(r.each) ? linePrice(r.each, qty, r.basis) : r.sum ?? null,
      };
    }).filter((r) => r.qty > 0);
  }
  function remaining(trip) {
    return trip.rows.map((r) => ({
      ...r,
      qty: r.qty - collectedCount(trip, r),
    })).filter((r) => r.qty > 0);
  }
  function receipt(trip, paidByStore) {
    const bought = collected(trip);
    const stores = [...new Set(bought.map((r) => r.sid))];
    const hasReceipts = stores.length > 0 &&
      stores.every((s) =>
        Number.isSafeInteger(paidByStore[s]) && paidByStore[s] >= 0
      );
    const known = stores.reduce(
      (n, s) => n + (Number.isSafeInteger(paidByStore[s]) ? paidByStore[s] : 0),
      0,
    );
    const comparable = hasReceipts &&
      bought.every((r) => Number.isSafeInteger(r.ref));
    const ref = comparable
      ? bought.reduce((n, r) => n + linePrice(r.ref, r.qty, r.basis), 0)
      : null;
    const saved = comparable ? ref - known : null;
    return {
      bought,
      stores,
      hasReceipts,
      known,
      ref,
      saved,
      net: comparable
        ? saved - (Math.max(0, stores.length - 1) * (trip.cost || 0))
        : null,
    };
  }
  function tripPricing(trip) {
    const priced = trip.rows.filter((row) => Number.isSafeInteger(row.sum));
    return {
      count: trip.rows.length,
      priced: priced.length,
      total: priced.length
        ? priced.reduce((amount, row) => amount + row.sum, 0)
        : null,
    };
  }
  function learnedCadence(dates) {
    const days = [...new Set(dates)].filter((d) =>
      /^\d{4}-\d{2}-\d{2}$/.test(d)
    ).sort().slice(-6);
    if (days.length < 3) return null;
    const intervals = days.slice(1).map((d, i) =>
      (Date.parse(d) - Date.parse(days[i])) / 86400000
    );
    const ranges = [["week", 5, 9], ["fortnight", 11, 17], ["month", 25, 35]];
    const group = ranges.find(([, low, high]) =>
      intervals.every((g) => g >= low && g <= high)
    );
    return group
      ? { cadence: group[0], count: days.length, days, intervals }
      : null;
  }
  return {
    options,
    decide,
    forBasket,
    stopCost,
    tripRows,
    tripPricing,
    baseline,
    nextDate,
    receipt,
    collected,
    remaining,
    own,
    learnedCadence,
  };
})();
