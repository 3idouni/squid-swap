"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { NadoClient } from "@nadohq/client";
import type { Address } from "viem";
import { STORM_MARKETS, SUBACCOUNT } from "@/lib/nado";
import { nadoError, useOpenOrders, X18 } from "./useStorms";

export function OpenOrders({ owner, client }: { owner: Address; client: NadoClient | null }) {
  const orders = useOpenOrders(owner);
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<string | null>(null);

  async function cancel(productId: number, digest: string) {
    if (!client) return;
    setCancelling(digest);
    setError(null);
    try {
      await client.market.cancelOrders({ subaccountName: SUBACCOUNT, productIds: [productId], digests: [digest] });
      await queryClient.invalidateQueries({ queryKey: ["nado"] });
    } catch (e) {
      setError(nadoError(e));
    } finally {
      setCancelling(null);
    }
  }

  if (!orders.data) return <p className="muted small">Loading orders…</p>;
  if (orders.data.length === 0) return <p className="muted small">No open orders.</p>;
  return (
    <>
      <table className="table">
        <thead>
          <tr>
            <th>Market</th>
            <th>Side</th>
            <th className="num">Price</th>
            <th className="num">Left / size</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {orders.data.map((o) => {
            const ticker = STORM_MARKETS.find((m) => m.productId === o.productId)?.ticker ?? `#${o.productId}`;
            const buy = o.totalAmount.gt(0);
            return (
              <tr key={o.digest}>
                <td>{ticker}</td>
                <td style={{ color: buy ? "var(--ok)" : "var(--danger)" }}>{buy ? "Buy" : "Sell"}</td>
                <td className="num">{o.price.toFormat()}</td>
                <td className="num">
                  {o.unfilledAmount.abs().div(X18).toFormat()} / {o.totalAmount.abs().div(X18).toFormat()}
                </td>
                <td className="num">
                  <button
                    className="btn btn-small"
                    disabled={cancelling !== null || !client}
                    onClick={() => cancel(o.productId, o.digest)}
                  >
                    {cancelling === o.digest ? "…" : "Cancel"}
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {error && <p className="tx tx-error">{error}</p>}
    </>
  );
}
