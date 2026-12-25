// Trident points: one test per defence in TRIDENT.md §4, plus the indexer,
// prices, seasons and the read API.   Run: npm test (in points/)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { CHAINS, INK, SCORING } from "../src/config.mjs";
import { decodeLifiFee, featureOf } from "../src/decode.mjs";
import { runIndexer } from "../src/indexer.mjs";
import { computeAll } from "../src/engine.mjs";
import { handle } from "../src/api.mjs";
import { scoreWeek } from "../score.mjs";
import {
  CAPTAIN, D, ETH, FEE_WALLET, FakeChain, H, HOOK, LIFI_WALLET, MIRROR, T0, USDT0, WETH,
  anchored, cfg, fakeFetch, feeTaken, feesCollected, feesForwarded, freshDb, launched, nftMove, usd,
} from "./helpers.mjs";

const INK_RPC = CHAINS.find((c) => c.id === INK).rpc;
const alice = "0x000000000000000000000000000000000000a11c";
const bob = "0x0000000000000000000000000000000000000b0b";
const carol = "0x00000000000000000000000000000000000ca201";
const dave = "0x000000000000000000000000000000000000da7e";
const JUNK = "0x00000000000000000000000000000000000000ee";

/// Index the fake chain and score, as the worker's timer would.
async function tick(db, chain, now, env = {}, prices = {}) {
  const c = cfg({ CONFIRMATIONS_57073: "0", SEASON0_START: String(T0), HOOK, CAPTAIN, MIRROR, ...env });
  const report = await runIndexer(db, c, { now, fetchImpl: fakeFetch({ [INK_RPC]: chain }, prices), startBlocks: { [INK]: 1 } });
  await computeAll(db, c, now);
  return { c, report };
}
async function api(db, c, path, now) {
  const res = await handle(new Request(`https://points.test${path}`), db, c, now);
  return res.headers.get("content-type").includes("json") ? res.json() : res;
}
async function rows(db, season = 0) {
  const r = (await db.prepare("SELECT * FROM scores WHERE season = ? ORDER BY wallet").bind(season).all()).results;
  return Object.fromEntries(r.map((x) => [x.wallet, x]));
}

test("decodes a real Ink FeesForwarded log and its receipt", () => {
  const log = JSON.parse(readFileSync(new URL("./fixtures/ink-fees-forwarded.json", import.meta.url)));
  const receipt = JSON.parse(readFileSync(new URL("./fixtures/ink-fees-forwarded-receipt.json", import.meta.url)));
  // Pay-out to the first recipient in that event must decode to a positive amount.
  // data: offset, length, then (recipient, amount) pairs.
  const firstRecipient = `0x${log.data.slice(2 + 64 * 2 + 24, 2 + 64 * 3)}`.toLowerCase();
  const f = decodeLifiFee(log, firstRecipient);
  assert.ok(f && f.amount > 0n, "decoded a fee for the event's first recipient");
  assert.equal(decodeLifiFee(log, FEE_WALLET), undefined, "nothing for a wallet that wasn't paid");
  assert.ok(["swap", "bridge"].includes(featureOf(INK, receipt, INK)));
});

test("§4 faking trades: only fees actually paid to Squid's wallet count, credited to the signer", async () => {
  const db = await freshDb();
  const chain = new FakeChain();
  chain.addLog({ block: 10, address: CHAINS[0].forwarder, from: alice, ...feesForwarded(USDT0, [[LIFI_WALLET, usd(1)], [FEE_WALLET, usd(1)]]) });
  chain.addLog({ block: 11, address: CHAINS[0].forwarder, from: bob, ...feesForwarded(USDT0, [[LIFI_WALLET, usd(1)], [dave, usd(1)]]) });
  chain.addLog({ block: 12, address: CHAINS[0].collector, from: carol, ...feesCollected(USDT0, FEE_WALLET, usd(2), usd(1)) });
  chain.addLog({ block: 13, address: CHAINS[0].collector, from: dave, ...feesCollected(USDT0, dave, usd(5), usd(1)) });
  await tick(db, chain, T0 + 2 * D);
  const r = await rows(db);
  assert.deepEqual(Object.keys(r).sort(), [alice, carol].sort());
  assert.equal(r[alice].total, 100); // $1 of fee x 100
  assert.equal(r[carol].total, 200);
  assert.equal(r[alice].swap, 1);
});

