"use client";

import { useState } from "react";
import { useAccount, useReadContract, useReadContracts, useSimulateContract } from "wagmi";
import { launchRewardsAbi, launchTokenAbi } from "@/abi";
import { chain } from "@/lib/network";
import { UNIT, fmt, withSlippage } from "@/lib/format";
import { isWethReward, rewardLongName, rewardName, weightLabel, type Collection } from "@/lib/launch";
import { useTx } from "@/lib/useTx";
import { TxStatus } from "@/components/TxStatus";
import { Artwork } from "./Artwork";

const DAY = 86_400;
const LOOSE_SHOWN = 6;
const LOCKED_SHOWN = 12;

/// What the connected wallet holds in one collection: loose NFTs (lock in),
/// locked-in NFTs (turn back into a token) and rewards (claim).
export function Holdings({ c, reward }: { c: Collection; reward: string | undefined }) {
  const { address, chainId } = useAccount();
  const on = { enabled: !!address };
  const token = { address: c.token, abi: launchTokenAbi } as const;
  const rewards = { address: c.rewards, abi: launchRewardsAbi } as const;
  const loose = useReadContract({ ...token, functionName: "looseOwned", args: [address!], query: on });
  const locked = useReadContract({ ...token, functionName: "lockedOwned", args: [address!], query: on });
  const drawFee = useReadContract({ ...rewards, functionName: "drawFee", query: { ...on, refetchInterval: 30_000 } });
  const exitFee = useReadContract({ ...token, functionName: "exitFee", query: { ...on, refetchInterval: 15_000 } });
  const [allLoose, setAllLoose] = useState(false);
  const [allLocked, setAllLocked] = useState(false);

  if (!address) {
    return (
      <section className="card empty">
        <h2>Your NFTs</h2>
        <p>Connect a wallet to see what you hold in this collection.</p>
      </section>
    );
  }
  const wrongChain = chainId !== chain.id;
  const looseIds = [...(loose.data ?? [])];
  const lockedIds = [...(locked.data ?? [])].sort((a, b) => Number(a - b));

  return (
    <>
      <Claim c={c} ids={lockedIds} reward={reward} wrongChain={wrongChain} />

      <section className="card">
        <div className="card-title">
          <h2>Locked in</h2>
          <span className="muted small">{lockedIds.length} earning</span>
        </div>
        {locked.isLoading ? (
          <p className="muted">Loading…</p>
        ) : lockedIds.length === 0 ? (
          <p className="muted">None yet. Lock in a loose NFT to draw its artwork and start earning.</p>
        ) : (
          <>
            <div className="captains">
              {(allLocked ? lockedIds : lockedIds.slice(0, LOCKED_SHOWN)).map((id) => (
                <LockedCard key={String(id)} c={c} id={id} exitFee={exitFee.data} wrongChain={wrongChain} />
              ))}
            </div>
            <ShowAll total={lockedIds.length} shown={LOCKED_SHOWN} open={allLocked} toggle={() => setAllLocked(!allLocked)} />
          </>
        )}
      </section>

      <section className="card">
        <div className="card-title">
          <h2>Loose</h2>
          <span className="muted small">
            {looseIds.length} NFT{looseIds.length === 1 ? "" : "s"}
          </span>
        </div>
        <p className="small muted">
          One for each whole {c.symbol} you hold. They all look the same, earn nothing, and leave your wallet when you sell. Lock one in to draw its real artwork.
        </p>
        {looseIds.length > 0 && (
          <>
            <div className="captains">
              {(allLoose ? looseIds : looseIds.slice(0, LOOSE_SHOWN)).map((id) => (
                <LooseCard key={String(id)} c={c} id={id} drawFee={drawFee.data} wrongChain={wrongChain} />
              ))}
            </div>
            <ShowAll total={looseIds.length} shown={LOOSE_SHOWN} open={allLoose} toggle={() => setAllLoose(!allLoose)} />
          </>
        )}
      </section>
    </>
  );
}

function ShowAll({ total, shown, open, toggle }: { total: number; shown: number; open: boolean; toggle: () => void }) {
  if (total <= shown) return null;
  return (
    <button className="link-btn" style={{ marginTop: 12 }} onClick={toggle}>
      {open ? "Show fewer" : `Show all ${total}`}
    </button>
  );
}

