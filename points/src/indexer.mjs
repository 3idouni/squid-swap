// Trident points indexer: reads fee and captain events from the chains into
// the database. Run every few minutes; each run continues where the last one
// stopped, and a chunk of blocks is stored all at once or not at all.
import { Budget, BudgetSpent, makeRpc, hex } from "./rpc.mjs";
import { INK, INK_WETH, TOPIC, isoDay, listedToken } from "./config.mjs";
import { decodeCaptainEvent, decodeFeeTaken, decodeLifiFee, featureOf } from "./decode.mjs";
import { all, getCursor, getMeta, initMeta, insertCaptainStmt, insertFeeStmt, setCursorStmt, setMeta, setMetaStmt } from "./db.mjs";

const num = (h) => Number(BigInt(h));
const pad = (a) => `0x${a.slice(2).padStart(64, "0")}`;

/**
 * @param {object} cfg from configFromEnv()
 * @param {{now?: number, fetchImpl?: typeof fetch, startBlocks?: Record<number, number>}} opts
 *   startBlocks: where a chain with no cursor yet starts (default: its
 *   current head, so points start from the first run, with no backfill).
 */
export async function runIndexer(db, cfg, opts = {}) {
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  const fetchImpl = opts.fetchImpl ?? fetch;
  const budget = new Budget(cfg.budget);
  // Season 0 starts at the first run (or SEASON0_START), when points begin.
  await initMeta(db, "season0_start", cfg.season0Start ?? now);
  if (cfg.season1Start) await setMeta(db, "season1_start", cfg.season1Start);

  // Start with a different chain each run, so one busy chain can't starve
  // the others when the request budget runs out.
  const turn = Number((await getMeta(db, "turn")) ?? 0);
  const chains = cfg.chains.map((_, i) => cfg.chains[(i + turn) % cfg.chains.length]);
  await setMeta(db, "turn", (turn + 1) % Math.max(1, cfg.chains.length));

  const report = [];
  for (const chain of chains) {
    try {
      report.push(await indexChain(db, cfg, chain, budget, fetchImpl, opts.startBlocks?.[chain.id] ?? cfg.startBlocks?.[chain.id]));
    } catch (e) {
      if (e instanceof BudgetSpent) {
        report.push({ chain: chain.id, stopped: "budget" });
        break;
      }
      report.push({ chain: chain.id, error: String(e.message ?? e) });
    }
  }
  try {
    report.push({ prices: await fillPrices(db, cfg, budget, fetchImpl, now) });
  } catch (e) {
    if (!(e instanceof BudgetSpent)) report.push({ prices: String(e.message ?? e) });
  }
  await setMeta(db, "last_run", now);
  return report;
}