test("§4 junk token: fees in unlisted tokens earn nothing; listed tokens use the day's price", async () => {
  const db = await freshDb();
  const chain = new FakeChain();
  chain.addLog({ block: 10, address: CHAINS[0].forwarder, from: alice, ...feesForwarded(JUNK, [[FEE_WALLET, 10n ** 24n]]) });
  chain.addLog({ block: 11, address: CHAINS[0].forwarder, from: bob, ...feesForwarded(ETH, [[FEE_WALLET, 10n ** 15n]]) }); // 0.001 ETH
  await tick(db, chain, T0 + 2 * D, {}, { [`${INK}:${ETH}`]: 2000 });
  const r = await rows(db);
  assert.equal(r[alice].total, 0);
  assert.equal(Math.round(r[bob].total), 200); // 0.001 ETH x $2,000 = $2
});

test("§4 launch sniper fee: a 90% Harbour fee counts no more than a normal 3% trade", async () => {
  const db = await freshDb();
  const chain = new FakeChain();
  const e = (x) => BigInt(Math.round(x * 1e18));
  // 1 ETH trades. Floor: 3% fee, 1.95% of the trade to Plunder.
  chain.addLog({ block: 10, address: HOOK, ...feeTaken(alice, 300, e(0.03), e(0.0195)) });
  // Launch window: 90% fee, the same 156/240 of it to Plunder.
  chain.addLog({ block: 11, address: HOOK, ...feeTaken(bob, 9000, e(0.9), e(0.585)) });
  await tick(db, chain, T0 + 2 * D, {}, { [`${INK}:${WETH}`]: 2000 });
  const r = await rows(db);
  assert.equal(Math.round(r[alice].total), 2100); // 1.05% of 1 ETH x $2,000 x 100
  assert.equal(Math.round(r[bob].total), 2100);
  assert.equal(Math.round(r[bob].harbour), 21);
});

test("§4 team and protocol addresses: excluded wallets get nothing", async () => {
  const db = await freshDb();
  const chain = new FakeChain();
  chain.addLog({ block: 10, address: CHAINS[0].forwarder, from: alice, ...feesForwarded(USDT0, [[FEE_WALLET, usd(5)]]) });
  chain.addLog({ block: 11, address: CHAINS[0].forwarder, from: bob, ...feesForwarded(USDT0, [[FEE_WALLET, usd(5)]]) });
  const { c } = await tick(db, chain, T0 + 2 * D, { EXCLUDE: alice });
  const r = await rows(db);
  assert.equal(r[alice], undefined);
  assert.equal(r[bob].total, 500);
  const w = await api(db, c, `/v1/wallet/${alice}`, T0 + 2 * D);
  assert.match(w.excluded, /EXCLUDE/);
});

test("§4 lending a captain: the boost follows the holder at each trade; crew counts it once, by its owner at week end", async () => {
  const db = await freshDb();
  const chain = new FakeChain();
  const F = CHAINS[0].forwarder;
  chain.addLog({ block: 5, address: CAPTAIN, ...launched(T0 + 4) });
  chain.addLog({ block: 10, address: CAPTAIN, ...anchored(1, alice) });
  chain.addLog({ block: 20, address: F, from: alice, ...feesForwarded(USDT0, [[FEE_WALLET, usd(1)]]) }); // boosted
  chain.addLog({ block: 30, address: MIRROR, ...nftMove(alice, bob, 1) });
  chain.addLog({ block: 40, address: F, from: alice, ...feesForwarded(USDT0, [[FEE_WALLET, usd(1)]]) }); // not boosted
  chain.addLog({ block: 50, address: F, from: bob, ...feesForwarded(USDT0, [[FEE_WALLET, usd(1)]]) }); // boosted
  await tick(db, chain, T0 + 2 * D);
  const r = await rows(db, 1);
  assert.equal(Math.round(r[alice].trade), 220);
  assert.equal(r[alice].crew, 0);
  assert.equal(Math.round(r[bob].trade), 120);
  assert.equal(Math.round(r[bob].crew), 170); // 50% of 340 trade points, bob's captain is the only one
});

