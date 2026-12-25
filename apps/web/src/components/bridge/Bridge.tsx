"use client";

import { useEffect, useRef, useState } from "react";
import { erc20Abi, formatUnits, parseEther, zeroAddress, type Address, type Hash } from "viem";
import { useAccount, useBalance, usePublicClient, useReadContract, useSendTransaction, useSwitchChain, useWriteContract } from "wagmi";
import { useQueryClient } from "@tanstack/react-query";
import {
  BRIDGE_CHAINS,
  bridgeChain,
  fetchBridgeStatus,
  INK_ID,
  useBridgeQuote,
  useBridgeTokenInfo,
  type BridgeChain,
  type BridgeStatus,
} from "@/lib/bridge";
import { fmt, parseAmount } from "@/lib/format";
import { describeError } from "@/lib/useTx";
import { useIsSafe } from "@/lib/safe";
import { AmountInput } from "@/components/AmountInput";
import { SquidSwitch } from "@/components/swap/SquidSwitch";
import { ShipScene, type Voyage } from "@/components/tx/Ship";
import { TxStatus } from "@/components/TxStatus";
import { toast } from "@/components/Toasts";
import { openConnect } from "@/components/ConnectButton";
import type { TxState } from "@/lib/useTx";

const SLIPPAGE = 0.005;
const GAS_RESERVE = parseEther("0.0005");
const PENDING_KEY = "squid.bridge.pending";
const POLL_MS = 12_000;

type Token = BridgeChain["tokens"][number];
/// What the stage shows, frozen when the transfer starts (and saved so a
/// reload can pick the tracking back up).
export type Ticket = { fromChain: number; toChain: number; tool: string; payText: string; receiveText: string };

export type Status =
  | { kind: "idle" }
  | { kind: "prep" }
  | { kind: "signing" }
  | { kind: "pending"; hash: Hash }
  | { kind: "bridging"; hash: Hash; lifi?: BridgeStatus }
  | { kind: "done"; hash: Hash; lifi: BridgeStatus }
  | { kind: "error"; text: string; hash?: Hash; lifi?: BridgeStatus };

function usd(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n)) return "—";
  if (n > 0 && n < 0.01) return "<$0.01";
  return `$${n.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`;
}

