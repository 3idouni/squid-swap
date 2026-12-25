#!/usr/bin/env node
// Inkysquad presale snapshot (DECISIONS 12): who held the OG InkySquad NFTs
// on Ink at an announced block, and how many captains each may buy at the
// presale rate (1 per NFT, at most 5 per wallet).
//
//   node tools/presale-snapshot.mjs --block <n> [--rpc <ink rpc>] [--out presale/inkysquad-<n>.json]
//
// Reads ownerOf(id) for every id at that block (an archive RPC is needed for
// past blocks), so anyone can recompute the file from the block number alone.
// The output's sha256 covers the sorted (address, captains) list that
// script/PresaleAllowances.s.sol writes on-chain.
import fs from "node:fs";
import crypto from "node:crypto";

const COLLECTION = "0xE4e5D5170Ba5cae36D1876893D4b218E8Ed19C91"; // InkySquad (ISQD), created 2025-08-19
const PER_NFT = 1;
const MAX_PER_WALLET = 5; // HarbourHook.PRESALE_MAX_CAPTAINS
const BURN = new Set(["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"]);

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const rpc = arg("rpc", "https://rpc-gel.inkonchain.com"); // Ink's own RPC: past blocks and batches
const blockArg = arg("block");
if (!blockArg) {
  console.error("usage: node tools/presale-snapshot.mjs --block <n> [--rpc <url>] [--out <file>]");
  process.exit(1);
}
const block = BigInt(blockArg);
const tag = "0x" + block.toString(16);
const out = arg("out", `presale/inkysquad-${block}.json`);

let nextId = 1;
// Small batches with a pause: public RPCs rate-limit large ones.
const BATCH = 20;
const pause = () => new Promise((r) => setTimeout(r, 250));
async function call(batch) {
  await pause();
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(batch) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = await res.json();
      return Array.isArray(j) ? j : [j];
    } catch (e) {
      if (attempt >= 6) throw e;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
    }
  }
}
const req = (method, params) => ({ jsonrpc: "2.0", id: nextId++, method, params });
const one = async (method, params) => {
  const [r] = await call([req(method, params)]);
  if (r.error) throw new Error(`${method}: ${r.error.message}`);
  return r.result;
};

const chainId = Number(await one("eth_chainId", []));
if (chainId !== 57073) throw new Error(`not Ink mainnet (chain ${chainId})`);
const head = BigInt(await one("eth_blockNumber", []));
if (block > head) throw new Error(`block ${block} is in the future (head ${head})`);
const blk = await one("eth_getBlockByNumber", [tag, false]);
const supplyHex = await (async () => {
  for (let attempt = 0; ; attempt++) {
    const [r] = await call([req("eth_call", [{ to: COLLECTION, data: "0x18160ddd" }, tag])]);
    if (!r.error) return r.result;
    if (attempt >= 6) throw new Error(`totalSupply: ${r.error.message}`);
    await new Promise((ok) => setTimeout(ok, 2000 * 2 ** attempt));
  }
})();
const supply = BigInt(supplyHex);

// ownerOf for ids 0..supply+50 (ids start at 0; a few extra in case of
// burns), through Multicall3 so the whole collection is a handful of calls.
const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11";
const word = (n) => BigInt(n).toString(16).padStart(64, "0");
function encodeAggregate3(target, calldatas) {
  // aggregate3((address target, bool allowFailure, bytes callData)[])
  const n = calldatas.length;
  const heads = [];
  const tails = [];
  let offset = n * 32;
  for (const data of calldatas) {
    const bytes = data.slice(2);
    const padded = bytes.padEnd(Math.ceil(bytes.length / 64) * 64, "0");
    const tuple = word(BigInt(target)) + word(1) + word(96) + word(bytes.length / 2) + padded;
    heads.push(word(offset));
    tails.push(tuple);
    offset += tuple.length / 2;
  }
  return "0x82ad56cb" + word(32) + word(n) + heads.join("") + tails.join("");
}
function decodeAggregate3(hex) {
  // (bool success, bytes returnData)[]
  const d = hex.slice(2);
  const at = (byte) => BigInt("0x" + d.slice(byte * 2, byte * 2 + 64));
  const arr = Number(at(0));
  const n = Number(at(arr));
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = arr + 32 + Number(at(arr + 32 + i * 32));
    const ok = at(t) === 1n;
    const dataAt = t + Number(at(t + 32));
    const len = Number(at(dataAt));
    out.push({ ok, data: "0x" + d.slice((dataAt + 32) * 2, (dataAt + 32 + len) * 2) });
  }
  return out;
}
async function ethCall(to, data) {
  for (let attempt = 0; ; attempt++) {
    const [r] = await call([req("eth_call", [{ to, data }, tag])]);
    if (!r.error) return r.result;
    if (attempt >= 6) throw new Error(`eth_call: ${r.error.message}`);
    await new Promise((res) => setTimeout(res, 2000 * 2 ** attempt));
  }
}