async function indexChain(db, cfg, chain, budget, fetchImpl, startBlock) {
  const rpc = makeRpc([chain.rpc, ...(chain.fallbacks ?? [])], budget, fetchImpl);
  const head = num(await rpc.call("eth_blockNumber")) - chain.confirmations;
  let cur = await getCursor(db, chain.id);
  if (cur === undefined) {
    cur = startBlock ?? head + 1;
    await setCursorStmt(db, chain.id, cur).run();
  }
  const out = { chain: chain.id, from: cur, to: cur - 1, fees: 0, captains: 0 };
  const harbourAddrs = chain.id === INK ? [cfg.hook, cfg.captain, cfg.mirror].filter(Boolean) : [];

  while (cur <= head && budget.left >= 4) {
    const to = Math.min(cur + chain.maxRange - 1, head);
    const range = { fromBlock: hex(cur), toBlock: hex(to) };
    const logs = [];
    if (cfg.feeWallet) {
      logs.push(...(await rpc.call("eth_getLogs", [{ ...range, address: chain.forwarder, topics: [TOPIC.FeesForwarded] }])));
      logs.push(
        ...(await rpc.call("eth_getLogs", [{ ...range, address: chain.collector, topics: [TOPIC.FeesCollected, null, pad(cfg.feeWallet)] }])),
      );
    }
    const harbourLogs = harbourAddrs.length
      ? await rpc.call("eth_getLogs", [{ ...range, address: harbourAddrs, topics: [[TOPIC.FeeTaken, TOPIC.Anchored, TOPIC.Transfer, TOPIC.Launched]] }])
      : [];

    const ours = [];
    for (const l of logs) {
      const f = decodeLifiFee(l, cfg.feeWallet);
      if (f) ours.push({ l, ...f });
    }
    const harbour = [];
    const captains = [];
    for (const l of harbourLogs) {
      if (l.address.toLowerCase() === cfg.hook && l.topics[0] === TOPIC.FeeTaken) harbour.push({ l, ...decodeFeeTaken(l) });
      else {
        const c = decodeCaptainEvent(l, cfg);
        if (c) captains.push({ l, ...c });
      }
    }

    // Receipts give a LI.FI fee's payer (the signer) and whether it was a
    // bridge; blocks give times when the node doesn't put them in the logs.
    const txs = [...new Set(ours.map((o) => o.l.transactionHash))];
    const blocks = [...new Set([...ours, ...harbour, ...captains].filter((x) => x.l.blockTimestamp === undefined).map((x) => x.l.blockNumber))];
    const res = await rpc.batch([...txs.map((t) => ["eth_getTransactionReceipt", [t]]), ...blocks.map((b) => ["eth_getBlockByNumber", [b, false]])]);
    const receipts = new Map(txs.map((t, i) => [t, res[i]]));
    const times = new Map(blocks.map((b, i) => [b, num(res[txs.length + i].timestamp)]));
    const timeOf = (l) => (l.blockTimestamp !== undefined ? num(l.blockTimestamp) : times.get(l.blockNumber));
    const at = (l) => ({ tx: l.transactionHash, log_index: num(l.logIndex), block: num(l.blockNumber), time: timeOf(l) });

    const stmts = [];
    for (const o of ours) {
      const r = receipts.get(o.l.transactionHash);
      stmts.push(
        insertFeeStmt(db, {
          chain: chain.id,
          ...at(o.l),
          payer: r.from.toLowerCase(),
          kind: "lifi",
          feature: featureOf(chain.id, r, INK),
          token: o.token,
          amount: o.amount.toString(),
        }),
      );
    }
    for (const h of harbour)
      stmts.push(
        insertFeeStmt(db, {
          chain: chain.id,
          ...at(h.l),
          payer: h.payer,
          kind: "harbour",
          feature: "harbour",
          token: INK_WETH,
          amount: h.total.toString(),
          fee_bps: h.feeBps,
          to_plunder: h.toPlunder.toString(),
        }),
      );
    for (const c of captains) {
      if (c.kind === "launched") {
        if (!cfg.season1Start) stmts.push(setMetaStmt(db, "season1_start", c.time));
      } else stmts.push(insertCaptainStmt(db, { ...at(c.l), kind: c.kind, id: c.id, owner: c.owner, from: c.from }));
    }
    stmts.push(setCursorStmt(db, chain.id, to + 1));
    await db.batch(stmts);
    out.to = to;
    out.fees += ours.length + harbour.length;
    out.captains += captains.length;
    cur = to + 1;
  }
  out.behind = Math.max(0, head - cur + 1);
  if (rpc.url !== chain.rpc) out.rpc = new URL(rpc.url).host;
  return out;
}

/// One USD price per token per UTC day, from LI.FI's token API. A fee uses
/// its own day's price, or the nearest day that has one (see prices.mjs).
/// Not the price in the fee's block, which a trader could move.
async function fillPrices(db, cfg, budget, fetchImpl, now) {
  const today = isoDay(now);
  const have = new Set((await all(db, "SELECT chain, token FROM prices WHERE day = ?", today)).map((r) => `${r.chain}:${r.token}`));
  const priced = new Set((await all(db, "SELECT DISTINCT chain, token FROM prices")).map((r) => `${r.chain}:${r.token}`));
  // Tokens with a fee in the last 8 days, or any fee and no price yet.
  const need = await all(db, "SELECT DISTINCT chain, token, MAX(time) AS last FROM fees GROUP BY chain, token");
  let fetched = 0;
  for (const { chain, token, last } of need) {
    const t = listedToken(chain, token);
    const key = `${chain}:${token}`;
    if (!t || t.stable || have.has(key)) continue;
    if (last < now - 8 * 86400 && priced.has(key)) continue;
    budget.take();
    const url = `https://li.quest/v1/token?chain=${chain}&token=${token}`;
    const res = await fetchImpl(url, { headers: cfg.lifiKey ? { "x-lifi-api-key": cfg.lifiKey } : {} });
    if (!res.ok) continue;
    const usd = Number((await res.json()).priceUSD);
    if (!(usd > 0)) continue;
    await db.prepare("INSERT OR REPLACE INTO prices (day, chain, token, usd) VALUES (?, ?, ?, ?)").bind(today, chain, token, usd).run();
    fetched++;
  }
  return fetched;
}

// Exported for tests.
export { INK_WETH };
