"use client";

import Link from "next/link";
import { useState } from "react";
import { encodeFunctionData, zeroAddress, type Abi, type Address } from "viem";
import { useAccount, useBlock, useReadContracts } from "wagmi";
import { captainAbi, hookAbi, plunderAbi, teamVestingAbi } from "@/abi";
import type { Deployment } from "@/lib/network";
import { explorerAddress, launchpad } from "@/lib/network";
import { useHarbourState } from "@/lib/useHarbour";
import { useTx } from "@/lib/useTx";
import { duration, fmt, pct, shortAddress } from "@/lib/format";
import { RequireDeployment } from "@/components/RequireDeployment";
import { TideActions } from "@/components/TideActions";
import { TxStatus } from "@/components/TxStatus";
import { LpCompound } from "@/components/LpCompound";
import { TreasuryRotate } from "@/components/TreasuryRotate";

type OwnerCall = {
  label: string;
  note: string;
  to: Address;
  abi: Abi;
  functionName: string;
  danger?: boolean;
  hidden?: boolean;
};

/// An owner-only call. The owner is a Safe on mainnet, so besides sending
/// directly (owner wallet connected) it can be copied into the Safe
/// Transaction Builder as raw `to` + `data`.
function OwnerAction({ call, isOwner }: { call: OwnerCall; isOwner: boolean }) {
  const tx = useTx();
  const [copied, setCopied] = useState(false);
  const data = encodeFunctionData({ abi: call.abi, functionName: call.functionName } as never);
  return (
    <div className="card" style={{ padding: 16 }}>
      <div className="row">
        <h3 style={{ margin: 0 }}>{call.label}</h3>
        <span className="spacer" />
        <button
          className={call.danger ? "btn btn-small btn-warn" : "btn btn-small btn-primary"}
          disabled={!isOwner || tx.busy}
          title={isOwner ? undefined : "Connect the owner wallet, or copy this call into the Safe"}
          onClick={() => tx.send({ address: call.to, abi: call.abi, functionName: call.functionName })}
        >
          {tx.busy ? "Sending…" : "Send"}
        </button>
        <button
          className="btn btn-small"
          onClick={async () => {
            await navigator.clipboard.writeText(JSON.stringify({ to: call.to, value: "0", data }, null, 2));
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? "Copied" : "Copy for Safe"}
        </button>
      </div>
      <p className="small muted" style={{ marginTop: 8 }}>
        {call.note}
      </p>
      <details className="small muted">
        <summary>Raw call</summary>
        <code>
          to {call.to}
          <br />
          data {data}
        </code>
      </details>
      <TxStatus state={tx.state} />
    </div>
  );
}

function TeamVestingCard({ d }: { d: Deployment }) {
  const tx = useTx();
  const enabled = d.teamVesting !== zeroAddress;
  const { data } = useReadContracts({
    contracts: [
      { address: d.teamVesting, abi: teamVestingAbi, functionName: "releasable" },
      { address: d.teamVesting, abi: teamVestingAbi, functionName: "released" },
      { address: d.teamVesting, abi: teamVestingAbi, functionName: "beneficiary" },
      { address: d.teamVesting, abi: teamVestingAbi, functionName: "duration" },
      { address: d.captain, abi: captainAbi, functionName: "balanceOf", args: [d.teamVesting] },
    ],
    allowFailure: false,
    query: { enabled },
  });
  if (!enabled) return <p className="muted small">No team vesting on this deployment.</p>;
  const [releasable, released, beneficiary, length, locked] = data ?? [];
  return (
    <div className="stack">
      <dl className="kv">
        <dt>Still locked</dt>
        <dd>{fmt(locked)} CAPTAIN</dd>
        <dt>Released so far</dt>
        <dd>{fmt(released)} CAPTAIN</dd>
        <dt>Releasable now</dt>
        <dd>{fmt(releasable)} CAPTAIN</dd>
        <dt>Beneficiary</dt>
        <dd>{beneficiary ? shortAddress(beneficiary) : "…"}</dd>
        <dt>Schedule</dt>
        <dd>linear over {length !== undefined ? duration(length) : "…"} from launch</dd>
      </dl>
      <button
        className="btn"
        disabled={!releasable || tx.busy}
        onClick={() => tx.send({ address: d.teamVesting, abi: teamVestingAbi, functionName: "release" })}
      >
        {tx.busy ? "Releasing…" : "Release to beneficiary"}
      </button>
      <TxStatus state={tx.state} doneText="Released." />
    </div>
  );
}

function Admin({ d }: { d: Deployment }) {
  const { address } = useAccount();
  const h = useHarbourState(d);
  const block = useBlock({ query: { refetchInterval: 6_000 } });
  const { data } = useReadContracts({
    contracts: [
      { address: d.hook, abi: hookAbi, functionName: "owner" },
      { address: d.plunder, abi: plunderAbi, functionName: "owner" },
      { address: d.captain, abi: captainAbi, functionName: "pausedUntil" },
      { address: d.hook, abi: hookAbi, functionName: "pausedUntil" },
      { address: d.plunder, abi: plunderAbi, functionName: "inflowsPausedUntil" },
      { address: d.hook, abi: hookAbi, functionName: "launchFeesFinalized" },
    ],
    allowFailure: false,
  });
  const [hookOwner, plunderOwner, tokenPausedUntil, hookPausedUntil, inflowsPausedUntil, finalized] = data ?? [];
  const now = block.data?.timestamp ?? 0n;
  const owners = [h.owner, hookOwner, plunderOwner].filter(Boolean) as Address[];
  const sameOwner = owners.length === 3 && owners.every((o) => o.toLowerCase() === owners[0].toLowerCase());
  const isOwner = !!address && sameOwner && address.toLowerCase() === owners[0].toLowerCase();

  const pausedLine = (until: bigint | undefined) =>
    until === undefined ? "…" : until > now ? `paused, ends in ${duration(until - now)}` : "running";

  const tokenPaused = tokenPausedUntil !== undefined && tokenPausedUntil > now;
  const hookPaused = hookPausedUntil !== undefined && hookPausedUntil > now;
  const inflowsPaused = inflowsPausedUntil !== undefined && inflowsPausedUntil > now;
  const UNPAUSE_NOTE = "Ends the pause now. The 7-day cooldown before the next pause starts from now.";

  const calls: OwnerCall[] = [
    {
      label: "Finalize launch fees",
      note: "Do not send this during the presale: it ends it at once, and everyone pays 3% from the next block. The fee falls to 3% on its own 6 h after launch.",
      to: d.hook,
      abi: hookAbi as Abi,
      functionName: "finalizeLaunchFees",
      danger: true,
      hidden: !h.launched || finalized === true,
    },
    {
      label: "Launch",
      note: "One-way. Opens transfers, starts the 6 h presale (90% fee for the public), and freezes the royalty validator and the floor list.",
      to: d.captain,
      abi: captainAbi as Abi,
      functionName: "launch",
      danger: true,
      hidden: h.launched !== false,
    },
    {
      label: tokenPaused ? "Unpause transfers" : "Pause transfers",
      note: tokenPaused ? UNPAUSE_NOTE : "Emergency only. Freezes every CAPTAIN and captain transfer for at most 24 h; the next pause must wait 7 days after this one ends.",
      to: d.captain,
      abi: captainAbi as Abi,
      functionName: tokenPaused ? "unpause" : "pause",
      danger: true,
    },
    {
      label: hookPaused ? "Unpause swaps" : "Pause swaps",
      note: hookPaused ? UNPAUSE_NOTE : "Emergency only. Stops swaps through the hook for at most 24 h, 7-day cooldown.",
      to: d.hook,
      abi: hookAbi as Abi,
      functionName: hookPaused ? "unpause" : "pause",
      danger: true,
    },
    {
      label: inflowsPaused ? "Unpause reward inflows" : "Pause reward inflows",
      note: inflowsPaused ? UNPAUSE_NOTE : "Emergency only. Stops tides from paying into Plunder for at most 24 h, 7-day cooldown. Claims keep working.",
      to: d.plunder,
      abi: plunderAbi as Abi,
      functionName: inflowsPaused ? "unpauseInflows" : "pauseInflows",
      danger: true,
    },
  ];

  return (
    <div className="grid">
      <div>
        <h1>Status</h1>
        <section className="card">
          <dl className="kv">
            <dt>Launched</dt>
            <dd>{h.launched === undefined ? "…" : h.launched ? "yes" : "no"}</dd>
            <dt>Launch fee</dt>
            <dd>{finalized ? "finalized (3%)" : h.launchWindowOpen ? "ON (90%)" : "off"}</dd>
            <dt>Fee for this wallet</dt>
            <dd>{pct(h.feeBps)}</dd>
            <dt>Transfers</dt>
            <dd>{pausedLine(tokenPausedUntil)}</dd>
            <dt>Swaps</dt>
            <dd>{pausedLine(hookPausedUntil)}</dd>
            <dt>Reward inflows</dt>
            <dd>{pausedLine(inflowsPausedUntil)}</dd>
            <dt>Owner</dt>
            <dd>
              {owners[0] ? (
                explorerAddress(owners[0]) ? (
                  <a href={explorerAddress(owners[0])!} target="_blank" rel="noreferrer">
                    {shortAddress(owners[0])}
                  </a>
                ) : (
                  shortAddress(owners[0])
                )
              ) : (
                "…"
              )}
              {owners.length === 3 && !sameOwner && " (differs per contract!)"}
            </dd>
          </dl>
        </section>
        <section className="card">
          <h2>Tides and donation</h2>
          <p className="small muted">The contracts choose every amount. The keeper (or owner) opens stock tides; anyone can open an emergency tide paid in ETH once one is 7 days overdue, and anyone can send the donation.</p>
          <TideActions d={d} showDonate />
        </section>
        <section className="card">
          <h2>Team vesting</h2>
          <TeamVestingCard d={d} />
        </section>
      </div>
      <div>
        <h1>Owner actions</h1>
        <div className={isOwner ? "notice notice-info" : "notice notice-warn"} style={{ marginBottom: 16 }}>
          {isOwner
            ? "Connected as the owner."
            : "Not connected as the owner. Use “Copy for Safe” and paste the call into the Safe Transaction Builder."}
        </div>
        {calls
          .filter((c) => !c.hidden)
          .map((c) => (
            <OwnerAction key={c.label} call={c} isOwner={isOwner} />
          ))}
        <LpCompound d={d} />
      </div>
    </div>
  );
}

export default function AdminPage() {
  return (
    <>
      {launchpad && (
        <Link href="/admin/launches" className="btn" style={{ marginBottom: 20 }}>
          Launch applications
        </Link>
      )}
      <RequireDeployment>{(d) => <Admin d={d} />}</RequireDeployment>
      {/* The treasury exists before launch (it already collects swap fees). */}
      <div style={{ marginTop: 24, maxWidth: 720 }}>
        <h1>Treasury</h1>
        <TreasuryRotate />
      </div>
    </>
  );
}
