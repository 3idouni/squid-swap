"use client";

import Link from "next/link";
import BigNumber from "bignumber.js";
import type { ReactNode } from "react";
import { erc20Abi, formatUnits, zeroAddress, type Address } from "viem";
import { useBalance, useReadContract, useReadContracts } from "wagmi";
import { captainAbi, quoterAbi, teamVestingAbi } from "@/abi";
import type { Deployment } from "@/lib/network";
import { STORM_MARKETS } from "@/lib/nado";
import { fmt } from "@/lib/format";
import { STOCKS } from "@/lib/stocks";
import { SWAP_CHAIN } from "@/lib/lifi";
import { num, quoteBalance, useNadoBalances, useOpenOrders, usePrices, X18 } from "@/components/storms/useStorms";

const ETH_PRODUCT_ID = 3;

type Row = {
  key: string;
  asset: string;
  where: ReactNode;
  amount: string;
  /// Value in ETH (on-chain side) or USD (Nado side); undefined = not priced.
  eth?: number;
  usd?: number;
  /// A USD-priced row held on Ink (a stock), not on Nado.
  onInk?: boolean;
  note?: string;
};

function usd(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n)) return "—";
  return `$${n.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`;
}

function ethNum(v: bigint | undefined): number | undefined {
  return v === undefined ? undefined : Number(formatUnits(v, 18));
}

