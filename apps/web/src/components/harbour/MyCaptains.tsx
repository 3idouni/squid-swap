"use client";

import { useState } from "react";
import Link from "next/link";
import { useAccount } from "wagmi";
import { captainAbi } from "@/abi";
import type { Deployment } from "@/lib/network";
import { OPENSEA_COLLECTION_URL } from "@/lib/network";
import { useCaptains, type CaptainView } from "@/lib/useCaptains";
import { useHarbourState } from "@/lib/useHarbour";
import { useTx } from "@/lib/useTx";
import { duration } from "@/lib/format";
import { CaptainCard } from "@/components/CaptainCard";
import { TxStatus } from "@/components/TxStatus";

function AnchorAction({ d, c, blocked }: { d: Deployment; c: CaptainView; blocked: string | null }) {
  const [confirming, setConfirming] = useState(false);
  const tx = useTx();
  if (!confirming) {
    return (
      <button className="btn btn-small" disabled={!!blocked} title={blocked ?? undefined} onClick={() => setConfirming(true)}>
        Anchor
      </button>
    );
  }
  return (
    <div className="stack small">
      <p className="muted">
        Anchoring is permanent. It burns the CAPTAIN behind #{String(c.id)}, so this captain can no longer be sold in the
        Harbour, only traded as an NFT. In exchange it earns plunder from every trade.
      </p>
      <div className="row">
        <button
          className="btn btn-small btn-primary"
          disabled={tx.busy}
          onClick={() => tx.send({ address: d.captain, abi: captainAbi, functionName: "anchor", args: [c.id] })}
        >
          {tx.busy ? "Anchoring…" : "Anchor forever"}
        </button>
        <button className="btn btn-small btn-ghost" disabled={tx.busy} onClick={() => setConfirming(false)}>
          Cancel
        </button>
      </div>
      <TxStatus state={tx.state} doneText="Anchored." />
    </div>
  );
}

export function MyCaptains({ d }: { d: Deployment }) {
  const { address } = useAccount();
  const h = useHarbourState(d);
  const { loading, adrift, anchored } = useCaptains(d, address);

  if (!address) {
    return (
      <section className="card empty">
        <h2>Your captains</h2>
        <p>Connect a wallet to see your captains.</p>
      </section>
    );
  }

  const anchorBlocked =
    h.markedFor && h.markedFor > 0n
      ? `Marked for ${duration(h.markedFor)} after a launch-window buy`
      : h.paused
        ? "Paused"
        : null;

  return (
    <>
      <section className="card">
        <div className="card-title">
          <h2>Adrift</h2>
          <span className="muted small">{adrift.length} captain{adrift.length === 1 ? "" : "s"}</span>
        </div>
        <p className="small muted">
          Adrift captains move with your CAPTAIN balance and can be sold here. Anchor one to make it permanent and start
          earning.
        </p>
        {loading ? (
          <p className="muted">Loading…</p>
        ) : adrift.length === 0 ? (
          <p className="muted">None yet. Buy whole CAPTAIN to draw captains.</p>
        ) : (
          <div className="captains">
            {adrift.map((c) => (
              <CaptainCard key={String(c.id)} c={c}>
                <AnchorAction d={d} c={c} blocked={anchorBlocked} />
              </CaptainCard>
            ))}
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-title">
          <h2>Anchored</h2>
          <span className="muted small">
            {anchored.length} earning · <Link href="/plunder">Claim rewards</Link>
          </span>
        </div>
        {anchored.length === 0 ? (
          <p className="muted">No anchored captains yet.</p>
        ) : (
          <div className="captains">
            {anchored.map((c) => (
              <CaptainCard key={String(c.id)} c={c}>
                {OPENSEA_COLLECTION_URL ? (
                  <a className="small" href={`${OPENSEA_COLLECTION_URL}`} target="_blank" rel="noreferrer">
                    Trade on OpenSea
                  </a>
                ) : (
                  <span className="small muted">Earning plunder</span>
                )}
              </CaptainCard>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