test("crew: each captain needs its own $0.50 of fees that week (option D)", async () => {
  const db = await freshDb();
  const chain = new FakeChain();
  chain.addLog({ block: 5, address: CAPTAIN, ...launched(T0 + 4) });
  for (let id = 1; id <= 5; id++) chain.addLog({ block: 10, address: CAPTAIN, ...anchored(id, alice) });
  chain.addLog({ block: 11, address: CAPTAIN, ...anchored(6, bob) });
  chain.addLog({ block: 20, address: CHAINS[0].forwarder, from: alice, ...feesForwarded(USDT0, [[FEE_WALLET, usd(1)]]) }); // $1: 2 of 5 count
  chain.addLog({ block: 21, address: CHAINS[0].forwarder, from: bob, ...feesForwarded(USDT0, [[FEE_WALLET, usd(1)]]) }); // 1 of 1 counts
  await tick(db, chain, T0 + 2 * D);
  const r = await rows(db, 1);
  // 240 trade points -> crew pool 120 over 3 counted captains = 40 each.
  assert.equal(Math.round(r[alice].crew), 80);
  assert.equal(Math.round(r[bob].crew), 40);
});

test("§4 transactions undone: points are pending for 24 hours, then the week is frozen with a published hash", async () => {
  const db = await freshDb();
  const chain = new FakeChain();
  chain.addLog({ block: H, address: CHAINS[0].forwarder, from: alice, ...feesForwarded(USDT0, [[FEE_WALLET, usd(3)]]) });
  await tick(db, chain, T0 + 2 * H);
  let r = await rows(db);
  assert.equal(r[alice].total, 300);
  assert.equal(r[alice].pending, 300);
  await tick(db, chain, T0 + 2 * D);
  r = await rows(db);
  assert.equal(r[alice].pending, 0);

  const after = T0 + 7 * D + 25 * H; // week ended more than 24 h ago
  const { c } = await tick(db, chain, after);
  const lb = await api(db, c, "/v1/leaderboard?week=2027-01-04&season=0", after);
  assert.equal(lb.final, true);
  const csv = await api(db, c, "/v1/snapshots/0/2027-01-04.csv", after);
  const text = await csv.text();
  assert.equal(createHash("sha256").update(text).digest("hex"), lb.sha256);
  assert.match(text, new RegExp(`${alice},300.00`));

  // Frozen: excluding alice afterwards doesn't rewrite the published week.
  await tick(db, chain, after + H, { EXCLUDE: alice });
  r = await rows(db);
  assert.equal(r[alice].total, 300);
});

test("§4 splitting into many wallets earns exactly the same points", () => {
  const one = scoreWeek(
    { trades: [{ wallet: "w", feature: "swap", fee: 100, boosted: true }, { wallet: "x", feature: "swap", fee: 50 }], captains: new Map([["w", 10]]) },
    SCORING,
  );
  const many = scoreWeek(
    {
      trades: [...Array.from({ length: 10 }, (_, i) => ({ wallet: `w${i}`, feature: "swap", fee: 10, boosted: true })), { wallet: "x", feature: "swap", fee: 50 }],
      captains: new Map(Array.from({ length: 10 }, (_, i) => [`w${i}`, 1])),
    },
    SCORING,
  );
  let split = 0;
  for (const [w, r] of many) if (w.startsWith("w")) split += r.total;
  assert.ok(Math.abs(split - one.get("w").total) < 1e-9);
});

