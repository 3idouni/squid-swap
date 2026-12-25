"use client";

import { useAccount } from "wagmi";
import { safe } from "@wagmi/connectors";
import type SafeAppsSDK from "@safe-global/safe-apps-sdk";
import type { Address, Hash, Hex } from "viem";
import { isLocal } from "./network";

/// The site as a Safe App: opened inside app.safe.global (Apps → My custom
/// apps → add this site's URL), the connected account is the Safe itself, and
/// every transaction becomes a Safe transaction for the owners to sign.
///
/// Only the official Safe interface may talk to the site. The local build also
/// accepts a localhost parent, so a test frame can stand in for the Safe.
const allowedDomains = isLocal
  ? [/^https:\/\/app\.safe\.global$/, /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/]
  : [/^https:\/\/app\.safe\.global$/];

export const safeConnector = safe({
  allowedDomains,
  // wagmi waits 10 ms for the Safe to answer, which a busy Safe tab misses.
  unstable_getInfoTimeout: 1_000,
});

export const inSafeFrame = () => typeof window !== "undefined" && window.parent !== window;

export function useIsSafe(): boolean {
  return useAccount().connector?.id === "safe";
}

let sdk: Promise<SafeAppsSDK> | undefined;
function getSdk(): Promise<SafeAppsSDK> {
  sdk ??= import("@safe-global/safe-apps-sdk").then(({ default: SDK }) => new SDK({ allowedDomains }));
  return sdk;
}

/// Several calls as one Safe transaction (MultiSend), so the owners sign once
/// and, for a swap, no approval is left behind if it fails. Returns the
/// safeTxHash.
export async function sendSafeBatch(txs: { to: Address; data: Hex; value?: bigint }[]): Promise<Hash> {
  const s = await getSdk();
  const { safeTxHash } = await s.txs.send({
    txs: txs.map((t) => ({ to: t.to, data: t.data, value: (t.value ?? 0n).toString() })),
  });
  return safeTxHash as Hash;
}

const POLL_MS = 4_000;

/// A Safe answers a transaction with its safeTxHash, which is not on-chain.
/// Wait until the owners have signed and someone executed it, then return the
/// real transaction hash. With more than one signature required this can take
/// hours; the caller shows that it is queued meanwhile.
export async function waitForSafeExecution(safeTxHash: Hash): Promise<Hash> {
  const s = await getSdk();
  for (;;) {
    try {
      const tx = await s.txs.getBySafeTxHash(safeTxHash);
      if (tx.txStatus === "CANCELLED") throw new Error("The Safe transaction was cancelled.");
      if (tx.txStatus === "FAILED") throw new Error("The Safe transaction failed.");
      if (tx.txHash) return tx.txHash as Hash;
    } catch (e) {
      // The Safe's backend indexes a new transaction after a few seconds and
      // answers "not found" until then.
      if (e instanceof Error && /cancelled|failed/i.test(e.message)) throw e;
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}
