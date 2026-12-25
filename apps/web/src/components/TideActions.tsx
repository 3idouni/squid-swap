"use client";

import { useState } from "react";
import { useAccount, usePublicClient } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { tideAbi } from "@/abi";
import type { Deployment } from "@/lib/network";
import { useTide } from "@/lib/useTide";
import { useFleets } from "@/lib/fleets";
import { useTx } from "@/lib/useTx";
import { duration, fmt } from "@/lib/format";
import { TxStatus } from "./TxStatus";

const TOLERANCES = [0.02, 0.05, 0.1];

/// Tides and the donation. A stock tide (keeper or owner) makes one swap per
/// stock: that fleet's share plus an equal part of the Legends' 17.5%, plus
/// anything carried from a missed swap, with a minimum from Tide.quoteTide()
/// (the exact swap, fees included, run and undone a moment ago) less the
/// chosen tolerance. A swap that misses it waits in the Tide for the next tide.
/// If a due tide goes unopened for 7 days, anyone may open an emergency tide
/// paid in WETH (that tide and everything carried).
/// donate() is permissionless. No caller picks an amount or a recipient.
export function TideActions({ d, showDonate = false }: { d: Deployment; showDonate?: boolean }) {
  const { address } = useAccount();
  const t = useTide(d);
  const { fleets } = useFleets(d);
  const tide = useTx();
  const fallback = useTx();
  const donation = useTx();
  const [tolerance, setTolerance] = useState(0.05);

  const client = usePublicClient({ chainId: d.chainId });
  const me = address?.toLowerCase();
  const isKeeper = t.loaded && !!me && (me === t.keeper.toLowerCase() || me === t.owner.toLowerCase());
  const ready = t.loaded && !t.tideBlocker;
  // Quoting runs every stock fleet's real swap in an eth_call: keeper only.
  const quote = useQuery({
    queryKey: ["tide-quote", d.tide],
    enabled: !!client && isKeeper && ready && fleets.length > 1,
    refetchInterval: 15_000,
    queryFn: async () => {
      const [buckets, q] = await Promise.all([
        client!.readContract({ address: d.tide, abi: tideAbi, functionName: "previewBuckets", args: [t.loaded ? t.nextAmount : 0n] }),
        client!.simulateContract({ address: d.tide, abi: tideAbi, functionName: "quoteTide", account: address }),
      ]);
      const ins = buckets[0].map((x, i) => x + (buckets[1][i] ?? 0n));
      return { ins, amount: q.result[0], outs: q.result[1] };
    },
  });
  if (!t.loaded) return <p className="muted">Loading…</p>;

  const stockFleets = fleets.filter((f) => f.idx > 0);
  const plan = stockFleets.map((f) => {
    const share = quote.data?.ins[f.idx] ?? 0n;
    const expected = quote.data?.outs[f.idx] ?? 0n;
    const min = (expected * BigInt(Math.round((1 - tolerance) * 10_000))) / 10_000n;
    const mid = f.perEth && share > 0n ? (Number(share) / 1e18) * f.perEth : undefined;
    const cost = mid && expected > 0n ? 1 - Number(expected) / 1e18 / mid : undefined;
    return { f, share, expected, min, cost };
  });
  const minOuts = fleets.map((f) => (f.idx === 0 ? 0n : (plan.find((p) => p.f.idx === f.idx)?.min ?? 0n)));
  const canFallback = !t.tideBlocker && t.now >= t.fallbackAt;

  const tideNote =
    t.tideBlocker === "wait"
      ? `Next tide can open in ${duration(t.opensAt - t.now)}.`
      : t.tideBlocker === "pot"
        ? `The pot needs at least ${fmt(t.minTide)} ETH (it holds ${fmt(t.plunderPot, 6)}).`
        : t.tideBlocker ?? `Ready: ${fmt(t.nextAmount, 6)} ETH goes to anchored captains.`;

  return (
    <div className="stack">
      <dl className="kv">
        <dt>Fees waiting for the next tide</dt>
        <dd>{fmt(t.plunderPot, 6)} ETH</dd>
        <dt>Tides so far</dt>
        <dd>
          {String(t.tideNumber)} · {fmt(t.totalTided, 5)} ETH paid
        </dd>
        {t.carried > 0n && (
          <>
            <dt>Waiting from missed swaps</dt>
            <dd>{fmt(t.carried, 6)} ETH, bought at the next tide</dd>
          </>
        )}
        <dt>Minimum batch / spacing</dt>
        <dd>
          {fmt(t.minTide)} ETH / {duration(t.interval)}
        </dd>
      </dl>
      <p className="small muted">{tideNote}</p>

      {showDonate && isKeeper && stockFleets.length > 0 && !t.tideBlocker && (
        <>
          <table className="table">
            <thead>
              <tr>
                <th>Fleet</th>
                <th className="num">Swaps</th>
                <th className="num">Buys now</th>
                <th className="num">Cost</th>
                <th className="num">Minimum</th>
              </tr>
            </thead>
            <tbody>
              {plan.map(({ f, share, expected, min, cost }) => (
                <tr key={f.idx}>
                  <td>{f.ticker}</td>
                  <td className="num">{fmt(share, 6)} ETH</td>
                  <td className="num">{share === 0n ? "—" : `${fmt(expected, 6)} ${f.symbol}`}</td>
                  <td className="num">{cost === undefined ? "—" : `${(cost * 100).toFixed(1)}%`}</td>
                  <td className="num">{share === 0n ? "—" : min === 0n ? "waits" : fmt(min, 6)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="row small">
            <span className="muted">Tolerance below the quote</span>
            {TOLERANCES.map((x) => (
              <button key={x} className={tolerance === x ? "chip active" : "chip"} onClick={() => setTolerance(x)}>
                {x * 100}%
              </button>
            ))}
          </div>
          <p className="small muted">
            &ldquo;Buys now&rdquo; is the exact swap, run and undone just now; &ldquo;Cost&rdquo; is the pool and hook fees
            plus price impact against the pool&apos;s mid price. &ldquo;Swaps&rdquo; is the fleet&apos;s share, its part of the
            Legends&apos; basket and anything carried. A swap that cannot meet its minimum waits in the Tide for the next one;
            nobody is paid in ETH.
          </p>
        </>
      )}

      {isKeeper ? (
        <>
          <button
            className="btn btn-primary"
            disabled={!!t.tideBlocker || tide.busy || (stockFleets.length > 0 && !quote.data)}
            onClick={() =>
              tide.send({
                address: d.tide,
                abi: tideAbi,
                functionName: "openTide",
                args: [minOuts, t.now + 600n],
              })
            }
          >
            {tide.busy ? "Opening…" : stockFleets.length > 0 && !quote.data && ready ? "Quoting fleets…" : "Open tide"}
          </button>
          <TxStatus state={tide.state} doneText="Tide opened." />
        </>
      ) : (
        <p className="small muted">
          The team opens tides with live price limits for each stock.
          {t.opensAt > 0n && !canFallback && t.tideBlocker !== "pot"
            ? ` If a tide is still unopened ${duration(t.fallbackAt > t.now ? t.fallbackAt - t.now : 0n)} from now, anyone can open an emergency tide, paid in ETH.`
            : ""}
        </p>
      )}
      {canFallback && (
        <>
          <button
            className="btn"
            disabled={fallback.busy}
            onClick={() => fallback.send({ address: d.tide, abi: tideAbi, functionName: "openTideWeth" })}
          >
            {fallback.busy ? "Opening…" : "Open emergency tide (paid in ETH)"}
          </button>
          <TxStatus state={fallback.state} doneText="Tide opened." />
        </>
      )}

      {showDonate && (
        <>
          <dl className="kv">
            <dt>Quotrons donation pot</dt>
            <dd>{fmt(t.donationPot, 6)} ETH</dd>
            <dt>Donated so far</dt>
            <dd>{fmt(t.totalDonated, 5)} ETH</dd>
          </dl>
          <button
            className="btn"
            disabled={!t.canDonate || donation.busy}
            onClick={() => donation.send({ address: d.tide, abi: tideAbi, functionName: "donate" })}
          >
            {donation.busy ? "Sending…" : "Send donation"}
          </button>
          {!t.canDonate && <p className="small muted">Needs at least {fmt(t.minDonation, 6)} ETH in the donation pot.</p>}
          <TxStatus state={donation.state} doneText="Donated." />
        </>
      )}
    </div>
  );
}
