"use client";

import { useState } from "react";
import { encodeFunctionData } from "viem";
import { useAccount, useReadContract } from "wagmi";
import { useQueryClient } from "@tanstack/react-query";
import { launchFactoryAbi } from "@/abi";
import { explorerAddress, type LaunchpadDeployment } from "@/lib/network";
import { fmt, shortAddress } from "@/lib/format";
import { ask, contractParams, day, useApplications, useSignIn, type Status, type Tracked } from "@/lib/applications";
import { nameWarning, rewardLongName, useCollections, weightLabel } from "@/lib/launch";
import { describeError, useTx } from "@/lib/useTx";
import { TxStatus } from "@/components/TxStatus";
import { openConnect } from "@/components/ConnectButton";
import { toast } from "@/components/Toasts";
import { CollectionPicture, StatusBadge } from "./MyApplications";

type Tab = "waiting" | "approved" | "launched" | "declined";
const TABS: [Tab, string, Status[]][] = [
  ["waiting", "To review", ["waiting"]],
  ["approved", "Approved", ["approved", "expired"]],
  ["launched", "Launched", ["launched"]],
  ["declined", "Declined", ["declined"]],
];

/// The launchpad owner's page. Reading needs a signature from the factory's
/// owner (or a signer of its Safe); approving is a transaction by the owner
/// itself, with every setting spelled out in it.
export function Review({ d }: { d: LaunchpadDeployment }) {
  const { address } = useAccount();
  const { header, signIn } = useSignIn();
  const { apps, loading, error } = useApplications(d, "all");
  const [tab, setTab] = useState<Tab>("waiting");
  const [problem, setProblem] = useState<string>();
  const owner = useReadContract({ address: d.factory, abi: launchFactoryAbi, functionName: "owner" });
  const isOwner = !!address && owner.data?.toLowerCase() === address.toLowerCase();
  const of = (statuses: Status[]) => apps.filter((a) => statuses.includes(a.status));
  const shown = of(TABS.find(([k]) => k === tab)![2]);

  return (
    <>
      <div className="page-head">
        <h1>Launch applications</h1>
        <p>Nothing launches unless you approve it here.</p>
      </div>
      {!address ? (
        <section className="card empty">
          <p>Connect the launchpad&apos;s owner wallet, or a signer of its Safe.</p>
          <button className="btn btn-primary" onClick={openConnect}>
            Connect wallet
          </button>
        </section>
      ) : !header ? (
        <section className="card empty">
          <p>Applications hold private contact details. Sign in to read them; it is free and lasts an hour.</p>
          <button className="btn btn-primary" onClick={() => signIn().then(() => setProblem(undefined), (e) => setProblem(describeError(e)))}>
            Sign in
          </button>
          {problem && <p className="small text-danger">{problem}</p>}
        </section>
      ) : error ? (
        <div className="notice notice-warn" role="alert">
          {error}
        </div>
      ) : loading ? (
        <section className="card empty">
          <p>Loading applications…</p>
        </section>
      ) : (
        <>
          <div className="filters">
            <div className="chips" role="group" aria-label="Show">
              {TABS.map(([k, label, statuses]) => (
                <button key={k} className={tab === k ? "chip active" : "chip"} aria-pressed={tab === k} onClick={() => setTab(k)}>
                  {label} ({of(statuses).length})
                </button>
              ))}
            </div>
          </div>
          {tab === "waiting" && shown.length > 0 && (
            <div className="notice notice-info">
              <strong>Before you approve</strong>
              <ul className="review-checks small">
                <li>Ask the creator to confirm the wallet address from an account you know is theirs.</li>
                <li>Look at every artwork, not only the first page.</li>
                <li>Open links in a browser without your wallet, and never connect it there.</li>
              </ul>
            </div>
          )}
          {shown.length === 0 && (
            <section className="card empty">
              <p>{tab === "waiting" ? "Nothing to review." : "None yet."}</p>
            </section>
          )}
          {shown.map((a) => (
            <Card key={a.id} d={d} a={a} all={apps} isOwner={isOwner} />
          ))}
        </>
      )}
    </>
  );
}

const same = (x: string, y: string) => x.toLowerCase() === y.toLowerCase();

