// Trident points: fixed settings (TRIDENT.md). Everything here is public:
// anyone can rerun the indexer and the scoring and get the same points.
import { toEventSelector } from "viem";
import TOKENS from "./tokens.json" with { type: "json" };
import EXCLUSIONS from "../exclusions.json" with { type: "json" };

export const INK = 57073;

/// Chains where LI.FI can take Squid's fee: Ink, plus the Bridge's source
/// chains (apps/web BRIDGE_CHAINS). Fee contract addresses come from
/// github.com/lifinance/contracts deployments/<chain>.json (2026-12-16).
/// The FeeForwarder pays fees out in the same transaction; the older
/// FeeCollector holds them for the integrator to withdraw.
/// `confirmations`: blocks to wait before reading a block, so a short reorg
/// can't remove an event that was already counted.
export const CHAINS = [
  { id: INK, name: "Ink", rpc: "https://rpc-gel.inkonchain.com", fallbacks: ["https://rpc-qnd.inkonchain.com", "https://ink.gateway.tenderly.co"], forwarder: "0x735ccb84bcdeabf820c69ada959f7c7c41f54f86", collector: "0x8295805320853d6b28778fc8f5199327e62e3d87", confirmations: 60, maxRange: 1000 },
  { id: 1, name: "Ethereum", rpc: "https://ethereum-rpc.publicnode.com", fallbacks: ["https://mainnet.gateway.tenderly.co"], forwarder: "0xde2b920506ee931a6a2abdf566526220214fbbae", collector: "0x3ef238c36035880efbdfa239d218186b79ad1d6f", confirmations: 12, maxRange: 1000 },
  { id: 8453, name: "Base", rpc: "https://base.gateway.tenderly.co", fallbacks: ["https://base-rpc.publicnode.com"], forwarder: "0xde2b920506ee931a6a2abdf566526220214fbbae", collector: "0x0a6d96e7f4d7b96cfe42185df61e64d255c12dff", confirmations: 60, maxRange: 5000 },
  { id: 42161, name: "Arbitrum", rpc: "https://arbitrum.gateway.tenderly.co", fallbacks: ["https://arb1.arbitrum.io/rpc"], forwarder: "0xde2b920506ee931a6a2abdf566526220214fbbae", collector: "0xb0210de78e28e2633ca200609d9f528c13c26cd9", confirmations: 240, maxRange: 10000 },
  { id: 10, name: "OP Mainnet", rpc: "https://optimism-rpc.publicnode.com", fallbacks: ["https://optimism.gateway.tenderly.co"], forwarder: "0xde2b920506ee931a6a2abdf566526220214fbbae", collector: "0x271970ee66c03c9d62d8e8c718b9841f2ea7d817", confirmations: 60, maxRange: 2000 },
  { id: 130, name: "Unichain", rpc: "https://unichain-rpc.publicnode.com", fallbacks: ["https://unichain.gateway.tenderly.co"], forwarder: "0x735ccb84bcdeabf820c69ada959f7c7c41f54f86", collector: "0x262de706627fe02b46a3643a60948fa6be007f7b", confirmations: 60, maxRange: 2000 },
  { id: 137, name: "Polygon", rpc: "https://polygon-bor-rpc.publicnode.com", fallbacks: ["https://polygon.gateway.tenderly.co"], forwarder: "0xde2b920506ee931a6a2abdf566526220214fbbae", collector: "0xbd6c7b0d2f68c2b7805d88388319cfb6ecb50ea9", confirmations: 128, maxRange: 1000 },
  { id: 56, name: "BNB Chain", rpc: "https://bsc-mainnet.nodereal.io/v1/64a9df0874fb4a93b9d0a3849de012d3", fallbacks: ["https://bsc-rpc.publicnode.com"], forwarder: "0xde2b920506ee931a6a2abdf566526220214fbbae", collector: "0xbd6c7b0d2f68c2b7805d88388319cfb6ecb50ea9", confirmations: 30, maxRange: 2000 },
];

export const TOPIC = {
  FeesForwarded: toEventSelector("FeesForwarded(address,(address,uint256)[])"),
  FeesCollected: toEventSelector("FeesCollected(address,address,uint256,uint256)"),
  LiFiTransferStarted: toEventSelector(
    "LiFiTransferStarted((bytes32,string,string,address,address,address,uint256,uint256,bool,bool))",
  ),
  FeeTaken: toEventSelector("FeeTaken(bytes32,address,uint256,uint256,uint256,uint256,uint256,uint256)"),
  Anchored: toEventSelector("Anchored(uint256,address)"),
  Transfer: toEventSelector("Transfer(address,address,uint256)"),
  Launched: toEventSelector("Launched(uint256)"),
};

