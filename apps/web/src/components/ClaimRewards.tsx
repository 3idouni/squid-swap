"use client";

import { useState } from "react";
import type { Hash } from "viem";
import { useWriteContract, usePublicClient } from "wagmi";
import { useQueryClient } from "@tanstack/react-query";
import { plunderAbi } from "@/abi";
import { chain, explorerTx, type Deployment } from "@/lib/network";
import { describeError } from "@/lib/useTx";
import { TxStage } from "@/components/tx/TxStage";
import { useIsSafe, waitForSafeExecution } from "@/lib/safe";
import { fmt } from "@/lib/format";

type Status =
  | { kind: "idle" }
  | { kind: "signing" }
  | { kind: "queued" }
  | { kind: "pending"; hash?: Hash }
  | { kind: "done"; text: string; hash?: Hash }
  | { kind: "error"; text: string };

/// The Plunder claim. Rewards are paid in stock only (owner, 2026-12-15):
/// each captain's fleet stock, a basket of every stock for Legends, exactly
/// as Plunder holds it. No conversion, no LI.FI, no Squid fee. WETH appears
/// only after an emergency tide (no keeper tide for 7 days); the same claim
/// pays it. A stock that cannot move right now (paused or refused by its
/// issuer) stays owed and the rest still pays.
export function ClaimRewards({
  d,
  ids,
  owed,
}: {
  d: Deployment;
  ids: bigint[];
  /// What the claim pays, per token, already summed over `ids`.
  owed: { symbol: string; amount: bigint }[];
}) {
  const client = usePublicClient({ chainId: d.chainId });
  const queryClient = useQueryClient();
  const isSafe = useIsSafe();
  const { writeContractAsync } = useWriteContract();
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  const paying = owed.filter((o) => o.amount > 0n);
  const busy = status.kind === "signing" || status.kind === "queued" || status.kind === "pending";
  const list = paying.map((o) => `${fmt(o.amount, 6)} ${o.symbol}`).join(" + ");

  async function claim() {
    try {
      setStatus({ kind: "signing" });
      let hash = await writeContractAsync({ address: d.plunder, abi: plunderAbi, functionName: "claim", args: [ids] });
      if (isSafe) {
        setStatus({ kind: "queued" });
        hash = await waitForSafeExecution(hash);
      }
      setStatus({ kind: "pending", hash });
      const receipt = await client!.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error("The claim reverted.");
      setStatus({ kind: "done", text: `Claimed ${list}. It is in your wallet.`, hash });
      await queryClient.invalidateQueries();
    } catch (e) {
      setStatus({ kind: "error", text: describeError(e) });
    }
  }

  return (
    <div className="stack">
      <button className="btn btn-primary btn-block" disabled={paying.length === 0 || busy} onClick={claim}>
        {busy ? "Working…" : paying.length === 0 ? "Nothing to claim yet" : `Claim ${list}`}
      </button>
      <ClaimStatus s={status} />
      <p className="small muted">
        Paid as wrapped xStocks, tokens that track the share price. Not a dividend, and not offered to US persons or in every
        country: check yours first. If a stock&apos;s issuer has paused transfers, that stock stays owed and the rest is paid.
      </p>
    </div>
  );
}

/// The claim's progress on the Kraken stage: the real states (wallet, Safe
/// queue, receipt), shown where the holder is looking.
function ClaimStatus({ s }: { s: Status }) {
  if (s.kind === "idle") return null;
  const phase = s.kind === "signing" ? "sign" : s.kind === "queued" ? "queued" : s.kind === "pending" ? "confirm" : s.kind === "done" ? "success" : "error";
  const hash = s.kind === "pending" || s.kind === "done" ? s.hash : undefined;
  return (
    <div style={{ marginTop: 14 }}>
      <TxStage
        phase={phase}
        action="Claim"
        network={chain.name}
        viaSafe={s.kind === "queued"}
        from={{ symbol: "LOOT" }}
        to={{ symbol: "YOU" }}
        summary={s.kind === "signing" ? "Confirm the claim in your wallet." : s.kind === "pending" ? "Waiting for the claim." : s.kind === "done" ? s.text : undefined}
        error={s.kind === "error" ? s.text : undefined}
        hash={hash}
        explorerUrl={hash ? explorerTx(hash) : null}
      />
    </div>
  );
}
