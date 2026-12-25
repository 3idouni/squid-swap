"use client";

import { useState } from "react";
import BigNumber from "bignumber.js";
import { packOrderAppendix, type NadoClient } from "@nadohq/client";
import { BUILDER, SUBACCOUNT } from "@/lib/nado";
import { AmountInput } from "@/components/AmountInput";
import { nadoError, num, quoteBalance, useBook, useNadoBalances, X18 } from "./useStorms";
import type { Address } from "viem";

type Market = { productId: number; ticker: string; symbol: { priceIncrement: BigNumber; sizeIncrement: BigNumber; minSize: BigNumber; takerFeeRate: BigNumber } };
type Side = "buy" | "sell";
type Kind = "market" | "limit";
/// A market order is an IOC limit this far through the best price.
const MARKET_SLIPPAGE = 0.01;
const LIMIT_LIFETIME_S = 7 * 24 * 3600;

function roundTo(v: BigNumber, step: BigNumber, mode: BigNumber.RoundingMode): BigNumber {
  return v.div(step).integerValue(mode).times(step);
}

export function Ticket({
  market,
  client,
  owner,
  price,
  setPrice,
}: {
  market: Market;
  client: NadoClient | null;
  owner: Address | undefined;
  price: string;
  setPrice: (p: string) => void;
}) {
  const [side, setSide] = useState<Side>("buy");
  const [kind, setKind] = useState<Kind>("market");
  const [size, setSize] = useState("");
  const [state, setState] = useState<{ busy: boolean; msg?: string; ok?: boolean }>({ busy: false });
  const book = useBook(market.productId);
  const balances = useNadoBalances(owner);

  const { priceIncrement, sizeIncrement, minSize, takerFeeRate } = market.symbol;
  const best = side === "buy" ? book.data?.asks[0]?.price : book.data?.bids[0]?.price;
  const limitPrice = kind === "market"
    ? best
      ? roundTo(best.times(side === "buy" ? 1 + MARKET_SLIPPAGE : 1 - MARKET_SLIPPAGE), priceIncrement, side === "buy" ? BigNumber.ROUND_UP : BigNumber.ROUND_DOWN)
      : undefined
    : new BigNumber(price || NaN);
  const sizeBn = new BigNumber(size || NaN);
  const amountX18 = sizeBn.isFinite() ? roundTo(sizeBn.times(X18), sizeIncrement, BigNumber.ROUND_DOWN) : undefined;
  const refPrice = kind === "market" ? best : limitPrice;
  const notional = amountX18 && refPrice?.isFinite() ? amountX18.div(X18).times(refPrice) : undefined;
  const usdt = quoteBalance(balances.data);
  const held = balances.data?.get(market.productId)?.div(X18);

  let blocker: string | null = null;
  if (!owner) blocker = "Connect a wallet to trade.";
  else if (!amountX18 || amountX18.lte(0)) blocker = "Enter a size.";
  else if (!limitPrice || !limitPrice.isFinite() || limitPrice.lte(0)) blocker = kind === "market" ? "No quotes on this side of the book." : "Enter a price.";
  else if (!limitPrice.mod(priceIncrement).isZero()) blocker = `Price must be a multiple of ${priceIncrement.toString()}.`;
  else if (notional && notional.lt(minSize.div(X18))) blocker = `Minimum order is ${minSize.div(X18).toString()} USDT0.`;
  else if (side === "buy" && usdt && notional && notional.times(1 + takerFeeRate.toNumber()).gt(usdt)) blocker = "Not enough USDT0 on Nado. Deposit below.";
  else if (side === "sell" && held !== undefined && amountX18.div(X18).gt(held)) blocker = `You hold ${num(held, 6)} ${market.ticker} on Nado.`;

  async function place() {
    if (!client || blocker || !amountX18 || !limitPrice) return;
    setState({ busy: true });
    try {
      const now = Math.floor(Date.now() / 1000);
      await client.market.placeOrder({
        productId: market.productId,
        order: {
          subaccountName: SUBACCOUNT,
          price: limitPrice,
          amount: side === "buy" ? amountX18 : amountX18.negated(),
          expiration: now + (kind === "market" ? 60 : LIMIT_LIFETIME_S),
          appendix: packOrderAppendix({ orderExecutionType: kind === "market" ? "ioc" : "default", builder: BUILDER }),
        },
        // No borrowing: an order that would borrow is rejected, not placed.
        spotLeverage: false,
      });
      setState({ busy: false, ok: true, msg: kind === "market" ? "Order sent. Fills show in your balances." : "Limit order placed." });
      setSize("");
    } catch (e) {
      setState({ busy: false, ok: false, msg: nadoError(e) });
    }
  }

  return (
    <div className="stack">
      <div className="tabs">
        {(["buy", "sell"] as Side[]).map((s) => (
          <button key={s} className={side === s ? "tab active" : "tab"} onClick={() => setSide(s)}>
            {s === "buy" ? "Buy" : "Sell"} {market.ticker}
          </button>
        ))}
      </div>
      <div className="row small">
        {(["market", "limit"] as Kind[]).map((k) => (
          <button key={k} className={kind === k ? "btn btn-small btn-primary" : "btn btn-small btn-ghost"} onClick={() => setKind(k)}>
            {k === "market" ? "Market" : "Limit"}
          </button>
        ))}
      </div>
      {kind === "limit" && (
        <div className="field">
          <div className="field-top">
            <span>Limit price</span>
            <span>step {priceIncrement.toString()}</span>
          </div>
          <div className="field-main">
            <AmountInput value={price} onValue={setPrice} aria-label="Limit price" />
            <span className="unit">USDT0</span>
          </div>
        </div>
      )}
      <div className="field">
        <div className="field-top">
          <span>Size</span>
          <span>step {sizeIncrement.div(X18).toString()}</span>
        </div>
        <div className="field-main">
          <AmountInput value={size} onValue={setSize} aria-label="Size" />
          <span className="unit">{market.ticker}</span>
        </div>
      </div>
      <dl className="kv">
        <dt>{kind === "market" ? "Worst price (1% slippage)" : "Price"}</dt>
        <dd>{limitPrice?.isFinite() ? limitPrice.toFormat() : "…"} USDT0</dd>
        <dt>Order value</dt>
        <dd>{num(notional)} USDT0</dd>
        <dt>Nado fee (taker)</dt>
        <dd>{takerFeeRate.times(10_000).toString()} bps</dd>
        <dt>Available</dt>
        <dd>{side === "buy" ? `${num(usdt)} USDT0` : `${num(held, 6)} ${market.ticker}`}</dd>
      </dl>
      {blocker && owner && <div className="notice notice-info">{blocker}</div>}
      <button className="btn btn-primary btn-block" disabled={!!blocker || state.busy || !client} onClick={place}>
        {state.busy ? "Sending…" : `${side === "buy" ? "Buy" : "Sell"} ${market.ticker}`}
      </button>
      {state.msg && <p className={`tx ${state.ok ? "tx-done" : "tx-error"}`}>{state.msg}</p>}
    </div>
  );
}
