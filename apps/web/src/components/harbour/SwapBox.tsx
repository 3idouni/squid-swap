"use client";

import { useState } from "react";
import { formatUnits, zeroAddress } from "viem";
import { useAccount, useBalance, usePublicClient, useReadContract } from "wagmi";
import { captainAbi, quoterAbi, routerAbi } from "@/abi";
import type { Deployment } from "@/lib/network";
import { chain } from "@/lib/network";
import { useHarbourState } from "@/lib/useHarbour";
import { deadline, useTx } from "@/lib/useTx";
import { AmountInput } from "@/components/AmountInput";
import { TxStatus } from "@/components/TxStatus";
import { TxStage, type StagePhase } from "@/components/tx/TxStage";
import { openConnect } from "@/components/ConnectButton";
import { explorerTx } from "@/lib/network";
import { useIsSafe } from "@/lib/safe";
import { parseEther } from "viem";
import {
  FLOOR_FEE_BPS,
  MAX_CAPTAINS_PER_BUY,
  PRESALE_SECONDS,
  UNIT,
  duration,
  fmt,
  parseAmount,
  pct,
  withSlippage,
} from "@/lib/format";

type Side = "buy" | "sell";
type BuyUnit = "captains" | "eth";
/// Stand-in recipient for quotes before a wallet connects.
const QUOTE_ADDRESS = "0x000000000000000000000000000000000000dEaD" as const;
const SLIPPAGE_BPS = 100n; // 1%
/// "Spend ETH" MAX keeps this much for gas.
const GAS_RESERVE = parseEther("0.001");

/// What the stage shows, frozen when the transaction starts.
type Ticket = { action: string; summary: string; from: string; to: string; approval: boolean };
const PHASE: Record<string, StagePhase | null> = { idle: null, signing: "sign", queued: "queued", pending: "confirm", done: "success", error: "error" };

