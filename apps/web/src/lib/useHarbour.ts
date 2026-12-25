"use client";

import { zeroAddress, type Address } from "viem";
import { useAccount, useReadContracts } from "wagmi";
import { captainAbi, hookAbi } from "@/abi";
import type { Deployment } from "./network";

/// Launch, pause and fee state shared by every page, for the connected account.
export function useHarbourState(d: Deployment) {
  const { address } = useAccount();
  const who: Address = address ?? zeroAddress;
  const { data, isLoading } = useReadContracts({
    contracts: [
      { address: d.captain, abi: captainAbi, functionName: "isLaunched" },
      { address: d.captain, abi: captainAbi, functionName: "launchedAt" },
      { address: d.captain, abi: captainAbi, functionName: "paused" },
      { address: d.hook, abi: hookAbi, functionName: "paused" },
      { address: d.hook, abi: hookAbi, functionName: "launchWindowOpen" },
      { address: d.hook, abi: hookAbi, functionName: "currentFeeBps", args: [who] },
      { address: d.hook, abi: hookAbi, functionName: "markedTimeRemaining", args: [who] },
      { address: d.captain, abi: captainAbi, functionName: "owner" },
      { address: d.hook, abi: hookAbi, functionName: "keeper" },
      // Inkysquad presale (DECISIONS 12): the buy fee is the floor while
      // a snapshot holder has allowance left in the launch window.
      { address: d.hook, abi: hookAbi, functionName: "buyFeeBps", args: [who] },
      { address: d.hook, abi: hookAbi, functionName: "presaleAllowance", args: [who] },
      { address: d.hook, abi: hookAbi, functionName: "presaleRemaining", args: [who] },
    ],
    allowFailure: false,
  });
  const [
    launched,
    launchedAt,
    tokenPaused,
    hookPaused,
    launchWindowOpen,
    feeBps,
    markedFor,
    owner,
    keeper,
    buyFeeBps,
    presaleAllowance,
    presaleRemaining,
  ] = data ?? [];
  return {
    isLoading,
    launched,
    launchedAt,
    paused: tokenPaused || hookPaused,
    launchWindowOpen,
    feeBps,
    buyFeeBps,
    presaleAllowance,
    presaleRemaining,
    markedFor,
    owner,
    keeper,
    account: address,
  };
}
