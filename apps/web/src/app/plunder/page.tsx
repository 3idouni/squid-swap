"use client";

import Link from "next/link";
import { useAccount } from "wagmi";
import type { Deployment } from "@/lib/network";
import { useCaptains } from "@/lib/useCaptains";
import { owedTotals, usePending } from "@/lib/usePending";
import { useFleets } from "@/lib/fleets";
import { fmt } from "@/lib/format";
import { RequireDeployment } from "@/components/RequireDeployment";
import { TideActions } from "@/components/TideActions";
import { ClaimRewards } from "@/components/ClaimRewards";
import { FleetBoard } from "@/components/fleets/FleetBoard";

function Rewards({ d }: { d: Deployment }) {
  const { address } = useAccount();
  const { anchored, loading } = useCaptains(d, address);
  const rows = usePending(d, anchored);
  const { fleets } = useFleets(d);
  const totals = owedTotals(rows, fleets.length);
  const owed = fleets.map((f) => ({ symbol: f.symbol, amount: totals[f.idx] ?? 0n }));
  const claimable = rows.filter((r) => r.owed?.some((x) => x > 0n)).map((r) => r.c.id);
  const fleetName = (n: number | undefined) =>
    n === undefined ? "…" : n === 0 ? "All four (basket)" : (fleets[n]?.ticker ?? `Fleet ${n}`);
  const earnedIn = (r: (typeof rows)[number]) => {
    if (!r.owed) return "…";
    const parts = fleets.filter((f) => (r.owed![f.idx] ?? 0n) > 0n).map((f) => `${fmt(r.owed![f.idx], 6)} ${f.symbol}`);
    return parts.length ? parts.join(" + ") : "—";
  };
  const waiting = owed.filter((o) => o.amount > 0n);

  if (!address) {
    return (
      <section className="card empty">
        <h2>Your rewards</h2>
        <p>Connect a wallet to see what your anchored captains have earned.</p>
      </section>
    );
  }

  return (
    <>
    <section className="card">
      <div className="card-title">
        <h2>Your rewards</h2>
      </div>
      <div className="stats">
        <div className="stat">
          <div className="stat-label">Ready to claim</div>
          {waiting.length === 0 ? (
            <div className="stat-value">—</div>
          ) : (
            waiting.map((o) => (
              <div key={o.symbol} className="stat-value">
                {fmt(o.amount, 6)} <span className="small">{o.symbol}</span>
              </div>
            ))
          )}
        </div>
        <div className="stat">
          <div className="stat-label">Anchored captains</div>
          <div className="stat-value">{anchored.length}</div>
        </div>
      </div>
      <div className="stack" style={{ marginTop: 16 }}>
        <ClaimRewards d={d} ids={claimable} owed={owed} />
        {loading ? null : anchored.length === 0 ? (
          <p className="muted">
            Only anchored captains earn.{" "}
            <Link href="/harbour">Anchor one in the Harbour</Link>.
          </p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Captain</th>
                <th>Rank</th>
                <th>Stock</th>
                <th className="num">Earned</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const { c } = r;
                return (
                <tr key={String(c.id)}>
                  <td>#{String(c.id)}</td>
                  <td className={`rank-${c.rank?.tone ?? "deckhand"}`}>
                    <span className="captain-rank">{c.rank?.name ?? "…"}</span>{" "}
                    <span className="muted small">{c.rank?.weight}</span>
                  </td>
                  <td>{fleetName(c.fleet)}</td>
                  <td className="num">{earnedIn(r)}</td>
                </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </section>
    </>
  );
}

export default function PlunderPage() {
  return (
    <>
      <div className="page-head">
        <div className="eyebrow">Rewards · tides</div>
        <h1>Plunder</h1>
        <p>
          Anchored captains share 1.95% of every Harbour trade, paid in stock.
          Every captain belongs to one stock fleet, a trait it is born with:
          ANT, AAPL, GME or RDDT.
        </p>
      </div>
      <RequireDeployment>
        {(d) => (
          <div className="grid">
            <div>
              <h2>Your rewards</h2>
              <Rewards d={d} />
            </div>
            <div>
              <h2>Tides</h2>
              <section className="card">
                <p className="small muted">
                  1.95% of every trade goes to a pot. A tide buys stock with
                  it through Quotrons&apos; pools on Calamari: 82.5% for anchored
                  captains, split between the fleets by rank weight, each
                  bought in its own stock; 17.5% for the four Legends as a
                  basket of all four stocks (a Basket Legend&apos;s share waits
                  for whoever anchors it). A swap that misses its price limit
                  waits for the next tide.
                </p>
                <TideActions d={d} />
              </section>
              <div style={{ marginTop: 16 }}>
                <FleetBoard d={d} />
              </div>
            </div>
          </div>
        )}
      </RequireDeployment>
    </>
  );
}
