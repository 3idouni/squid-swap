"use client";

import { useReadContracts } from "wagmi";
import { plunderAbi } from "@/abi";
import type { Deployment } from "./network";
import type { CaptainView } from "./useCaptains";
import { useFleets } from "./fleets";
import { fmt } from "./format";

/// What each anchored captain can claim right now, per fleet token
/// (Plunder.pendingAll): `owed[f]` in Plunder.fleetTokens(f). A regular
/// captain earns its fleet's stock; a Legend earns a basket of every stock.
/// owed[0] is WETH, only ever from an emergency tide (no keeper tide for 7
/// days). Plunder.claim pays all of it.
export function usePending(d: Deployment, anchored: CaptainView[]) {
  const { data } = useReadContracts({
    contracts: anchored.map((c) => ({ address: d.plunder, abi: plunderAbi, functionName: "pendingAll" as const, args: [c.id] as const })),
    query: { enabled: anchored.length > 0 },
  });
  return anchored.map((c, i) => {
    const r = data?.[i];
    if (!r || r.status !== "success") return { c, owed: undefined as bigint[] | undefined };
    return { c, owed: [...(r.result as readonly bigint[])] };
  });
}

/// Sum owed per fleet token across rows.
export function owedTotals(rows: { owed?: bigint[] }[], n: number): bigint[] {
  const t = Array.from({ length: n }, () => 0n);
  for (const r of rows) for (let f = 0; f < n; f++) t[f] += r.owed?.[f] ?? 0n;
  return t;
}

/// What a set of captains can claim, for display: per token ("0.12 wANTx"),
/// and valued in ETH at each pool's price now (undefined until known).
export function useClaimable(d: Deployment, rows: { owed?: bigint[] }[]) {
  const { fleets, loaded } = useFleets(d);
  const known = loaded && rows.every((r) => r.owed !== undefined);
  const totals = owedTotals(rows, fleets.length);
  const parts = fleets.map((f) => ({ symbol: f.symbol, amount: totals[f.idx] ?? 0n })).filter((p) => p.amount > 0n);
  let eth: bigint | undefined = known ? 0n : undefined;
  for (const f of fleets) {
    const amount = totals[f.idx] ?? 0n;
    if (amount === 0n || eth === undefined) continue;
    if (f.idx === 0) eth += amount;
    else if (f.perEth) eth += BigInt(Math.floor(Number(amount) / f.perEth));
    else eth = undefined;
  }
  const text = parts.length ? parts.map((p) => `${fmt(p.amount, 6)} ${p.symbol}`).join(" + ") : "nothing";
  return { known, parts, eth, text, symbols: fleets.map((f) => f.symbol) };
}
