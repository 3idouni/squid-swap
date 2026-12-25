"use client";

import { useState } from "react";
import { BaseError, ContractFunctionRevertedError, decodeErrorResult, parseAbi, type Abi, type Address, type Hash, type Hex } from "viem";
import { useAccount, usePublicClient, useWriteContract } from "wagmi";
import { useQueryClient } from "@tanstack/react-query";
import { useIsSafe, waitForSafeExecution } from "./safe";

export type TxState =
  | { status: "idle" }
  | { status: "signing" }
  /// Proposed in the Safe, waiting for the owners to sign and execute it.
  | { status: "queued" }
  | { status: "pending"; hash: Hash }
  | { status: "done"; hash: Hash }
  | { status: "error"; message: string };

/// Contract errors a user can actually hit, in plain words.
const FRIENDLY: Record<string, string> = {
  LaunchTransferRestricted: "Your wallet is marked for an hour after a launch-window buy. Try again when the mark expires.",
  ContractPaused: "Trading is paused (an emergency pause ends on its own within 24 h).",
  TransfersAreLocked: "Captains are not launched yet.",
  DeadlineExpired: "The transaction took too long. Try again.",
  SettlementExceeded: "The price moved more than your slippage allows. Try again.",
  SlippageExceeded: "The price moved more than your slippage allows. Try again.",
  ExactOutputUnavailable: "Buying an exact number of captains is unavailable while the launch fee is on.",
  AlreadyAnchored: "That captain is already anchored.",
  NotCaptainOwner: "You no longer own that captain.",
  InsufficientBalance: "Not enough tokens in this wallet.",
  NothingToRelease: "Nothing to release yet.",
  TideTooSoon: "A tide ran recently; the next one opens after the interval.",
  InsufficientPot: "Not enough fees collected yet for this batch.",
  TooEarlyAfterLaunch: "The first tide opens 8 h after launch.",
  NotIdOwner: "You don't own that captain.",
  NotAnchoredId: "Only anchored captains earn rewards.",
  BlacklistedAccount: "This wallet is blocked.",
  NotOwner: "Only the owner can do this.",
  NotKeeper: "Only the team's tide keeper opens stock tides. If a tide is 7 days overdue, anyone can open one paid in ETH.",
  NothingAnchored: "No captain is anchored yet, so no tide can open.",
  Expired: "The transaction took too long. Try again.",
  // Launchpad
  NotApproved: "This launch is not approved, or its approval has ended.",
  EarlyBuyLimit: "In the first 10 minutes a wallet can buy at most 1% of the collection.",
  UseRouterAtLaunch: "In the first 10 minutes this collection can only be bought here.",
  PartialFill: "The pool cannot fill this amount.",
  InvalidAmount: "That amount is too small to trade.",
  NotNftOwner: "You no longer own that NFT.",
  DrawPending: "This NFT's artwork is still being drawn. Try again in a minute.",
  InsufficientFee: "The fee went up a little. Try again.",
  NothingToClaim: "Nothing to claim yet.",
  TooEarly: "A draw can be asked for again one day after the last request.",
  NothingToRetry: "That draw has already arrived.",
  Paused: "New launches are paused (24 hours at most). Existing collections keep trading.",
  WrongLaunchFee: "The launch fee has changed. Check it and try again.",
  ReservedSymbol: "That ticker is reserved. Pick another one.",
  InvalidName: "That name is not allowed.",
  InvalidSymbol: "That ticker is not allowed.",
  InvalidBaseURI: "The artwork folder must look like ipfs://…/",
  InvalidTiers: "Check the rarity tiers.",
  InvalidStartPrice: "The start price is outside the allowed range.",
  InvalidRoyalty: "The royalty is above 5%.",
};

/// Errors that reach us from a contract behind the one we called, so its ABI
/// does not name them. Uniswap also wraps a hook's error in its own.
const INNER = parseAbi([
  "error WrappedError(address target, bytes4 selector, bytes reason, bytes details)",
  "error EarlyBuyLimit()",
  "error UseRouterAtLaunch()",
  "error PartialFill()",
  "error DrawPending()",
  "error InsufficientFee()",
  "error SlippageExceeded()",
]);

function innerError(raw: Hex | undefined): string | undefined {
  if (!raw || raw === "0x") return undefined;
  try {
    const e = decodeErrorResult({ abi: INNER, data: raw });
    return e.errorName === "WrappedError" ? innerError(e.args[2]) : e.errorName;
  } catch {
    return undefined;
  }
}

/// 20 minutes past the chain clock (or the local clock, whichever is later),
/// so a wallet whose computer clock runs behind does not send an expired
/// deadline.
export async function deadline(client: { getBlock: () => Promise<{ timestamp: bigint }> } | undefined): Promise<bigint> {
  const local = BigInt(Math.floor(Date.now() / 1000));
  const chainNow = await client?.getBlock().then((b) => b.timestamp).catch(() => local);
  return (chainNow && chainNow > local ? chainNow : local) + 20n * 60n;
}

export function describeError(e: unknown): string {
  if (e instanceof BaseError) {
    const revert = e.walk((err) => err instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName ?? innerError(revert.raw);
      if (name && FRIENDLY[name]) return FRIENDLY[name];
      if (name) return `Reverted: ${name}`;
      if (revert.reason) return revert.reason;
    }
    if (e.shortMessage.includes("User rejected") || e.shortMessage.includes("denied")) return "Cancelled in the wallet.";
    return e.shortMessage;
  }
  return e instanceof Error ? e.message : String(e);
}

/// Loosely typed: wagmi's per-function typing does not survive a generic
/// wrapper. viem still encodes against the ABI and throws on a wrong name or
/// arguments before anything is signed.
type WriteParams = { address: Address; abi: Abi; functionName: string; args?: readonly unknown[]; value?: bigint };

export function useTx(onConfirmed?: () => void) {
  const { writeContractAsync } = useWriteContract();
  const client = usePublicClient();
  const { address } = useAccount();
  const isSafe = useIsSafe();
  const queryClient = useQueryClient();
  const [state, setState] = useState<TxState>({ status: "idle" });

  async function send(params: WriteParams): Promise<boolean> {
    setState({ status: "signing" });
    try {
      // Captain draws are random, so gas can differ between the estimate and
      // the block: a tight estimate made large buys fail. Add 30%.
      const estimate = await client!.estimateContractGas({ ...params, account: address } as never);
      // A Safe takes gas as its own safeTxGas and estimates the rest itself.
      const sent = await writeContractAsync({ ...params, ...(isSafe ? {} : { gas: (estimate * 13n) / 10n }) } as never);
      let hash = sent;
      if (isSafe) {
        setState({ status: "queued" });
        hash = await waitForSafeExecution(sent);
      }
      setState({ status: "pending", hash });
      const receipt = await client!.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") {
        setState({ status: "error", message: "The transaction reverted." });
        return false;
      }
      setState({ status: "done", hash });
      await queryClient.invalidateQueries();
      onConfirmed?.();
      return true;
    } catch (e) {
      setState({ status: "error", message: describeError(e) });
      return false;
    }
  }

  const busy = state.status === "signing" || state.status === "queued" || state.status === "pending";
  return { state, send, busy, reset: () => setState({ status: "idle" }) };
}