function LooseCard({ c, id, drawFee, wrongChain }: { c: Collection; id: bigint; drawFee: bigint | undefined; wrongChain: boolean }) {
  const [asking, setAsking] = useState(false);
  const tx = useTx(() => setAsking(false));
  return (
    <article className="captain">
      <div className="captain-art">
        <Artwork c={c} file="sealed" alt={`${c.name}, not drawn yet`} />
      </div>
      <div className="row">
        <span className="small muted">Loose</span>
        <span className="spacer" />
        <span className="captain-id">#{String(id)}</span>
      </div>
      {!asking ? (
        <button className="btn btn-small" disabled={wrongChain || drawFee === undefined} onClick={() => setAsking(true)}>
          Lock in
        </button>
      ) : (
        <div className="stack small">
          <p className="muted">
            Uses up 1 {c.symbol} and costs {fmt(drawFee, 6)} ETH for the random draw. You can turn the NFT back into 1 {c.symbol} later, for a fee.
          </p>
          <button
            className="btn btn-small btn-primary"
            disabled={tx.busy}
            onClick={() => tx.send({ address: c.token, abi: launchTokenAbi, functionName: "lockIn", args: [id], value: drawFee! })}
          >
            {tx.busy ? "Locking in…" : "Lock in and draw"}
          </button>
          <button className="btn btn-small btn-ghost" disabled={tx.busy} onClick={() => setAsking(false)}>
            Cancel
          </button>
        </div>
      )}
      <TxStatus state={tx.state} doneText="Locked in." />
    </article>
  );
}

function LockedCard({ c, id, exitFee, wrongChain }: { c: Collection; id: bigint; exitFee: bigint | undefined; wrongChain: boolean }) {
  const stake = useReadContract({ address: c.rewards, abi: launchRewardsAbi, functionName: "stakes", args: [id] });
  const [asking, setAsking] = useState(false);
  const tx = useTx();
  const [weight, artwork, lockedAt] = stake.data ?? [];
  const drawn = (artwork ?? 0) > 0;
  const stuck = lockedAt !== undefined && Date.now() / 1000 > Number(lockedAt) + DAY;
  return (
    <article className="captain">
      <div className="captain-art">
        <Artwork c={c} file={drawn ? String(artwork) : "sealed"} alt={drawn ? `${c.name}, artwork ${artwork}` : `${c.name}, being drawn`} />
        {stake.data && !drawn && (
          <span className="art-wait">
            <span className="spin" /> Drawing…
          </span>
        )}
      </div>
      <div className="row">
        <span className="captain-rank">{drawn ? `Earns ${weightLabel(weight!)}` : "Earns 1× for now"}</span>
        <span className="spacer" />
        <span className="captain-id">#{String(id)}</span>
      </div>
      {!asking ? (
        <button
          className="btn btn-small btn-ghost"
          disabled={wrongChain || exitFee === undefined || (!drawn && !stuck)}
          title={!drawn && !stuck ? "Wait for the draw to finish" : undefined}
          onClick={() => setAsking(true)}
        >
          Turn back into a token
        </button>
      ) : (
        <div className="stack small">
          <p className="muted">
            You get 1 {c.symbol} and pay about {fmt(exitFee, 5)} ETH (3% of its price, at least 0.0007). This NFT and its artwork are gone for good; rewards earned
            so far stay yours.
          </p>
          <button
            className="btn btn-small btn-primary"
            disabled={tx.busy}
            onClick={() =>
              // The price can rise before this confirms: send 5% more, the
              // contract returns whatever is above the fee.
              tx.send({ address: c.token, abi: launchTokenAbi, functionName: "unlock", args: [id], value: withSlippage(exitFee!, 500n, true) })
            }
          >
            {tx.busy ? "Working…" : `Get 1 ${c.symbol} back`}
          </button>
          <button className="btn btn-small btn-ghost" disabled={tx.busy} onClick={() => setAsking(false)}>
            Keep it
          </button>
        </div>
      )}
      <TxStatus state={tx.state} doneText="Done." />
    </article>
  );
}

