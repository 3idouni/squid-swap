// Trident points: simulate quiet, normal and busy weeks (TRIDENT.md §6).
//
//   node points/sim.mjs            print the report
//   node points/sim.mjs --write    also write points/SIM.md
//
// Volumes are made up but shaped like real trading: one whale, then a long
// tail (log-normal) of everyone else. Fixed seeds, so runs repeat exactly.
import { writeFileSync } from "node:fs";
import { scoreWeek, FEE_RATE } from "./score.mjs";

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function normal(r) {
  return Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
}

const SCENARIOS = {
  quiet: { harbour: 5_000, swap: 10_000, traders: 15, whaleShare: 0.5 },
  normal: { harbour: 50_000, swap: 100_000, traders: 60, whaleShare: 0.35 },
  busy: { harbour: 250_000, swap: 500_000, traders: 200, whaleShare: 0.25 },
};
const HOLDER_FRAC = 0.4; // share of traders holding anchored captains
const WHALE_CAPTAINS = 10;

const OPTIONS = {
  "No crew": { crew: { mode: "flat", perCaptain: 0 }, perCaptainMin: false },
  "A: 50 per captain": { crew: { mode: "flat", perCaptain: 50 }, perCaptainMin: false },
  "B: crew pool 50%": { crew: { mode: "pool", ratio: 0.5 }, perCaptainMin: false },
  "C: crew pool 100%": { crew: { mode: "pool", ratio: 1.0 }, perCaptainMin: false },
  "D: crew pool 50%, $0.50 per captain": { crew: { mode: "pool", ratio: 0.5 }, perCaptainMin: true },
};

/// One week of trades. Two fixed personas are added so results read plainly:
/// "small-holder" (1 captain, $200 of Swap) and "small-trader" (no captain,
/// $200 of Swap).
function makeWeek(s, seed) {
  const r = rng(seed);
  const captains = new Map();
  const trades = [];
  const ids = ["whale", ...Array.from({ length: s.traders - 1 }, (_, i) => `t${i + 1}`)];
  for (const id of ids) {
    if (id === "whale") captains.set(id, WHALE_CAPTAINS);
    else if (r() < HOLDER_FRAC) {
      let n = 1;
      while (n < 5 && r() < 0.5) n++;
      captains.set(id, n);
    }
  }
  const others = ids.slice(1).map((id) => ({ id, w: Math.exp(1.5 * normal(r)), h: r() }));
  const sumH = others.reduce((a, o) => a + o.w * o.h, 0);
  const sumS = others.reduce((a, o) => a + o.w * (1 - o.h), 0);
  const add = (wallet, feature, volume) => {
    if (volume > 0) trades.push({ wallet, feature, volume, boosted: (captains.get(wallet) ?? 0) > 0 });
  };
  add("whale", "harbour", s.harbour * s.whaleShare);
  add("whale", "swap", s.swap * s.whaleShare);
  for (const o of others) {
    add(o.id, "harbour", (s.harbour * (1 - s.whaleShare) * o.w * o.h) / sumH);
    add(o.id, "swap", (s.swap * (1 - s.whaleShare) * o.w * (1 - o.h)) / sumS);
  }
  captains.set("small-holder", 1);
  add("small-holder", "swap", 200);
  add("small-trader", "swap", 200);
  return { trades, captains };
}

function gini(xs) {
  const v = [...xs].sort((a, b) => a - b);
  const n = v.length;
  const sum = v.reduce((a, b) => a + b, 0);
  if (!sum) return 0;
  let acc = 0;
  v.forEach((x, i) => (acc += (2 * (i + 1) - n - 1) * x));
  return acc / (n * sum);
}

const pct = (x) => `${(100 * x).toFixed(1)}%`;
const n0 = (x) => Math.round(x).toLocaleString("en-US");
const lines = [];
const say = (s = "") => lines.push(s);

function summarize(scores) {
  const rows = [...scores.entries()].map(([w, r]) => ({ w, ...r }));
  const total = rows.reduce((a, r) => a + r.total, 0);
  const fees = rows.reduce((a, r) => a + r.fees, 0);
  const byPts = [...rows].sort((a, b) => b.total - a.total);
  const byFees = [...rows].sort((a, b) => a.fees - b.fees);
  const bottomHalf = byFees.slice(0, Math.floor(rows.length / 2));
  const get = (w) => rows.find((r) => r.w === w);
  return {
    total,
    fees,
    crew: rows.reduce((a, r) => a + r.crew, 0),
    whale: get("whale"),
    whaleFeeShare: get("whale").fees / fees,
    whaleShare: get("whale").total / total,
    top5: byPts.slice(0, 5).reduce((a, r) => a + r.total, 0) / total,
    bottomHalf: bottomHalf.reduce((a, r) => a + r.total, 0) / total,
    gini: gini(rows.map((r) => r.total)),
    holder: get("small-holder"),
    trader: get("small-trader"),
  };
}

// ---- 1. Who gets what, per scenario and crew option
say("## 1. Who gets what");
say();
say("Each week: one whale, a long tail of other traders, 40% of traders holding 1–5 anchored captains, the whale holding 10.");
say("Two fixed personas: **small holder** (1 captain, $200 of Swap) and **small trader** (no captain, $200 of Swap).");
for (const [name, s] of Object.entries(SCENARIOS)) {
  const week = makeWeek(s, 42);
  say();
  say(`### ${name[0].toUpperCase() + name.slice(1)} week: $${n0(s.harbour)} Harbour, $${n0(s.swap)} Swap, ${s.traders} traders, whale ${pct(s.whaleShare)} of volume`);
  say();
  say("| Option | Points out | Crew part | Whale share | Top 5 | Bottom half of traders | Gini | Small holder | Small trader | Points per captain |");
  say("|---|---|---|---|---|---|---|---|---|---|");
  for (const [opt, params] of Object.entries(OPTIONS)) {
    const m = summarize(scoreWeek(week, params));
    const perCap = m.holder.crew;
    say(
      `| ${opt} | ${n0(m.total)} | ${pct(m.crew / m.total)} | ${pct(m.whaleShare)} | ${pct(m.top5)} | ${pct(m.bottomHalf)} | ${m.gini.toFixed(2)} | ${n0(m.holder.total)} | ${n0(m.trader.total)} | ${n0(perCap)} |`,
    );
  }
}

