"use client";

import { useState } from "react";
import { encodeAbiParameters, encodeFunctionData, formatEther, keccak256, parseEther, type Address, type Hex } from "viem";
import { useAccount, useReadContract, useReadContracts } from "wagmi";
import { hookAbi, lpVaultAbi } from "@/abi";
import type { Deployment } from "@/lib/network";
import { useTx } from "@/lib/useTx";
import { fmt, shortAddress } from "@/lib/format";
import { captainPriceAtTick, decodeSlot0, liquidityForWeth, wethOnlyRange } from "@/lib/lpRange";
import { TxStatus } from "@/components/TxStatus";

/// v4's PoolManager exposes its storage through extsload; pool state lives
/// at keccak256(poolId, 6) and its first word is slot0 (StateLibrary).
const extsloadAbi = [
  {
    type: "function",
    name: "extsload",
    stateMutability: "view",
    inputs: [{ name: "slot", type: "bytes32" }],
    outputs: [{ name: "", type: "bytes32" }],
  },
] as const;
const POOLS_SLOT = 6n;

/// Owner decision 2026-11-30: by default each locked range reaches down to
/// half of CAPTAIN's current WETH price. Editable per compound.
const DEFAULT_DROP_PCT = 50;
/// The pool rounds the WETH it takes up by a wei or two; aim just under the cap.
const ROUNDING_WEI = 10n;
/// A Safe may take a while to collect signatures; the range stays WETH-only
/// unless the price falls into it first, in which case the call reverts.
const DEADLINE_SECONDS = 24 * 3600;

function price(n: number): string {
  if (!Number.isFinite(n) || n === 0) return "…";
  return n < 0.0001 ? n.toExponential(3) : n.toLocaleString("en-US", { maximumSignificantDigits: 5 });
}