/// Everything the account holds that has a price: wallet ETH, WETH and
/// CAPTAIN (at what selling it all would pay now, fee included), rewards
/// ready to claim, and the Nado (Storms) account. ETH is converted to USD at
/// Nado's ETH mid price.
export function Holdings({
  d,
  account,
  claimable,
  claimableText,
}: {
  d: Deployment;
  account: Address;
  /// Rewards ready to claim, valued in ETH at the pools' prices now.
  claimable: bigint | undefined;
  claimableText: string;
}) {
  const eth = useBalance({ address: account, query: { refetchInterval: 8_000 } });
  const tokens = useReadContracts({
    contracts: [
      { address: d.captain, abi: captainAbi, functionName: "balanceOf", args: [account] },
      { address: d.weth, abi: erc20Abi, functionName: "balanceOf", args: [account] },
    ],
    query: { refetchInterval: 8_000 },
  });
  // Stocks (claimed rewards, or bought) exist only on Ink mainnet.
  const stocksHere = d.chainId === SWAP_CHAIN.id;
  const stockBals = useReadContracts({
    contracts: STOCKS.map((s) => ({ address: s.address, abi: erc20Abi, functionName: "balanceOf" as const, args: [account] as const })),
    query: { enabled: stocksHere, refetchInterval: 15_000 },
  });
  const captainBal = tokens.data?.[0]?.status === "success" ? (tokens.data[0].result as bigint) : undefined;
  const wethBal = tokens.data?.[1]?.status === "success" ? (tokens.data[1].result as bigint) : undefined;

  const sellQuote = useReadContract({
    address: d.quoter,
    abi: quoterAbi,
    functionName: "quoteSellExactCaptain",
    args: [captainBal ?? 0n, account],
    query: { enabled: !!captainBal && captainBal > 0n, refetchInterval: 15_000 },
  });
  const captainEth = captainBal === 0n ? 0n : sellQuote.data?.[0];

  const vesting = useReadContracts({
    contracts: [
      { address: d.teamVesting, abi: teamVestingAbi, functionName: "beneficiary" },
      { address: d.teamVesting, abi: teamVestingAbi, functionName: "releasable" },
    ],
    query: { enabled: d.teamVesting !== zeroAddress },
  });
  const isBeneficiary =
    vesting.data?.[0]?.status === "success" && (vesting.data[0].result as string).toLowerCase() === account.toLowerCase();
  const releasable = vesting.data?.[1]?.status === "success" ? (vesting.data[1].result as bigint) : undefined;

  const prices = usePrices();
  const nado = useNadoBalances(account);
  const orders = useOpenOrders(account);
  const mid = (productId: number) => {
    const p = prices.data?.get(productId);
    return p && p.bid.gt(0) && p.ask.gt(0) ? p.bid.plus(p.ask).div(2) : undefined;
  };
  const ethUsd = mid(ETH_PRODUCT_ID)?.toNumber();

  const rows: Row[] = [
    { key: "eth", asset: "ETH", where: "Wallet", amount: fmt(eth.data?.value, 6), eth: ethNum(eth.data?.value) },
    { key: "weth", asset: "WETH", where: "Wallet", amount: fmt(wethBal, 6), eth: ethNum(wethBal) },
    {
      key: "captain",
      asset: "CAPTAIN",
      where: <Link href="/harbour">Wallet · adrift</Link>,
      amount: fmt(captainBal, 4),
      eth: ethNum(captainEth),
      note:
        captainBal && captainBal > 0n && sellQuote.isError
          ? "No quote: the Harbour is not trading right now."
          : "What selling it all would pay now, fee included.",
    },
    {
      key: "rewards",
      asset: "Rewards",
      where: <Link href="/plunder">Plunder · ready to claim</Link>,
      amount: claimableText,
      eth: ethNum(claimable),
      note: "Paid in stock; valued at each pool's price now.",
    },
  ];
  STOCKS.forEach((s, i) => {
    const r = stockBals.data?.[i];
    const bal = r?.status === "success" ? (r.result as bigint) : undefined;
    if (!bal) return;
    const price = mid(s.nadoProductId);
    rows.push({
      key: `stock-${s.ticker}`,
      asset: s.ticker,
      where: <Link href="/storms">Wallet · {s.symbol}</Link>,
      amount: fmt(bal, 6, s.decimals),
      usd: price ? price.times(formatUnits(bal, s.decimals)).toNumber() : undefined,
      onInk: true,
      note: price ? undefined : "No Nado price right now; not counted.",
    });
  });
  if (isBeneficiary) {
    rows.push({
      key: "vesting",
      asset: "CAPTAIN",
      where: <Link href="/admin">Team vesting · releasable</Link>,
      amount: fmt(releasable, 4),
      note: "Not counted until released.",
    });
  }

  const usdt = quoteBalance(nado.data);
  rows.push({ key: "usdt0", asset: "USDT0", where: <Link href="/storms">Storms · Nado</Link>, amount: num(usdt), usd: usdt?.toNumber() });
  for (const m of STORM_MARKETS) {
    const amount = nado.data?.get(m.productId)?.div(X18);
    if (!amount || amount.isZero()) continue;
    const price = mid(m.productId);
    rows.push({
      key: `nado-${m.productId}`,
      asset: m.ticker,
      where: <Link href="/storms">Storms · Nado</Link>,
      amount: num(amount, 6),
      usd: price ? amount.times(price).toNumber() : undefined,
    });
  }

  // Stocks are valued in USD; the "On Ink" figure shows them in ETH too.
  const stocksUsd = rows.reduce((s, r) => s + (r.onInk ? (r.usd ?? 0) : 0), 0);
  const onChainEth =
    rows.reduce((s, r) => s + (r.eth ?? 0), 0) + (ethUsd ? stocksUsd / ethUsd : 0);
  const stormsUsd = rows.reduce((s, r) => s + (r.onInk ? 0 : (r.usd ?? 0)), 0);
  const total = ethUsd !== undefined ? onChainEth * ethUsd + stormsUsd : undefined;
  const loading = eth.isLoading || tokens.isLoading;

  return (
    <section className="card">
      <div className="stats">
        <div className="stat">
          <div className="stat-label">Total value</div>
          <div className="stat-value">{loading ? "…" : usd(total)}</div>
        </div>
        <div className="stat">
          <div className="stat-label">On Ink</div>
          <div className="stat-value">{loading ? "…" : `${onChainEth.toLocaleString("en-US", { maximumFractionDigits: 5 })} ETH`}</div>
        </div>
        <div className="stat">
          <div className="stat-label">On Storms</div>
          <div className="stat-value">{nado.isLoading ? "…" : usd(stormsUsd)}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Open orders</div>
          <div className="stat-value">
            <Link href="/storms">{orders.data ? orders.data.length : "…"}</Link>
          </div>
        </div>
      </div>

      <table className="table" style={{ marginTop: 16 }}>
        <thead>
          <tr>
            <th>Asset</th>
            <th>Where</th>
            <th className="num">Amount</th>
            <th className="num">Value</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>
                <strong>{r.asset}</strong>
                {r.note && <div className="small muted">{r.note}</div>}
              </td>
              <td className="small">{r.where}</td>
              <td className="num">{r.amount}</td>
              <td className="num">
                {r.eth !== undefined ? (
                  <>
                    {usd(ethUsd !== undefined ? r.eth * ethUsd : undefined)}
                    <div className="small muted">{r.eth.toLocaleString("en-US", { maximumFractionDigits: 6 })} ETH</div>
                  </>
                ) : (
                  usd(r.usd)
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="small muted" style={{ marginTop: 10 }}>
        ETH, stock and Storms prices are Nado&apos;s mid prices{ethUsd ? ` (ETH ${usd(ethUsd)})` : ""}; a stock in your
        wallet is the same token Nado trades. Anchored captains are
        not in the total: they no longer hold CAPTAIN and only trade as NFTs.
      </p>
    </section>
  );
}
