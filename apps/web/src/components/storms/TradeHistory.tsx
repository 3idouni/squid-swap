"use client";

import type { Address } from "viem";
import type BigNumber from "bignumber.js";
import { useFills, type Fill } from "./useStorms";

const when = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function usdt(n: BigNumber, dp = 2): string {
  return n.toFormat(dp);
}

/// The account's Nado fills, newest first. `compact` shows the latest few
/// without paging (Portfolio); the full table pages through everything.
export function TradeHistory({ owner, compact = false }: { owner: Address; compact?: boolean }) {
  const fills = useFills(owner, compact ? 5 : undefined);
  const rows: Fill[] = fills.data?.pages.flatMap((p) => p.fills) ?? [];

  if (fills.isError) return <p className="tx tx-error">Nado&apos;s trade history did not load. Try again shortly.</p>;
  if (fills.isLoading) return <p className="muted small">Loading trades…</p>;
  if (rows.length === 0) return <p className="muted small">No trades yet.</p>;

  return (
    <>
      <div style={{ overflowX: "auto" }}>
        {/* One line per fill; on a phone the table scrolls sideways instead. */}
        <table className="table" style={{ whiteSpace: "nowrap" }}>
          <thead>
            <tr>
              <th>Time</th>
              <th>Market</th>
              <th>Side</th>
              <th className="num">Size</th>
              <th className="num">Price</th>
              <th className="num">Value</th>
              {!compact && <th className="num">Fee</th>}
              {!compact && <th>Role</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((f) => (
              <tr key={f.key}>
                <td className="small">{when.format(f.time)}</td>
                <td>{f.ticker}</td>
                <td style={{ color: f.buy ? "var(--ok)" : "var(--danger)" }}>{f.buy ? "Buy" : "Sell"}</td>
                <td className="num">{f.size.toFormat()}</td>
                <td className="num">{usdt(f.price)}</td>
                <td className="num">{usdt(f.value)}</td>
                {!compact && (
                  <td className="num" title={f.fee.lt(0) ? "Maker rebate: Nado paid you" : undefined}>
                    {f.fee.lt(0) ? `+${usdt(f.fee.abs(), 4)}` : usdt(f.fee, 4)}
                  </td>
                )}
                {!compact && <td className="small muted">{f.taker ? "Taker" : "Maker"}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!compact && fills.hasNextPage && (
        <button className="btn btn-small" disabled={fills.isFetchingNextPage} onClick={() => fills.fetchNextPage()}>
          {fills.isFetchingNextPage ? "Loading…" : "Load older trades"}
        </button>
      )}
      <p className="small muted">
        Values in USDT0, before fees. {compact ? "" : "A plus sign on the fee is a maker rebate Nado paid you."}
      </p>
    </>
  );
}