/// The LP vault's compound(): pulls the hook's LP pot and locks it forever as
/// a WETH-only range just below CAPTAIN's price. Only the vault's executor
/// (the owner at deploy) may call it.
export function LpCompound({ d }: { d: Deployment }) {
  const { address } = useAccount();
  const tx = useTx();
  const [dropPct, setDropPct] = useState(String(DEFAULT_DROP_PCT));
  const [amountText, setAmountText] = useState("");
  const [copied, setCopied] = useState(false);

  const reads = useReadContracts({
    contracts: [
      { address: d.lpVault, abi: lpVaultAbi, functionName: "executor" },
      { address: d.lpVault, abi: lpVaultAbi, functionName: "paused" },
      { address: d.lpVault, abi: lpVaultAbi, functionName: "managedWeth" },
      { address: d.lpVault, abi: lpVaultAbi, functionName: "poolKey" },
      { address: d.lpVault, abi: lpVaultAbi, functionName: "poolId" },
      { address: d.lpVault, abi: lpVaultAbi, functionName: "wethIsCurrency0" },
      { address: d.hook, abi: hookAbi, functionName: "lpPot" },
    ],
    allowFailure: false,
  });
  const [executor, paused, managedWeth, poolKey, poolId, wethIsCurrency0, lpPot] = reads.data ?? [];
  const slot = poolId ? keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [poolId, POOLS_SLOT])) : undefined;
  const slot0 = useReadContract({
    address: d.poolManager,
    abi: extsloadAbi,
    functionName: "extsload",
    args: slot ? [slot] : undefined,
    query: { enabled: !!slot },
  });

  const available = lpPot !== undefined && managedWeth !== undefined ? lpPot + managedWeth : undefined;
  let amount: bigint | null = available ?? null;
  if (amountText.trim() !== "") {
    try {
      amount = parseEther(amountText.trim());
    } catch {
      amount = null;
    }
  }
  const drop = Number(dropPct) / 100;

  const tick = slot0.data ? decodeSlot0(BigInt(slot0.data)).tick : undefined;
  const spacing = poolKey ? Number(poolKey[3]) : undefined;
  let plan: { range: { tickLower: number; tickUpper: number }; liquidity: bigint; pull: bigint } | null = null;
  let problem: string | null = null;
  if (reads.isLoading || slot0.isLoading) problem = "Loading…";
  else if (reads.isError || slot0.isError || tick === undefined || spacing === undefined || wethIsCurrency0 === undefined)
    problem = "Could not read the vault or the pool.";
  else if (paused) problem = "The vault is paused.";
  else if (!(drop > 0 && drop < 1)) problem = "Pick a drop between 1% and 99%.";
  else if (amountText.trim() === "" && available !== undefined && available <= ROUNDING_WEI) problem = "Nothing to lock yet.";
  else if (amount === null || amount <= ROUNDING_WEI) problem = "Enter a WETH amount.";
  else if (available !== undefined && amount > available) problem = `At most ${formatEther(available)} WETH is available.`;
  else {
    const range = wethOnlyRange(tick, spacing, wethIsCurrency0, drop);
    const liquidity = liquidityForWeth(range, wethIsCurrency0, amount - ROUNDING_WEI);
    const pull = amount > managedWeth! ? amount - managedWeth! : 0n;
    if (liquidity <= 0n) problem = "Amount too small for this range.";
    else plan = { range, liquidity, pull };
  }

  const isExecutor = !!address && !!executor && address.toLowerCase() === executor.toLowerCase();

  function callArgs(deadline: bigint) {
    return [plan!.pull, plan!.range.tickLower, plan!.range.tickUpper, plan!.liquidity, amount!, deadline] as const;
  }

  async function send() {
    // Re-read the tick so the range is placed against the latest price.
    await slot0.refetch();
    if (!plan) return;
    const deadline = BigInt(Math.floor(Date.now() / 1000) + DEADLINE_SECONDS);
    await tx.send({ address: d.lpVault, abi: lpVaultAbi, functionName: "compound", args: callArgs(deadline) });
  }

  async function copy() {
    if (!plan) return;
    const deadline = BigInt(Math.floor(Date.now() / 1000) + DEADLINE_SECONDS);
    const data: Hex = encodeFunctionData({ abi: lpVaultAbi, functionName: "compound", args: callArgs(deadline) });
    await navigator.clipboard.writeText(JSON.stringify({ to: d.lpVault, value: "0", data }, null, 2));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  const nowPrice = tick !== undefined && wethIsCurrency0 !== undefined ? captainPriceAtTick(tick, wethIsCurrency0) : NaN;
  const edges = plan
    ? [captainPriceAtTick(plan.range.tickLower, wethIsCurrency0!), captainPriceAtTick(plan.range.tickUpper, wethIsCurrency0!)].sort(
        (a, b) => a - b,
      )
    : null;

  return (
    <div className="card" style={{ padding: 16 }}>
      <div className="row">
        <h3 style={{ margin: 0 }}>Lock LP (compound)</h3>
      </div>
      <p className="small muted" style={{ marginTop: 8 }}>
        Pulls the hook&apos;s LP pot into the vault and locks it forever as WETH-only liquidity just below CAPTAIN&apos;s
        price: it buys CAPTAIN if the price falls into the range. There is no way to withdraw it.
      </p>
      <dl className="kv">
        <dt>LP pot in the hook</dt>
        <dd>{fmt(lpPot, 6)} WETH</dd>
        <dt>Already in the vault</dt>
        <dd>{fmt(managedWeth, 6)} WETH</dd>
        <dt>CAPTAIN price now</dt>
        <dd>{price(nowPrice)} WETH</dd>
        <dt>Executor</dt>
        <dd>{executor ? shortAddress(executor as Address) : "…"}</dd>
      </dl>
      <div className="stack" style={{ marginTop: 12 }}>
        <label className="small">
          WETH to lock
          <input
            className="input"
            inputMode="decimal"
            placeholder={available !== undefined ? `${formatEther(available)} (all)` : ""}
            value={amountText}
            onChange={(e) => setAmountText(e.target.value)}
          />
        </label>
        <label className="small">
          Range reaches down to this much below the price (%)
          <input className="input" inputMode="numeric" value={dropPct} onChange={(e) => setDropPct(e.target.value)} />
        </label>
        {plan && edges && (
          <p className="small muted">
            Range {price(edges[0])} to {price(edges[1])} WETH per CAPTAIN (ticks {plan.range.tickLower} to{" "}
            {plan.range.tickUpper}).{" "}
            {plan.pull > 0n ? `Pulls ${formatEther(plan.pull)} WETH from the hook.` : "Uses WETH already in the vault."}
          </p>
        )}
        {problem && problem !== "Loading…" && <p className="small muted">{problem}</p>}
        <div className="row">
          <button
            className="btn btn-primary"
            disabled={!plan || !isExecutor || tx.busy}
            title={isExecutor ? undefined : "Connect the vault's executor, or copy this call into the Safe"}
            onClick={send}
          >
            {tx.busy ? "Locking…" : amount && plan ? `Lock ${fmt(amount, 6)} WETH` : "Lock"}
          </button>
          <button className="btn btn-small" disabled={!plan} onClick={copy}>
            {copied ? "Copied" : "Copy for Safe"}
          </button>
        </div>
        {!isExecutor && executor && (
          <p className="small muted">Only the executor ({shortAddress(executor as Address)}) can send this.</p>
        )}
        <TxStatus state={tx.state} doneText="Locked." />
      </div>
    </div>
  );
}