function Card({ d, a, all, isOwner }: { d: LaunchpadDeployment; a: Tracked; all: Tracked[]; isOwner: boolean }) {
  const s = a.settings;
  const total = s.tierCounts.reduce((x, y) => x + y, 0);
  const { list } = useCollections(d);
  const stocks = useReadContract({ address: d.factory, abi: launchFactoryAbi, functionName: "stocks", query: { staleTime: Infinity, refetchInterval: false } });
  const others = all.filter((o) => o.id !== a.id && !same(o.creator, a.creator) && o.status !== "declined");
  const warnings = [
    a.status === "launched" ? undefined : nameWarning({ name: s.name, symbol: s.symbol, index: Infinity }, list),
    others.some((o) => o.settings.baseURI === s.baseURI) ? "Another wallet applied with the same artwork. One of them does not own it." : undefined,
    others.some((o) => same(o.settings.name, s.name) || o.settings.symbol === s.symbol) ? "Another wallet applied with the same name or ticker." : undefined,
  ].filter(Boolean);
  const wallet = explorerAddress(a.creator);

  return (
    <section className="card review">
      <div className="review-head">
        <CollectionPicture baseURI={s.baseURI} alt={s.name} />
        <div>
          <h2>{s.name}</h2>
          <div className="row small muted">
            {s.symbol} · {total} NFTs · sent {day(a.createdAt)} <StatusBadge status={a.status} />
          </div>
        </div>
      </div>
      {warnings.map((w) => (
        <div key={w} className="notice notice-warn" style={{ marginTop: 12 }}>
          {w}
        </div>
      ))}

      <div className="grid" style={{ marginTop: 16 }}>
        <div>
          <h3>Creator</h3>
          <dl className="kv small">
            <dt>Who</dt>
            <dd>{a.about.who}</dd>
            <dt>Contact</dt>
            <dd>{a.about.contact}</dd>
            <dt>Wallet</dt>
            <dd>
              {wallet ? (
                <a href={wallet} target="_blank" rel="noreferrer">
                  <code>{a.creator}</code>
                </a>
              ) : (
                <code>{a.creator}</code>
              )}
            </dd>
          </dl>
          <p className="small review-text">{a.about.about}</p>
          {/* Plain text on purpose: strangers wrote these links. */}
          {a.about.links.map((l) => (
            <p key={l} className="small review-text">
              <code>{l}</code>
            </p>
          ))}
        </div>
        <div>
          <h3>What you approve</h3>
          <dl className="kv small">
            <dt>Name and ticker</dt>
            <dd>
              {s.name} ({s.symbol})
            </dd>
            <dt>Rarity</dt>
            <dd>{s.tierCounts.map((n, i) => `${n} at ${weightLabel(s.tierWeights[i])}`).join(", ")}</dd>
            <dt>Start price</dt>
            <dd>{fmt(BigInt(s.startPrice), 6)} ETH per NFT</dd>
            <dt>Holders are paid in</dt>
            <dd>{s.reward === 0 ? "WETH" : stocks.data?.[s.reward - 1] ? rewardLongName(stocks.data[s.reward - 1]) : "…"}</dd>
            <dt>Royalty</dt>
            <dd>{s.royaltyBps / 100}%</dd>
            <dt>Artwork</dt>
            <dd>
              <code>{s.baseURI}</code>
            </dd>
          </dl>
        </div>
      </div>

      <AllArtwork baseURI={s.baseURI} counts={s.tierCounts} />
      {a.status !== "launched" && <Decide d={d} a={a} isOwner={isOwner} />}
    </section>
  );
}

