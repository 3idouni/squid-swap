"use client";

import { useEffect, useRef, useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, parseEther, type Address, type Hash } from "viem";
import { useAccount, useBalance, usePublicClient, useReadContract, useSendTransaction, useSwitchChain, useWriteContract } from "wagmi";
import { useQueryClient } from "@tanstack/react-query";
import { isTrusted, LIFI_DIAMOND, lookupToken, NATIVE, SWAP_CHAIN, useQuote, useTokens, type Token } from "@/lib/lifi";
import { isRewardStock } from "@/lib/stocks";
import { fmt, parseAmount, shortAddress } from "@/lib/format";
import { describeError } from "@/lib/useTx";
import { isLocal } from "@/lib/network";
import { sendSafeBatch, useIsSafe, waitForSafeExecution } from "@/lib/safe";
import { TokenLogo, TokenPicker } from "./TokenPicker";
import { Icon } from "@/components/brand";
import { AmountInput } from "@/components/AmountInput";
import { SquidSwitch } from "./SquidSwitch";
import { TxStage, type StagePhase } from "@/components/tx/TxStage";
import { MiniKraken } from "@/components/tx/Kraken";
import { toast } from "@/components/Toasts";
import { openConnect } from "@/components/ConnectButton";
import { strike } from "@/lib/strike";

const SLIPPAGES = [0.001, 0.005, 0.01];
const DEFAULT_TO = "0x0200C29006150606B650577BBE7B6248F58470c1"; // USD₮0
/// MAX on native ETH keeps this much for gas (Ink swaps cost cents).
const GAS_RESERVE = parseEther("0.0003");
// On the local fork, transactions never reach the real explorer.
const explorer = isLocal ? undefined : SWAP_CHAIN.blockExplorers?.default.url;

type Status =
  | { kind: "idle" }
  | { kind: "prep"; what: "swap" }
  | { kind: "signing"; what: "approval" | "swap" }
  | { kind: "queued"; what: "approval" | "swap" }
  | { kind: "pending"; what: "approval" | "swap"; hash: Hash }
  | { kind: "done"; what: "approval" | "swap"; text: string; hash: Hash }
  | { kind: "error"; what: "approval" | "swap"; text: string; hash?: Hash };

/// What the stage shows, frozen when the transaction starts.
type Ticket = { from: Token; to: Token; payText: string; receiveText: string };

function useTokenBalance(t: Token | undefined, account: Address | undefined) {
  const native = useBalance({
    address: account,
    chainId: SWAP_CHAIN.id,
    query: { enabled: !!account && t?.address === NATIVE, refetchInterval: 10_000 },
  });
  const erc20 = useReadContract({
    address: t?.address,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [account!],
    chainId: SWAP_CHAIN.id,
    query: { enabled: !!account && !!t && t.address !== NATIVE, refetchInterval: 10_000 },
  });
  return t?.address === NATIVE ? native.data?.value : erc20.data;
}

function usd(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n)) return "—";
  if (n > 0 && n < 0.01) return "<$0.01";
  return `$${n.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`;
}

const PHASE: Record<Status["kind"], StagePhase | null> = {
  idle: null,
  prep: "prep",
  signing: "sign",
  queued: "queued",
  pending: "confirm",
  done: "success",
  error: "error",
};

