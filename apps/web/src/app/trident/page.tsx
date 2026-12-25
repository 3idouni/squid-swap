"use client";

import Link from "next/link";
import { useAccount } from "wagmi";
import { shortAddress } from "@/lib/format";
import { POINTS_API, fmtPoints, useExclusions, usePointsStatus } from "@/lib/points";
import { YourPoints } from "@/components/trident/YourPoints";
import { Leaderboard } from "@/components/trident/Leaderboard";

/// Trident points (TRIDENT.md). Every point comes from a fee actually paid
/// to Squid, so trading with yourself costs the same as trading for real.
export default function TridentPage() {
  const { address } = useAccount();
  const status = usePointsStatus();
  const ex = useExclusions();
  const s = status.data;
  const rate = s?.pointsPer100 ?? { swap: 25, bridge: 25, harbour: 105 };
  const boost = s?.scoring.boost ?? 1.2;
  const ceiling = s?.scoring.ceiling ?? 100_000;
  const minFee = s?.scoring.minFee ?? 0.5;
  const crewPct = Math.round((s?.scoring.crew.ratio ?? 0.5) * 100);
  const ends = s ? new Date(s.weekEnds * 1000) : undefined;

  return (
    <div className="stack">
      <div className="page-head">
        <div className="eyebrow">Rewards · points {s ? `· Season ${s.season}` : ""}</div>
        <h1>
          <em>$</em>TRIDENT points
        </h1>
        <p className="muted">Every fee you pay on Squid earns $Trident points.</p>
      </div>

      <div className="grid grid-wide">
        <div className="stack">
          <YourPoints address={address} />
          <Leaderboard me={address} />
        </div>

        <div className="stack">
          <section className="card">
            <div className="card-title">
              <h2>How to earn</h2>
            </div>
            <table className="table">
              <thead>
                <tr>
                  <th>Feature</th>
                  <th className="num">Squid fee</th>
                  <th className="num">Points per $100</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>
                    <Link href="/harbour">Harbour</Link>
                  </td>
                  <td className="num">1.05%*</td>
                  <td className="num">{rate.harbour}</td>
                </tr>
                <tr>
                  <td>
                    <Link href="/swap">Swap</Link>
                  </td>
                  <td className="num">0.25%</td>
                  <td className="num">{rate.swap}</td>
                </tr>
                <tr>
                  <td>
                    <Link href="/bridge">Bridge</Link>
                  </td>
                  <td className="num">0.25%</td>
                  <td className="num">{rate.bridge}</td>
                </tr>
                <tr>
                  <td>
                    <Link href="/storms">Storms</Link>
                  </td>
                  <td className="num">none</td>
                  <td className="num">0</td>
                </tr>
              </tbody>
            </table>
            <p className="small muted" style={{ marginTop: 8 }}>
              * Of the Harbour&apos;s 3% fee, 1.95% goes back to anchored captains, so only the 1.05% Squid keeps counts.
            </p>
            <dl className="kv" style={{ marginTop: 12 }}>
              <dt>Captain boost</dt>
              <dd>×{boost} while you hold an anchored captain</dd>
              <dt>Crew pool</dt>
              <dd>+{crewPct}% of the week&apos;s points</dd>
              <dt>Week ends</dt>
              <dd>{ends ? ends.toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC" : "Monday 00:00 UTC"}</dd>
            </dl>
          </section>

          <section className="card">
            <div className="card-title">
              <h2>Rules</h2>
            </div>
            <ul className="small" style={{ paddingLeft: 18, margin: 0, display: "grid", gap: 8 }}>
              <li>
                Points come only from fees actually paid to Squid, read from the chain. What the website shows never counts on its own.
              </li>
              <li>
                Fees count in ETH, WETH, USDC, USDT, USD₮0 and the xStocks; other tokens earn nothing. Each token uses one price per day, not the
                price at the moment of the trade.
              </li>
              <li>
                <strong>Crew pool:</strong> each week, {crewPct}% on top of the week&apos;s trade points is shared equally by anchored captains. A
                captain counts when its owner paid at least ${minFee.toFixed(2)} in fees that week <em>for each captain</em>: 5 captains need
                ${(minFee * 5).toFixed(2)}.
              </li>
              <li>
                Trade points are capped at {fmtPoints(ceiling)} a week in total. Above that, everyone&apos;s trade points scale down by the same
                share.
              </li>
              <li>A Harbour trade counts at most 1.05% of its size, even when the launch fee is higher.</li>
              <li>
                Points stay pending for {s?.pendingHours ?? 24} hours, then become final. Each finished week is published as a file with its
                SHA-256, so anyone can check it.
              </li>
              <li>
                <strong>Season 0</strong> runs until the Harbour launches. Then everyone restarts at zero for a fair start; Season 0 points stay
                on your profile with an <span className="badge">Early sailor</span> badge.
              </li>
              <li>Trading with yourself or splitting into many wallets earns nothing extra: every point costs the same fee.</li>
              <li>Squid&apos;s own and protocol wallets earn no points.</li>
            </ul>
            {(ex.data?.addresses.length ?? 0) > 0 && (
              <>
                <h3 style={{ marginTop: 14, fontSize: 15 }}>Excluded wallets</h3>
                <ul className="small" style={{ paddingLeft: 18 }}>
                  {ex.data!.addresses.map((e) => (
                    <li key={e.address}>
                      <code>{shortAddress(e.address)}</code>: {e.reason}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {POINTS_API && (
              <p className="small muted" style={{ marginTop: 12 }}>
                All points data is public: <a href={`${POINTS_API}/v1/status`} target="_blank" rel="noreferrer">points API</a>.
              </p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
