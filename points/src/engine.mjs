// Trident points engine: turns stored events into weekly points per wallet
// (TRIDENT.md §3), using points/score.mjs for each week. Deterministic: the
// same events, prices and settings always give the same points.
import { scoreWeek } from "../score.mjs";
import { DAY, HARBOUR_KEPT_BPS, INK, PENDING_SECONDS, SCORING, isoDay, listedToken, weekStart } from "./config.mjs";
import { all, getMeta } from "./db.mjs";

const WEEK = 7 * DAY;

/// USD price for a token on a day: that day's, else the nearest earlier
/// day's, else the nearest later day's.
export function makePriceBook(rows) {
  const by = new Map();
  for (const r of rows) {
    const k = `${r.chain}:${r.token}`;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push([r.day, r.usd]);
  }
  for (const v of by.values()) v.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return (day, chain, token) => {
    const v = by.get(`${chain}:${token}`);
    if (!v?.length) return undefined;
    let best;
    for (const [d, usd] of v) {
      if (d <= day) best = usd;
      else return best ?? usd;
    }
    return best;
  };
}

/// The $ of fee a record counts for (0 if the token isn't listed or has no
/// price yet).
export function countedUsd(f, price) {
  const day = isoDay(f.time);
  if (f.kind === "harbour") {
    const total = BigInt(f.amount);
    const kept = total - BigInt(f.to_plunder ?? 0);
    const cap = f.fee_bps > 0 ? (total * BigInt(HARBOUR_KEPT_BPS)) / BigInt(f.fee_bps) : 0n;
    const counted = kept < cap ? kept : cap;
    const usd = price(day, INK, f.token.toLowerCase());
    return usd ? (Number(counted) / 1e18) * usd : 0;
  }
  const t = listedToken(f.chain, f.token);
  if (!t) return 0;
  const usd = t.stable ? 1 : price(day, f.chain, f.token.toLowerCase());
  return usd ? (Number(BigInt(f.amount)) / 10 ** t.decimals) * usd : 0;
}

/// Sort key: Ink events by block and log; fees on other chains by time,
/// after Ink events of the same second.
const key = (x) => [x.time, x.chain === undefined || x.chain === INK ? x.block : Number.MAX_SAFE_INTEGER, x.log_index];
const cmp = (a, b) => {
  const ka = key(a);
  const kb = key(b);
  for (let i = 0; i < 3; i++) if (ka[i] !== kb[i]) return ka[i] - kb[i];
  return 0;
};

/// Who holds anchored captains as captain events replay in order.
class Captains {
  owner = new Map(); // id -> owner, anchored captains only
  count = new Map(); // owner -> anchored captains held
  apply(e) {
    if (e.kind === "anchor") this.#set(e.id, e.owner);
    else if (e.kind === "move" && this.owner.has(e.id)) this.#set(e.id, e.owner === "0x0000000000000000000000000000000000000000" ? undefined : e.owner);
  }
  #set(id, to) {
    const from = this.owner.get(id);
    if (from) this.count.set(from, (this.count.get(from) ?? 1) - 1);
    if (to) {
      this.owner.set(id, to);
      this.count.set(to, (this.count.get(to) ?? 0) + 1);
    } else this.owner.delete(id);
  }
  held(w) {
    return this.count.get(w) ?? 0;
  }
  snapshot() {
    return new Map([...this.count].filter(([, n]) => n > 0));
  }
}