test("wash trading: 100 trades of 1 cent of fee earn the same as one $1 fee", () => {
  const small = scoreWeek({ trades: Array.from({ length: 100 }, () => ({ wallet: "a", feature: "swap", fee: 0.01 })), captains: new Map() }, SCORING);
  const big = scoreWeek({ trades: [{ wallet: "a", feature: "swap", fee: 1 }], captains: new Map() }, SCORING);
  assert.ok(Math.abs(small.get("a").total - big.get("a").total) < 1e-9);
});

test("weekly ceiling: above 100,000 trade points, everyone scales down in proportion", async () => {
  const db = await freshDb();
  const chain = new FakeChain();
  chain.addLog({ block: 10, address: CHAINS[0].forwarder, from: alice, ...feesForwarded(USDT0, [[FEE_WALLET, usd(1500)]]) });
  chain.addLog({ block: 11, address: CHAINS[0].forwarder, from: bob, ...feesForwarded(USDT0, [[FEE_WALLET, usd(500)]]) });
  await tick(db, chain, T0 + 2 * D);
  const r = await rows(db);
  assert.equal(Math.round(r[alice].total), 75000);
  assert.equal(Math.round(r[bob].total), 25000);
});

test("season reset at the Harbour launch: Season 0 stays on the profile with the early sailor badge", async () => {
  const db = await freshDb();
  const chain = new FakeChain();
  chain.addLog({ block: 100, address: CHAINS[0].forwarder, from: alice, ...feesForwarded(USDT0, [[FEE_WALLET, usd(2)]]) });
  chain.addLog({ block: 2 * D, address: CAPTAIN, ...launched(T0 + 2 * D) });
  chain.addLog({ block: 3 * D, address: CHAINS[0].forwarder, from: alice, ...feesForwarded(USDT0, [[FEE_WALLET, usd(1)]]) });
  chain.addLog({ block: 3 * D + 1, address: CHAINS[0].forwarder, from: bob, ...feesForwarded(USDT0, [[FEE_WALLET, usd(3)]]) });
  const now = T0 + 5 * D;
  const { c } = await tick(db, chain, now, { SUBREQUEST_BUDGET: "2000" }); // 259 chunks of 1,000 blocks
  const w = await api(db, c, `/v1/wallet/${alice}`, now);
  assert.equal(w.season, 1);
  assert.equal(w.allTime.total, 100);
  assert.equal(w.allTime.rank, 2);
  assert.deepEqual(w.season0, { total: 200, rank: 1 });
  assert.equal(w.earlySailor, true);
  const b = await api(db, c, `/v1/wallet/${bob}`, now);
  assert.equal(b.earlySailor, false);
  const lb = await api(db, c, "/v1/leaderboard?scope=all", now);
  assert.deepEqual(lb.rows.map((x) => [x.rank, x.wallet]), [[1, bob], [2, alice]]);
});

test("reorgs: blocks are read only after the chain's confirmations", async () => {
  const db = await freshDb();
  const chain = new FakeChain();
  chain.addLog({ block: 100, address: CHAINS[0].forwarder, from: alice, ...feesForwarded(USDT0, [[FEE_WALLET, usd(1)]]) });
  chain.head = 150; // only 50 blocks on top; Ink waits for 60
  const c = cfg({ HOOK, CAPTAIN, MIRROR, SEASON0_START: String(T0) });
  const f = fakeFetch({ [INK_RPC]: chain });
  await runIndexer(db, c, { now: T0 + 2 * D, fetchImpl: f, startBlocks: { [INK]: 1 } });
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM fees").first()).n, 0);
  chain.head = 160;
  await runIndexer(db, c, { now: T0 + 2 * D, fetchImpl: f, startBlocks: { [INK]: 1 } });
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM fees").first()).n, 1);
});

