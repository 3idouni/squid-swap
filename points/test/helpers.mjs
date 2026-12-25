// Test helpers: a fake chain behind a fake fetch, and event builders.
import { encodeAbiParameters, pad, toHex } from "viem";
import { TOPIC, configFromEnv, INK } from "../src/config.mjs";
import { localD1, migrate } from "../src/sqlite-d1.mjs";

export const FEE_WALLET = "0x34f5ca825536827fa04ff563ed2313023c2fea12";
export const LIFI_WALLET = "0xc06ebbefd94032b85424d51906e2a335efae264b";
export const HOOK = "0x00000000000000000000000000000000000000a1";
export const CAPTAIN = "0x00000000000000000000000000000000000000a2";
export const MIRROR = "0x00000000000000000000000000000000000000a3";
export const ETH = "0x0000000000000000000000000000000000000000";
export const USDT0 = "0x0200c29006150606b650577bbe7b6248f58470c1";
export const WETH = "0x4200000000000000000000000000000000000006";
export const T0 = Date.UTC(2027, 0, 4) / 1000; // a Monday, 00:00 UTC
export const H = 3600;
export const D = 86400;

export const addrTopic = (a) => pad(a, { size: 32 }).toLowerCase();

export async function freshDb() {
  const db = localD1();
  await migrate(db);
  return db;
}

export function cfg(env = {}) {
  return configFromEnv({ FEE_WALLET, CHAINS: String(INK), ...env });
}

/// A fake chain. Blocks are numbered from 1 with one block per second from
/// `t0`. Add logs with addLog(); receipts are made from the logs of a tx.
export class FakeChain {
  constructor(id = INK, t0 = T0) {
    this.id = id;
    this.t0 = t0;
    this.head = 1;
    this.logs = [];
    this.txFrom = new Map();
    this.calls = 0;
  }
  timeOf(block) {
    return this.t0 + block - 1;
  }
  blockAt(time) {
    return time - this.t0 + 1;
  }
  addLog({ block, address, topics, data = "0x", tx, from }) {
    const t = tx ?? toHex(this.logs.length + 1, { size: 32 });
    if (from) this.txFrom.set(t, from.toLowerCase());
    const logIndex = this.logs.filter((l) => Number(l.blockNumber) === block).length;
    this.logs.push({
      address: address.toLowerCase(),
      topics,
      data,
      blockNumber: toHex(block),
      blockTimestamp: toHex(this.timeOf(block)),
      transactionHash: t,
      logIndex: toHex(logIndex),
    });
    this.head = Math.max(this.head, block);
    return t;
  }
  answer({ method, params }) {
    this.calls++;
    if (method === "eth_blockNumber") return toHex(this.head);
    if (method === "eth_getLogs") {
      const [f] = params;
      const from = Number(f.fromBlock);
      const to = Number(f.toBlock);
      const addrs = (Array.isArray(f.address) ? f.address : [f.address]).map((a) => a.toLowerCase());
      return this.logs.filter((l) => {
        const b = Number(l.blockNumber);
        if (b < from || b > to || !addrs.includes(l.address)) return false;
        return (f.topics ?? []).every((t, i) => t === null || t === undefined || (Array.isArray(t) ? t.includes(l.topics[i]) : t === l.topics[i]));
      });
    }
    if (method === "eth_getTransactionReceipt") {
      const [tx] = params;
      return { from: this.txFrom.get(tx) ?? "0x00000000000000000000000000000000000000ff", logs: this.logs.filter((l) => l.transactionHash === tx) };
    }
    if (method === "eth_getBlockByNumber") return { timestamp: toHex(this.timeOf(Number(params[0]))) };
    throw new Error(`fake chain: ${method}`);
  }
}

/// fetch() for the fake chains (by RPC URL) and LI.FI token prices.
export function fakeFetch(chains, prices = {}) {
  return async (url, init) => {
    const u = String(url);
    if (u.startsWith("https://li.quest/v1/token")) {
      const q = new URL(u).searchParams;
      const p = prices[`${q.get("chain")}:${q.get("token").toLowerCase()}`];
      return new Response(JSON.stringify({ priceUSD: p === undefined ? undefined : String(p) }), { status: p === undefined ? 404 : 200 });
    }
    const chain = chains[u];
    if (!chain) throw new Error(`fake fetch: ${u}`);
    const body = JSON.parse(init.body);
    const out = Array.isArray(body) ? body.map((b) => ({ jsonrpc: "2.0", id: b.id, result: chain.answer(b) })) : { jsonrpc: "2.0", id: body.id, result: chain.answer(body) };
    return new Response(JSON.stringify(out));
  };
}

// ---- Event builders
export const feesForwarded = (token, distributions) => ({
  topics: [TOPIC.FeesForwarded, addrTopic(token)],
  data: encodeAbiParameters([{ type: "tuple[]", components: [{ type: "address" }, { type: "uint256" }] }], [distributions]),
});
export const feesCollected = (token, integrator, integratorFee, lifiFee) => ({
  topics: [TOPIC.FeesCollected, addrTopic(token), addrTopic(integrator)],
  data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [integratorFee, lifiFee]),
});
export const feeTaken = (swapper, feeBps, total, toPlunder) => ({
  topics: [TOPIC.FeeTaken, pad("0x01", { size: 32 }), addrTopic(swapper)],
  data: encodeAbiParameters(Array(6).fill({ type: "uint256" }), [BigInt(feeBps), total, toPlunder, 0n, 0n, 0n]),
});
export const anchored = (id, owner) => ({ topics: [TOPIC.Anchored, pad(toHex(id), { size: 32 }), addrTopic(owner)] });
export const nftMove = (from, to, id) => ({ topics: [TOPIC.Transfer, addrTopic(from), addrTopic(to), pad(toHex(id), { size: 32 })] });
export const launched = (ts) => ({ topics: [TOPIC.Launched], data: encodeAbiParameters([{ type: "uint256" }], [BigInt(ts)]) });

/// 1 USDT0 (6 decimals) of fee = $1.
export const usd = (n) => BigInt(Math.round(n * 1e6));
