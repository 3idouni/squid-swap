"use client";

import { RequireDeployment } from "@/components/RequireDeployment";
import { Collection, RankTable } from "@/components/captains/Collection";
import { CrewTogether } from "@/components/night/CrewTogether";

export default function CaptainsPage() {
  return (
    <>
      <div className="page-head">
        <div className="eyebrow">ERC-404 · 888 captains</div>
        <h1>Kraked Captains</h1>
        <p>Every whole CAPTAIN token is a captain. Anchor one to make it permanent and share the Harbour&apos;s fees.</p>
      </div>
      <CrewTogether />
      <RequireDeployment>{(d) => <Collection d={d} />}</RequireDeployment>
      <div style={{ marginTop: 24 }}>
        <RankTable />
      </div>
    </>
  );
}
