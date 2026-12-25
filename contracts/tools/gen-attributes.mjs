#!/usr/bin/env node
// Generates the Kraked Captains rank/fleet/legend assignment for
// Plunder.setAttributes and the assignment hash committed in Captain404's
// constructor.
//
//   node tools/gen-attributes.mjs --counts 442,266,132,44 --seed "<public seed>" --out attributes/draft.json
//   node tools/gen-attributes.mjs --counts 442,266,132,44 --eth-block <n> --eth-rpc <url> --out attributes/mainnet.json
//
// Every regular captain (ids 1..884) gets a stock fleet as a trait: fleets
// 1..--fleets (default 4: ANT, AAPL, GME, RDDT, the deploy's fleetStocks
// order), equal shares (221 each), shuffled separately from the ranks with
// the same seed, so a fleet has every rank in about the same mix.
//
// Mainnet uses --eth-block: the seed is the hash of an Ethereum block number
// announced before that block existed, read once the block is finalized.
//
// counts = Deckhand, Mate, Quartermaster, Captain for ids 1..884 (must sum to 884).
// Ids 885-887 are the basket Legends (floor 10), id 888 the gold Legend (floor 11).
//
// The shuffle is a Fisher-Yates driven by SHA-256(seed || counter), so anyone can
// re-run it from the published seed and counts and get the same file. The
// assignment hash is keccak256 of the 888 packed bytes in id order, computed
// with `cast keccak` so it matches SquidDeployer.assignmentHashOf exactly.

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { homedir } from "node:os";

const MAX_ID = 888;
const FLEET_IDS = 884;
const RANKS = ["Deckhand", "Mate", "Quartermaster", "Captain"];
const WEIGHTS = [100, 150, 250, 500];

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) {
    if (fallback === undefined) throw new Error(`missing --${name}`);
    return fallback;
  }
  return process.argv[i + 1];
}

const counts = arg("counts").split(",").map((s) => Number.parseInt(s, 10));
const fleetCount = Number.parseInt(arg("fleets", "4"), 10);
const FLEET_NAMES = ["ANT", "AAPL", "GME", "RDDT"];
const out = resolve(arg("out"));
const cast = process.env.CAST_BIN || resolve(homedir(), ".foundry", "bin", process.platform === "win32" ? "cast.exe" : "cast");

// Mainnet seed (decision 4): the hash of an Ethereum block announced before it
// existed. --eth-block <n> reads it with cast and refuses a block that is not
// finalized yet, since a reorg could still change its hash.
const ethBlock = arg("eth-block", "");
let seed;
let seedSource;
if (ethBlock) {
  if (process.argv.includes("--seed")) throw new Error("use --seed or --eth-block, not both");
  const rpc = arg("eth-rpc", process.env.ETH_RPC_URL || "");
  if (!rpc) throw new Error("--eth-block needs --eth-rpc <url> or ETH_RPC_URL");
  const n = Number.parseInt(ethBlock, 10);
  if (!Number.isInteger(n) || n <= 0 || String(n) !== ethBlock) throw new Error("--eth-block must be a block number");
  const read = (block, field) => execFileSync(cast, ["block", block, "--field", field, "--rpc-url", rpc], { encoding: "utf8" }).trim();
  const finalized = Number.parseInt(read("finalized", "number"), 10);
  if (n > finalized) throw new Error(`Ethereum block ${n} is not finalized yet (finalized: ${finalized}); wait and rerun`);
  seed = read(String(n), "hash").toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(seed)) throw new Error(`unexpected block hash: ${seed}`);
  seedSource = { ethereumBlock: n, hash: seed };
} else {
  seed = arg("seed");
}

if (counts.length !== 4 || counts.some((c) => !Number.isInteger(c) || c < 0)) {
  throw new Error("--counts needs four non-negative integers");
}
const total = counts.reduce((a, b) => a + b, 0);
if (total !== FLEET_IDS) throw new Error(`--counts must sum to ${FLEET_IDS}, got ${total}`);
if (!Number.isInteger(fleetCount) || fleetCount < 1 || fleetCount > 7 || FLEET_IDS % fleetCount !== 0) {
  throw new Error(`--fleets must divide ${FLEET_IDS} evenly (1..7)`);
}
if (seed.length < 8) throw new Error("--seed should be a public, unguessable-in-advance string (>= 8 chars)");