/// Group fees into (season, week) and score each week.
/// Returns { weeks: Map<"season|week", {season, week, start, end, final, rows: Map<wallet,row>}> }.
export function computeWeeks({ fees, captainEvents, prices, season0Start, season1Start, exclude, now }) {
  const price = makePriceBook(prices);
  const seasonOf = (t) => (season1Start && t >= season1Start ? 1 : t >= season0Start ? 0 : -1);

  // Replay captains and fees together, so each fee sees who held anchored
  // captains when it was paid.
  const caps = new Captains();
  const events = [
    ...captainEvents.map((e) => ({ ...e, chain: INK, isCaptain: true })),
    ...fees.map((f) => ({ ...f, isCaptain: false })),
  ].sort(cmp);

  const weeks = new Map();
  const weekOf = (season, t) => {
    const ws = weekStart(t);
    const id = `${season}|${isoDay(ws)}`;
    if (!weeks.has(id)) {
      const start = Math.max(ws, season === 1 ? season1Start : season0Start);
      const end = season === 0 && season1Start && season1Start < ws + WEEK ? season1Start : ws + WEEK;
      weeks.set(id, { season, week: isoDay(ws), start, end, trades: [] });
    }
    return weeks.get(id);
  };

  for (const e of events) {
    if (e.isCaptain) {
      caps.apply(e);
      continue;
    }
    const season = seasonOf(e.time);
    if (season < 0 || exclude.has(e.payer)) continue;
    const usd = countedUsd(e, price);
    weekOf(season, e.time).trades.push({ wallet: e.payer, feature: e.feature, fee: usd, boosted: caps.held(e.payer) > 0, time: e.time });
  }

  // Crew points count anchored captains at the end of each week (or now,
  // for the week in progress), by owner. Season 0 has no captains.
  const sortedCaps = [...captainEvents].sort(cmp);
  for (const w of weeks.values()) {
    const until = Math.min(w.end, now);
    const c = new Captains();
    for (const e of sortedCaps) {
      if (e.time >= until) break;
      c.apply(e);
    }
    const captains = w.season === 1 ? c.snapshot() : new Map();
    for (const x of exclude.keys()) captains.delete(x);

    const full = scoreWeek({ trades: w.trades, captains }, SCORING);
    const finalTrades = w.trades.filter((t) => t.time <= now - PENDING_SECONDS);
    const fin = scoreWeek({ trades: finalTrades, captains }, SCORING);
    const byFeature = new Map();
    for (const t of w.trades) {
      if (!byFeature.has(t.wallet)) byFeature.set(t.wallet, { swap: 0, bridge: 0, harbour: 0 });
      byFeature.get(t.wallet)[t.feature] += t.fee;
    }
    w.final = w.end + PENDING_SECONDS <= now;
    w.rows = new Map();
    for (const [wallet, r] of full) {
      const settled = fin.get(wallet)?.total ?? 0;
      w.rows.set(wallet, {
        wallet,
        fees: r.fees,
        trade: r.trade,
        crew: r.crew,
        total: r.total,
        pending: w.final ? 0 : Math.max(0, r.total - settled),
        ...byFeature.get(wallet),
      });
    }
    delete w.trades;
  }
  return weeks;
}

const r2 = (x) => Math.round(x * 100) / 100;

export function snapshotCsv(rows) {
  const lines = ["wallet,total,trade,crew,fees_usd"];
  for (const r of [...rows].sort((a, b) => b.total - a.total || (a.wallet < b.wallet ? -1 : 1)))
    lines.push([r.wallet, r2(r.total).toFixed(2), r2(r.trade).toFixed(2), r2(r.crew).toFixed(2), r2(r.fees).toFixed(2)].join(","));
  return `${lines.join("\n")}\n`;
}
async function sha256(text) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/// Recompute every week that isn't frozen yet, store the scores, and freeze
/// (snapshot) weeks that ended more than 24 hours ago.
export async function computeAll(db, cfg, now = Math.floor(Date.now() / 1000)) {
  const season0Start = Number((await getMeta(db, "season0_start")) ?? now);
  const s1 = cfg.season1Start ?? (await getMeta(db, "season1_start"));
  const season1Start = s1 ? Number(s1) : undefined;
  const [fees, captainEvents, prices, snaps] = await Promise.all([
    all(db, "SELECT * FROM fees"),
    all(db, "SELECT * FROM captain_events"),
    all(db, "SELECT * FROM prices"),
    all(db, "SELECT season, week FROM snapshots"),
  ]);
  const frozen = new Set(snaps.map((s) => `${s.season}|${s.week}`));
  const weeks = computeWeeks({ fees, captainEvents, prices, season0Start, season1Start, exclude: cfg.exclude, now });

  const stmts = [];
  let made = 0;
  for (const [id, w] of weeks) {
    if (frozen.has(id)) continue;
    stmts.push(db.prepare("DELETE FROM scores WHERE season = ? AND week = ?").bind(w.season, w.week));
    for (const r of w.rows.values())
      stmts.push(
        db
          .prepare("INSERT INTO scores (season, week, wallet, fees, trade, crew, total, pending, swap, bridge, harbour) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(w.season, w.week, r.wallet, r.fees, r.trade, r.crew, r.total, r.pending, r.swap, r.bridge, r.harbour),
      );
    if (w.final) {
      const csv = snapshotCsv([...w.rows.values()]);
      stmts.push(
        db.prepare("INSERT INTO snapshots (season, week, csv, sha256, made_at) VALUES (?, ?, ?, ?, ?)").bind(w.season, w.week, csv, await sha256(csv), now),
      );
      made++;
    }
  }
  if (stmts.length) await db.batch(stmts);
  return { weeks: weeks.size, frozen: frozen.size + made, snapshotsMade: made };
}
