"use client";

import { useAccount } from "wagmi";
import type { Deployment } from "@/lib/network";
import { useCaptains } from "@/lib/useCaptains";
import { useClaimable, usePending } from "@/lib/usePending";
import { shortAddress } from "@/lib/format";
import { RequireDeployment } from "@/components/RequireDeployment";
import { Holdings } from "@/components/portfolio/Holdings";
import { Fleet } from "@/components/portfolio/Fleet";
import { ClaimHistory } from "@/components/portfolio/ClaimHistory";
import { TradeHistory } from "@/components/storms/TradeHistory";
import { useIsSafe } from "@/lib/safe";
import { deployment } from "@/lib/network";
import { YourPoints } from "@/components/trident/YourPoints";
import { Assets } from "@/components/portfolio/Assets";

/// Positions that need the Harbour contracts (rewards, captains, prices).
function Positions({ d, address }: { d: Deployment; address: `0x${string}` }) {
  const isSafe = useIsSafe();
  const { loading, adrift, anchored } = useCaptains(d, address);
  const pending = usePending(d, anchored);
  const claim = useClaimable(d, pending);

  return (
    <>
      <Holdings d={d} account={address} claimable={claim.eth} claimableText={claim.text} />
      <div className="grid grid-wide">
        <Fleet adrift={adrift} pending={pending} loading={loading} symbols={claim.symbols} />
        <ClaimHistory d={d} account={address} ready={claim.parts} symbols={claim.symbols} />
      </div>
      {!isSafe && (
        <section className="card">
          <div className="card-title">
            <h2>Recent Storms trades</h2>
            <a className="small" href="/storms">
              All trades
            </a>
          </div>
          <TradeHistory owner={address} compact />
        </section>
      )}
    </>
  );
}

/// The profile (owner, 2026-12-15): assets (tokens, verified NFTs, stocks)
/// and Trident points in a separate box. Points and NFTs work before the
/// Harbour launches; the positions below need its contracts.
export default function PortfolioPage() {
  const { address } = useAccount();
  if (!address) {
    return (
      <>
        <div className="page-head">
          <div className="eyebrow">Your wallet</div>
          <h1>Portfolio</h1>
        </div>
        <section className="card empty">
          <p>Connect a wallet to see your assets, points and captains.</p>
        </section>
      </>
    );
  }
  return (
    <div className="stack">
      <div className="page-head">
        <div className="eyebrow">Your wallet · {shortAddress(address)}</div>
        <h1>Portfolio</h1>
      </div>
      <div className="grid grid-wide">
        <Assets account={address} />
        <YourPoints address={address} inProfile />
      </div>
      {deployment ? <Positions d={deployment} address={address} /> : <RequireDeployment>{() => null}</RequireDeployment>}
    </div>
  );
}
