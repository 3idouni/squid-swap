"use client";

import BigNumber from "bignumber.js";
import { useBook, X18 } from "./useStorms";

export function OrderBook({ productId, onPrice }: { productId: number; onPrice: (p: string) => void }) {
  const { data, isError } = useBook(productId);
  if (isError) return <p className="muted small">Order book unavailable.</p>;
  if (!data) return <p className="muted small">Loading book…</p>;
  const asks = [...data.asks].slice(0, 8).reverse();
  const bids = data.bids.slice(0, 8);
  const max = BigNumber.max(...[...asks, ...bids].map((l) => l.liquidity), 1);
  const spread = data.asks[0] && data.bids[0] ? data.asks[0].price.minus(data.bids[0].price) : undefined;

  const row = (l: { price: BigNumber; liquidity: BigNumber }, side: "ask" | "bid") => (
    <button
      key={`${side}-${l.price.toString()}`}
      className={`book-row book-${side}`}
      style={{ ["--depth" as string]: `${l.liquidity.div(max).times(100).toFixed(1)}%` }}
      onClick={() => onPrice(l.price.toString())}
      title="Use this price"
    >
      <span>{l.price.toFormat()}</span>
      <span>{l.liquidity.div(X18).toFormat(4)}</span>
    </button>
  );

  return (
    <div className="book">
      <div className="book-head">
        <span>Price (USDT0)</span>
        <span>Size</span>
      </div>
      {asks.map((l) => row(l, "ask"))}
      <div className="book-spread">{spread ? `Spread ${spread.toFormat()}` : "No quotes"}</div>
      {bids.map((l) => row(l, "bid"))}
    </div>
  );
}
