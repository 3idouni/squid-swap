"use client";

import type { TxState } from "@/lib/useTx";
import { explorerTx } from "@/lib/network";
import { MiniKraken } from "./tx/Kraken";

/// The compact transaction strip used by smaller actions (approvals,
/// anchoring, tides, claims…): the same states as the full stage, with the
/// hash and explorer link as soon as there is one.
export function TxStatus({ state, doneText = "Done." }: { state: TxState; doneText?: string }) {
  if (state.status === "idle") return null;
  const hash = state.status === "pending" || state.status === "done" ? state.hash : undefined;
  const link = hash ? explorerTx(hash) : null;
  const mood = state.status === "done" ? "ok" : state.status === "error" ? "error" : "busy";
  const title =
    state.status === "signing"
      ? "Confirm in your wallet"
      : state.status === "queued"
        ? "Queued in the Safe"
        : state.status === "pending"
          ? "Confirming on-chain"
          : state.status === "done"
            ? doneText
            : "Transaction failed";
  const body =
    state.status === "queued"
      ? "It goes through once enough owners sign and it is executed."
      : state.status === "error"
        ? state.message
        : state.status === "pending"
          ? "Submitted. Waiting for the network."
          : null;
  return (
    <div className={`txstrip ${state.status === "done" ? "txstrip-done" : state.status === "error" ? "txstrip-error" : ""}`} role="status" aria-live="polite">
      <MiniKraken mood={mood} />
      <div className="txstrip-body">
        <strong className={state.status === "error" ? "text-danger" : state.status === "done" ? "text-ok" : undefined}>{title}</strong>
        {body && <span className="muted">{body}</span>}
      </div>
      {state.status !== "done" && state.status !== "error" && <span className="spin" aria-hidden />}
      {link && (
        <a href={link} target="_blank" rel="noreferrer" className="small">
          View ↗
        </a>
      )}
    </div>
  );
}
