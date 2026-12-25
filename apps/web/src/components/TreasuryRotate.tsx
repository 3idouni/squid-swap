"use client";

import { useState } from "react";
import { encodeFunctionData, erc20Abi, parseAbi, type Address, type Hash, type Hex } from "viem";
import {
  useAccount,
  useBalance,
  useConfig,
  usePublicClient,
  useReadContracts,
  useSendTransaction,
  useSwitchChain,
  useWriteContract,
} from "wagmi";
import { getCapabilities, sendCalls, waitForCallsStatus } from "wagmi/actions";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { fetchQuote, LIFI_DIAMOND, SWAP_CHAIN, type Quote, type Token } from "@/lib/lifi";
import { INK_WETH, STOCKS, type Stock } from "@/lib/stocks";
import { describeError } from "@/lib/useTx";
import { sendSafeBatch, useIsSafe, waitForSafeExecution } from "@/lib/safe";
import { fmt, parseAmount, shortAddress } from "@/lib/format";

/// Owner decisions 2026-12-01: keep 0.01 ETH, rotate the rest into an equal
/// five-way basket. Both are editable before each rotation.
const DEFAULT_RESERVE = "0.01";
const DEFAULT_WEIGHT = "20";
const SLIPPAGE = 0.01;
/// Above this conversion cost the card suggests rotating in smaller pieces.
const COST_WARN = 0.02;
/// Below this a slice is not worth a swap.
const DUST = 10n ** 12n;

const wethAbi = parseAbi(["function deposit() payable"]);
const WETH: Token = { address: INK_WETH, symbol: "WETH", name: "Wrapped Ether", decimals: 18 };
const asToken = (s: Stock): Token => ({ address: s.address, symbol: s.symbol, name: s.name, decimals: s.decimals });

type Slice = { stock: Stock; amount: bigint };
type Call = { to: Address; data: Hex; value?: bigint };
type Status =
  | { kind: "idle" }
  | { kind: "signing"; what: string }
  | { kind: "queued" }
  | { kind: "pending"; what: string }
  | { kind: "done"; text: string }
  | { kind: "error"; text: string };

/// Splits `total` by percentage weights; the last slice takes the rounding.
function split(total: bigint, weights: number[]): Slice[] {
  const active = STOCKS.map((stock, i) => ({ stock, w: weights[i] })).filter((x) => x.w > 0);
  let left = total;
  return active.map((x, i) => {
    const amount = i === active.length - 1 ? left : (total * BigInt(Math.round(x.w * 100))) / 10_000n;
    left -= amount;
    return { stock: x.stock, amount };
  });
}

function usd(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n)) return "—";
  return `$${n.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`;
}

