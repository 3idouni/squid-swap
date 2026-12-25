// Trident points fork run (TRIDENT.md §5.4). Needs an anvil fork of Ink on
// 127.0.0.1:8545:
//   anvil --fork-url https://rpc-gel.inkonchain.com --chain-id 57073 --port 8545
//   node points/tools/fork-run.mjs
//
// 1. A real LI.FI swap (quoted by the live site) from a fresh wallet.
// 2. The Harbour deployed and launched on the fork; one buy during the 90%
//    launch window, then normal 3% buys, an anchor, and a boosted buy.
// 3. The points indexer and engine read the fork and score it.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { encodeFunctionData, parseAbi, parseEther, toHex } from "viem";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";
import { configFromEnv, INK } from "../src/config.mjs";
import { runIndexer } from "../src/indexer.mjs";
import { computeAll } from "../src/engine.mjs";
import { localD1, migrate } from "../src/sqlite-d1.mjs";

const RPC = "http://127.0.0.1:8545";
const SITE = "https://squidswap.trade";
const FEE_WALLET = "0x34F5CA825536827fa04fF563Ed2313023C2FEa12";
const USDT0 = "0x0200C29006150606B650577BBE7B6248F58470c1";
const DEPLOYER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"; // anvil #0
const DEPLOYER = privateKeyToAddress(DEPLOYER_KEY);
const CONTRACTS = new URL("../../contracts/", import.meta.url);
const FORGE = `${process.env.USERPROFILE}/.foundry/bin/forge.exe`;

let id = 0;
async function rpc(method, params = []) {
  const r = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) })).json();
  if (r.error) throw new Error(`${method}: ${r.error.message}`);
  return r.result;
}
const fresh = async (eth) => {
  const a = privateKeyToAddress(generatePrivateKey()).toLowerCase();
  await rpc("anvil_setBalance", [a, toHex(parseEther(String(eth)))]);
  await rpc("anvil_impersonateAccount", [a]);
  return a;
};
async function send(from, to, data, value = 0n) {
  const hash = await rpc("eth_sendTransaction", [{ from, to, data, value: toHex(value), gas: toHex(25_000_000) }]);
  let rc = null;
  for (let i = 0; i < 60 && !rc; i++) {
    rc = await rpc("eth_getTransactionReceipt", [hash]);
    if (!rc) await new Promise((r) => setTimeout(r, 500));
  }
  if (rc?.status !== "0x1") throw new Error(`tx failed: ${hash}`);
  return rc;
}
const now = async () => Number((await rpc("eth_getBlockByNumber", ["latest", false])).timestamp);
const check = (ok, text) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${text}`);
  if (!ok) process.exitCode = 1;
};

// ---- Setup
await rpc("anvil_setCode", [DEPLOYER, "0x"]); // anvil keys carry 7702 sweepers on Ink
await rpc("anvil_setBalance", [DEPLOYER, toHex(parseEther("1000"))]);
const startBlock = Number(await rpc("eth_blockNumber")) + 1;
const season0Start = await now();

// ---- 1. Real LI.FI swap: 0.01 ETH -> USDT0, quoted by the live site.
const alice = await fresh(1);
const q = await (
  await fetch(
    `${SITE}/api/lifi/quote?fromChain=${INK}&toChain=${INK}&fromToken=0x0000000000000000000000000000000000000000&toToken=${USDT0}&fromAmount=${parseEther("0.01")}&fromAddress=${alice}&slippage=0.01`,
  )
).json();
if (!q.transactionRequest) throw new Error(`no quote: ${JSON.stringify(q).slice(0, 200)}`);
await send(alice, q.transactionRequest.to, q.transactionRequest.data, BigInt(q.transactionRequest.value));
console.log(`LI.FI swap sent from ${alice}`);

// ---- 2. Harbour on the fork.
const dep = "deployments/local-57073-points.json";
const forge = spawnSync(
  FORGE,
  ["script", "script/Deploy.s.sol:Deploy", "--rpc-url", RPC, "--private-key", DEPLOYER_KEY, "--broadcast", "--slow", "-q"],
  {
    cwd: CONTRACTS,
    encoding: "utf8",
    env: {
      ...process.env,
      SQUID_ATTRIBUTES_JSON: "attributes/draft.json",
      SQUID_DEPLOYMENT_JSON: dep,
      SQUID_LAUNCH: "true",
      SQUID_FIRST_TIDE_DELAY: "0",
      SQUID_TIDE_INTERVAL: "600",
      SQUID_MIN_TIDE_WETH: "1000000000000000",
      SQUID_MIN_DONATION_WETH: "1000000000000000",
    },
  },
);
if (forge.status !== 0) throw new Error(`deploy failed:\n${forge.stdout}\n${forge.stderr}`.slice(-3000));
const d = JSON.parse(readFileSync(new URL(dep, CONTRACTS), "utf8"));
console.log(`Harbour deployed: captain ${d.captain}`);

const routerAbi = parseAbi(["function buyExactEth(uint256 minCaptainOut, address recipient, uint256 deadline) payable returns (uint256)"]);
const buy = async (who, eth) =>
  send(who, d.router, encodeFunctionData({ abi: routerAbi, functionName: "buyExactEth", args: [1n, who, BigInt((await now()) + 600)] }), parseEther(String(eth)));

const carol = await fresh(5);
await buy(carol, 0.01); // launch window: 90% fee
await send(DEPLOYER, d.hook, encodeFunctionData({ abi: parseAbi(["function finalizeLaunchFees()"]), functionName: "finalizeLaunchFees" }));
const bob = await fresh(5);
await buy(bob, 0.2); // 3%, not boosted
const ids = await rpc("eth_call", [
  { to: d.captain, data: encodeFunctionData({ abi: parseAbi(["function ownedIds(address) view returns (uint256[])"]), functionName: "ownedIds", args: [bob] }) },
  "latest",
]);
const firstId = BigInt(`0x${ids.slice(2 + 128, 2 + 192)}`);
await send(bob, d.captain, encodeFunctionData({ abi: parseAbi(["function anchor(uint256)"]), functionName: "anchor", args: [firstId] }));
await buy(bob, 0.1); // boosted
console.log(`Harbour trades done; bob anchored captain #${firstId}`);