// ---- 2. Attacks
say();
say("## 2. Attacks");

// 2a. Splitting into many wallets.
say();
say("### Splitting one whale into 10 wallets (normal week)");
say();
say("The whale's volume and its 10 captains are spread over 10 wallets, each still paying more than the $0.50 minimum.");
say();
say("| Option | Whale, one wallet | Whale, 10 wallets | Gain |");
say("|---|---|---|---|");
{
  const base = makeWeek(SCENARIOS.normal, 42);
  const split = {
    trades: base.trades.flatMap((t) =>
      t.wallet === "whale" ? Array.from({ length: 10 }, (_, i) => ({ ...t, wallet: `whale${i}`, volume: t.volume / 10 })) : [t],
    ),
    captains: new Map([...base.captains].filter(([w]) => w !== "whale")),
  };
  for (let i = 0; i < 10; i++) split.captains.set(`whale${i}`, WHALE_CAPTAINS / 10);
  for (const [opt, params] of Object.entries(OPTIONS)) {
    const one = scoreWeek(base, params).get("whale").total;
    let many = 0;
    for (const [w, r] of scoreWeek(split, params)) if (w.startsWith("whale")) many += r.total;
    say(`| ${opt} | ${n0(one)} | ${n0(many)} | ${pct(many / one - 1)} |`);
  }
}

// 2b. Wash trading.
say();
say("### Wash trading: buying points with fees");
say();
say("A farmer with no captain wash-trades $20,000 of Swap ($50 of fees) on top of a normal week.");
say();
say("| Option | Farmer's points | Cost per point | Normal user's cost per point |");
say("|---|---|---|---|");
{
  const base = makeWeek(SCENARIOS.normal, 42);
  const week = { trades: [...base.trades, { wallet: "farmer", feature: "swap", volume: 20_000, boosted: false }], captains: base.captains };
  for (const [opt, params] of Object.entries(OPTIONS)) {
    const sc = scoreWeek(week, params);
    const f = sc.get("farmer");
    const t = sc.get("small-trader");
    say(`| ${opt} | ${n0(f.total)} | $${(f.fees / f.total).toFixed(4)} | $${(t.fees / t.total).toFixed(4)} |`);
  }
  say();
  say("Wash trading pays exactly what any user pays per point: there's no discount for faking volume.");
}

// 2c. Buying captains to farm crew points.
say();
say("### Buying captains to farm crew points");
say();
say("A farmer buys 50 captains and spreads them over 10 wallets (5 each). Each wallet pays only the $0.50 minimum a week ($48 of Harbour volume), so $5 in all. Under D, only 1 captain per wallet then counts; the last column shows the farmer paying $0.50 per captain ($25 a week) to count all 50.");
say();
say("| Week | Option | Farmer's points | Share of the week | Points per captain | Share if paying $25 |");
say("|---|---|---|---|---|---|");
function farmShare(s, params, feePerWallet) {
  const base = makeWeek(s, 42);
  const trades = [...base.trades];
  const captains = new Map(base.captains);
  for (let i = 0; i < 10; i++) {
    captains.set(`farm${i}`, 5);
    trades.push({ wallet: `farm${i}`, feature: "harbour", volume: feePerWallet / FEE_RATE.harbour, boosted: true });
  }
  const sc = scoreWeek({ trades, captains }, params);
  let f = 0;
  let all = 0;
  for (const [w, r] of sc) {
    all += r.total;
    if (w.startsWith("farm")) f += r.total;
  }
  return { f, share: f / all };
}
for (const [name, s] of Object.entries(SCENARIOS)) {
  for (const [opt, params] of Object.entries(OPTIONS)) {
    if (opt === "No crew") continue;
    const cheap = farmShare(s, params, 0.5);
    const paid = farmShare(s, params, 2.5);
    say(`| ${name} | ${opt} | ${n0(cheap.f)} | ${pct(cheap.share)} | ${n0(cheap.f / 50)} | ${pct(paid.share)} |`);
  }
}

// 2d. Quiet-week farming with a fixed pool (the case the per-$ rate removes).
say();
say("### Quiet week: could a fixed pool be farmed?");
say();
{
  const week = makeWeek(SCENARIOS.quiet, 42);
  const sc = scoreWeek(week, OPTIONS["A: 50 per captain"]);
  let trade = 0;
  for (const r of sc.values()) trade += r.trade;
  say(
    `In the quiet week only ${n0(trade)} trade points go out, well under the 100,000 ceiling, so every $1 of fee still earns at most 100 points (120 with a captain). With a fixed 100,000 pool instead, those same traders would split 100,000: ${n0(100_000 / trade)}× more points per $ of fee.`,
  );
}

const report = lines.join("\n");
console.log(report);
if (process.argv.includes("--write")) {
  writeFileSync(
    new URL("./SIM.md", import.meta.url),
    `# Trident points: simulation\n\nGenerated by \`node points/sim.mjs --write\` (fixed seeds). Scoring: points/score.mjs, rules: TRIDENT.md.\n\n${report}\n`,
  );
}