/// Any Ink token for any other, routed by LI.FI across Ink's DEXs.
/// `select`: the token to buy (the home page's stock bubbles); a new
/// `nonce` re-applies the same address. Ignored while a swap is running.
/// No footer text (owner, 2026-12-05): the fees show in the quote rows.
export function TokenSwap({ select }: { select?: { address: string; nonce: number } } = {}) {
  const { address, chainId } = useAccount();
  const tokens = useTokens();
  const [from, setFrom] = useState<Token>();
  const [to, setTo] = useState<Token>();
  const [text, setText] = useState("");
  const [slippage, setSlippage] = useState(0.005);
  const [picking, setPicking] = useState<"from" | "to" | null>(null);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [ticket, setTicket] = useState<Ticket>();
  const [stageOpen, setStageOpen] = useState(false);
  const [settings, setSettings] = useState(false);
  const [acceptRisk, setAcceptRisk] = useState(false);
  const [rateFlipped, setRateFlipped] = useState(false);
  const isSafe = useIsSafe();
  const settingsRef = useRef<HTMLDivElement>(null);

  const client = usePublicClient({ chainId: SWAP_CHAIN.id });
  const queryClient = useQueryClient();
  const { switchChain, isPending: switching } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const { sendTransactionAsync } = useSendTransaction();

  // Default pair once the list is in: ETH → USD₮0, or ETH → ?to= (links
  // from the stocks table). Only tokens in LI.FI's list are taken from the URL.
  useEffect(() => {
    if (!tokens.data || from) return;
    const wanted = new URLSearchParams(window.location.search).get("to")?.toLowerCase();
    const linked = wanted ? tokens.data.find((t) => t.address.toLowerCase() === wanted) : undefined;
    setFrom(tokens.data.find((t) => t.address === NATIVE));
    setTo(linked ?? tokens.data.find((t) => t.address.toLowerCase() === DEFAULT_TO.toLowerCase()));
    // Our listed stocks route on LI.FI but are not all in its Ink list: look them up.
    if (wanted && !linked && isRewardStock(wanted)) lookupToken(wanted).then(setTo, () => {});
  }, [tokens.data, from]);

  useEffect(() => {
    if (!select || !tokens.data) return;
    if (status.kind !== "idle" && status.kind !== "done" && status.kind !== "error") return;
    const wanted = select.address.toLowerCase();
    const apply = (t: Token) => {
      setTo(t);
      if (from?.address.toLowerCase() === wanted) setFrom(tokens.data!.find((x) => x.address === NATIVE));
    };
    const listed = tokens.data.find((t) => t.address.toLowerCase() === wanted);
    if (listed) apply(listed);
    else if (isRewardStock(wanted)) lookupToken(wanted).then(apply, () => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [select?.nonce, tokens.data]);

  useEffect(() => {
    if (!settings) return;
    const onDown = (e: MouseEvent) => settingsRef.current && !settingsRef.current.contains(e.target as Node) && setSettings(false);
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [settings]);

  const fromBal = useTokenBalance(from, address);
  const toBal = useTokenBalance(to, address);
  const amount = from ? parseAmount(text, from.decimals) : null;
  const quote = useQuote({ from, to, amount, account: address, slippage });
  const q = quote.data;

  const allowance = useReadContract({
    address: from?.address,
    abi: erc20Abi,
    functionName: "allowance",
    args: [address!, LIFI_DIAMOND],
    chainId: SWAP_CHAIN.id,
    query: { enabled: !!address && !!from && from.address !== NATIVE },
  });
  const needsApproval = !!from && from.address !== NATIVE && !!amount && (allowance.data ?? 0n) < amount;

  const impact =
    q?.fromAmountUSD && q.toAmountUSD !== undefined ? (q.toAmountUSD - q.fromAmountUSD) / q.fromAmountUSD : undefined;
  const bigLoss = impact !== undefined && impact < -0.05;
  // Our listed stocks are checked on-chain (lib/stocks.ts), whatever LI.FI's flag says.
  const risky = !!to && !isTrusted(to) && !isRewardStock(to.address);
  const rate =
    q && from && to && q.fromAmount > 0n
      ? Number(formatUnits(q.toAmount, to.decimals)) / Number(formatUnits(q.fromAmount, from.decimals))
      : undefined;

  useEffect(() => setAcceptRisk(false), [to?.address]);

  const insufficient = !!amount && fromBal !== undefined && amount > fromBal;
  let blocker: string | null = null;
  if (!address) blocker = "Connect wallet";
  else if (!from || !to) blocker = "Select a token";
  else if (!amount || amount === 0n) blocker = "Enter an amount";
  else if (from.address === to.address) blocker = "Pick two different tokens";
  else if (insufficient) blocker = `Insufficient ${from.symbol} balance`;
  else if (quote.isError) blocker = quote.error.message;
  else if (!q) blocker = quote.isFetching ? "Finding the best route…" : "No quote yet";
  else if (risky && !acceptRisk) blocker = "Confirm the unverified token first";

  const busy = status.kind === "prep" || status.kind === "signing" || status.kind === "queued" || status.kind === "pending";
  const wrongChain = !!address && chainId !== SWAP_CHAIN.id;
  const phase = PHASE[status.kind];

  function freezeTicket() {
    if (!from || !to) return;
    setTicket({
      from,
      to,
      payText: `${text} ${from.symbol}`,
      receiveText: q ? `about ${fmt(q.toAmount, 6, to.decimals)} ${to.symbol}` : to.symbol,
    });
    setStageOpen(true);
  }

  async function wait(hash: Hash, what: "approval" | "swap") {
    setStatus({ kind: "pending", what, hash });
    if (what === "swap") strike(0.6);
    const receipt = await client!.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw Object.assign(new Error(`The ${what} reverted.`), { hash });
  }

  async function approve() {
    if (!from || !amount) return;
    freezeTicket();
    try {
      setStatus({ kind: "signing", what: "approval" });
      // Exact amount only: nothing left approved after the swap.
      const hash = await writeContractAsync({
        address: from.address,
        abi: erc20Abi,
        functionName: "approve",
        args: [LIFI_DIAMOND, amount],
        chainId: SWAP_CHAIN.id,
        // wagmi types chainId against the registered chain tuple; Ink is in it.
      } as never);
      await wait(hash, "approval");
      await allowance.refetch();
      setStatus({ kind: "done", what: "approval", text: `${from.symbol} approved for this swap. Now swap.`, hash });
    } catch (e) {
      setStatus({ kind: "error", what: "approval", text: describeError(e), hash: (e as { hash?: Hash }).hash });
    }
  }

  async function swap() {
    freezeTicket();
    try {
      setStatus({ kind: "prep", what: "swap" });
      // A quote's transaction carries its price; take a fresh one.
      // A failed refetch still carries the previous quote in `data`: refuse it.
      const r = await quote.refetch();
      const fresh = r.isError ? undefined : r.data;
      if (!fresh) throw new Error(r.error?.message ?? "No quote.");
      setTicket((t) => (t ? { ...t, receiveText: `about ${fmt(fresh.toAmount, 6, to!.decimals)} ${to!.symbol}` } : t));
      setStatus({ kind: "signing", what: "swap" });
      const hash = isSafe
        ? await swapFromSafe(fresh.tx)
        : await sendTransactionAsync({
            to: fresh.tx.to,
            data: fresh.tx.data,
            value: fresh.tx.value,
            gas: fresh.tx.gas ? (fresh.tx.gas * 13n) / 10n : undefined,
            chainId: SWAP_CHAIN.id,
          } as never);
      await wait(hash, "swap");
      const done = `Swapped ${text} ${from!.symbol} for about ${fmt(fresh.toAmount, 6, to!.decimals)} ${to!.symbol}.`;
      setStatus({ kind: "done", what: "swap", text: done, hash });
      strike(1);
      toast({ kind: "ok", title: "Swap confirmed", body: done });
      setText("");
      await queryClient.invalidateQueries({ predicate: (qq) => qq.queryKey[0] !== "lifi" || qq.queryKey[1] !== "tokens" });
    } catch (e) {
      const msg = describeError(e);
      setStatus({ kind: "error", what: "swap", text: msg, hash: (e as { hash?: Hash }).hash });
    }
  }

  /// From a Safe, the exact approval and the swap go in one Safe transaction:
  /// the owners sign once, and the approval is used up by the swap.
  async function swapFromSafe(tx: { to: Address; data: `0x${string}`; value: bigint }): Promise<Hash> {
    const calls = [];
    if (from && from.address !== NATIVE && amount && (allowance.data ?? 0n) < amount) {
      calls.push({
        to: from.address,
        data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [LIFI_DIAMOND, amount] }),
      });
    }
    calls.push({ to: tx.to, data: tx.data, value: tx.value });
    const safeTxHash = await sendSafeBatch(calls);
    setStatus({ kind: "queued", what: "swap" });
    return waitForSafeExecution(safeTxHash);
  }

  function flip() {
    setFrom(to);
    setTo(from);
    setText("");
    setStatus({ kind: "idle" });
  }

  function setPct(p: number) {
    if (fromBal === undefined || !from) return;
    let v = (fromBal * BigInt(p)) / 100n;
    if (p === 100 && from.address === NATIVE) v = fromBal > GAS_RESERVE ? fromBal - GAS_RESERVE : 0n;
    setText(formatUnits(v, from.decimals));
  }

  const pick = (t: Token) => {
    if (picking === "from") {
      if (to && t.address === to.address) setTo(from);
      setFrom(t);
    } else {
      if (from && t.address === from.address) setFrom(to);
      setTo(t);
    }
    setPicking(null);
    setText("");
    setStatus({ kind: "idle" });
  };

  function closeStage() {
    setStageOpen(false);
    if (!busy) setStatus({ kind: "idle" });
  }

  const tokenButton = (t: Token | undefined, side: "from" | "to") => (
    <button className={t ? "token-button" : "token-button empty"} onClick={() => setPicking(side)} aria-label={t ? `${side === "from" ? "Pay with" : "Receive"} ${t.symbol}, change` : "Select a token"}>
      {t ? (
        <>
          <TokenLogo t={t} size={26} />
          {t.symbol}
        </>
      ) : (
        "Select token"
      )}
      <span className="caret" aria-hidden>
        ▼
      </span>
    </button>
  );

  // ---- Transaction stage: the card becomes the Kraken while a transaction runs.
  if (phase && stageOpen && ticket) {
    const isApproval = status.kind !== "idle" && status.what === "approval";
    const hash = "hash" in status ? status.hash : undefined;
    return (
      <section className="card swap-card">
        <TxStage
          phase={phase}
          action={isApproval ? "Approval" : "Swap"}
          network={SWAP_CHAIN.name}
          viaSafe={isSafe}
          from={{ symbol: ticket.from.symbol, logoURI: ticket.from.logoURI }}
          to={isApproval ? { symbol: "LI.FI" } : { symbol: ticket.to.symbol, logoURI: ticket.to.logoURI }}
          summary={
            isApproval
              ? `Allow LI.FI to spend exactly ${ticket.payText}`
              : status.kind === "done"
                ? status.text
                : `${ticket.payText} → ${ticket.receiveText}`
          }
          hash={hash}
          explorerUrl={hash && explorer ? `${explorer}/tx/${hash}` : null}
          error={status.kind === "error" ? status.text : undefined}
          onRetry={status.kind === "error" ? (isApproval ? approve : swap) : undefined}
          onClose={closeStage}
          doneLabel={isApproval ? "Continue to swap" : "New swap"}
        />
      </section>
    );
  }

  const cta = wrongChain && isSafe ? (
    <button className="btn btn-block" disabled>
      This Safe is not on {SWAP_CHAIN.name}
    </button>
  ) : wrongChain ? (
    <button className="btn btn-warn btn-block" disabled={switching} onClick={() => switchChain({ chainId: SWAP_CHAIN.id })}>
      {switching ? "Switching…" : `Switch to ${SWAP_CHAIN.name}`}
    </button>
  ) : !address ? (
    <button className="btn btn-primary btn-block" onClick={openConnect}>
      Connect wallet
    </button>
  ) : needsApproval && !blocker && !isSafe ? (
    <button className="btn btn-primary btn-block" disabled={busy} onClick={approve}>
      {busy ? "Working…" : `Approve ${from?.symbol}`}
    </button>
  ) : (
    <button className="btn btn-primary btn-block" disabled={!!blocker || busy} onClick={swap}>
      {busy ? "Working…" : blocker === "Finding the best route…" ? <><span className="spin" /> Finding the best route…</> : (blocker ?? "Swap")}
    </button>
  );

  return (
    <section className="card swap-card">
      <div className="swap-head">
        <h2>Swap</h2>
        <span className="badge">{SWAP_CHAIN.name}</span>
        <span className="spacer" />
        <span className="small muted">{+(slippage * 100).toFixed(2)}% slippage</span>
        <div className="popover" ref={settingsRef}>
          <button className="icon-btn" aria-label="Swap settings" aria-expanded={settings} onClick={() => setSettings(!settings)}>
            <span style={{ width: 20, height: 20, display: "grid" }}>
              <Icon.gear />
            </span>
          </button>
          {settings && (
            <div className="menu popover-panel" role="dialog" aria-label="Swap settings">
              <strong>Max slippage</strong>
              <p className="small muted" style={{ margin: "4px 0 10px" }}>
                The swap reverts if the price moves against you by more than this.
              </p>
              <div className="row">
                {SLIPPAGES.map((s) => (
                  <button key={s} className={slippage === s ? "chip active" : "chip"} onClick={() => setSlippage(s)}>
                    {s * 100}%
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="stack">
        <div className="swap-fields">
          <div className="field">
            <div className="field-top">
              <span>You pay</span>
              {address && from && fromBal !== undefined && (
                <span className="tabular">
                  Balance {fmt(fromBal, 6, from.decimals)}
                </span>
              )}
            </div>
            <div className="field-main">
              <AmountInput value={text} onValue={setText} aria-label="Amount to pay" />
              {tokenButton(from, "from")}
            </div>
            <div className="field-foot">
              <span className="tabular">{q ? usd(q.fromAmountUSD) : quote.isFetching && amount ? <span className="skel" /> : " "}</span>
              {address && fromBal !== undefined && fromBal > 0n && (
                <span className="pcts">
                  {[25, 50, 75].map((p) => (
                    <button key={p} className="pct" onClick={() => setPct(p)}>
                      {p}%
                    </button>
                  ))}
                  <button className="pct" onClick={() => setPct(100)} title={from?.address === NATIVE ? "Keeps 0.0003 ETH for gas" : undefined}>
                    MAX
                  </button>
                </span>
              )}
            </div>
          </div>

          <div className="flip-wrap">
            <SquidSwitch onClick={flip} label="Swap direction" />
          </div>

          <div className="field">
            <div className="field-top">
              <span>You receive</span>
              {address && to && toBal !== undefined && <span className="tabular">Balance {fmt(toBal, 6, to.decimals)}</span>}
            </div>
            <div className="field-main">
              <input
                readOnly
                tabIndex={-1}
                placeholder="0"
                value={q && to ? fmt(q.toAmount, 6, to.decimals).replace(/,/g, "") : ""}
                aria-label="Amount received (estimate)"
                style={quote.isFetching ? { opacity: 0.55 } : undefined}
              />
              {tokenButton(to, "to")}
            </div>
            <div className="field-foot">
              <span className="tabular">
                {q ? usd(q.toAmountUSD) : quote.isFetching && amount ? <span className="skel" /> : " "}
                {impact !== undefined && <span className={bigLoss ? "text-danger" : ""}> ({(impact * 100).toFixed(2)}%)</span>}
              </span>
            </div>
          </div>
        </div>

        {q && from && to && (
          <dl className="kv details">
            <dt>Rate</dt>
            <dd>
              <button className="link-btn" style={{ color: "inherit", fontSize: 14 }} onClick={() => setRateFlipped(!rateFlipped)} title="Flip the rate">
                {rate
                  ? rateFlipped
                    ? `1 ${to.symbol} = ${(1 / rate).toLocaleString("en-US", { maximumSignificantDigits: 6 })} ${from.symbol}`
                    : `1 ${from.symbol} = ${rate.toLocaleString("en-US", { maximumSignificantDigits: 6 })} ${to.symbol}`
                  : "—"}{" "}
                ⇄
              </button>
            </dd>
            <dt>Price impact</dt>
            <dd className={bigLoss ? "text-danger" : undefined}>{impact !== undefined ? `${(impact * 100).toFixed(2)}%` : "—"}</dd>
            <dt>Minimum received</dt>
            <dd>
              {fmt(q.toAmountMin, 6, to.decimals)} {to.symbol}
            </dd>
            <dt>Route</dt>
            <dd>{q.toolName} via LI.FI</dd>
            {q.fees.map((f) => (
              <FeeRow key={f.name} name={f.name} percentage={f.percentage} usdValue={f.amountUSD} />
            ))}
            <dt>Network fee</dt>
            <dd>{usd(q.gasUSD)}</dd>
          </dl>
        )}

        {bigLoss && (
          <div className="notice notice-danger">
            You get {Math.abs((impact ?? 0) * 100).toFixed(1)}% less value than you pay (thin liquidity or fees). Try a smaller
            amount.
          </div>
        )}
        {risky && to && (
          <div className="notice notice-warn small stack">
            <span>
              <strong>{to.symbol}</strong> is not verified by LI.FI. Anyone can create a token with any name. Check the
              address{" "}
              {explorer ? (
                <a href={`${explorer}/token/${to.address}`} target="_blank" rel="noreferrer">
                  {shortAddress(to.address)}
                </a>
              ) : (
                shortAddress(to.address)
              )}{" "}
              is the one you mean.
            </span>
            <label className="row">
              <input type="checkbox" checked={acceptRisk} onChange={(e) => setAcceptRisk(e.target.checked)} />I checked the
              address
            </label>
          </div>
        )}

        {cta}

        {/* A hidden stage keeps running: a strip brings it back. */}
        {phase && !stageOpen && (
          <button className="txstrip" style={{ width: "100%", cursor: "var(--cursor-click)", font: "inherit", color: "inherit" }} onClick={() => setStageOpen(true)}>
            <MiniKraken mood={status.kind === "done" ? "ok" : status.kind === "error" ? "error" : "busy"} />
            <span className="txstrip-body">
              <strong>
                {status.kind === "done" ? "Confirmed" : status.kind === "error" ? "Failed" : "Transaction in progress"}
              </strong>
              <span className="muted">Show details</span>
            </span>
            {busy && <span className="spin" />}
          </button>
        )}

        {isSafe && (
          <p className="small muted" style={{ margin: 0 }}>
            From a Safe, the approval and the swap are one Safe transaction. The price is set when you propose it: if it moves
            more than your slippage before the owners execute, the swap reverts and nothing is traded.
          </p>
        )}
      </div>

      {picking && <TokenPicker onPick={pick} onClose={() => setPicking(null)} selected={(picking === "from" ? from : to)?.address} />}
    </section>
  );
}

/// LI.FI names its own line "LIFI Fixed Fee"; any other line (our fee, or a
/// shared line that includes it) is shown under LI.FI's name, with its rate.
function FeeRow({ name, percentage, usdValue }: { name: string; percentage?: number; usdValue: number | undefined }) {
  const base = /fixed/i.test(name) ? "LI.FI fee" : /integrator/i.test(name) ? "Squid Swap fee" : name.replace(/^LIFI/, "LI.FI");
  const rate = percentage ? ` (${+(percentage * 100).toFixed(3)}%)` : "";
  return (
    <>
      <dt>
        {base}
        {rate}
      </dt>
      <dd>{usd(usdValue)}</dd>
    </>
  );
}
