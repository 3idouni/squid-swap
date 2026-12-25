"use client";

import { useState } from "react";
import { formatUnits, parseEther } from "viem";
import { useAccount, useBalance, usePublicClient, useReadContract } from "wagmi";
import { launchHookAbi, launchQuoterAbi, launchRouterAbi, launchTokenAbi } from "@/abi";
import { chain, explorerTx, type LaunchpadDeployment } from "@/lib/network";
import { UNIT, fmt, parseAmount, withSlippage } from "@/lib/format";
import type { Collection } from "@/lib/launch";
import { useIsSafe } from "@/lib/safe";
import { deadline, useTx } from "@/lib/useTx";
import { AmountInput } from "@/components/AmountInput";
import { openConnect } from "@/components/ConnectButton";
import { TxStage, type StagePhase } from "@/components/tx/TxStage";
import { TxStatus } from "@/components/TxStatus";

type Side = "buy" | "sell";
type Ticket = { action: string; summary: string; from: string; to: string; approval: boolean };

const SLIPPAGE_BPS = 100n; // 1%
const GAS_RESERVE = parseEther("0.001");
/// Each whole token creates an NFT in the buyer's wallet, so gas grows with it.
const MAX_PER_BUY = 100n;
const LIMIT_WINDOW = 600;
const PHASE: Record<string, StagePhase | null> = { idle: null, signing: "sign", queued: "queued", pending: "confirm", done: "success", error: "error" };