/// Scoring, option D (owner, 2026-12-15). See points/score.mjs.
export const SCORING = {
  rate: 100,
  boost: 1.2,
  ceiling: 100_000,
  minFee: 0.5,
  perCaptainMin: true,
  crew: { mode: "pool", ratio: 0.5 },
};

/// Of the Harbour's 3% fee, Squid keeps 84 of 240 parts (LP, donation,
/// creator) = 1.05% of the trade. Points count only that part, and never
/// more than 1.05% of the trade, so the 90% launch-sniper fee earns no more
/// than a normal trade (owner, 2026-12-15).
export const HARBOUR_KEPT_BPS = 105;

/// Points stay pending this long, then become final.
export const PENDING_SECONDS = 24 * 3600;

const ZERO = "0x0000000000000000000000000000000000000000";

/// Listed tokens by chain: { address -> {symbol, decimals, stable} }.
export const LISTED = Object.fromEntries(
  Object.entries(TOKENS.chains).map(([chain, rows]) => [Number(chain), Object.fromEntries(rows.map((t) => [t.address.toLowerCase(), t]))]),
);
export function listedToken(chain, token) {
  return LISTED[chain]?.[String(token).toLowerCase()];
}
export const INK_WETH = "0x4200000000000000000000000000000000000006";
export { ZERO };

const lc = (a) => (a ? String(a).toLowerCase() : undefined);

/// Settings that come from the worker's environment. The fee wallet and the
/// Harbour addresses are public, but they change (the Harbour isn't on
/// mainnet yet), so they aren't hard-coded.
export function configFromEnv(env = {}) {
  const exclude = new Map(EXCLUSIONS.addresses.map((e) => [e.address.toLowerCase(), e.reason]));
  for (const a of String(env.EXCLUDE ?? "").split(",").map((s) => s.trim()).filter(Boolean)) exclude.set(a.toLowerCase(), "Set in the worker's EXCLUDE setting");
  return {
    feeWallet: lc(env.FEE_WALLET),
    captain: lc(env.CAPTAIN),
    mirror: lc(env.MIRROR),
    hook: lc(env.HOOK),
    season0Start: env.SEASON0_START ? Number(env.SEASON0_START) : undefined,
    season1Start: env.SEASON1_START ? Number(env.SEASON1_START) : undefined,
    exclude,
    lifiKey: env.LIFI_API_KEY || undefined,
    chains: CHAINS.filter((c) => !env.CHAINS || String(env.CHAINS).split(",").includes(String(c.id))).map((c) => ({
      ...c,
      // RPC_<chain>: one URL, or several separated by commas (the rest are fallbacks).
      // Setting it replaces the built-in fallbacks too, so a local fork never reaches a real chain.
      rpc: env[`RPC_${c.id}`] ? String(env[`RPC_${c.id}`]).split(",")[0].trim() : c.rpc,
      fallbacks: env[`RPC_${c.id}`] ? String(env[`RPC_${c.id}`]).split(",").slice(1).map((u) => u.trim()).filter(Boolean) : c.fallbacks ?? [],
      confirmations: env[`CONFIRMATIONS_${c.id}`] !== undefined ? Number(env[`CONFIRMATIONS_${c.id}`]) : c.confirmations,
    })),
    budget: env.SUBREQUEST_BUDGET ? Number(env.SUBREQUEST_BUDGET) : 45,
    // START_<chain>: first block to read for a chain with no cursor yet
    // (default: its head at the first run, so no backfill).
    startBlocks: Object.fromEntries(CHAINS.filter((c) => env[`START_${c.id}`]).map((c) => [c.id, Number(env[`START_${c.id}`])])),
  };
}

// ---- Time: weeks start Monday 00:00 UTC.
export const DAY = 86400;
export function weekStart(ts) {
  const d = Math.floor(ts / DAY);
  const dow = (d + 3) % 7; // 1970-01-01 was a Thursday; Monday = 0
  return (d - dow) * DAY;
}
export function isoDay(ts) {
  return new Date(ts * 1000).toISOString().slice(0, 10);
}

/// Points per $100 traded, before the captain boost and any weekly scaling.
export const FEE_RATE_INFO = { swap: 25, bridge: 25, harbour: 105 };
