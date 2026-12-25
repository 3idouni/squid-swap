"use client";

import Link from "next/link";
import { erc20Abi } from "viem";
import { useAccount, useReadContracts } from "wagmi";
import { STOCKS } from "@/lib/stocks";
import { SWAP_CHAIN } from "@/lib/lifi";
import { fmt } from "@/lib/format";
import { usePrices } from "@/components/storms/useStorms";

/// The wrapped xStocks Squid Swap supports, with live Nado prices and the
/// visitor's balance. Prices are Nado's mid (bid+ask)/2 in USD₮0; nothing is
/// shown when Nado has no two-sided book. No claim beyond the token itself.
export function StocksBoard() {
  const { address } = useAccount();
  const prices = usePrices();
  const balances = useReadContracts({
    contracts: STOCKS.map((s) => ({ address: s.address, abi: erc20Abi, functionName: "balanceOf" as const, args: [address!], chainId: SWAP_CHAIN.id })),
    query: { enabled: !!address, refetchInterval: 20_000 },
  });

  return (
    <div className="table-wrap">
      <table className="table stocks-table">
        <thead>
          <tr>
            <th>Stock</th>
            <th className="num">Price (Nado)</th>
            <th className="num hide-sm">Spread</th>
            {address && <th className="num">You hold</th>}
            <th className="num">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {STOCKS.map((s, i) => {
            const p = prices.data?.get(s.nadoProductId);
            const ok = p && p.bid.gt(0) && p.ask.gt(0);
            const mid = ok ? p.bid.plus(p.ask).div(2) : undefined;
            const spread = ok && mid ? p.ask.minus(p.bid).div(mid).times(100) : undefined;
            const bal = balances.data?.[i];
            return (
              <tr key={s.ticker}>
                <td>
                  <div className="stock-name">
                    <span className="stock-tag">{s.ticker}</span>
                    <span>
                      <strong>{s.name}</strong>
                      <span className="small muted" style={{ display: "block" }}>
                        {s.symbol}
                      </span>
                    </span>
                  </div>
                </td>
                <td className="num">
                  {mid ? <strong>${mid.toFormat(2)}</strong> : prices.isLoading ? <span className="skel" /> : <span className="muted">—</span>}
                </td>
                <td className="num hide-sm muted">{spread ? `${spread.toFormat(2)}%` : "—"}</td>
                {address && (
                  <td className="num">{bal?.status === "success" ? fmt(bal.result as bigint, 4, s.decimals) : <span className="skel" />}</td>
                )}
                <td className="num">
                  <span className="row" style={{ justifyContent: "flex-end", gap: 6, flexWrap: "nowrap" }}>
                    <Link className="btn btn-small" href={`/swap?to=${s.address}`}>
                      Swap
                    </Link>
                    <Link className="btn btn-small btn-ghost" href={`/storms?market=${s.nadoProductId}`}>
                      Trade
                    </Link>
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
