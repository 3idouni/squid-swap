"use client";

import { RequireDeployment } from "@/components/RequireDeployment";
import { SwapBox } from "@/components/harbour/SwapBox";
import { MyCaptains } from "@/components/harbour/MyCaptains";
import { StockRewards } from "@/components/harbour/StockRewards";

export default function HarbourPage() {
  return (
    <>
      <div className="page-head">
        <div className="eyebrow">Kraked Captains · CAPTAIN / ETH</div>
        <h1>The Harbour</h1>
        <p>Buy CAPTAIN and every whole token becomes a captain with a random rank. Anchor captains to share the Harbour&apos;s trading fees.</p>
      </div>
      <RequireDeployment>
        {(d) => (
          <div className="grid">
            <div>
              <h2>Trade</h2>
              <SwapBox d={d} />
            </div>
            <div>
              <h2>Your captains</h2>
              <MyCaptains d={d} />
            </div>
          </div>
        )}
      </RequireDeployment>
      {/* Shown before launch too: it is the pitch. */}
      <StockRewards />
    </>
  );
}
