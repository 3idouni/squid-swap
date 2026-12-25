// Trident points: one week's scoring (TRIDENT.md §3).
//
// Pure function, no I/O: the simulator uses it now, and the indexer will use
// the same code later, so anyone can recompute points from public events.

/// Squid's counted fee per $ traded, by feature. The Harbour counts only
/// the 1.05% Squid keeps, not the 1.95% that goes back to captain holders
/// (owner, 2026-12-15).
export const FEE_RATE = { swap: 0.0025, bridge: 0.0025, harbour: 0.0105 };

export const DEFAULTS = {
  rate: 100, // trade points per $1 of counted fee
  boost: 1.2, // while the wallet holds an anchored captain
  ceiling: 100_000, // total trade points per week; above it, all scale down
  minFee: 0.5, // $ of fees a captain's owner must pay that week for crew points
  perCaptainMin: true, // minFee is needed per captain, not per wallet (option D)
  // Crew points. "flat": perCaptain each. "pool": ratio × that week's trade
  // points, shared equally by the qualifying captains.
  crew: { mode: "pool", ratio: 0.5 }, // option D (owner, 2026-12-15)
};

/**
 * @param {{ trades: {wallet: string, feature: "swap"|"bridge"|"harbour", volume: number, boosted?: boolean, fee?: number}[],
 *           captains: Map<string, number> }} week
 *   trades: volume in $. `fee` overrides volume × FEE_RATE (used for capped
 *   launch fees). `boosted`: the wallet held an anchored captain at that trade.
 *   captains: anchored captains per wallet at the end of the week.
 * @returns {Map<string, {fees: number, trade: number, crew: number, total: number}>}
 */
export function scoreWeek(week, params = DEFAULTS) {
  const p = { ...DEFAULTS, ...params };
  const out = new Map();
  const row = (w) => {
    if (!out.has(w)) out.set(w, { fees: 0, trade: 0, crew: 0, total: 0 });
    return out.get(w);
  };

  let tradeSum = 0;
  for (const t of week.trades) {
    const fee = t.fee ?? t.volume * FEE_RATE[t.feature];
    const r = row(t.wallet);
    r.fees += fee;
    const pts = fee * p.rate * (t.boosted ? p.boost : 1);
    r.trade += pts;
    tradeSum += pts;
  }
  const scale = tradeSum > p.ceiling ? p.ceiling / tradeSum : 1;
  let tradeTotal = 0;
  for (const r of out.values()) {
    r.trade *= scale;
    tradeTotal += r.trade;
  }

  // Captains count once, by owner at the end of the week, if that owner paid
  // at least minFee in fees during the week.
  // With perCaptainMin, each captain needs its own minFee: a wallet with 5
  // captains and $1 of fees counts 2 of them.
  const counted = (w, n) => {
    const fees = out.get(w)?.fees ?? 0;
    if (n <= 0 || fees < p.minFee - 1e-9) return 0;
    return p.perCaptainMin ? Math.min(n, Math.floor(fees / p.minFee + 1e-9)) : n;
  };
  let qualifying = 0;
  for (const [w, n] of week.captains) qualifying += counted(w, n);
  const perCaptain =
    p.crew.mode === "flat" ? p.crew.perCaptain : qualifying ? (tradeTotal * p.crew.ratio) / qualifying : 0;
  for (const [w, n] of week.captains) {
    const r = out.get(w);
    if (r) r.crew = counted(w, n) * perCaptain;
  }

  for (const r of out.values()) r.total = r.trade + r.crew;
  return out;
}