function Claim({ c, ids, reward, wrongChain }: { c: Collection; ids: bigint[]; reward: string | undefined; wrongChain: boolean }) {
  const { address } = useAccount();
  const rewards = { address: c.rewards, abi: launchRewardsAbi } as const;
  const tx = useTx();
  const state = useReadContracts({
    contracts: [
      { ...rewards, functionName: "claimable", args: [address!, ids] },
      { ...rewards, functionName: "opened" },
      { ...rewards, functionName: "openAt" },
      { ...rewards, functionName: "lockedCount" },
    ],
    query: { enabled: !!address },
  });
  const amount = state.data?.[0]?.result;
  const opened = state.data?.[1]?.result;
  const openAt = state.data?.[2]?.result;
  const lockedCount = state.data?.[3]?.result;
  const inStock = !!reward && !isWethReward(reward);
  // The real swap, run and undone by the contract. It only answers off-chain.
  const quote = useSimulateContract({
    ...rewards,
    functionName: "quoteStock",
    args: [amount ?? 0n],
    query: { enabled: inStock && !!amount, refetchInterval: 10_000, retry: 1 },
  });
  const stockOut = quote.data?.result;
  const nothing = !amount;

  return (
    <section className="card">
      <div className="card-title">
        <h2>Your rewards</h2>
        {reward && <span className="badge">Paid in {rewardName(reward)}</span>}
      </div>
      <dl className="kv">
        <dt>Ready to claim</dt>
        <dd className="money">{fmt(amount, 6)} WETH</dd>
        {inStock && !nothing && (
          <>
            <dt>{rewardLongName(reward!)} you get (about)</dt>
            <dd>{quote.isError ? "unavailable" : fmt(stockOut, 6)}</dd>
          </>
        )}
      </dl>
      {opened === false && (
        <p className="small muted" style={{ marginTop: 10 }}>
          Rewards are collecting and start once 5 NFTs are locked in ({String(lockedCount ?? 0)} so far), or on{" "}
          {openAt ? new Date(Number(openAt) * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long" }) : "…"} at the latest.
        </p>
      )}
      <div className="stack" style={{ marginTop: 12 }}>
        {inStock && !quote.isError ? (
          <button
            className="btn btn-primary btn-block"
            disabled={wrongChain || nothing || tx.busy || !stockOut}
            onClick={() => tx.send({ ...rewards, functionName: "claimStock", args: [ids, withSlippage(stockOut!, 100n, false)] })}
          >
            {tx.busy ? "Claiming…" : nothing ? "Nothing to claim yet" : `Claim in ${rewardName(reward)}`}
          </button>
        ) : (
          <>
            {inStock && (
              <div className="notice notice-warn">{rewardName(reward)} cannot be bought right now. You can wait, or take your rewards as WETH.</div>
            )}
            <button
              className="btn btn-primary btn-block"
              disabled={wrongChain || nothing || tx.busy || !reward}
              onClick={() => tx.send({ ...rewards, functionName: "claimWeth", args: [ids] })}
            >
              {tx.busy ? "Claiming…" : nothing ? "Nothing to claim yet" : "Claim in WETH"}
            </button>
          </>
        )}
        <TxStatus state={tx.state} doneText="Claimed." />
      </div>
    </section>
  );
}

const DRAW = 1; // LaunchRewards.Step.Draw

/// Shown only when a draw has been waiting too long. Draws are handled in
/// order, so one stuck draw holds up the ones after it; anyone can restart it.
export function StuckDraw({ c }: { c: Collection }) {
  const rewards = { address: c.rewards, abi: launchRewardsAbi } as const;
  const tx = useTx();
  const { address, chainId } = useAccount();
  const queue = useReadContracts({ contracts: [{ ...rewards, functionName: "opHead" }, { ...rewards, functionName: "opTail" }], query: { refetchInterval: 15_000 } });
  const head = queue.data?.[0]?.result;
  const tail = queue.data?.[1]?.result;
  const waiting = head !== undefined && tail !== undefined && head < tail;
  const op = useReadContract({ ...rewards, functionName: "ops", args: [head ?? 0n], query: { enabled: waiting, refetchInterval: 15_000 } });
  const fee = useReadContract({ ...rewards, functionName: "drawFee", query: { enabled: waiting, refetchInterval: 30_000 } });
  if (!waiting || !op.data) return null;
  const [step, seeded, , lastRequest] = op.data;
  const unanswered = step === DRAW && !seeded;
  if (unanswered && Date.now() / 1000 < Number(lastRequest) + DAY) return null;
  return (
    <div className="notice notice-warn stack" style={{ marginBottom: 18 }}>
      <div>
        {unanswered
          ? "A draw has had no answer for a day and is holding up the ones after it. Anyone can ask for it again."
          : "Some draws have arrived but are waiting to be worked through. Anyone can finish them."}
      </div>
      <button
        className="btn btn-small"
        disabled={!address || chainId !== chain.id || tx.busy || (unanswered && fee.data === undefined)}
        onClick={() =>
          unanswered
            ? tx.send({ ...rewards, functionName: "retryDraw", args: [head!], value: fee.data! })
            : tx.send({ ...rewards, functionName: "processDraws", args: [25n] })
        }
      >
        {tx.busy ? "Working…" : unanswered ? `Ask again (${fmt(fee.data, 6)} ETH)` : "Finish the draws"}
      </button>
      <TxStatus state={tx.state} />
    </div>
  );
}

/// What the launching wallet did, because the early buy limit can be dodged.
export function LauncherFacts({ c, hook }: { c: Collection; hook: { address: `0x${string}`; abi: typeof import("@/abi").launchHookAbi } }) {
  const r = useReadContracts({
    contracts: [
      { ...hook, functionName: "earlyBought", args: [c.token, c.launcher] },
      { address: c.token, abi: launchTokenAbi, functionName: "balanceOf", args: [c.launcher] },
      { address: c.token, abi: launchTokenAbi, functionName: "lockedOwned", args: [c.launcher] },
    ],
    query: { refetchInterval: 15_000 },
  });
  const early = r.data?.[0]?.result as bigint | undefined;
  const held = r.data?.[1]?.result as bigint | undefined;
  const locked = r.data?.[2]?.result as readonly bigint[] | undefined;
  const now = held === undefined || locked === undefined ? undefined : held + BigInt(locked.length) * UNIT;
  const share = (v: bigint | undefined) => (v === undefined ? "…" : `${fmt(v, 2)} (${((Number(v / 10n ** 14n) / 1e4 / c.count) * 100).toFixed(1)}%)`);
  return (
    <>
      <dt>Bought by the creator&apos;s wallet, first 10 min</dt>
      <dd>{share(early)}</dd>
      <dt>Held by that wallet now</dt>
      <dd>{share(now)}</dd>
    </>
  );
}