export function SwapBox({ d }: { d: Deployment }) {
  const { address, chainId } = useAccount();
  const who = address ?? zeroAddress;
  // The quoter refuses the zero address: price for a burn address until a wallet connects.
  const quoteFor = address ?? QUOTE_ADDRESS;
  const h = useHarbourState(d);
  const [side, setSide] = useState<Side>("buy");
  const [unitChoice, setBuyUnit] = useState<BuyUnit>("captains");
  const [typed, setText] = useState("1");
  const [penaltyOk, setPenaltyOk] = useState(false);
  // During the presale the public can buy at the 90% launch fee, by ETH amount
  // only (the contract refuses exact captain amounts above a 50% fee).
  const penalty =
    side === "buy" && !!h.launched && !!h.launchWindowOpen && h.buyFeeBps !== undefined && h.buyFeeBps > FLOOR_FEE_BPS;
  // A holder with presale allowance left buys whole captains only: an ETH
  // amount could go past the allowance. Wallets on the hook's 3% list (early
  // access, DECISIONS 16) never use an allowance, so it must not limit them.
  const presaleLeft = h.presaleRemaining ?? 0n;
  const presaleOn =
    !!h.launched && !!h.launchWindowOpen && presaleLeft > 0n && h.feeBps !== undefined && h.feeBps > FLOOR_FEE_BPS;
  const forcedUnit: BuyUnit | null = penalty ? "eth" : presaleOn && side === "buy" ? "captains" : null;
  const buyUnit: BuyUnit = forcedUnit ?? unitChoice;
  // An amount typed in one unit must never be read in the other.
  const text = buyUnit === unitChoice ? typed : buyUnit === "captains" ? "1" : "";
  const tx = useTx();
  const client = usePublicClient();
  const isSafe = useIsSafe();
  const [ticket, setTicket] = useState<Ticket>();
  const [stageOpen, setStageOpen] = useState(false);

  const eth = useBalance({ address, query: { enabled: !!address } });
  const captainBal = useReadContract({
    address: d.captain,
    abi: captainAbi,
    functionName: "balanceOf",
    args: [who],
    query: { enabled: !!address },
  });
  const allowance = useReadContract({
    address: d.captain,
    abi: captainAbi,
    functionName: "allowance",
    args: [who, d.router],
    query: { enabled: !!address && side === "sell" },
  });

  const wholeOnly = side === "buy" && buyUnit === "captains";
  const amount = wholeOnly ? (/^\d+$/.test(text.trim()) ? BigInt(text.trim()) * UNIT : null) : parseAmount(text);
  const hasAmount = amount !== null && amount > 0n;

  const buyCaptainQuote = useReadContract({
    address: d.quoter,
    abi: quoterAbi,
    functionName: "quoteBuyExactCaptain",
    args: [amount ?? 0n, quoteFor],
    query: { enabled: side === "buy" && buyUnit === "captains" && hasAmount, refetchInterval: 4_000 },
  });
  const buyEthQuote = useReadContract({
    address: d.quoter,
    abi: quoterAbi,
    functionName: "quoteBuyExactEth",
    args: [amount ?? 0n, quoteFor],
    query: { enabled: side === "buy" && buyUnit === "eth" && hasAmount, refetchInterval: 4_000 },
  });
  const sellQuote = useReadContract({
    address: d.quoter,
    abi: quoterAbi,
    functionName: "quoteSellExactCaptain",
    args: [amount ?? 0n, quoteFor],
    query: { enabled: side === "sell" && hasAmount, refetchInterval: 4_000 },
  });

  // Normalise the three quotes into what the buyer pays and receives.
  let ethIn: bigint | undefined;
  let captainOut: bigint | undefined;
  let ethOut: bigint | undefined;
  let feeWeth: bigint | undefined;
  let quoteError = false;
  if (side === "buy" && buyUnit === "captains") {
    if (buyCaptainQuote.data) [ethIn, , feeWeth] = buyCaptainQuote.data;
    captainOut = amount ?? undefined;
    quoteError = buyCaptainQuote.isError;
  } else if (side === "buy") {
    if (buyEthQuote.data) [captainOut, , feeWeth] = buyEthQuote.data;
    ethIn = amount ?? undefined;
    quoteError = buyEthQuote.isError;
  } else {
    if (sellQuote.data) [ethOut, , feeWeth] = sellQuote.data;
    quoteError = sellQuote.isError;
  }

  // Buying for yourself can cost less than selling: the Inkysquad presale.
  const feeBps = side === "buy" ? h.buyFeeBps : h.feeBps;
  const presaleEnds = h.launchedAt ? new Date((Number(h.launchedAt) + PRESALE_SECONDS) * 1000) : undefined;
  const endsAt = presaleEnds?.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  // What the same captains would cost at the normal fee, at the current price.
  const normalCost =
    penalty && hasAmount ? (amount! * (10_000n - h.buyFeeBps!)) / (10_000n - FLOOR_FEE_BPS) : undefined;
  const tooMany = side === "buy" && captainOut !== undefined && captainOut > MAX_CAPTAINS_PER_BUY * UNIT;
  const balance = captainBal.data ?? 0n;
  const overBalance =
    side === "sell" ? hasAmount && amount! > balance : hasAmount && ethIn !== undefined && eth.data !== undefined && ethIn > eth.data.value;
  const needsApproval = side === "sell" && hasAmount && (allowance.data ?? 0n) < amount!;
  const dissolves = side === "sell" && hasAmount && !overBalance ? balance / UNIT - (balance - amount!) / UNIT : 0n;

  // Why the button is off, in priority order.
  let blocker: string | null = null;
  if (!address) blocker = "Connect a wallet to trade.";
  else if (chainId !== chain.id) blocker = `Switch your wallet to ${chain.name}.`;
  else if (h.launched === false) blocker = "Captains are not launched yet.";
  else if (h.paused) blocker = "Trading is paused. An emergency pause ends on its own within 24 h.";
  else if (presaleOn && side === "buy" && hasAmount && amount! > presaleLeft)
    blocker = `Your presale allowance has ${fmt(presaleLeft, 0)} captain${presaleLeft === UNIT ? "" : "s"} left. The rest opens at 3% when the presale ends${endsAt ? ` at ${endsAt}` : ""}.`;
  else if (!penalty && feeBps !== undefined && feeBps > FLOOR_FEE_BPS) {
    blocker =
      h.markedFor && h.markedFor > 0n && !h.launchWindowOpen
        ? `This wallet bought during the launch window and is marked for ${duration(h.markedFor)}: every swap costs ${pct(feeBps)} until then.`
        : `Selling costs ${pct(feeBps)} during the presale. It goes back to 3%${endsAt ? ` at ${endsAt}` : " when the presale ends"}.`;
  } else if (!hasAmount) blocker = "Enter an amount.";
  else if (tooMany) blocker = `At most ${MAX_CAPTAINS_PER_BUY} captains per buy (gas limit). Split it into several buys.`;
  else if (overBalance) blocker = side === "sell" ? "More than your CAPTAIN balance." : "Not enough ETH.";
  else if (quoteError) blocker = "The pool cannot fill this amount.";
  else if (penalty && !penaltyOk) blocker = "Tick the box above to accept the presale penalty.";

  async function submit() {
    if (!address || !hasAmount) return;
    const approval = side === "sell" && needsApproval;
    setTicket(
      side === "buy"
        ? {
            action: "Buy",
            summary:
              buyUnit === "captains"
                ? `${text.trim()} CAPTAIN for at most ${fmt(ethIn !== undefined ? withSlippage(ethIn, SLIPPAGE_BPS, true) : undefined, 5)} ETH`
                : `${text.trim()} ETH for about ${fmt(captainOut, 4)} CAPTAIN`,
            from: "ETH",
            to: "CAPT",
            approval: false,
          }
        : approval
          ? { action: "Approval", summary: `Allow the router to sell exactly ${text.trim()} CAPTAIN`, from: "CAPT", to: "ROUTER", approval: true }
          : { action: "Sell", summary: `${text.trim()} CAPTAIN for about ${fmt(ethOut, 5)} ETH`, from: "CAPT", to: "ETH", approval: false },
    );
    setStageOpen(true);
    if (side === "buy" && buyUnit === "captains" && ethIn !== undefined) {
      const ok = await tx.send({
        address: d.router,
        abi: routerAbi,
        functionName: "buyExactCaptain",
        args: [amount!, address, await deadline(client)],
        value: withSlippage(ethIn, SLIPPAGE_BPS, true),
      });
      if (ok) setText("1");
    } else if (side === "buy" && captainOut !== undefined) {
      const ok = await tx.send({
        address: d.router,
        abi: routerAbi,
        functionName: "buyExactEth",
        args: [withSlippage(captainOut, SLIPPAGE_BPS, false), address, await deadline(client)],
        value: amount!,
      });
      setPenaltyOk(false);
      if (ok) setText("");
    } else if (side === "sell" && ethOut !== undefined) {
      if (needsApproval) {
        await tx.send({ address: d.captain, abi: captainAbi, functionName: "approve", args: [d.router, amount!] });
        return;
      }
      const ok = await tx.send({
        address: d.router,
        abi: routerAbi,
        functionName: "sellExactCaptainForEth",
        args: [amount!, withSlippage(ethOut, SLIPPAGE_BPS, false), address, await deadline(client)],
      });
      if (ok) setText("");
    }
  }

  const pricePerCaptain =
    side === "buy" && ethIn !== undefined && captainOut !== undefined && captainOut > 0n
      ? (ethIn * UNIT) / captainOut
      : side === "sell" && ethOut !== undefined && hasAmount
        ? (ethOut * UNIT) / amount!
        : undefined;

  const label =
    side === "sell"
      ? needsApproval
        ? "Approve CAPTAIN"
        : "Sell"
      : buyUnit === "captains" && hasAmount
        ? `Buy ${text.trim()} captain${text.trim() === "1" ? "" : "s"}`
        : "Buy";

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
            phase === "success" && !ticket.approval && side === "buy" ? (
              <p className="small muted" style={{ textAlign: "center", margin: 0 }}>
                Each whole CAPTAIN is now a captain NFT with a random rank. See them under Your captains.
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

  const sellPct = (p: number) => setText(formatUnits((balance * BigInt(p)) / 100n, 18));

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
              setText(s === "buy" && buyUnit === "captains" ? "1" : "");
              tx.reset();
            }}
          >
            {s === "buy" ? "Buy" : "Sell"}
          </button>
        ))}
      </div>

      <div className="stack">
        {(h.presaleAllowance ?? 0n) > 0n && side === "buy" && (h.launched === false || presaleOn) && (
          <div className="notice notice-info">
            <strong>Inkysquad presale.</strong>{" "}
            {h.launched === false
              ? `This wallet can buy up to ${fmt(h.presaleAllowance, 0)} captains at the 3% fee in the first 6 hours after launch, while everyone else pays 90%.`
              : `${fmt(presaleLeft, 0)} of your ${fmt(h.presaleAllowance, 0)} captains left at the 3% fee${endsAt ? ` until ${endsAt}` : ""}.`}
          </div>
        )}
        {penalty && (
          <div className="notice notice-warn">
            {!address && <>Inkysquad holder? Connect your wallet to buy at 3%. </>}
            {address && (h.presaleAllowance ?? 0n) > 0n && <>You have used your whole presale allowance. </>}
            <strong>Presale penalty: {pct(h.buyFeeBps)}.</strong> Inkysquad holders buy at 3% until {endsAt ?? "the presale ends"}. If
            you buy now, {pct(h.buyFeeBps)} of your ETH goes to fees, so you pay almost 10 times the normal price.
            {normalCost !== undefined && ethIn !== undefined && (
              <>
                {" "}
                You would spend {fmt(ethIn, 5)} ETH for captains worth about {fmt(normalCost, 5)} ETH at the 3% fee.
              </>
            )}{" "}
            Selling costs {pct(h.buyFeeBps)} too until the presale ends, and you can&apos;t move or anchor for an hour after you buy.
            <label style={{ display: "flex", gap: 8, alignItems: "flex-start", marginTop: 10 }}>
              <input type="checkbox" checked={penaltyOk} onChange={(e) => setPenaltyOk(e.target.checked)} style={{ marginTop: 3 }} />
              <span>I understand, and I want to buy at the penalty price.</span>
            </label>
          </div>
        )}
        <div className="field">
          <div className="field-top">
            <span>{side === "buy" ? (buyUnit === "captains" ? "Captains to buy" : "ETH to spend") : "CAPTAIN to sell"}</span>
            {side === "sell" ? (
              <button className="link-btn" onClick={() => setText(formatUnits(balance, 18))}>
                Balance {fmt(balance)}
              </button>
            ) : forcedUnit ? null : (
              <button
                className="link-btn"
                onClick={() => {
                  setBuyUnit(buyUnit === "captains" ? "eth" : "captains");
                  setText(buyUnit === "captains" ? "" : "1");
                }}
              >
                {buyUnit === "captains" ? "Spend ETH instead" : "Buy whole captains instead"}
              </button>
            )}
          </div>
          <div className="field-main">
            <AmountInput
              whole={wholeOnly}
              value={text}
              onValue={(v) => {
                if (forcedUnit) setBuyUnit(forcedUnit);
                setText(v);
              }}
              aria-label="Amount"
            />
            <span className="unit">{side === "buy" ? (buyUnit === "captains" ? "CAPTAIN" : "ETH") : "CAPTAIN"}</span>
          </div>
          {address && side === "sell" && balance > 0n && (
            <div className="field-foot">
              <span />
              <span className="pcts">
                {[25, 50, 75, 100].map((p) => (
                  <button key={p} className="pct" onClick={() => sellPct(p)}>
                    {p === 100 ? "MAX" : `${p}%`}
                  </button>
                ))}
              </span>
            </div>
          )}
          {address && side === "buy" && buyUnit === "eth" && eth.data && eth.data.value > GAS_RESERVE && (
            <div className="field-foot">
              <span className="tabular">Balance {fmt(eth.data.value, 5)} ETH</span>
              <span className="pcts">
                {[25, 50, 75, 100].map((p) => (
                  <button
                    key={p}
                    className="pct"
                    title={p === 100 ? "Keeps 0.001 ETH for gas" : undefined}
                    onClick={() => {
                      setBuyUnit("eth");
                      setText(formatUnits(p === 100 ? eth.data!.value - GAS_RESERVE : (eth.data!.value * BigInt(p)) / 100n, 18));
                    }}
                  >
                    {p === 100 ? "MAX" : `${p}%`}
                  </button>
                ))}
              </span>
            </div>
          )}
        </div>

        <dl className="kv">
          {side === "buy" ? (
            <>
              <dt>{buyUnit === "captains" ? "You pay (max, 1% slippage)" : "You receive (about)"}</dt>
              <dd>
                {buyUnit === "captains"
                  ? `${fmt(ethIn !== undefined ? withSlippage(ethIn, SLIPPAGE_BPS, true) : undefined, 5)} ETH`
                  : `${fmt(captainOut, 4)} CAPTAIN`}
              </dd>
            </>
          ) : (
            <>
              <dt>You receive (about)</dt>
              <dd>{fmt(ethOut, 5)} ETH</dd>
            </>
          )}
          <dt>Price per captain</dt>
          <dd>{fmt(pricePerCaptain, 5)} ETH</dd>
          <dt>Fee ({pct(feeBps)})</dt>
          <dd>{fmt(feeWeth, 6)} ETH</dd>
        </dl>

        {side === "buy" && (
          <p className="small muted">
            Every whole CAPTAIN in your wallet becomes a captain NFT with a random rank. Fractions stay as tokens.
          </p>
        )}
        {dissolves > 0n && (
          <div className="notice notice-warn">
            This sale drops you below {String(balance / UNIT)} whole CAPTAIN, so {String(dissolves)} adrift{" "}
            {dissolves === 1n ? "captain" : "captains"} (the last listed) will dissolve back into the pool. Anchored captains are
            never touched.
          </div>
        )}
        {blocker && address && hasAmount && !overBalance && <div className="notice notice-info">{blocker}</div>}

        {!address ? (
          <button className="btn btn-primary btn-block" onClick={openConnect}>
            Connect wallet
          </button>
        ) : (
          <button
            className="btn btn-primary btn-block"
            disabled={!!blocker || tx.busy || (side === "buy" ? ethIn === undefined : ethOut === undefined)}
            onClick={submit}
          >
            {tx.busy ? "Working…" : overBalance ? (side === "sell" ? "Insufficient CAPTAIN balance" : "Insufficient ETH balance") : !hasAmount ? "Enter an amount" : label}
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