// Deterministic uniform integer in [0, n) by rejection sampling on 32-bit words.
let counter = 0;
let pool = Buffer.alloc(0);
function nextU32() {
  if (pool.length < 4) {
    pool = createHash("sha256").update(seed).update(String(counter++)).digest();
  }
  const v = pool.readUInt32BE(0);
  pool = pool.subarray(4);
  return v;
}
function uniform(n) {
  const limit = Math.floor(0x1_0000_0000 / n) * n;
  for (;;) {
    const v = nextU32();
    if (v < limit) return v % n;
  }
}

// Ranks for ids 1..884, shuffled.
const ranks = [];
counts.forEach((c, rank) => {
  for (let i = 0; i < c; i++) ranks.push(rank);
});
for (let i = ranks.length - 1; i > 0; i--) {
  const j = uniform(i + 1);
  [ranks[i], ranks[j]] = [ranks[j], ranks[i]];
}

// Fleets for ids 1..884, equal shares, shuffled after the ranks (same stream).
const fleets = [];
for (let f = 1; f <= fleetCount; f++) {
  for (let i = 0; i < FLEET_IDS / fleetCount; i++) fleets.push(f);
}
for (let i = fleets.length - 1; i > 0; i--) {
  const j = uniform(i + 1);
  [fleets[i], fleets[j]] = [fleets[j], fleets[i]];
}

// packedAttr = 0x80 | floorCode | (rankIdx << 4); a regular id's floor code is its fleet.
const packed = new Array(MAX_ID);
for (let i = 0; i < FLEET_IDS; i++) packed[i] = 0x80 | (ranks[i] << 4) | fleets[i];
packed[884] = 0x80 | 10; // 885 basket
packed[885] = 0x80 | 10; // 886 basket
packed[886] = 0x80 | 10; // 887 basket
packed[887] = 0x80 | 11; // 888 gold

const hex = "0x" + Buffer.from(packed).toString("hex");
const assignmentHash = execFileSync(cast, ["keccak", hex], { encoding: "utf8" }).trim();

const avgWeight = counts.reduce((a, c, r) => a + c * WEIGHTS[r], 0) / FLEET_IDS;
const fleetName = (f) => (fleetCount === FLEET_NAMES.length ? FLEET_NAMES[f - 1] : `fleet${f}`);
const byFleet = {};
for (let f = 1; f <= fleetCount; f++) {
  const r = [0, 0, 0, 0];
  for (let i = 0; i < FLEET_IDS; i++) if (fleets[i] === f) r[ranks[i]]++;
  byFleet[fleetName(f)] = { fleet: f, ...Object.fromEntries(RANKS.map((n, k) => [n, r[k]])), weight: r.reduce((a, c, k) => a + c * WEIGHTS[k], 0) };
}
const file = {
  note: "Kraked Captains rank/fleet/legend assignment. packed[i] is packedAttr for id i+1: 0x80 | rank << 4 | floor code (1..fleets = stock fleet; 10 basket Legend; 11 gold Legend).",
  seed,
  ...(seedSource ? { seedSource } : {}),
  counts: Object.fromEntries(RANKS.map((r, i) => [r, counts[i]])),
  averageWeight: avgWeight,
  fleets: byFleet,
  assignmentHash,
  packed,
};
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(file, null, 1) + "\n");
console.log(`wrote ${out}`);
console.log(`counts ${RANKS.map((r, i) => `${r}=${counts[i]}`).join(" ")}  avg weight ${avgWeight.toFixed(2)}`);
for (const [n, v] of Object.entries(byFleet)) console.log(`  ${n}: ${RANKS.map((r) => v[r]).join("/")}  weight ${v.weight}`);
console.log(`assignmentHash ${assignmentHash}`);