const ids = [...Array(Number(supply) + 50).keys()];
const owners = new Map();
let found = 0;
for (let i = 0; i < ids.length; i += 300) {
  const chunk = ids.slice(i, i + 300);
  const results = decodeAggregate3(await ethCall(MULTICALL3, encodeAggregate3(COLLECTION, chunk.map((id) => "0x6352211e" + word(id)))));
  results.forEach((r) => {
    if (!r.ok || r.data.length < 66) return; // burnt or never minted
    const owner = ("0x" + r.data.slice(26, 66)).toLowerCase();
    if (BURN.has(owner)) return;
    found++;
    owners.set(owner, (owners.get(owner) ?? 0) + 1);
  });
}
if (BigInt(found) !== supply) throw new Error(`${found} owned ids but totalSupply is ${supply}: some reads failed`);

// Contracts are flagged for review (a marketplace or staking contract holding
// someone else's NFT); they stay on the list, since a Safe can buy.
const addrs = [...owners.keys()].sort();
const codes = new Map();
for (let i = 0; i < addrs.length; i += BATCH) {
  const batch = addrs.slice(i, i + BATCH).map((a) => req("eth_getCode", [a, tag]));
  const res = await call(batch);
  for (let k = 0; k < res.length; k++) {
    let r = res[k];
    for (let attempt = 0; r.error && attempt < 6; attempt++) {
      await new Promise((ok) => setTimeout(ok, 2000 * 2 ** attempt));
      [r] = await call([req("eth_getCode", [addrs[i + k], tag])]);
    }
    if (r.error) throw new Error(`eth_getCode ${addrs[i + k]}: ${r.error.message}`);
    codes.set(addrs[i + k], r.result && r.result !== "0x" ? r.result.length : 0);
  }
}

const holders = addrs.map((a) => {
  const nfts = owners.get(a);
  const code = codes.get(a);
  const row = { address: a, nfts, captains: Math.min(nfts * PER_NFT, MAX_PER_WALLET) };
  // 7702-delegated EOAs carry a 23-byte code (0xef0100 + address).
  if (code && code !== 48) row.contract = true;
  return row;
});
const accounts = holders.map((h) => h.address);
const captains = holders.map((h) => h.captains);
const digest = crypto.createHash("sha256").update(holders.map((h) => `${h.address}:${h.captains}`).join("\n")).digest("hex");

const file = {
  collection: COLLECTION,
  chainId,
  block: Number(block),
  blockHash: blk.hash,
  timestamp: new Date(Number(blk.timestamp) * 1000).toISOString(),
  rule: `${PER_NFT} captain per NFT held, at most ${MAX_PER_WALLET} per wallet`,
  nftsCounted: found,
  wallets: holders.length,
  captainsTotal: captains.reduce((a, b) => a + b, 0),
  sha256: digest,
  accounts,
  captains,
  holders,
};
fs.mkdirSync(out.replace(/[^/\\]+$/, "") || ".", { recursive: true });
fs.writeFileSync(out, JSON.stringify(file, null, 2) + "\n");
const flagged = holders.filter((h) => h.contract);
console.log(`${out}: ${holders.length} wallets, ${found} NFTs, ${file.captainsTotal} presale captains, sha256 ${digest}`);
if (flagged.length) console.log(`contracts to review: ${flagged.map((h) => `${h.address} (${h.nfts} NFTs)`).join(", ")}`);
