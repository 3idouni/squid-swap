"use client";

import Link from "next/link";
import { useState } from "react";
import { useAccount, useBalance, useReadContracts } from "wagmi";
import { useQueryClient } from "@tanstack/react-query";
import { launchFactoryAbi } from "@/abi";
import { chain, explorerTx, type LaunchpadDeployment } from "@/lib/network";
import { fmt } from "@/lib/format";
import { ask, contractParams, day, useApplications, useSignIn, type Status, type Tracked } from "@/lib/applications";
import { useArtwork } from "@/lib/launch";
import { useIsSafe } from "@/lib/safe";
import { describeError, useTx } from "@/lib/useTx";
import { TxStage } from "@/components/tx/TxStage";
import { IpfsImage } from "./Artwork";

const BADGE: Record<Status, [string, string]> = {
  waiting: ["Waiting", "badge"],
  approved: ["Approved", "badge badge-ok"],
  expired: ["Approval ended", "badge badge-warn"],
  launched: ["Launched", "badge badge-ok"],
  declined: ["Not accepted", "badge badge-warn"],
};
export function StatusBadge({ status }: { status: Status }) {
  const [label, className] = BADGE[status];
  return <span className={className}>{label}</span>;
}
export function CollectionPicture({ baseURI, file = "collection", alt }: { baseURI: string; file?: string; alt: string }) {
  const meta = useArtwork(baseURI, file);
  return (
    <div className="captain-art">
      <IpfsImage path={meta.data?.image} alt={alt} />
    </div>
  );
}

/// What the connected wallet sent, and the launch button once it is approved.
export function MyApplications({ d }: { d: LaunchpadDeployment }) {
  const { address } = useAccount();
  const { header, signIn } = useSignIn();
  const { apps, loading, error } = useApplications(d, "mine");
  const isSafe = useIsSafe();
  const tx = useTx();
  const [launching, setLaunching] = useState<{ a: Tracked; fee: bigint }>();
  const [problem, setProblem] = useState<string>();

  function launch(a: Tracked, fee: bigint) {
    setLaunching({ a, fee });
    void tx.send({ address: d.factory, abi: launchFactoryAbi, functionName: "launch", args: [contractParams(a.settings)], value: fee });
  }

  // First, so that nothing reloading underneath can close it.
  if (launching && tx.state.status !== "idle") {
    const s = tx.state;
    const phase = ({ signing: "sign", queued: "queued", pending: "confirm", done: "success", error: "error" } as const)[s.status];
    const hash = s.status === "pending" || s.status === "done" ? s.hash : undefined;
    const { name, symbol, tierCounts } = launching.a.settings;
    const token = apps.find((a) => a.id === launching.a.id)?.collection?.token;
    return (
      <TxStage
        phase={phase}
        action="Launch"
        network={chain.name}
        viaSafe={isSafe}
        from={{ symbol: "ETH" }}
        to={{ symbol }}
        summary={`${name} (${symbol}), ${tierCounts.reduce((x, y) => x + y, 0)} NFTs`}
        hash={hash}
        explorerUrl={hash ? explorerTx(hash) : null}
        error={s.status === "error" ? s.message : undefined}
        onRetry={s.status === "error" ? () => launch(launching.a, launching.fee) : undefined}
        onClose={phase === "error" ? () => setLaunching(undefined) : undefined}
        details={
          phase === "success" ? (
            <div style={{ textAlign: "center" }}>
              <p className="small muted">{name} is live and trading. You own no tokens yet: buy like everyone else, 1% at most in the first 10 minutes.</p>
              <Link href={token ? `/launch/${token}` : "/launch"} className="btn btn-primary">
                {token ? `Open ${name}` : "All collections"}
              </Link>
            </div>
          ) : undefined
        }
      />
    );
  }

  if (!address) return null;
  if (!header)
    return (
      <section className="card launch-mine-signin">
        <div>
          <strong>Already applied?</strong>
          <p className="small muted">Sign in with your wallet to see our answer and launch. It is free.</p>
          {problem && <p className="small text-danger">{problem}</p>}
        </div>
        <button className="btn" onClick={() => signIn().then(() => setProblem(undefined), (e) => setProblem(describeError(e)))}>
          Sign in
        </button>
      </section>
    );
  if (error)
    return (
      <div className="notice notice-warn" role="alert">
        {error}
      </div>
    );
  if (loading || apps.length === 0) return null;
  return (
    <section className="card launch-mine-list">
      <h2>Your applications</h2>
      <div className="stack">
        {apps.map((a) => (
          <Mine key={a.id} d={d} a={a} launch={(fee) => launch(a, fee)} />
        ))}
      </div>
    </section>
  );
}

