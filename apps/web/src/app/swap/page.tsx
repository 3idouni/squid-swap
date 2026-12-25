"use client";

import { TokenSwap } from "@/components/swap/TokenSwap";

export default function SwapPage() {
  return (
    <div className="narrow">
      <div className="page-head">
        <div className="eyebrow">Ink tokens · best route</div>
        <h1>Swap anything on Ink</h1>
      </div>
      <TokenSwap />
    </div>
  );
}
