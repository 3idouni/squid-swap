"use client";
import { useState } from "react";
import { shortAddress } from "@/lib/format";
import { explorerAddress } from "@/lib/network";
import { POINTS_API, fmtPoints, useLeaderboard, usePointsStatus, useWeeks, weekLabel } from "@/lib/points";

/// Weekly leaderboard by default; "All time" ranks the whole season
/// (owner, 2026-12-15).
export function Leaderboard({ me }: { me?: string }) {
  const status = usePointsStatus();
  const [scope, setScope] = useState<"week" | "all">("week");
  const [week, setWeek] = useState<string | undefined>();
  const [season, setSeason] = useState<number | undefined>();
  const current = status.data?.season;
  const weeks = useWeeks(season);
  const lb = useLeaderboard(scope, scope === "week" ? week : undefined, season);
  const mine = me?.toLowerCase();

  if (!POINTS_API) return null;
  const shownWeek = week ?? status.data?.week;
  const pastWeeks = (weeks.data?.weeks ?? []).filter((w) => w.week !== status.data?.week).slice(0, 6);

  return (
    <section className="card">
      <div className="card-title">
        <h2>Leaderboard</h2>
        <span className="small muted">
          {lb.data ? `${lb.data.wallets.toLocaleString("en-US")} wallet${lb.data.wallets === 1 ? "" : "s"}` : ""}
        </span>
      </div>
      <div className="tabs" role="tablist">
        {(["week", "all"] as const).map((s) => (
          <button key={s} role="tab" aria-selected={scope === s} className={scope === s ? "tab active" : "tab"} onClick={() => setScope(s)}>
            {s === "week" ? "Weekly" : "All time"}
          </button>
        ))}
      </div>
      {scope === "week" && (pastWeeks.length > 0 || week) && (
        <div className="chips">
          <button className={!week ? "chip active" : "chip"} onClick={() => setWeek(undefined)}>
            This week
          </button>
          {pastWeeks.map((w) => (
            <button key={w.week} className={week === w.week ? "chip active" : "chip"} onClick={() => setWeek(w.week)}>
              {weekLabel(w.week)}
            </button>
          ))}
        </div>
      )}
      {current === 1 && (
        <div className="chips">
          <button className={season === undefined ? "chip active" : "chip"} onClick={() => { setSeason(undefined); setWeek(undefined); }}>
            Season 1
          </button>
          <button className={season === 0 ? "chip active" : "chip"} onClick={() => { setSeason(0); setWeek(undefined); }}>
            Season 0
          </button>
        </div>
      )}

      {lb.isLoading ? (
        <p className="muted">Loading…</p>
      ) : lb.isError || !lb.data ? (
        <p className="muted">The leaderboard is unavailable right now.</p>
      ) : lb.data.rows.length === 0 ? (
        <p className="muted">No points yet {scope === "week" ? "this week" : "this season"}. Every fee paid on Swap, Bridge or the Harbour counts.</p>
      ) : (
        <>
          <table className="table">
            <thead>
              <tr>
                <th className="num">#</th>
                <th>Wallet</th>
                <th className="num">Points</th>
                <th className="num hide-xs">Crew</th>
              </tr>
            </thead>
            <tbody>
              {lb.data.rows.map((r) => {
                const href = explorerAddress(r.wallet);
                return (
                  <tr key={r.wallet} style={r.wallet === mine ? { fontWeight: 800 } : undefined}>
                    <td className="num">{r.rank}</td>
                    <td>
                      {href ? (
                        <a href={href} target="_blank" rel="noreferrer">
                          {shortAddress(r.wallet)}
                        </a>
                      ) : (
                        shortAddress(r.wallet)
                      )}
                      {r.wallet === mine && <span className="badge" style={{ marginLeft: 6 }}>You</span>}
                    </td>
                    <td className="num" title={r.pending > 0 ? `${fmtPoints(r.pending)} pending` : undefined}>
                      {fmtPoints(r.total)}
                      {r.pending > 0 && <span className="muted">*</span>}
                    </td>
                    <td className="num hide-xs">{fmtPoints(r.crew)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="small muted" style={{ marginTop: 10 }}>
            {scope === "week" && shownWeek ? `${weekLabel(shownWeek)}. ` : ""}* includes points from the last 24 hours, still pending.{" "}
            {scope === "week" && lb.data.final && lb.data.sha256 && shownWeek && (
              <>
                Final:{" "}
                <a href={`${POINTS_API}/v1/snapshots/${lb.data.season}/${shownWeek}.csv`} target="_blank" rel="noreferrer">
                  download the week (CSV)
                </a>
                , SHA-256 <code title={lb.data.sha256}>{lb.data.sha256.slice(0, 12)}…</code>
              </>
            )}
          </p>
        </>
      )}
    </section>
  );
}
