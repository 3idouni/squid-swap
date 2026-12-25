"use client";
import Link from "next/link";
import { POINTS_API, fmtPoints, usePointsStatus, useWalletPoints } from "@/lib/points";

const usd = (n: number | undefined) => `$${(n ?? 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/// A wallet's Trident points: this week, all time (this season), and the
/// Season 0 record. Used on the Trident page and in the profile.
export function YourPoints({ address, inProfile }: { address?: string; inProfile?: boolean }) {
  const status = usePointsStatus();
  const w = useWalletPoints(address);
  const title = (
    <div className="card-title">
      <h2>Trident points</h2>
      {inProfile && (
        <Link className="small" href="/trident">
          Leaderboard and rules
        </Link>
      )}
    </div>
  );

  if (!POINTS_API)
    return (
      <section className="card">
        {title}
        <p className="muted">Points tracking starts soon. Every fee you pay on Squid will count from day one.</p>
      </section>
    );
  if (!address)
    return (
      <section className="card">
        {title}
        <p className="muted">Connect a wallet to see your points.</p>
      </section>
    );
  if (w.isLoading || status.isLoading)
    return (
      <section className="card">
        {title}
        <p className="muted">Loading points…</p>
      </section>
    );
  if (w.isError || status.isError || !w.data)
    return (
      <section className="card">
        {title}
        <p className="muted">Points are unavailable right now. Try again in a minute.</p>
      </section>
    );

  const d = w.data;
  const s = status.data;
  const week = d.thisWeek;
  const all = d.allTime;
  const pending = (week?.pending ?? 0) + 0;
  return (
    <section className="card">
      {title}
      {d.excluded && <p className="small" style={{ color: "var(--warn)" }}>This wallet earns no points: {d.excluded}</p>}
      <div className="stats">
        <div className="stat">
          <div className="stat-label">This week</div>
          <div className="stat-value">{fmtPoints(week?.total ?? 0)}</div>
          <div className="small muted">{week ? `Rank #${week.rank}` : "No fees paid yet this week"}</div>
        </div>
        <div className="stat">
          <div className="stat-label">{s?.season === 1 ? "All time (Season 1)" : "All time (Season 0)"}</div>
          <div className="stat-value">{fmtPoints(all?.total ?? 0)}</div>
          <div className="small muted">{all ? `Rank #${all.rank}` : "No points yet"}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Pending</div>
          <div className="stat-value">{fmtPoints(pending)}</div>
          <div className="small muted">Final {s?.pendingHours ?? 24} h after each trade</div>
        </div>
        {s?.season === 1 && (
          <div className="stat">
            <div className="stat-label">Season 0</div>
            <div className="stat-value">{fmtPoints(d.season0?.total ?? 0)}</div>
            <div className="small muted">{d.earlySailor ? <span className="badge">Early sailor</span> : "Not active before launch"}</div>
          </div>
        )}
      </div>
      {s?.season === 0 && d.earlySailor && (
        <p className="small muted" style={{ marginTop: 10 }}>
          <span className="badge">Early sailor</span> You earned points in Season 0. Totals reset to zero when the Harbour launches; your Season 0
          record and badge stay on your profile.
        </p>
      )}
      {all && (
        <dl className="kv" style={{ marginTop: 12 }}>
          <dt>Fees paid on Swap</dt>
          <dd>{usd(all.feesUsd.swap)}</dd>
          <dt>Fees paid on Bridge</dt>
          <dd>{usd(all.feesUsd.bridge)}</dd>
          <dt>Fees counted on the Harbour</dt>
          <dd>{usd(all.feesUsd.harbour)}</dd>
          <dt>Crew points</dt>
          <dd>{fmtPoints(all.crew)}</dd>
        </dl>
      )}
    </section>
  );
}
