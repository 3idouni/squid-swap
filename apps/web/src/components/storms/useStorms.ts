"use client";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import BigNumber from "bignumber.js";
import { CandlestickPeriod } from "@nadohq/client";
import { nadoRead, QUOTE_PRODUCT_ID, STORM_MARKETS, SUBACCOUNT } from "@/lib/nado";
import type { Address } from "viem";

export const X18 = new BigNumber(10).pow(18);

/// Increments and minimums for the Storm markets (Nado's symbols query).
export function useSymbols() {
  return useQuery({
    queryKey: ["nado", "symbols"],
    queryFn: async () => {
      const { symbols } = await nadoRead().market.getSymbols({});
      const byId = new Map(Object.values(symbols).map((s) => [s.productId, s]));
      return STORM_MARKETS.filter((m) => byId.has(m.productId)).map((m) => ({ ...m, symbol: byId.get(m.productId)! }));
    },
    staleTime: 5 * 60_000,
    refetchInterval: false,
  });
}

export function usePrices() {
  return useQuery({
    queryKey: ["nado", "prices"],
    queryFn: async () => {
      const { marketPrices } = await nadoRead().market.getLatestMarketPrices({
        productIds: STORM_MARKETS.map((m) => m.productId),
      });
      return new Map(marketPrices.map((p) => [p.productId, p]));
    },
    refetchInterval: 5_000,
  });
}

export function useBook(productId: number) {
  return useQuery({
    queryKey: ["nado", "book", productId],
    queryFn: () => nadoRead().market.getMarketLiquidity({ productId, depth: 8 }),
    refetchInterval: 2_000,
  });
}

/// Balances on Nado (x18), keyed by product id. Quote (USDT0) is product 0.
export function useNadoBalances(owner: Address | undefined) {
  return useQuery({
    queryKey: ["nado", "summary", owner],
    enabled: !!owner,
    queryFn: async () => {
      const summary = await nadoRead().subaccount.getSubaccountSummary({
        subaccountOwner: owner!,
        subaccountName: SUBACCOUNT,
      });
      return new Map(summary.balances.map((b) => [b.productId, b.amount]));
    },
    refetchInterval: 5_000,
  });
}

export function useOpenOrders(owner: Address | undefined) {
  return useQuery({
    queryKey: ["nado", "orders", owner],
    enabled: !!owner,
    queryFn: async () => {
      const { productOrders } = await nadoRead().market.getOpenSubaccountMultiProductOrders({
        subaccountOwner: owner!,
        subaccountName: SUBACCOUNT,
        productIds: STORM_MARKETS.map((m) => m.productId),
      });
      return productOrders.flatMap((p) => p.orders);
    },
    refetchInterval: 5_000,
  });
}

export function quoteBalance(balances: Map<number, BigNumber> | undefined): BigNumber | undefined {
  return balances ? (balances.get(QUOTE_PRODUCT_ID) ?? new BigNumber(0)).div(X18) : undefined;
}

export function num(v: BigNumber | undefined, dp = 2): string {
  if (!v) return "…";
  return v.toNumber().toLocaleString("en-US", { maximumFractionDigits: dp, minimumFractionDigits: 0 });
}

/// Nado's SDK throws engine errors with the server message inside.
export function nadoError(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  if (/user rejected|denied/i.test(raw)) return "Cancelled in the wallet.";
  const m = raw.match(/"error"\s*:\s*"([^"]+)"/);
  return m ? m[1] : raw.slice(0, 200);
}

export type Fill = {
  key: string;
  productId: number;
  ticker: string;
  buy: boolean;
  /// Base amount, in tokens.
  size: BigNumber;
  /// Average price before fees, in USDT0 per token.
  price: BigNumber;
  /// USDT0 before fees.
  value: BigNumber;
  /// USDT0; negative is a maker rebate.
  fee: BigNumber;
  taker: boolean;
  time: Date;
};

const FILLS_PER_PAGE = 25;

/// Every fill of the Storms subaccount, newest first, from Nado's indexer.
/// quoteFilled already has the fee taken off (sells) or added (buys), so the
/// pre-fee value is |quoteFilled + fee|; both sides of one match then show
/// the same price (checked on mainnet fills, 2026-11-18).
export function useFills(owner: Address | undefined, limit = FILLS_PER_PAGE) {
  return useInfiniteQuery({
    queryKey: ["nado", "fills", owner, limit],
    enabled: !!owner,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const { events, meta } = await nadoRead().context.indexerClient.getPaginatedSubaccountMatchEvents({
        subaccountOwner: owner!,
        subaccountName: SUBACCOUNT,
        limit,
        startCursor: pageParam,
      });
      const fills: Fill[] = events.map((e) => {
        const size = e.baseFilled.abs().div(X18);
        const fee = e.totalFee.div(X18);
        const value = e.quoteFilled.plus(e.totalFee).abs().div(X18);
        return {
          key: `${e.submissionIndex}-${e.digest}`,
          productId: e.productId,
          ticker: STORM_MARKETS.find((m) => m.productId === e.productId)?.ticker ?? `#${e.productId}`,
          buy: e.baseFilled.gt(0),
          size,
          price: size.gt(0) ? value.div(size) : new BigNumber(0),
          value,
          fee,
          taker: e.isTaker,
          time: new Date(e.timestamp.toNumber() * 1000),
        };
      });
      return { fills, next: meta.hasMore ? meta.nextCursor : undefined };
    },
    getNextPageParam: (last) => last.next,
    refetchInterval: 15_000,
  });
}

/// 24-hour change per market from Nado's hourly candles: the latest close
/// against the last close at or before 24 h ago. Undefined when Nado has no
/// candle that old (a new or quiet market): nothing is shown then, never a guess.
export function useDayChange(productIds: number[]) {
  return useQuery({
    queryKey: ["nado", "dayChange", productIds],
    queryFn: async () => {
      const dayAgo = Date.now() / 1000 - 86_400;
      const rows = await Promise.all(
        productIds.map(async (productId) => {
          try {
            const candles = await nadoRead().market.getCandlesticks({ productId, period: CandlestickPeriod.HOUR, limit: 30 });
            const sorted = [...candles].sort((a, b) => a.time.toNumber() - b.time.toNumber());
            const last = sorted.at(-1);
            const then = [...sorted].reverse().find((c) => c.time.toNumber() <= dayAgo);
            if (!last || !then || then.close.isZero()) return [productId, undefined] as const;
            return [productId, last.close.div(then.close).minus(1).times(100).toNumber()] as const;
          } catch {
            return [productId, undefined] as const;
          }
        }),
      );
      return new Map<number, number | undefined>(rows);
    },
    staleTime: 60_000,
    refetchInterval: 120_000,
  });
}
