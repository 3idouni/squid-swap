"use client";

import { useQuery } from "@tanstack/react-query";
import { usePublicClient } from "wagmi";
import { plunderAbi } from "@/abi";
import type { Deployment } from "@/lib/network";
import { fleetSharePct, useFleets } from "@/lib/fleets";

const DAY = 86_400;
/// A Deckhand's rank weight: the leaderboard pays "per Deckhand".
const DECKHAND = 100;

/// Which fleet paid its captains best. Built from Plunder's FleetCredited
/// events: per tide, what one Deckhand in that fleet received (its stock, or
/// WETH after an emergency tide), valued in ETH at the pool's price now.
/// Mostly a stock's move, not anything Squid does, and the page says so.
export function FleetBoard({ d }: { d: Deployment }) {
  const client = usePublicClient();
  const { loaded, fleets, totalWeight } = useFleets(d);

  const history = useQuery({
    queryKey: ["fleet-credits", d.plunder],
    enabled: !!client && loaded,
    refetchInterval: 60_000,
    queryFn: async () => {
      const logs = await client!.getContractEvents({
        address: d.plunder,
        abi: plunderAbi,
        eventName: "FleetCredited",
        fromBlock: BigInt(d.deployBlock),
      });
      const blocks = [...new Set(logs.map((l) => l.blockNumber))];
      const times = new Map(
        await Promise.all(blocks.map(async (n) => [n, Number((await client!.getBlock({ blockNumber: n })).timestamp)] as const)),
      );
      return logs.map((l) => ({
        fleet: Number(l.args.fleet),
        token: (l.args.token ?? "").toLowerCase(),
        amount: l.args.amount ?? 0n,
        weight: l.args.fleetWeight ?? 0n,
        at: times.get(l.blockNumber) ?? 0,
      }));
    },
  });

  if (!loaded || fleets.length < 2) return null;
  const weth = fleets[0].token.toLowerCase();

  const now = Math.floor(Date.now() / 1000);
  const rows = fleets.filter((f) => f.idx > 0).map((f) => {
    let d7 = 0;
    let d30 = 0;
    let tides = 0;
    for (const e of history.data ?? []) {
      if (e.fleet !== f.idx || e.weight === 0n) continue;
      const inEth = e.token === weth ? Number(e.amount) / 1e18 : f.perEth ? Number(e.amount) / 1e18 / f.perEth : 0;
      const perDeckhand = (inEth * DECKHAND) / Number(e.weight);
      if (now - e.at <= 30 * DAY) {
        d30 += perDeckhand;
        tides++;
      }
      if (now - e.at <= 7 * DAY) d7 += perDeckhand;
    }
    return { f, d7, d30, tides, share: fleetSharePct(f, totalWeight) };
  });
  const ranked = [...rows].sort((a, b) => b.d30 - a.d30);
  const any = rows.some((r) => r.tides > 0);

  return (
    <section className="card">
      <div className="card-title">
        <h2>Fleet leaderboard</h2>
      </div>
      <table className="table">
        <thead>
          <tr>
            <th>Fleet</th>
            <th className="num">Captains&apos; weight</th>
            <th className="num">Per Deckhand, 7 days</th>
            <th className="num">Per Deckhand, 30 days</th>
          </tr>
        </thead>
        <tbody>
          {ranked.map(({ f, d7, d30, share }, i) => (
            <tr key={f.idx}>
              <td>
                {any && i === 0 && d30 > 0 ? "★ " : ""}
                <strong>{f.ticker}</strong> <span className="muted small">{f.symbol}</span>
              </td>
              <td className="num">{share.toFixed(0)}%</td>
              <td className="num">{eth(d7)}</td>
              <td className="num">{eth(d30)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="small muted">
        {any
          ? "What one Deckhand (rank weight 100) in each fleet received, with stock valued in ETH at the pool price now. Every fleet gets the same ETH per weight at each tide; the difference is the stock's move since, plus pool fees. Not a forecast."
          : "No tides yet. Once tides run, this ranks the fleets by what one Deckhand in each received."}
      </p>
    </section>
  );
}

function eth(n: number): string {
  if (n === 0) return "—";
  if (n < 0.000001) return "<0.000001 ETH";
  return `${n.toLocaleString("en-US", { maximumFractionDigits: 6 })} ETH`;
}
