"use client";

import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
import { usePublicClient } from "wagmi";
import { plunderAbi } from "@/abi";
import { explorerTx, type Deployment } from "@/lib/network";
import { fmt } from "@/lib/format";
import { useFleets } from "@/lib/fleets";

function useFleetTokens(d: Deployment): string[] {
  return useFleets(d).fleets.map((f) => f.token);
}

const SHOWN = 15;

/// Plunder's Claimed events paid to this account, newest first. Rewards are
/// paid in stock, so totals are kept per token.
export function ClaimHistory({
  d,
  account,
  ready,
  symbols,
}: {
  d: Deployment;
  account: Address;
  /// Ready to claim, per token.
  ready: { symbol: string; amount: bigint }[];
  /// Plunder.fleetTokens symbols, by index.
  symbols: string[];
}) {
  const client = usePublicClient();
  const history = useQuery({
    queryKey: ["claims", d.plunder, account],
    enabled: !!client && symbols.length > 0,
    refetchInterval: 30_000,
    queryFn: async () => {
      const logs = await client!.getContractEvents({
        address: d.plunder,
        abi: plunderAbi,
        eventName: "Claimed",
        args: { to: account },
        fromBlock: BigInt(d.deployBlock),
      });
      const recent = [...logs].reverse().slice(0, SHOWN);
      const blocks = [...new Set(recent.map((l) => l.blockNumber))];
      const times = new Map(
        await Promise.all(
          blocks.map(async (n) => [n, (await client!.getBlock({ blockNumber: n })).timestamp] as const),
        ),
      );
      const totals = new Map<string, bigint>();
      for (const l of logs) {
        const sym = symbolOf(l.args.token);
        totals.set(sym, (totals.get(sym) ?? 0n) + (l.args.amount ?? 0n));
      }
      return {
        totals,
        count: logs.length,
        recent: recent.map((l) => ({
          key: `${l.transactionHash}-${l.logIndex}`,
          id: l.args.id,
          amount: l.args.amount,
          symbol: symbolOf(l.args.token),
          hash: l.transactionHash,
          at: times.get(l.blockNumber),
        })),
      };
    },
  });

  const tokens = useFleetTokens(d);
  function symbolOf(token: string | undefined): string {
    const i = tokens.findIndex((t) => t.toLowerCase() === (token ?? "").toLowerCase());
    return i >= 0 ? (symbols[i] ?? "?") : "?";
  }
  const lifetime = new Map(history.data?.totals ?? []);
  for (const r of ready) lifetime.set(r.symbol, (lifetime.get(r.symbol) ?? 0n) + r.amount);
  const list = (m: Map<string, bigint> | undefined) =>
    !m ? "…" : [...m].filter(([, v]) => v > 0n).map(([k, v]) => `${fmt(v, 6)} ${k}`).join(" + ") || "—";

  return (
    <section className="card">
      <div className="card-title">
        <h2>Rewards</h2>
      </div>
      <div className="stats">
        <div className="stat">
          <div className="stat-label">Earned all time</div>
          <div className="stat-value small">{history.data ? list(lifetime) : "…"}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Claimed</div>
          <div className="stat-value small">{list(history.data?.totals)}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Ready to claim</div>
          <div className="stat-value small">{list(new Map(ready.map((r) => [r.symbol, r.amount])))}</div>
        </div>
      </div>
      {history.isError ? (
        <p className="small muted" style={{ marginTop: 12 }}>
          Claim history could not be read from this RPC.
        </p>
      ) : history.data && history.data.count > 0 ? (
        <table className="table" style={{ marginTop: 12 }}>
          <thead>
            <tr>
              <th>When</th>
              <th>Captain</th>
              <th className="num">Amount</th>
            </tr>
          </thead>
          <tbody>
            {history.data.recent.map((r) => {
              const link = explorerTx(r.hash);
              const when = r.at ? new Date(Number(r.at) * 1000).toLocaleString() : "…";
              return (
                <tr key={r.key}>
                  <td className="small">
                    {link ? (
                      <a href={link} target="_blank" rel="noreferrer">
                        {when}
                      </a>
                    ) : (
                      when
                    )}
                  </td>
                  <td>#{String(r.id)}</td>
                  <td className="num">
                    {fmt(r.amount, 6)} {r.symbol}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <p className="small muted" style={{ marginTop: 12 }}>
          {history.isLoading ? "Loading claims…" : "No claims yet."}
        </p>
      )}
      {history.data && history.data.count > SHOWN && (
        <p className="small muted">Showing the last {SHOWN} of {history.data.count} claims.</p>
      )}
    </section>
  );
}