function Mine({ d, a, launch }: { d: LaunchpadDeployment; a: Tracked; launch: (fee: bigint) => void }) {
  const { address, chainId } = useAccount();
  const { signIn } = useSignIn();
  const queryClient = useQueryClient();
  const eth = useBalance({ address, query: { enabled: a.status === "approved" } });
  const factory = { address: d.factory, abi: launchFactoryAbi } as const;
  const { data } = useReadContracts({
    contracts: [
      { ...factory, functionName: "launchFee" },
      { ...factory, functionName: "pausedUntil" },
    ],
    query: { enabled: a.status === "approved", refetchInterval: 30_000 },
  });
  const fee = data?.[0]?.result;
  const paused = Number(data?.[1]?.result ?? 0n) * 1000 > Date.now();
  const poor = eth.data !== undefined && fee !== undefined && eth.data.value < fee;
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState<string>();
  const { name, symbol } = a.settings;

  async function withdraw() {
    try {
      await ask(await signIn(), "withdraw", { id: a.id });
      await queryClient.invalidateQueries({ queryKey: ["applications"] });
    } catch (e) {
      setProblem(describeError(e));
    }
  }

  return (
    <div className="launch-mine">
      <CollectionPicture baseURI={a.settings.baseURI} alt={name} />
      <div className="launch-mine-text">
        <div className="row">
          <strong>{name}</strong>
          <span className="muted small">{symbol}</span>
          <StatusBadge status={a.status} />
        </div>
        <p className="small muted">
          {a.status === "waiting" && `Sent on ${day(a.createdAt)}. We are looking at it; our answer shows here.`}
          {a.status === "approved" && `Launch it before ${day(a.until)}, with this wallet. It goes live at once and nothing can be changed afterwards.`}
          {a.status === "expired" && `The approval ended on ${day(a.until)}. Contact us to renew it.`}
          {a.status === "launched" && "It is live and trading."}
          {a.status === "declined" && (a.note ? `Our reason: ${a.note}` : "You can change it and apply again.")}
        </p>
        {problem && <p className="small text-danger">{problem}</p>}
        <div className="row">
          {a.status === "approved" && (
            <button className="btn btn-primary btn-small" disabled={fee === undefined || poor || paused || chainId !== chain.id} onClick={() => fee !== undefined && launch(fee)}>
              {chainId !== chain.id ? `Switch to ${chain.name}` : paused ? "Launches are paused for now" : poor ? "Insufficient ETH balance" : `Launch for ${fmt(fee, 4)} ETH`}
            </button>
          )}
          {a.status === "launched" && a.collection && (
            <Link className="btn btn-small" href={`/launch/${a.collection.token}`}>
              Open
            </Link>
          )}
          {a.status !== "launched" &&
            a.status !== "approved" &&
            (confirming ? (
              <>
                <button className="btn btn-small btn-warn" onClick={withdraw}>
                  Yes, delete it
                </button>
                <button className="btn btn-small" onClick={() => setConfirming(false)}>
                  Keep it
                </button>
              </>
            ) : (
              <button className="link-btn small" onClick={() => setConfirming(true)}>
                {a.status === "declined" ? "Delete" : "Withdraw"}
              </button>
            ))}
        </div>
      </div>
    </div>
  );
}