const PAGE = 24;
/// Every picture, page by page: the first and last of a tier say nothing about
/// the ones between them.
function AllArtwork({ baseURI, counts }: { baseURI: string; counts: number[] }) {
  const [page, setPage] = useState(0);
  const total = counts.reduce((x, y) => x + y, 0);
  const pages = Math.ceil(total / PAGE);
  const tierOf = (n: number) => {
    let end = 0;
    return counts.findIndex((c) => n <= (end += c)) + 1;
  };
  const numbers = Array.from({ length: Math.min(PAGE, total - page * PAGE) }, (_, i) => page * PAGE + i + 1);
  return (
    <details className="details" style={{ marginTop: 14 }}>
      <summary>
        All {total} artworks <span className="chev">⌄</span>
      </summary>
      <div className="launch-previews">
        {page === 0 && (
          <figure>
            <CollectionPicture baseURI={baseURI} file="sealed" alt="Before the draw" />
            <figcaption className="small muted">Before the draw</figcaption>
          </figure>
        )}
        {numbers.map((n) => (
          <figure key={n}>
            <CollectionPicture baseURI={baseURI} file={String(n)} alt={`Artwork ${n}`} />
            <figcaption className="small muted">
              {n} · tier {tierOf(n)}
            </figcaption>
          </figure>
        ))}
      </div>
      <div className="row">
        <button className="btn btn-small" disabled={page === 0} onClick={() => setPage(page - 1)}>
          Back
        </button>
        <span className="small muted">
          Page {page + 1} of {pages}
        </span>
        <button className="btn btn-small" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>
          Next
        </button>
      </div>
    </details>
  );
}

function Decide({ d, a, isOwner }: { d: LaunchpadDeployment; a: Tracked; isOwner: boolean }) {
  const { signIn } = useSignIn();
  const queryClient = useQueryClient();
  const approved = a.status === "approved";
  // The card moves to another tab once this confirms, so say it in a toast.
  const tx = useTx(() => toast({ kind: "ok", title: approved ? `Approval of ${a.settings.name} cancelled` : `${a.settings.name} approved` }));
  const [copied, setCopied] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState<string>();
  // Built from the settings shown above, never from the server's id.
  const call = approved
    ? ({ address: d.factory, abi: launchFactoryAbi, functionName: "cancelApproval", args: [a.approvalId] } as const)
    : ({ address: d.factory, abi: launchFactoryAbi, functionName: "approveLaunch", args: [a.creator, contractParams(a.settings)] } as const);

  async function copy() {
    const data = encodeFunctionData(call as never);
    await navigator.clipboard.writeText(JSON.stringify({ to: call.address, value: "0", data }, null, 2));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }
  async function decline() {
    try {
      await ask(await signIn(), "decline", { id: a.id, note });
      await queryClient.invalidateQueries({ queryKey: ["applications"] });
    } catch (e) {
      setProblem(describeError(e));
    }
  }

  return (
    <div className="review-decide">
      {approved && (
        <p className="small muted">
          {shortAddress(a.creator)} can launch this until {day(a.until)}.
        </p>
      )}
      {a.status === "expired" && <p className="small muted">The approval ended on {day(a.until)} without a launch.</p>}
      {a.status === "declined" && (
        <p className="small muted">
          Declined on {day(a.declinedAt!)}
          {a.note ? `: ${a.note}` : ""}. Deleted 30 days later.
        </p>
      )}
      {!isOwner && a.status !== "declined" && <p className="small muted">This wallet can read, not approve. Copy the call into the Safe that owns the launchpad.</p>}
      {declining ? (
        <div className="row">
          <input className="input" value={note} maxLength={300} placeholder="Reason, shown to the creator (optional)" aria-label="Reason" onChange={(e) => setNote(e.target.value)} />
          <button className="btn btn-small btn-warn" onClick={decline}>
            Decline
          </button>
          <button className="btn btn-small" onClick={() => setDeclining(false)}>
            Back
          </button>
        </div>
      ) : (
        <div className="row">
          {a.status !== "declined" && (
            <>
              {isOwner && (
                <button className={approved ? "btn btn-small btn-warn" : "btn btn-small btn-primary"} disabled={tx.busy} onClick={() => tx.send(call as never)}>
                  {tx.busy ? "Sending…" : approved ? "Cancel the approval" : a.status === "expired" ? "Approve again" : "Approve"}
                </button>
              )}
              <button className="btn btn-small" onClick={copy}>
                {copied ? "Copied" : approved ? "Copy the cancellation for Safe" : "Copy the approval for Safe"}
              </button>
            </>
          )}
          {!approved && a.status !== "declined" && (
            <button className="btn btn-small" disabled={tx.busy} onClick={() => setDeclining(true)}>
              Decline
            </button>
          )}
        </div>
      )}
      {problem && <p className="small text-danger">{problem}</p>}
      <TxStatus state={tx.state} doneText={approved ? "Approved." : "Approval cancelled."} />
    </div>
  );
}
