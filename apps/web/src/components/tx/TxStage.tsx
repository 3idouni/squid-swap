"use client";

import type { ReactNode } from "react";
import type { Hash } from "viem";
import { Kraken, type Coin, type KrakenPhase } from "./Kraken";

/// One vocabulary for every transaction on the site, mapped from the real
/// wallet / chain state by each caller. Never set "success" before the
/// receipt says so: the stage only shows what the caller passes.
export type StagePhase = KrakenPhase;

export type StageProps = {
  phase: StagePhase;
  /// "Swap", "Approval", "Buy", "Claim"…
  action: string;
  /// One plain line: what is being done ("0.1 ETH for about 254.3 USD₮0").
  summary?: ReactNode;
  /// Network the transaction runs on.
  network: string;
  hash?: Hash;
  explorerUrl?: string | null;
  error?: string;
  /// Extra lines (fees, minimum received…) shown under the summary.
  details?: ReactNode;
  from?: Coin;
  to?: Coin;
  /// The transaction goes through a Safe (adds a "queued" step).
  viaSafe?: boolean;
  onClose?: () => void;
  onRetry?: () => void;
  doneLabel?: string;
};

const HEADLINE: Record<StagePhase, (a: string) => string> = {
  prep: (a) => `Preparing your ${a.toLowerCase()}`,
  sign: () => "Confirm in your wallet",
  queued: () => "Waiting for the Safe owners",
  confirm: () => "Confirming on-chain",
  success: () => "Treasure secured!",
  error: (a) => `${a} failed`,
};

const SUB: Record<StagePhase, string> = {
  prep: "Fetching a fresh price before you sign.",
  sign: "The Kraken is waiting for your signature.",
  queued: "Proposed in the Safe. It goes through once enough owners sign and it is executed.",
  confirm: "Submitted. Waiting for the network to include it.",
  success: "Confirmed on-chain.",
  error: "Nothing was traded.",
};

/// Each step reads as a task until it is done ("Sign" → "Signed").
type Step = { key: string; todo: string; done: string };

export function TxStage(p: StageProps) {
  const steps: Step[] = [
    { key: "prep", todo: "Prepare", done: "Prepared" },
    { key: "sign", todo: p.viaSafe ? "Propose" : "Sign", done: p.viaSafe ? "Proposed" : "Signed" },
    ...(p.viaSafe ? [{ key: "queued", todo: "Safe executes", done: "Executed by the Safe" }] : []),
    { key: "confirm", todo: "Submit", done: "Submitted" },
    { key: "success", todo: "Confirm", done: "Confirmed" },
  ];
  const order = steps.map((s) => s.key);
  // On error, mark the step we were on as failed.
  // While confirming, "Submitted" is done and "Confirmed" is the live step.
  const at =
    p.phase === "error"
      ? p.hash
        ? order.indexOf("success")
        : order.indexOf("sign")
      : p.phase === "confirm"
        ? order.indexOf("success")
        : order.indexOf(p.phase);
  const live = p.phase !== "success" && p.phase !== "error";

  return (
    <div className={`txstage txstage-${p.phase}`} role="status" aria-live="polite">
      <Kraken phase={p.phase} from={p.from} to={p.to} label={`${p.action}: ${HEADLINE[p.phase](p.action)}`} />
      <div className="txstage-text">
        <div className="eyebrow">
          {p.action} · {p.network}
        </div>
        <h3 className="txstage-title">{HEADLINE[p.phase](p.action)}</h3>
        <p className="small muted" style={{ margin: 0 }}>
          {p.phase === "error" && p.error ? p.error : SUB[p.phase]}
        </p>
        {p.summary && <p className="txstage-summary">{p.summary}</p>}
      </div>

      <ol className="steps" aria-label="Progress">
        {steps.map((s, i) => {
          const state =
            p.phase === "success" || i < at ? "done" : i === at ? (p.phase === "error" ? "failed" : "current") : "todo";
          return (
            <li key={s.key} className={`step step-${state}`}>
              <span className="step-dot" aria-hidden>
                {state === "done" ? "✓" : state === "failed" ? "✕" : state === "current" ? <span className="spin" /> : ""}
              </span>
              {state === "done" ? s.done : s.key === "success" && state === "current" ? "Confirming" : s.todo}
            </li>
          );
        })}
      </ol>

      {p.details && <div className="txstage-details">{p.details}</div>}

      {p.hash && (
        <div className="txstage-hash small">
          <span className="muted">Transaction</span>
          <code>
            {p.hash.slice(0, 10)}…{p.hash.slice(-8)}
          </code>
          {p.explorerUrl && (
            <a href={p.explorerUrl} target="_blank" rel="noreferrer">
              View on explorer ↗
            </a>
          )}
        </div>
      )}

      <div className="row" style={{ justifyContent: "center" }}>
        {p.phase === "error" && p.onRetry && (
          <button className="btn btn-primary" onClick={p.onRetry}>
            Try again
          </button>
        )}
        {p.onClose && (
          <button className={p.phase === "success" ? "btn btn-primary" : "btn"} onClick={p.onClose}>
            {p.phase === "success" ? (p.doneLabel ?? "Done") : live ? "Hide" : "Close"}
          </button>
        )}
      </div>
    </div>
  );
}
