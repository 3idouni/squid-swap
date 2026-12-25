import type { ReactNode } from "react";
import type { CaptainView } from "@/lib/useCaptains";
import { BrandMark } from "./brand";
import { fleetLabel } from "@/lib/ranks";

/// Art is a placeholder until the Kraked Captains assets land.
export function CaptainCard({ c, children }: { c: CaptainView; children?: ReactNode }) {
  const tone = c.rank?.tone ?? "deckhand";
  return (
    <article className={`captain rank-${tone}`}>
      <div className="captain-art" aria-hidden>
        <BrandMark />
      </div>
      <div className="row">
        <span className="captain-rank">{c.rank?.name ?? "…"}</span>
        <span className="spacer" />
        <span className="captain-id">#{String(c.id)}</span>
      </div>
      <div className="row small muted">
        <span>{c.rank ? `Weight ${c.rank.weight}` : " "}</span>
        <span className="spacer" />
        {c.fleet !== undefined && <span className="badge" title="Paid in this stock">{fleetLabel(c.fleet)}</span>}
      </div>
      {children}
    </article>
  );
}
