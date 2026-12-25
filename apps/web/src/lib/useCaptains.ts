"use client";

import { zeroAddress, type Address } from "viem";
import { useReadContract, useReadContracts } from "wagmi";
import { captainAbi, plunderAbi } from "@/abi";
import type { Deployment } from "./network";
import { fleetOf, rankOf, type Rank } from "./ranks";

/// fleet: the captain's stock fleet trait (Plunder.fleetTokens index), 0 for
/// a Legend; undefined while loading.
export type CaptainView = { id: bigint; anchored: boolean; rank: Rank | undefined; fleet?: number };

/// The account's adrift and anchored captains with their ranks.
export function useCaptains(d: Deployment, account: Address | undefined) {
  const who = account ?? zeroAddress;
  const enabled = !!account;
  const adrift = useReadContract({
    address: d.captain,
    abi: captainAbi,
    functionName: "adriftOwned",
    args: [who],
    query: { enabled },
  });
  const anchored = useReadContract({
    address: d.captain,
    abi: captainAbi,
    functionName: "anchoredOwned",
    args: [who],
    query: { enabled },
  });
  const ids = [...(anchored.data ?? []), ...(adrift.data ?? [])];
  const attrs = useReadContracts({
    contracts: ids.map((id) => ({
      address: d.plunder,
      abi: plunderAbi,
      functionName: "attributesOf" as const,
      args: [id] as const,
    })),
    query: { enabled: ids.length > 0, refetchInterval: false, staleTime: Infinity },
  });
  const anchoredSet = new Set((anchored.data ?? []).map(String));
  const captains: CaptainView[] = ids.map((id, i) => {
    const r = attrs.data?.[i];
    const ok = r?.status === "success";
    const rank = ok ? rankOf(Number(r.result[0]), Number(r.result[1])) : undefined;
    return { id, anchored: anchoredSet.has(String(id)), rank, fleet: ok ? fleetOf(Number(r.result[0])) : undefined };
  });
  return {
    loading: adrift.isLoading || anchored.isLoading,
    adrift: captains.filter((c) => !c.anchored),
    anchored: captains.filter((c) => c.anchored),
  };
}