export function LaunchTrade({ d, c }: { d: LaunchpadDeployment; c: Collection }) {
  const { address, chainId } = useAccount();
  const [side, setSide] = useState<Side>("buy");
  const [whole, setWhole] = useState(true); // buy whole NFTs, or spend an ETH amount
  const [text, setText] = useState("1");
  const [ticket, setTicket] = useState<Ticket>();
  const [stageOpen, setStageOpen] = useState(false);
  const tx = useTx();
  const client = usePublicClient();
  const isSafe = useIsSafe();

  const eth = useBalance({ address, query: { enabled: !!address } });
  const token = { address: c.token, abi: launchTokenAbi } as const;
  const balanceRead = useReadContract({ ...token, functionName: "balanceOf", args: [address!], query: { enabled: !!address } });
  const allowance = useReadContract({
    ...token,
    functionName: "allowance",
    args: [address!, d.router],
    query: { enabled: !!address && side === "sell" },
  });
  const limited = useReadContract({ address: d.hook, abi: launchHookAbi, functionName: "buyLimitActive", args: [c.token] });
  const early = useReadContract({
    address: d.hook,
    abi: launchHookAbi,
    functionName: "earlyBuyRemaining",
    args: [c.token, address!],
    query: { enabled: !!address && limited.data === true },
  });

  const buyWhole = side === "buy" && whole;
  const amount = buyWhole ? (/^\d{1,6}$/.test(text.trim()) ? BigInt(text.trim()) * UNIT : null) : parseAmount(text);
  const hasAmount = amount !== null && amount > 0n;
  const quoter = { address: d.quoter, abi: launchQuoterAbi } as const;
  const live = { refetchInterval: 4_000, retry: false };
  const qTokens = useReadContract({ ...quoter, functionName: "quoteBuyExactTokens", args: [c.token, amount ?? 0n], query: { ...live, enabled: buyWhole && hasAmount } });
  const qEth = useReadContract({ ...quoter, functionName: "quoteBuyExactEth", args: [c.token, amount ?? 0n], query: { ...live, enabled: side === "buy" && !whole && hasAmount } });
  const qSell = useReadContract({ ...quoter, functionName: "quoteSellExactTokens", args: [c.token, amount ?? 0n], query: { ...live, enabled: side === "sell" && hasAmount } });
  const quote = side === "sell" ? qSell : whole ? qTokens : qEth;
  const [quoted, fee] = hasAmount ? (quote.data ?? []) : [];
  const ethIn = side === "buy" ? (whole ? quoted : (amount ?? undefined)) : undefined;
  const tokensOut = side === "buy" ? (whole ? (amount ?? undefined) : quoted) : undefined;
  const ethOut = side === "sell" ? quoted : undefined;
  const maxIn = ethIn === undefined ? undefined : whole ? withSlippage(ethIn, SLIPPAGE_BPS, true) : ethIn;

  const balance = balanceRead.data ?? 0n;
  const over = side === "sell" ? hasAmount && amount! > balance : maxIn !== undefined && eth.data !== undefined && maxIn > eth.data.value;
  const needsApproval = side === "sell" && hasAmount && (allowance.data ?? 0n) < amount!;
  const dissolves = side === "sell" && hasAmount && !over ? balance / UNIT - (balance - amount!) / UNIT : 0n;
  const limitLeft = limited.data ? early.data : undefined;
  const limitEnds = new Date((c.launchedAt + LIMIT_WINDOW) * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  let blocker: string | null = null;
  if (address && chainId !== chain.id) blocker = `Switch your wallet to ${chain.name}.`;
  else if (!hasAmount) blocker = null;
  else if (side === "buy" && tokensOut !== undefined && tokensOut > MAX_PER_BUY * UNIT) blocker = `At most ${MAX_PER_BUY} NFTs per buy. Split it into several buys.`;
  else if (side === "buy" && limitLeft !== undefined && tokensOut !== undefined && tokensOut > limitLeft)
    blocker =
      limitLeft === 0n
        ? "This wallet has reached the limit of the first 10 minutes: 1% of the collection."
        : `In the first 10 minutes a wallet can buy 1% of the collection. You have ${fmt(limitLeft, 2)} left.`;
  else if (quote.isError) blocker = "The pool cannot fill this amount.";

  async function submit() {
    if (!address || !hasAmount) return;
    const approval = needsApproval;
    const n = text.trim();
    setTicket(
      side === "buy"
        ? {
            action: "Buy",
            summary: whole ? `${n} ${c.symbol} for at most ${fmt(maxIn, 5)} ETH` : `${n} ETH for about ${fmt(tokensOut, 4)} ${c.symbol}`,
            from: "ETH",
            to: c.symbol,
            approval: false,
          }
        : approval
          ? { action: "Approval", summary: `Allow the launchpad router to sell exactly ${n} ${c.symbol}`, from: c.symbol, to: "ROUTER", approval: true }
          : { action: "Sell", summary: `${n} ${c.symbol} for about ${fmt(ethOut, 5)} ETH`, from: c.symbol, to: "ETH", approval: false },
    );
    setStageOpen(true);
    if (approval) {
      await tx.send({ ...token, functionName: "approve", args: [d.router, amount!] });
      return;
    }
    const until = await deadline(client);
    const router = { address: d.router, abi: launchRouterAbi } as const;
    let ok = false;
    if (side === "sell") {
      ok = await tx.send({ ...router, functionName: "sellExactTokens", args: [c.token, amount!, withSlippage(ethOut!, SLIPPAGE_BPS, false), address, until] });
    } else if (whole) {
      ok = await tx.send({ ...router, functionName: "buyExactTokens", args: [c.token, amount!, address, until], value: maxIn });
    } else {
      ok = await tx.send({ ...router, functionName: "buyExactEth", args: [c.token, withSlippage(tokensOut!, SLIPPAGE_BPS, false), address, until], value: amount! });
    }
    if (ok) setText(side === "buy" && whole ? "1" : "");
  }

  const phase = PHASE[tx.state.status];
  if (phase && stageOpen && ticket) {
    const hash = tx.state.status === "pending" || tx.state.status === "done" ? tx.state.hash : undefined;
    return (
      <section className="card">
        <TxStage
          phase={phase}
          action={ticket.action}
          network={chain.name}
          viaSafe={isSafe}
          from={{ symbol: ticket.from }}
          to={{ symbol: ticket.to }}
          summary={ticket.summary}
          details={
            phase === "success" && ticket.action === "Buy" ? (
              <p className="small muted" style={{ textAlign: "center", margin: 0 }}>
                Each whole {c.symbol} is now an NFT in your wallet. Lock one in to draw its artwork and start earning.
              </p>
            ) : undefined
          }
          hash={hash}
          explorerUrl={hash ? explorerTx(hash) : null}
          error={tx.state.status === "error" ? tx.state.message : undefined}
          onRetry={tx.state.status === "error" ? submit : undefined}
          onClose={() => {
            setStageOpen(false);
            if (!tx.busy) tx.reset();
          }}
          doneLabel={ticket.approval ? "Continue to sell" : "Done"}
        />
      </section>
    );
  }

  const share = (p: number) => {
    if (side === "sell") return setText(formatUnits((balance * BigInt(p)) / 100n, 18));
    const have = eth.data?.value ?? 0n;
    setText(formatUnits(p === 100 ? have - GAS_RESERVE : (have * BigInt(p)) / 100n, 18));
  };
  const showShares = !!address && (side === "sell" ? balance > 0n : !whole && (eth.data?.value ?? 0n) > GAS_RESERVE);
  const perNft =
    side === "buy" && ethIn !== undefined && tokensOut ? (ethIn * UNIT) / tokensOut : ethOut !== undefined && hasAmount ? (ethOut * UNIT) / amount! : undefined;

  return (
    <section className="card">
      <div className="tabs" role="tablist">
        {(["buy", "sell"] as Side[]).map((s) => (
          <button
            key={s}
            role="tab"
            aria-selected={side === s}
            className={side === s ? "tab active" : "tab"}
            onClick={() => {
              setSide(s);
              setText(s === "buy" && whole ? "1" : "");
              tx.reset();
            }}
          >
            {s === "buy" ? "Buy" : "Sell"}
          </button>
        ))}
      </div>
      <div className="stack">
        {limited.data && side === "buy" && (
          <div className="notice notice-info">
            <strong>Just launched.</strong> Until {limitEnds}, each wallet can buy at most 1% of the collection. Someone with many wallets can get around this.
          </div>
        )}
        <div className="field">
          <div className="field-top">
            <span>{side === "sell" ? `${c.symbol} to sell` : whole ? "NFTs to buy" : "ETH to spend"}</span>
            {side === "sell" ? (
              <button className="link-btn" onClick={() => share(100)}>
                Balance {fmt(balance)}
              </button>
            ) : (
              <button
                className="link-btn"
                onClick={() => {
                  setWhole(!whole);
                  setText(whole ? "" : "1");
                }}
              >
                {whole ? "Spend ETH instead" : "Buy whole NFTs instead"}
              </button>
            )}
          </div>
          <div className="field-main">
            <AmountInput whole={buyWhole} value={text} onValue={setText} aria-label="Amount" />
            <span className="unit">{side === "buy" && !whole ? "ETH" : c.symbol}</span>
          </div>
          {showShares && (
            <div className="field-foot">
              <span className="tabular">{side === "buy" ? `Balance ${fmt(eth.data!.value, 5)} ETH` : ""}</span>
              <span className="pcts">
                {[25, 50, 75, 100].map((p) => (
                  <button key={p} className="pct" onClick={() => share(p)}>
                    {p === 100 ? "MAX" : `${p}%`}
                  </button>
                ))}
              </span>
            </div>
          )}
        </div>
        <dl className="kv">
          <dt>{side === "sell" || !whole ? "You receive (about)" : "You pay (max, 1% slippage)"}</dt>
          <dd>{!hasAmount ? "–" : side === "sell" ? `${fmt(ethOut, 5)} ETH` : whole ? `${fmt(maxIn, 5)} ETH` : `${fmt(tokensOut, 4)} ${c.symbol}`}</dd>
          <dt>Price per NFT</dt>
          <dd>{hasAmount ? `${fmt(perNft, 5)} ETH` : "–"}</dd>
          <dt>Fee (3%, included)</dt>
          <dd>{hasAmount ? `${fmt(fee, 6)} ETH` : "–"}</dd>
        </dl>
        {dissolves > 0n && (
          <div className="notice notice-warn">
            This sale takes {String(dissolves)} loose {dissolves === 1n ? "NFT" : "NFTs"} out of your wallet. Locked-in NFTs are never touched.
          </div>
        )}
        {blocker && <div className="notice notice-info">{blocker}</div>}
        {!address ? (
          <button className="btn btn-primary btn-block" onClick={openConnect}>
            Connect wallet
          </button>
        ) : (
          <button className="btn btn-primary btn-block" disabled={!hasAmount || !!blocker || over || tx.busy || quoted === undefined} onClick={submit}>
            {tx.busy
              ? "Working…"
              : !hasAmount
                ? "Enter an amount"
                : over
                  ? side === "sell"
                    ? `Insufficient ${c.symbol} balance`
                    : "Insufficient ETH balance"
                  : side === "sell"
                    ? needsApproval
                      ? `Approve ${c.symbol}`
                      : "Sell"
                    : whole
                      ? `Buy ${text.trim()} NFT${text.trim() === "1" ? "" : "s"}`
                      : "Buy"}
          </button>
        )}
        {!stageOpen && tx.state.status !== "idle" && (
          <button className="link-btn" style={{ width: "100%" }} onClick={() => setStageOpen(true)}>
            <TxStatus state={tx.state} doneText={ticket?.approval ? "Approved." : "Done."} />
          </button>
        )}
      </div>
    </section>
  );
}
