"use client";

import { notFound } from "next/navigation";
import { isLocal } from "@/lib/network";
import { TxStage, type StagePhase } from "@/components/tx/TxStage";
import { TxStatus } from "@/components/TxStatus";
import { BridgeStage, type Status as BridgeStatusKind, type Ticket } from "@/components/bridge/Bridge";

const HASH_B = "0x7b325bd6bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb5ced7dc7" as const;
const TICKET: Ticket = { fromChain: 8453, toChain: 57073, tool: "relay", payText: "0.1 ETH on Base", receiveText: "about 0.0996 ETH on Ink" };
const VOYAGES: BridgeStatusKind[] = [
  { kind: "signing" },
  { kind: "pending", hash: HASH_B },
  { kind: "bridging", hash: HASH_B, lifi: { status: "PENDING", substatus: "WAIT_DESTINATION_TRANSACTION" } },
  { kind: "done", hash: HASH_B, lifi: { status: "DONE", substatus: "COMPLETED", receiving: { txHash: HASH_B } } },
  { kind: "error", hash: HASH_B, text: "The transaction reverted on the source network." },
];

/// Local-only gallery of every transaction stage, for design review. Not
/// reachable on the live site (404 unless NEXT_PUBLIC_NETWORK=local).
const PHASES: StagePhase[] = ["prep", "sign", "queued", "confirm", "success", "error"];
const ETH = { symbol: "ETH", logoURI: "https://static.debank.com/image/token/logo_url/eth/935ae4e4d1d12d59a99717a24f2540b5.png" };
const USDT = { symbol: "USD₮0" };
const HASH = "0x216a9a21aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa3dd94856" as const;

export default function StagesPage() {
  if (!isLocal) notFound();
  return (
    <div>
      <h1>Transaction stages</h1>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))", gap: 18 }}>
        {PHASES.map((p) => (
          <section key={p} className="card">
            <TxStage
              phase={p}
              action="Swap"
              network="Ink"
              viaSafe={p === "queued"}
              from={ETH}
              to={USDT}
              summary="0.05 ETH → about 82.97 USD₮0"
              hash={p === "confirm" || p === "success" ? HASH : undefined}
              explorerUrl="#"
              error={p === "error" ? "Cancelled in the wallet." : undefined}
              onClose={() => {}}
              onRetry={() => {}}
            />
          </section>
        ))}
      </div>
      <h2 style={{ marginTop: 28 }}>Bridge voyages</h2>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(340px, 1fr))", gap: 18 }}>
        {VOYAGES.map((v) => (
          <div key={v.kind}>
            <BridgeStage status={v} ticket={TICKET} onClose={() => {}} />
          </div>
        ))}
      </div>
      <section className="card" style={{ marginTop: 18 }}>
        <h2>Compact strip</h2>
        <TxStatus state={{ status: "signing" }} />
        <TxStatus state={{ status: "pending", hash: HASH }} />
        <TxStatus state={{ status: "done", hash: HASH }} doneText="Anchored." />
        <TxStatus state={{ status: "error", message: "The price moved more than your slippage allows. Try again." }} />
      </section>
    </div>
  );
}