test("request budget: runs stop early and resume without losing or doubling events", async () => {
  const chain = new FakeChain();
  for (let b = 500; b <= 5500; b += 500) chain.addLog({ block: b, address: CHAINS[0].forwarder, from: alice, ...feesForwarded(USDT0, [[FEE_WALLET, usd(1)]]) });
  const small = await freshDb();
  const f = fakeFetch({ [INK_RPC]: chain });
  const c = cfg({ CONFIRMATIONS_57073: "0", SUBREQUEST_BUDGET: "6", SEASON0_START: String(T0) });
  let runs = 0;
  for (; runs < 20; runs++) {
    await runIndexer(small, c, { now: T0 + 2 * D, fetchImpl: f, startBlocks: { [INK]: 1 } });
    if ((await small.prepare("SELECT block FROM cursors WHERE chain = ?").bind(INK).first()).block > chain.head) break;
  }
  assert.ok(runs > 1, "needed several runs");
  assert.equal((await small.prepare("SELECT COUNT(*) AS n FROM fees").first()).n, 11);
});

test("API: unknown paths and bad methods are refused", async () => {
  const db = await freshDb();
  const c = cfg();
  assert.equal((await handle(new Request("https://p.test/v1/nope"), db, c)).status, 404);
  assert.equal((await handle(new Request("https://p.test/v1/status", { method: "POST" }), db, c)).status, 405);
  const s = await api(db, c, "/v1/status", T0);
  assert.equal(s.week, "2027-01-04");
  assert.deepEqual(s.pointsPer100, { swap: 25, bridge: 25, harbour: 105 });
});

test("RPC fallback: a rate-limited or pruned RPC hands over to the next one, without losing or doubling fees", async () => {
  const chain = new FakeChain();
  for (let b = 500; b <= 2500; b += 500) chain.addLog({ block: b, address: CHAINS[0].forwarder, from: alice, ...feesForwarded(USDT0, [[FEE_WALLET, usd(1)]]) });
  const [primary, fallback] = [INK_RPC, CHAINS[0].fallbacks[0]];
  const inner = fakeFetch({ [fallback]: chain });
  const hits = { [primary]: 0, [fallback]: 0 };
  // The primary answers the first log query, then refuses everything (429), then a "pruned" error.
  let calls = 0;
  const f = async (url, init) => {
    const u = String(url);
    if (u in hits) hits[u]++;
    if (u === primary) {
      calls++;
      if (calls % 2) return new Response("rate limited", { status: 429 });
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(init.body).id, error: { message: "pruned history unavailable" } }));
    }
    return inner(url, init);
  };
  const db = await freshDb();
  const c = cfg({ CONFIRMATIONS_57073: "0", SEASON0_START: String(T0) });
  const [r] = await runIndexer(db, c, { now: T0 + 2 * D, fetchImpl: f, startBlocks: { [INK]: 1 } });
  assert.equal(r.error, undefined);
  assert.equal(r.rpc, new URL(fallback).host, "the report names the fallback that served");
  assert.ok(hits[primary] >= 1 && hits[fallback] >= 1);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM fees").first()).n, 5);
  // A second run starts on the primary again, fails over again, and adds nothing twice.
  await runIndexer(db, c, { now: T0 + 2 * D, fetchImpl: f });
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM fees").first()).n, 5);
});

test("RPC override: RPC_<chain> replaces the built-in fallbacks, so a local fork never reaches a real chain", () => {
  const one = cfg({ RPC_57073: "http://127.0.0.1:8545" }).chains.find((x) => x.id === INK);
  assert.equal(one.rpc, "http://127.0.0.1:8545");
  assert.deepEqual(one.fallbacks, []);
  const two = cfg({ RPC_57073: "https://a.example, https://b.example" }).chains.find((x) => x.id === INK);
  assert.deepEqual([two.rpc, ...two.fallbacks], ["https://a.example", "https://b.example"]);
});
