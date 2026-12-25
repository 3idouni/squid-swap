"use client";

import { Bridge } from "@/components/bridge/Bridge";

export default function BridgePage() {
  return (
    <div className="narrow">
      <div className="page-head">
        <div className="eyebrow">Ethereum · Base · Arbitrum · OP · Unichain · Polygon · BNB</div>
        <h1>Sail to Ink and back</h1>
      </div>
      <Bridge />
    </div>
  );
}
