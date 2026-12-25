"use client";

import { useBlock, useReadContracts } from "wagmi";
import { captainAbi, hookAbi, plunderAbi, tideAbi } from "@/abi";
import type { Deployment } from "./network";

/// Tide gating as the Tide checks it, against the chain's clock. The keeper
/// (or owner) opens stock tides once due; anyone may open an emergency tide
/// paid in WETH once one has been due for KEEPER_GRACE (7 days). No tide
/// opens while no captain is anchored.
export function useTide(d: Deployment) {
  const block = useBlock({ query: { refetchInterval: 6_000 } });
  const { data } = useReadContracts({
    contracts: [
      { address: d.hook, abi: hookAbi, functionName: "plunderPot" },
      { address: d.hook, abi: hookAbi, functionName: "lpPot" },
      { address: d.hook, abi: hookAbi, functionName: "donationPot" },
      { address: d.tide, abi: tideAbi, functionName: "minTideWeth" },
      { address: d.tide, abi: tideAbi, functionName: "maxTideWeth" },
      { address: d.tide, abi: tideAbi, functionName: "minTideInterval" },
      { address: d.tide, abi: tideAbi, functionName: "firstTideDelay" },
      { address: d.tide, abi: tideAbi, functionName: "lastTideAt" },
      { address: d.tide, abi: tideAbi, functionName: "tideNumber" },
      { address: d.tide, abi: tideAbi, functionName: "totalTided" },
      { address: d.tide, abi: tideAbi, functionName: "minDonationWeth" },
      { address: d.tide, abi: tideAbi, functionName: "totalDonated" },
      { address: d.captain, abi: captainAbi, functionName: "launchedAt" },
      { address: d.tide, abi: tideAbi, functionName: "keeper" },
      { address: d.tide, abi: tideAbi, functionName: "owner" },
      { address: d.tide, abi: tideAbi, functionName: "KEEPER_GRACE" },
      { address: d.plunder, abi: plunderAbi, functionName: "totalWeight" },
      { address: d.tide, abi: tideAbi, functionName: "carried" },
    ],
    allowFailure: false,
  });
  if (!data) return { loaded: false as const };
  const [
    plunderPot,
    lpPot,
    donationPot,
    minTide,
    maxTide,
    interval,
    firstDelay,
    lastTideAt,
    tideNumber,
    totalTided,
    minDonation,
    totalDonated,
    launchedAt,
    keeper,
    owner,
    grace,
    anchoredWeight,
    carried,
  ] = data;
  const now = block.data?.timestamp ?? BigInt(Math.floor(Date.now() / 1000));
  const opensAt = launchedAt === 0n ? 0n : [launchedAt + firstDelay, lastTideAt + interval].reduce((a, b) => (a > b ? a : b));
  const nextAmount = plunderPot < minTide ? 0n : ((plunderPot / minTide) * minTide > maxTide ? maxTide : (plunderPot / minTide) * minTide);
  let tideBlocker: string | null = null;
  if (launchedAt === 0n) tideBlocker = "Not launched yet.";
  else if (now < opensAt) tideBlocker = "wait";
  else if (anchoredWeight === 0n) tideBlocker = "No captain is anchored yet.";
  else if (plunderPot < minTide) tideBlocker = "pot";
  return {
    loaded: true as const,
    now,
    plunderPot,
    lpPot,
    donationPot,
    minTide,
    maxTide,
    interval,
    lastTideAt,
    tideNumber,
    totalTided,
    minDonation,
    totalDonated,
    opensAt,
    nextAmount,
    tideBlocker,
    canDonate: donationPot >= minDonation && donationPot > 0n,
    keeper,
    owner,
    grace,
    /// WETH waiting in the Tide for the next stock tide (missed swaps).
    carried,
    /// Anyone may open an emergency (WETH) tide from this time.
    fallbackAt: opensAt === 0n ? 0n : opensAt + grace,
  };
}