/// Rotates the connected wallet's WETH, and its ETH above a reserve, into a
/// basket of the stocks holders can claim (owner decision 2026-12-01). Meant
/// for the treasury Safe, opened in the Safe app: wrap + exact approval + one
/// swap per stock go in a single Safe transaction, all or nothing. From an
/// ordinary wallet the steps run one by one, and a rotation stopped half way
/// resumes with the stocks it had not reached.
export function TreasuryRotate() {
  const { address, chainId } = useAccount();
  const config = useConfig();
  const client = usePublicClient({ chainId: SWAP_CHAIN.id });
  const queryClient = useQueryClient();
  const isSafe = useIsSafe();
  const { switchChain, isPending: switching } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const { sendTransactionAsync } = useSendTransaction();

  const [reserveText, setReserveText] = useState(DEFAULT_RESERVE);
  const [weightText, setWeightText] = useState<string[]>(STOCKS.map(() => DEFAULT_WEIGHT));
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  /// Slices still to swap after a rotation that stopped part way.
  const [resume, setResume] = useState<Slice[] | null>(null);

  const eth = useBalance({ address, chainId: SWAP_CHAIN.id, query: { enabled: !!address, refetchInterval: 15_000 } });
  const tokens = useReadContracts({
    contracts: [WETH, ...STOCKS].map((t) => ({
      address: t.address,
      abi: erc20Abi,
      functionName: "balanceOf" as const,
      args: [address!] as const,
      chainId: SWAP_CHAIN.id,
    })),
    query: { enabled: !!address, refetchInterval: 15_000 },
  });
  const wethBal = tokens.data?.[0]?.result as bigint | undefined;
  const stockBal = (i: number) => tokens.data?.[i + 1]?.result as bigint | undefined;

  const reserve = parseAmount(reserveText);
  const weights = weightText.map((w) => (w.trim() === "" ? 0 : Number(w)));
  const weightSum = weights.reduce((a, b) => a + b, 0);
  const weightsOk = weights.every((w) => Number.isFinite(w) && w >= 0) && Math.abs(weightSum - 100) < 0.001;
  const ethExcess = eth.data && reserve !== null && eth.data.value > reserve ? eth.data.value - reserve : 0n;
  const rotatable = wethBal !== undefined ? wethBal + ethExcess : undefined;

  const slices = (resume ?? (weightsOk && rotatable ? split(rotatable, weights) : [])).filter((s) => s.amount > DUST);
  const quotes = useQueries({
    queries: slices.map((s) => ({
      queryKey: ["lifi", "quote", WETH.address, s.stock.address, s.amount.toString(), address, SLIPPAGE, true],
      queryFn: () => fetchQuote({ from: WETH, to: asToken(s.stock), amount: s.amount, account: address, slippage: SLIPPAGE, stock: true }),
      // Five quotes per refresh: once a minute keeps within LI.FI's limits.
      refetchInterval: 60_000,
      retry: false,
      enabled: !!address,
    })),
  });
  const quoteFor = (s: Slice) => quotes[slices.indexOf(s)];
  const cost = (q: Quote | undefined) =>
    q?.fromAmountUSD && q.toAmountUSD !== undefined ? Math.max(0, 1 - q.toAmountUSD / q.fromAmountUSD) : undefined;
  const worstCost = Math.max(0, ...quotes.map((q) => cost(q.data) ?? 0));
  const total = slices.reduce((a, s) => a + s.amount, 0n);

  const busy = status.kind === "signing" || status.kind === "queued" || status.kind === "pending";
  const wrongChain = !!address && !isSafe && chainId !== SWAP_CHAIN.id;

  let blocker: string | null = null;
  if (!address) blocker = "Connect the treasury wallet";
  else if (reserve === null) blocker = "Enter the ETH to keep";
  else if (!resume && !weightsOk) blocker = `Weights add up to ${+weightSum.toFixed(2)}%, not 100%`;
  else if (rotatable === undefined) blocker = "Loading balances…";
  else if (slices.length === 0) blocker = "Nothing above the reserve to rotate";
  else if (quotes.some((q) => q.isError)) blocker = quotes.find((q) => q.isError)!.error!.message;
  else if (quotes.some((q) => !q.data)) blocker = "Finding prices…";

  async function mined(hash: Hash, what: string) {
    setStatus({ kind: "pending", what });
    const receipt = await client!.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`The ${what} reverted.`);
  }

  // Every send takes new prices: a quote's transaction carries its price.
  const freshQuote = (s: Slice) =>
    fetchQuote({ from: WETH, to: asToken(s.stock), amount: s.amount, account: address, slippage: SLIPPAGE, stock: true });

  async function rotate() {
    const todo = slices;
    const need = todo.reduce((a, s) => a + s.amount, 0n);
    const done: string[] = [];
    try {
      setStatus({ kind: "signing", what: "rotation" });
      const [ethNow, wethNow] = await Promise.all([eth.refetch(), tokens.refetch()]);
      const haveWeth = (wethNow.data?.[0]?.result as bigint | undefined) ?? 0n;
      const wrap = need > haveWeth ? need - haveWeth : 0n;
      if (wrap > 0n && (ethNow.data?.value ?? 0n) - wrap < (reserve ?? 0n)) throw new Error("Balances changed. Check the amounts and try again.");
      const wrapCall: Call[] = wrap > 0n ? [{ to: INK_WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "deposit" }), value: wrap }] : [];
      // Exact amount only: the swaps use it all.
      const approveCall: Call = {
        to: INK_WETH,
        data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [LIFI_DIAMOND, need] }),
      };

      if (isSafe) {
        const fresh = await Promise.all(todo.map(freshQuote));
        const safeTxHash = await sendSafeBatch([...wrapCall, approveCall, ...fresh.map((q) => q.tx)]);
        setStatus({ kind: "queued" });
        const hash = await waitForSafeExecution(safeTxHash);
        await mined(hash, "rotation");
        return finish(`Rotated ${fmt(need, 6)} ETH into ${todo.map((s) => s.stock.ticker).join(", ")}.`);
      }

      const caps = await getCapabilities(config, { account: address, chainId: SWAP_CHAIN.id }).catch(() => undefined);
      if (caps?.atomic?.status === "supported" || caps?.atomic?.status === "ready") {
        const fresh = await Promise.all(todo.map(freshQuote));
        const { id } = await sendCalls(config, {
          calls: [...wrapCall, approveCall, ...fresh.map((q) => q.tx)],
          forceAtomic: true,
          chainId: SWAP_CHAIN.id,
        });
        setStatus({ kind: "pending", what: "rotation" });
        const result = await waitForCallsStatus(config, { id });
        if (result.status !== "success") throw new Error("The rotation reverted. Nothing changed.");
        return finish(`Rotated ${fmt(need, 6)} ETH into ${todo.map((s) => s.stock.ticker).join(", ")}.`);
      }

      // One transaction at a time.
      if (wrap > 0n) {
        setStatus({ kind: "signing", what: `wrap of ${fmt(wrap, 6)} ETH` });
        await mined(await sendTransactionAsync({ ...wrapCall[0], chainId: SWAP_CHAIN.id } as never), "wrap");
      }
      const allowance = await client!.readContract({
        address: INK_WETH,
        abi: erc20Abi,
        functionName: "allowance",
        args: [address!, LIFI_DIAMOND],
      });
      if (allowance < need) {
        setStatus({ kind: "signing", what: `approval of ${fmt(need, 6)} WETH` });
        await mined(
          // wagmi types chainId against the registered chain tuple; Ink is in it.
          await writeContractAsync({ address: INK_WETH, abi: erc20Abi, functionName: "approve", args: [LIFI_DIAMOND, need], chainId: SWAP_CHAIN.id } as never),
          "approval",
        );
      }
      for (let i = 0; i < todo.length; i++) {
        const s = todo[i];
        const q = await freshQuote(s);
        setStatus({ kind: "signing", what: `swap to ${s.stock.ticker} (${i + 1} of ${todo.length})` });
        const hash = await sendTransactionAsync({
          to: q.tx.to,
          data: q.tx.data,
          value: q.tx.value,
          gas: q.tx.gas ? (q.tx.gas * 13n) / 10n : undefined,
          chainId: SWAP_CHAIN.id,
        } as never);
        await mined(hash, `swap to ${s.stock.ticker}`);
        done.push(s.stock.ticker);
        setResume(todo.slice(i + 1));
      }
      await finish(`Rotated ${fmt(need, 6)} ETH into ${done.join(", ")}.`);
    } catch (e) {
      const left = todo.filter((s) => !done.includes(s.stock.ticker));
      const part = done.length ? ` Done: ${done.join(", ")}. Still WETH: ${left.map((s) => s.stock.ticker).join(", ")}; press again to finish.` : "";
      setStatus({ kind: "error", text: describeError(e) + part });
      await queryClient.invalidateQueries({ predicate: (qq) => qq.queryKey[0] !== "lifi" });
    }
  }

  async function finish(text: string) {
    setResume(null);
    setStatus({ kind: "done", text });
    await queryClient.invalidateQueries({ predicate: (qq) => qq.queryKey[0] !== "lifi" });
  }

  return (
    <section className="card">
      <h2>Rotate into stocks</h2>
      <p className="small muted">
        Swaps this wallet&apos;s WETH, and its ETH above the reserve, into the basket below through LI.FI (its 0.25% fee
        applies; no Squid fee). For the treasury, open this page inside the Safe app: the whole rotation is one Safe
        transaction, approved like any other. Nothing here can touch captain rewards.
      </p>
      <dl className="kv">
        <dt>Wallet</dt>
        <dd>
          {address ? shortAddress(address as Address) : "not connected"}
          {isSafe ? " (Safe)" : ""}
        </dd>
        <dt>ETH</dt>
        <dd>{fmt(eth.data?.value, 6)}</dd>
        <dt>WETH</dt>
        <dd>{fmt(wethBal, 6)}</dd>
        <dt>To rotate</dt>
        <dd>{resume ? `${fmt(total, 6)} WETH (rest of the last rotation)` : `${fmt(rotatable, 6)} ETH`}</dd>
      </dl>

      <div className="stack" style={{ marginTop: 12 }}>
        <label className="small">
          Keep this much ETH (gas and emergencies)
          <input className="input" inputMode="decimal" value={reserveText} disabled={busy} onChange={(e) => setReserveText(e.target.value)} />
        </label>

        <div style={{ overflowX: "auto" }}>
          <table className="table" style={{ whiteSpace: "nowrap" }}>
            <thead>
              <tr>
                <th>Stock</th>
                <th className="num">Weight %</th>
                <th className="num">Holding</th>
                <th className="num">Gets (about)</th>
                <th className="num">Cost</th>
              </tr>
            </thead>
            <tbody>
              {STOCKS.map((s, i) => {
                const slice = slices.find((x) => x.stock.ticker === s.ticker);
                const q = slice ? quoteFor(slice) : undefined;
                const c = cost(q?.data);
                return (
                  <tr key={s.ticker}>
                    <td>
                      {s.ticker} <span className="muted small">{s.symbol}</span>
                    </td>
                    <td className="num">
                      <input
                        className="input"
                        style={{ width: 64, textAlign: "right" }}
                        inputMode="decimal"
                        value={weightText[i]}
                        disabled={busy || !!resume}
                        aria-label={`${s.ticker} weight`}
                        onChange={(e) => setWeightText((w) => w.map((x, j) => (j === i ? e.target.value : x)))}
                      />
                    </td>
                    <td className="num">{fmt(stockBal(i), 4, s.decimals)}</td>
                    <td className="num">
                      {q?.data ? `${fmt(q.data.toAmount, 4, s.decimals)} (${usd(q.data.toAmountUSD)})` : slice ? (q?.isError ? (/^No route/.test(q.error.message) ? "no route" : "price unavailable") : "…") : "—"}
                    </td>
                    <td className="num">{c === undefined ? "—" : `${(c * 100).toFixed(2)}%`}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {worstCost > COST_WARN && (
          <div className="notice notice-warn small">
            One slice loses {(worstCost * 100).toFixed(1)}% to conversion. Pools on Ink are thin: rotating smaller amounts
            more often (weekly, say) costs less.
          </div>
        )}

        {wrongChain ? (
          <button className="btn btn-warn btn-block" disabled={switching} onClick={() => switchChain({ chainId: SWAP_CHAIN.id })}>
            {switching ? "Switching…" : `Switch to ${SWAP_CHAIN.name}`}
          </button>
        ) : (
          <button className="btn btn-primary btn-block" disabled={!!blocker || busy} onClick={rotate}>
            {busy ? "Working…" : (blocker ?? (resume ? `Finish: swap ${fmt(total, 6)} WETH` : `Rotate ${fmt(total, 6)} ETH into stocks`))}
          </button>
        )}
        {resume && !busy && (
          <button className="btn btn-small" onClick={() => setResume(null)}>
            Start over instead
          </button>
        )}
        <RotateStatus s={status} />
      </div>
    </section>
  );
}

function RotateStatus({ s }: { s: Status }) {
  if (s.kind === "idle") return null;
  if (s.kind === "signing") return <p className="tx tx-wait">Confirm the {s.what} in your wallet…</p>;
  if (s.kind === "queued")
    return <p className="tx tx-wait">Queued in the Safe. It goes through once enough owners sign and it is executed.</p>;
  if (s.kind === "pending") return <p className="tx tx-wait">Waiting for the {s.what}…</p>;
  if (s.kind === "error") return <p className="tx tx-error">{s.text}</p>;
  return <p className="tx tx-done">{s.text}</p>;
}