function minutes(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} s`;
  return `${Math.round(seconds / 60)} min`;
}

function ChainLogo({ c, size = 22 }: { c: BridgeChain; size?: number }) {
  // Chain icons from LI.FI's public assets.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={c.logo} alt="" width={size} height={size} style={{ borderRadius: "50%", flex: "none" }} />;
}

function TokenIcon({ chainId, t, size = 22 }: { chainId: number; t: Token; size?: number }) {
  const info = useBridgeTokenInfo(chainId, t.address);
  const [broken, setBroken] = useState(false);
  if (!info.data?.logoURI || broken)
    return (
      <span className="token-logo token-logo-empty" style={{ width: size, height: size }} aria-hidden>
        {t.symbol.slice(0, 1)}
      </span>
    );
  // eslint-disable-next-line @next/next/no-img-element
  return <img className="token-logo" src={info.data.logoURI} alt="" width={size} height={size} onError={() => setBroken(true)} />;
}

/// Network dropdown. `lockInk`: the other side is not Ink, so this one must be.
function ChainSelect({ value, onChange, label }: { value: number; onChange: (id: number) => void; label: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);
  const c = bridgeChain(value)!;
  return (
    <div className="popover" ref={ref}>
      <button className="chain-button" onClick={() => setOpen(!open)} aria-haspopup="listbox" aria-expanded={open} aria-label={`${label}: ${c.name}`}>
        <ChainLogo c={c} />
        <span>{c.name}</span>
        <span className="caret" aria-hidden>
          ▼
        </span>
      </button>
      {open && (
        <div className="menu" role="listbox" style={{ left: 0, right: "auto", minWidth: 220 }}>
          {BRIDGE_CHAINS.map((o) => (
            <button
              key={o.id}
              role="option"
              aria-selected={o.id === value}
              className="menu-item"
              style={o.id === value ? { background: "var(--bg-sunken)" } : undefined}
              onClick={() => {
                onChange(o.id);
                setOpen(false);
              }}
            >
              <ChainLogo c={o} size={24} />
              {o.name}
              {o.id === INK_ID && <span className="badge" style={{ marginLeft: "auto" }}>Home</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function TokenChips({ chain, value, onChange }: { chain: BridgeChain; value: Address; onChange: (t: Token) => void }) {
  return (
    <div className="chips" style={{ margin: 0 }}>
      {chain.tokens.map((t) => (
        <button key={t.address} className={t.address === value ? "chip active" : "chip"} onClick={() => onChange(t)} style={{ display: "inline-flex", alignItems: "center", gap: 6, paddingLeft: 4 }}>
          <TokenIcon chainId={chain.id} t={t} size={20} />
          {t.symbol}
        </button>
      ))}
    </div>
  );
}

function savePending(p: { hash: Hash; ticket: Ticket } | null) {
  try {
    if (p) localStorage.setItem(PENDING_KEY, JSON.stringify(p));
    else localStorage.removeItem(PENDING_KEY);
  } catch {
    /* no storage: tracking just will not survive a reload */
  }
}

export function Bridge() {
  const { address, chainId: walletChain } = useAccount();
  const isSafe = useIsSafe();
  const [fromId, setFromId] = useState<number>(1);
  const [toId, setToId] = useState<number>(INK_ID);
  const from = bridgeChain(fromId)!;
  const to = bridgeChain(toId)!;
  const [fromToken, setFromToken] = useState<Token>(from.tokens[0]);
  const [toToken, setToToken] = useState<Token>(to.tokens[0]);
  const [text, setText] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [ticket, setTicket] = useState<Ticket>();
  const [stageOpen, setStageOpen] = useState(false);
  const [approval, setApproval] = useState<TxState>({ status: "idle" });
  const queryClient = useQueryClient();
  const { switchChain, isPending: switching } = useSwitchChain();
  const { sendTransactionAsync } = useSendTransaction();
  const { writeContractAsync } = useWriteContract();
  const client = usePublicClient({ chainId: fromId as never });

  // Start from the wallet's network when it is a bridge network other than Ink.
  const startedFromWallet = useRef(false);
  useEffect(() => {
    if (startedFromWallet.current || !walletChain) return;
    startedFromWallet.current = true;
    if (walletChain !== INK_ID && bridgeChain(walletChain)) setChains(walletChain, INK_ID);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [walletChain]);

  // A transfer still in flight when the page was left: keep tracking it.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(PENDING_KEY);
      if (!raw) return;
      const p = JSON.parse(raw) as { hash: Hash; ticket: Ticket };
      setTicket(p.ticket);
      setStatus({ kind: "bridging", hash: p.hash });
      setStageOpen(true);
    } catch {
      /* ignore a broken entry */
    }
  }, []);

  function setChains(f: number, t: number) {
    setFromId(f);
    setToId(t);
    setFromToken(bridgeChain(f)!.tokens[0]);
    // Keep the same asset across when the destination lists it.
    const dst = bridgeChain(t)!;
    setToToken(dst.tokens.find((x) => x.symbol === fromToken.symbol) ?? dst.tokens[0]);
    setText("");
  }
  // One side is always Ink.
  const pickFrom = (id: number) => (id === toId ? flip() : setChains(id, id === INK_ID ? (toId === INK_ID ? 1 : toId) : INK_ID));
  const pickTo = (id: number) => (id === fromId ? flip() : setChains(id === INK_ID ? (fromId === INK_ID ? 1 : fromId) : INK_ID, id));
  function flip() {
    setFromId(toId);
    setToId(fromId);
    setFromToken(toToken);
    setToToken(fromToken);
    setText("");
  }

  const isNative = fromToken.address === zeroAddress;
  const nativeBal = useBalance({ address, chainId: fromId as never, query: { enabled: !!address && isNative, refetchInterval: 15_000 } });
  const ercBal = useReadContract({
    address: fromToken.address,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [address ?? zeroAddress],
    chainId: fromId as never,
    query: { enabled: !!address && !isNative, refetchInterval: 15_000 },
  });
  const balance = isNative ? nativeBal.data?.value : (ercBal.data as bigint | undefined);
  const amount = parseAmount(text, fromToken.decimals);

  const quote = useBridgeQuote({ fromChain: fromId, toChain: toId, fromToken: fromToken.address, toToken: toToken.address, amount, account: address, slippage: SLIPPAGE });
  const q = quote.data;

  const allowance = useReadContract({
    address: fromToken.address,
    abi: erc20Abi,
    functionName: "allowance",
    args: [address ?? zeroAddress, from.diamond],
    chainId: fromId as never,
    query: { enabled: !!address && !isNative },
  });
  const needsApproval = !isNative && !!amount && ((allowance.data as bigint | undefined) ?? 0n) < amount;

  const wrongChain = !!address && walletChain !== fromId;
  let blocker: string | null = null;
  if (isSafe) blocker = "Bridging from a Safe is not supported";
  else if (!amount || amount === 0n) blocker = "Enter an amount";
  else if (balance !== undefined && amount > balance) blocker = `Insufficient ${fromToken.symbol} balance`;
  else if (quote.isError) blocker = quote.error.message;
  else if (!q) blocker = quote.isFetching ? "Finding a route…" : "No route yet";

  // Track the transfer with LI.FI until it lands or fails.
  const bridgingHash = status.kind === "bridging" ? status.hash : undefined;
  useEffect(() => {
    if (!bridgingHash || !ticket) return;
    let stop = false;
    const poll = async () => {
      try {
        const s = await fetchBridgeStatus({ txHash: bridgingHash, fromChain: ticket.fromChain, toChain: ticket.toChain, bridge: ticket.tool });
        if (stop) return;
        if (s.status === "DONE") {
          setStatus({ kind: "done", hash: bridgingHash, lifi: s });
          savePending(null);
          toast({ kind: "ok", title: "Bridge complete", body: s.substatus === "PARTIAL" ? "Arrived as a different token. See details." : `Arrived on ${bridgeChain(ticket.toChain)?.name}.` });
          await queryClient.invalidateQueries();
        } else if (s.status === "FAILED") {
          setStatus({
            kind: "error",
            hash: bridgingHash,
            lifi: s,
            text: s.substatus === "REFUNDED" ? "The bridge failed and refunded your tokens on the source network." : s.substatusMessage ?? "The bridge reported a failure.",
          });
          savePending(null);
        } else {
          setStatus({ kind: "bridging", hash: bridgingHash, lifi: s });
        }
      } catch {
        /* LI.FI can take a while to see a new transfer: keep polling */
      }
    };
    poll();
    const id = setInterval(poll, POLL_MS);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [bridgingHash, ticket, queryClient]);

  async function approve() {
    if (!amount) return;
    try {
      setApproval({ status: "signing" });
      const hash = await writeContractAsync({ address: fromToken.address, abi: erc20Abi, functionName: "approve", args: [from.diamond, amount], chainId: fromId } as never);
      setApproval({ status: "pending", hash });
      const r = await client!.waitForTransactionReceipt({ hash });
      if (r.status !== "success") throw new Error("The approval reverted.");
      await allowance.refetch();
      setApproval({ status: "done", hash });
    } catch (e) {
      setApproval({ status: "error", message: describeError(e) });
    }
  }

  async function bridge() {
    if (!amount) return;
    const t: Ticket = {
      fromChain: fromId,
      toChain: toId,
      tool: q?.tool ?? "",
      payText: `${text} ${fromToken.symbol} on ${from.name}`,
      receiveText: q ? `about ${fmt(q.toAmount, 6, toToken.decimals)} ${toToken.symbol} on ${to.name}` : to.name,
    };
    setTicket(t);
    setStageOpen(true);
    try {
      setStatus({ kind: "prep" });
      // A quote's transaction carries its price; take a fresh one.
      const r = await quote.refetch();
      const fresh = r.isError ? undefined : r.data;
      if (!fresh) throw new Error(r.error?.message ?? "No route.");
      const final = { ...t, tool: fresh.tool, receiveText: `about ${fmt(fresh.toAmount, 6, toToken.decimals)} ${toToken.symbol} on ${to.name}` };
      setTicket(final);
      setStatus({ kind: "signing" });
      const hash = await sendTransactionAsync({
        to: fresh.tx.to,
        data: fresh.tx.data,
        value: fresh.tx.value,
        gas: fresh.tx.gas ? (fresh.tx.gas * 13n) / 10n : undefined,
        chainId: fromId,
      } as never);
      setStatus({ kind: "pending", hash });
      const receipt = await client!.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw Object.assign(new Error("The transaction reverted on the source network."), { hash });
      savePending({ hash, ticket: final });
      setStatus({ kind: "bridging", hash });
      setText("");
    } catch (e) {
      setStatus({ kind: "error", text: describeError(e), hash: (e as { hash?: Hash }).hash });
    }
  }

  function closeStage() {
    setStageOpen(false);
    if (status.kind === "done" || status.kind === "error") setStatus({ kind: "idle" });
  }

  const live = status.kind === "prep" || status.kind === "signing" || status.kind === "pending" || status.kind === "bridging";

  if (stageOpen && ticket && status.kind !== "idle") {
    return <BridgeStage status={status} ticket={ticket} onClose={closeStage} onRetry={status.kind === "error" && !status.hash ? bridge : undefined} />;
  }

  const setPct = (p: number) => {
    if (balance === undefined) return;
    let v = (balance * BigInt(p)) / 100n;
    if (p === 100 && isNative) v = balance > GAS_RESERVE ? balance - GAS_RESERVE : 0n;
    setText(formatUnits(v, fromToken.decimals));
  };

  const cta = !address ? (
    <button className="btn btn-primary btn-block" onClick={openConnect}>
      Connect wallet
    </button>
  ) : wrongChain && !isSafe ? (
    <button className="btn btn-warn btn-block" disabled={switching} onClick={() => switchChain({ chainId: fromId as never })}>
      {switching ? "Switching…" : `Switch to ${from.name}`}
    </button>
  ) : needsApproval && !blocker ? (
    <button className="btn btn-primary btn-block" disabled={approval.status === "signing" || approval.status === "pending"} onClick={approve}>
      {approval.status === "signing" || approval.status === "pending" ? "Approving…" : `Approve ${fromToken.symbol}`}
    </button>
  ) : (
    <button className="btn btn-primary btn-block" disabled={!!blocker || live} onClick={bridge}>
      {blocker === "Finding a route…" ? (
        <>
          <span className="spin" /> Finding a route…
        </>
      ) : (
        (blocker ?? `Bridge to ${to.name}`)
      )}
    </button>
  );

  return (
    <section className="card swap-card">
      <div className="swap-head">
        <h2>Bridge</h2>
      </div>
      <div className="stack">
        <div className="swap-fields">
          <div className="field">
            <div className="field-top">
              <span>From</span>
              {address && balance !== undefined && <span className="tabular">Balance {fmt(balance, 6, fromToken.decimals)}</span>}
            </div>
            <div className="field-main" style={{ marginBottom: 10 }}>
              <ChainSelect value={fromId} onChange={pickFrom} label="From network" />
            </div>
            <div className="field-main">
              <AmountInput value={text} onValue={setText} aria-label="Amount to bridge" />
            </div>
            <div className="field-foot" style={{ flexWrap: "wrap" }}>
              <TokenChips chain={from} value={fromToken.address} onChange={(t) => setFromToken(t)} />
              {address && balance !== undefined && balance > 0n && (
                <span className="pcts">
                  {[25, 50, 75].map((p) => (
                    <button key={p} className="pct" onClick={() => setPct(p)}>
                      {p}%
                    </button>
                  ))}
                  <button className="pct" onClick={() => setPct(100)} title={isNative ? "Keeps a little for gas" : undefined}>
                    MAX
                  </button>
                </span>
              )}
            </div>
          </div>

          <div className="flip-wrap">
            <SquidSwitch onClick={flip} label="Reverse direction" />
          </div>

          <div className="field">
            <div className="field-top">
              <span>To</span>
              {q && <span className="tabular">{usd(q.toAmountUSD)}</span>}
            </div>
            <div className="field-main" style={{ marginBottom: 10 }}>
              <ChainSelect value={toId} onChange={pickTo} label="To network" />
            </div>
            <div className="field-main">
              <input readOnly tabIndex={-1} placeholder="0" value={q ? fmt(q.toAmount, 6, toToken.decimals).replace(/,/g, "") : ""} aria-label="Amount received (estimate)" style={quote.isFetching ? { opacity: 0.55 } : undefined} />
            </div>
            <div className="field-foot">
              <TokenChips chain={to} value={toToken.address} onChange={(t) => setToToken(t)} />
            </div>
          </div>
        </div>

        {q && (
          <dl className="kv details">
            <dt>Route</dt>
            <dd>{q.toolName} via LI.FI</dd>
            <dt>Minimum received</dt>
            <dd>
              {fmt(q.toAmountMin, 6, toToken.decimals)} {toToken.symbol}
            </dd>
            {q.executionDuration !== undefined && (
              <>
                <dt>Estimated time (LI.FI)</dt>
                <dd>~{minutes(q.executionDuration)}</dd>
              </>
            )}
            {q.fees.map((f, i) => (
              <FeeRow key={`${f.name}-${i}`} name={f.name} percentage={f.percentage} usdValue={f.amountUSD} />
            ))}
            <dt>Network fee ({from.name})</dt>
            <dd>{usd(q.gasUSD)}</dd>
          </dl>
        )}

        {isSafe && (
          <div className="notice notice-warn small">
            Bridging from a Safe is not supported here: a Safe exists at its address only on the networks where it was deployed,
            so the funds could land where nobody can move them.
          </div>
        )}

        {cta}
        <TxStatus state={approval} doneText={`${fromToken.symbol} approved. Now bridge.`} />

        {live && !stageOpen && (
          <button className="link-btn" onClick={() => setStageOpen(true)}>
            Show the voyage
          </button>
        )}
      </div>
    </section>
  );
}

function FeeRow({ name, percentage, usdValue }: { name: string; percentage?: number; usdValue: number | undefined }) {
  const label = /integrator/i.test(name) ? "Squid Swap fee" : /lifi|li\.fi/i.test(name) ? "LI.FI fee" : name;
  const rate = percentage ? ` (${+(percentage * 100).toFixed(3)}%)` : "";
  return (
    <>
      <dt>
        {label}
        {rate}
      </dt>
      <dd>{usd(usdValue)}</dd>
    </>
  );
}

const SUBSTATUS: Record<string, string> = {
  WAIT_SOURCE_CONFIRMATIONS: "Waiting for confirmations on the source network.",
  WAIT_DESTINATION_TRANSACTION: "The bridge is sending the funds to the destination.",
  BRIDGE_NOT_AVAILABLE: "The bridge is temporarily unavailable; the transfer resumes when it is back.",
  CHAIN_NOT_AVAILABLE: "A network is temporarily unavailable; the transfer resumes when it is back.",
  REFUND_IN_PROGRESS: "The bridge is refunding the transfer.",
  UNKNOWN_ERROR: "LI.FI cannot tell the status right now.",
  COMPLETED: "Arrived.",
  PARTIAL: "Arrived, but as a different token than requested.",
  REFUNDED: "Refunded on the source network.",
};

export function BridgeStage({ status, ticket, onClose, onRetry }: { status: Status; ticket: Ticket; onClose: () => void; onRetry?: () => void }) {
  const src = bridgeChain(ticket.fromChain)!;
  const dst = bridgeChain(ticket.toChain)!;
  const hash = "hash" in status ? status.hash : undefined;
  const lifi = "lifi" in status ? status.lifi : undefined;
  const voyage: Voyage =
    status.kind === "done" ? "arrive" : status.kind === "error" ? (hash ? "wreck" : "dock") : status.kind === "bridging" ? "cross" : status.kind === "pending" ? "depart" : "dock";

  const headline =
    status.kind === "prep"
      ? "Preparing the voyage"
      : status.kind === "signing"
        ? "Confirm in your wallet"
        : status.kind === "pending"
          ? `Leaving ${src.name}`
          : status.kind === "bridging"
            ? `Crossing to ${dst.name}`
            : status.kind === "done"
              ? "Land ho! Treasure delivered."
              : "The bridge failed";
  const sub =
    status.kind === "prep"
      ? "Fetching a fresh route before you sign."
      : status.kind === "signing"
        ? "Sign the transfer in your wallet."
        : status.kind === "pending"
          ? `Submitted. Waiting for ${src.name} to confirm it.`
          : status.kind === "bridging"
            ? (lifi?.substatus && SUBSTATUS[lifi.substatus]) ?? "Confirmed on the source network. The bridge is carrying the funds."
            : status.kind === "done"
              ? (lifi?.substatus && SUBSTATUS[lifi.substatus]) ?? "Arrived."
              : status.kind === "error"
                ? status.text
                : "";

  const steps = [
    { key: "sign", todo: "Sign", done: "Signed" },
    { key: "depart", todo: `Leave ${src.name}`, done: `Left ${src.name}` },
    { key: "cross", todo: "Cross", done: "Crossed" },
    { key: "arrive", todo: `Arrive on ${dst.name}`, done: `Arrived on ${dst.name}` },
  ];
  const at =
    status.kind === "prep" || status.kind === "signing"
      ? 0
      : status.kind === "pending"
        ? 1
        : status.kind === "bridging"
          ? 2
          : status.kind === "done"
            ? 4
            : hash
              ? lifi
                ? 2
                : 1
              : 0;

  const receiving = lifi?.receiving;
  const live = status.kind !== "done" && status.kind !== "error";

  return (
    <section className="card swap-card">
      <div className="txstage" role="status" aria-live="polite">
        <ShipScene
          voyage={voyage}
          wreckedAt={lifi ? "cross" : hash ? "depart" : "dock"}
          from={{ name: src.name, logo: src.logo }}
          to={{ name: dst.name, logo: dst.logo }}
        />
        <div className="txstage-text">
          <div className="eyebrow">
            Bridge · {src.name} → {dst.name}
          </div>
          <h3 className="txstage-title">{headline}</h3>
          <p className="small muted" style={{ margin: 0 }}>
            {sub}
          </p>
          <p className="txstage-summary">
            {ticket.payText} → {ticket.receiveText}
          </p>
        </div>
        <ol className="steps" aria-label="Progress">
          {steps.map((s, i) => {
            const state = i < at ? "done" : i === at ? (status.kind === "error" ? "failed" : "current") : "todo";
            return (
              <li key={s.key} className={`step step-${state}`}>
                <span className="step-dot" aria-hidden>
                  {state === "done" ? "✓" : state === "failed" ? "✕" : state === "current" ? <span className="spin" /> : ""}
                </span>
                {state === "done" ? s.done : s.todo}
              </li>
            );
          })}
        </ol>
        <div className="txstage-hash small" style={{ flexDirection: "column", gap: 4 }}>
          {hash && (
            <span>
              <span className="muted">Sent on {src.name}</span>{" "}
              <a href={`${src.explorer}/tx/${hash}`} target="_blank" rel="noreferrer">
                {hash.slice(0, 10)}…{hash.slice(-6)} ↗
              </a>
            </span>
          )}
          {receiving?.txHash && (
            <span>
              <span className="muted">Received on {dst.name}</span>{" "}
              <a href={receiving.txLink ?? `${dst.explorer}/tx/${receiving.txHash}`} target="_blank" rel="noreferrer">
                {receiving.txHash.slice(0, 10)}…{receiving.txHash.slice(-6)} ↗
              </a>
            </span>
          )}
          {hash && (
            <a href={`https://scan.li.fi/tx/${hash}`} target="_blank" rel="noreferrer">
              Track on LI.FI Explorer ↗
            </a>
          )}
        </div>
        {status.kind === "bridging" && (
          <p className="small muted" style={{ margin: 0 }}>
            You can leave this page: the transfer continues, and this page picks the tracking back up when you return.
          </p>
        )}
        <div className="row" style={{ justifyContent: "center" }}>
          {onRetry && (
            <button className="btn btn-primary" onClick={onRetry}>
              Try again
            </button>
          )}
          <button className={status.kind === "done" ? "btn btn-primary" : "btn"} onClick={onClose}>
            {status.kind === "done" ? "Done" : live ? "Hide" : "Close"}
          </button>
        </div>
      </div>
    </section>
  );
}
