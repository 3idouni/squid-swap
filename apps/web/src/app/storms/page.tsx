"use client";

import { useEffect, useState } from "react";
import { useNado, nadoEnv } from "@/lib/nado";
import { OrderBook } from "@/components/storms/OrderBook";
import { Ticket } from "@/components/storms/Ticket";
import { Account } from "@/components/storms/Account";
import { OpenOrders } from "@/components/storms/OpenOrders";
import { TradeHistory } from "@/components/storms/TradeHistory";
import { usePrices, useSymbols } from "@/components/storms/useStorms";
import { useIsSafe } from "@/lib/safe";

export default function StormsPage() {
  const symbols = useSymbols();
  const prices = usePrices();
  const nado = useNado();
  // Nado orders and 1-click links are signed messages that Nado checks as
  // ordinary wallet signatures, which a Safe cannot produce.
  const isSafe = useIsSafe();
  const [productId, setProductId] = useState(153);
  // ?market=<product id> from the stocks table.
  useEffect(() => {
    const m = Number(new URLSearchParams(window.location.search).get("market"));
    if (Number.isInteger(m) && m > 0) setProductId(m);
  }, []);
  const [price, setPrice] = useState("");
  const market = symbols.data?.find((m) => m.productId === productId) ?? symbols.data?.[0];

  return (
    <div className="stack">
      <div className="row">
        <h1 style={{ margin: 0 }}>Storms</h1>
        <span className="badge">{nadoEnv === "inkMainnet" ? "Nado" : "Nado testnet"}</span>
        <span className="spacer" />
        <span className="small muted">Spot xStocks, ETH and BTC on Nado&apos;s order book. No leverage.</span>
      </div>

      {symbols.isError ? (
        <section className="card empty">
          <h2>Nado is unreachable</h2>
          <p>Market data could not be loaded. Try again in a moment.</p>
        </section>
      ) : !market ? (
        <p className="muted">Loading markets…</p>
      ) : (
        <>
          <div className="markets" role="tablist">
            {symbols.data!.map((m) => {
              const p = prices.data?.get(m.productId);
              const mid = p && p.bid.gt(0) && p.ask.gt(0) ? p.bid.plus(p.ask).div(2) : undefined;
              return (
                <button
                  key={m.productId}
                  role="tab"
                  aria-selected={m.productId === market.productId}
                  className={m.productId === market.productId ? "market active" : "market"}
                  onClick={() => {
                    setProductId(m.productId);
                    setPrice("");
                  }}
                >
                  <strong>{m.ticker}</strong>
                  <span className="small muted">{mid ? mid.toFormat(2) : "—"}</span>
                </button>
              );
            })}
          </div>

          <div className="storms">
            <section className="card">
              <div className="card-title">
                <h2>{market.name}</h2>
                <span className="muted small">{market.symbol.symbol}</span>
              </div>
              <OrderBook productId={market.productId} onPrice={setPrice} />
            </section>
            {isSafe ? (
              <section className="card">
                <h2>Not available from a Safe</h2>
                <p className="muted">
                  Nado trades are signed messages that Nado checks as ordinary wallet signatures, which a Safe cannot produce. Open Squid Swap
                  outside the Safe app and connect a wallet to trade here. Prices and the order book stay visible.
                </p>
              </section>
            ) : (
            <section className="card storms-ticket">
              <Ticket market={market} client={nado.client} owner={nado.address} price={price} setPrice={setPrice} />
            </section>
            )}
            <section className="card">
              <h2>Account</h2>
              {isSafe ? (
                <p className="muted">Use a regular wallet for a Nado account.</p>
              ) : nado.address ? (
                <Account
                  owner={nado.address}
                  ownerClient={nado.ownerClient}
                  oneClick={nado.oneClick}
                  enableOneClick={nado.enableOneClick}
                  revokeOneClick={nado.revokeOneClick}
                />
              ) : (
                <p className="muted">Connect a wallet to deposit and trade.</p>
              )}
            </section>
          </div>

          {nado.address && !isSafe && (
            <section className="card">
              <h2>Open orders</h2>
              <OpenOrders owner={nado.address} client={nado.client} />
            </section>
          )}

          {nado.address && !isSafe && (
            <section className="card">
              <h2>Trade history</h2>
              <TradeHistory owner={nado.address} />
            </section>
          )}
        </>
      )}
    </div>
  );
}
