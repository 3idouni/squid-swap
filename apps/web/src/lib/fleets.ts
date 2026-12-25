"use client";

import { encodeAbiParameters, keccak256, parseAbi, type Address, type Hex } from "viem";
import { useReadContract, useReadContracts } from "wagmi";
import { plunderAbi, tideAbi } from "@/abi";
import type { Deployment } from "./network";

/// Captain stock fleets (FLEETS.md). Every regular captain's fleet is a
/// trait (1..4); fleetTokens[0] is WETH, used only by an emergency tide, and
/// has no captains. The others are the stocks Plunder was deployed with. Everything here is
/// read from the chain; this table only adds display names for the
/// production fleets (Quotrons' ETH/xStock pools on Calamari).
export const KNOWN: Record<string, { ticker: string; symbol: string; name: string }> = {
  "0xabec6aeab037b77c09a2a99264f9c81a35b02649": { ticker: "ANT", symbol: "wANTx", name: "ANT" },
  "0x943bf64d566c32a2bcd41ac92fb63c111cc9de8f": { ticker: "AAPL", symbol: "wAAPLx", name: "Apple" },
  "0x459d3ae62b86cc6125e06260dddfd3afed24a877": { ticker: "GME", symbol: "wGMEx", name: "GameStop" },
  "0x9ed51b856159c7cf26c1ece673abd248f21bcc9e": { ticker: "RDDT", symbol: "wRDDTx", name: "Reddit" },
};

export type FleetInfo = {
  idx: number;
  token: Address;
  ticker: string;
  symbol: string;
  name: string;
  /// Total rank weight of the captains in it.
  weight: bigint;
  /// Stock per ETH at the pool's current price (1 for WETH, index 0), as a
  /// float for display and quoting. Undefined until read.
  perEth?: number;
};

const pmAbi = parseAbi(["function extsload(bytes32 slot) view returns (bytes32)"]);
const erc20Symbol = parseAbi(["function symbol() view returns (string)"]);
/// v4-core StateLibrary.POOLS_SLOT.
const POOLS_SLOT = 6n;

type Key = { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address };

function poolStateSlot(key: Key): Hex {
  const id = keccak256(
    encodeAbiParameters(
      [{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }],
      [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks],
    ),
  );
  return keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [id, POOLS_SLOT]));
}

/// currency1 per currency0 from slot0's sqrtPriceX96 (both 18 decimals here).
function priceFromSlot0(word: Hex): number | undefined {
  const sqrtP = BigInt(word) & ((1n << 160n) - 1n);
  if (sqrtP === 0n) return undefined;
  const s = Number(sqrtP) / 2 ** 96;
  return s * s;
}

export function useFleets(d: Deployment) {
  const count = useReadContract({ address: d.plunder, abi: plunderAbi, functionName: "fleetCount" });
  const n = count.data === undefined ? 0 : Number(count.data);
  const idxs = Array.from({ length: n }, (_, i) => i);

  const base = useReadContracts({
    contracts: [
      ...idxs.map((i) => ({ address: d.plunder, abi: plunderAbi, functionName: "fleetTokens" as const, args: [BigInt(i)] as const })),
      ...idxs.map((i) => ({ address: d.plunder, abi: plunderAbi, functionName: "fleets" as const, args: [BigInt(i)] as const })),
      ...idxs.slice(1).map((i) => ({ address: d.tide, abi: tideAbi, functionName: "fleetKey" as const, args: [BigInt(i)] as const })),
      { address: d.tide, abi: tideAbi, functionName: "fleetPoolManager" as const },
    ],
    query: { enabled: n > 0, refetchInterval: 30_000 },
  });

  const r = base.data;
  const tokens = idxs.map((i) => r?.[i]?.result as Address | undefined);
  const weights = idxs.map((i) => (r?.[n + i]?.result as readonly [bigint, bigint, bigint] | undefined)?.[2]);
  const keys = idxs.slice(1).map((i) => r?.[2 * n + i - 1]?.result as Key | undefined);
  const fleetPm = r?.[3 * n - 1]?.result as Address | undefined;

  const unknown = tokens.map((t, i) => (i > 0 && t && !KNOWN[t.toLowerCase()] ? t : undefined));
  const symbols = useReadContracts({
    contracts: unknown.map((t) => ({ address: (t ?? d.plunder) as Address, abi: erc20Symbol, functionName: "symbol" as const })),
    query: { enabled: unknown.some(Boolean) },
  });

  const slots = useReadContracts({
    contracts: keys.map((k) => ({
      address: (fleetPm ?? d.plunder) as Address,
      abi: pmAbi,
      functionName: "extsload" as const,
      args: [k ? poolStateSlot(k) : ("0x" + "0".repeat(64)) as Hex] as const,
    })),
    query: { enabled: !!fleetPm && keys.every(Boolean) && keys.length > 0, refetchInterval: 15_000 },
  });

  const loaded = n > 0 && tokens.every(Boolean) && weights.every((w) => w !== undefined);
  const fleets: FleetInfo[] = loaded
    ? idxs.map((i) => {
        const token = tokens[i]!;
        if (i === 0) return { idx: 0, token, ticker: "ETH", symbol: "WETH", name: "Ether", weight: weights[0]!, perEth: 1 };
        const known = KNOWN[token.toLowerCase()];
        const sym = known?.symbol ?? (symbols.data?.[i]?.result as string | undefined) ?? `Fleet ${i}`;
        const word = slots.data?.[i - 1]?.result as Hex | undefined;
        return {
          idx: i,
          token,
          ticker: known?.ticker ?? sym.replace(/^w/, "").replace(/x$/, ""),
          symbol: sym,
          name: known?.name ?? sym,
          weight: weights[i]!,
          perEth: word ? priceFromSlot0(word) : undefined,
        };
      })
    : [];
  const totalWeight = fleets.reduce((s, f) => s + f.weight, 0n);
  return { loaded, fleets, totalWeight, refetch: base.refetch };
}

/// A fleet's share of the next tide's captain carve, in percent.
export function fleetSharePct(f: FleetInfo, totalWeight: bigint): number {
  if (totalWeight === 0n || f.idx === 0) return 0;
  return (Number(f.weight) / Number(totalWeight)) * 100;
}