// ---- 3. Index and score.
const db = localD1();
await migrate(db);
const cfg = configFromEnv({
  FEE_WALLET,
  CHAINS: String(INK),
  RPC_57073: RPC,
  CONFIRMATIONS_57073: "0",
  SEASON0_START: String(season0Start),
  HOOK: d.hook,
  CAPTAIN: d.captain,
  MIRROR: d.mirror,
  SUBREQUEST_BUDGET: "500",
});
const report = await runIndexer(db, cfg, { startBlocks: { [INK]: startBlock }, now: await now() });
console.log("indexer:", JSON.stringify(report));
await computeAll(db, cfg, (await now()) + 60);

const fees = (await db.prepare("SELECT * FROM fees ORDER BY block, log_index").all()).results;
const scores = (await db.prepare("SELECT * FROM scores").all()).results;
const s1 = Number((await db.prepare("SELECT value FROM meta WHERE key = 'season1_start'").first())?.value);
const eth = (await db.prepare("SELECT usd FROM prices WHERE token = ?").bind("0x4200000000000000000000000000000000000006").first())?.usd;
const ethNative = (await db.prepare("SELECT usd FROM prices WHERE token = ?").bind("0x0000000000000000000000000000000000000000").first())?.usd;
console.log(`ETH price used: $${ethNative ?? eth}`);
for (const s of scores) console.log(`  season ${s.season} ${s.wallet}: total ${s.total.toFixed(1)} (trade ${s.trade.toFixed(1)}, crew ${s.crew.toFixed(1)}), fees $${s.fees.toFixed(3)} [swap ${s.swap.toFixed(3)} harbour ${s.harbour.toFixed(3)}]`);

const row = (season, w) => scores.find((s) => s.season === season && s.wallet === w);
const near = (a, b, tol = 0.02) => Math.abs(a - b) <= tol * Math.max(Math.abs(b), 1e-9);

const lifi = fees.find((f) => f.kind === "lifi");
check(!!lifi && lifi.payer === alice, "the LI.FI fee is found and credited to the signer");
check(!!lifi && lifi.feature === "swap", "it is labelled a swap");
const a = row(0, alice);
check(!!a && near(a.swap, 0.01 * 0.0025 * ethNative), `alice's counted fee is 0.25% of 0.01 ETH ($${a?.swap.toFixed(4)})`);
check(!!a && near(a.total, a.swap * 100), "alice earns 100 points per $1 of fee, in Season 0");
check(s1 > 0 && fees.every((f) => f.kind !== "harbour" || f.time >= s1), "the Harbour launch started Season 1");

const hb = fees.filter((f) => f.kind === "harbour");
check(hb.length === 3, `3 Harbour fees indexed (${hb.length})`);
const c = row(1, carol);
check(!!c && near(c.harbour, 0.01 * 0.0105 * eth, 0.05), `carol's 90% launch fee counts only 1.05% of her 0.01 ETH ($${c?.harbour.toFixed(4)})`);
const b = row(1, bob);
const bobBoosted = 0.2 * 0.0105 * eth * 100 + 0.1 * 0.0105 * eth * 100 * 1.2;
check(!!b && near(b.trade, bobBoosted, 0.05), `bob's second buy is boosted x1.2 (trade ${b?.trade.toFixed(1)} vs ${bobBoosted.toFixed(1)})`);
const tradeAll = scores.filter((s) => s.season === 1).reduce((x, s) => x + s.trade, 0);
check(!!b && near(b.crew, tradeAll * 0.5), "bob's anchored captain takes the whole crew pool (the only one counted)");
check(scores.every((s) => s.pending > 0), "everything is still pending (under 24 hours old)");
