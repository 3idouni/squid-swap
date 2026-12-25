"use client";

import Link from "next/link";
import type { ReactElement } from "react";
import { useAccount, useBlockNumber, useReadContracts } from "wagmi";
import { captainAbi, hookAbi, quoterAbi, tideAbi } from "@/abi";
import { chain, deployment, type Deployment } from "@/lib/network";
import { fmt, UNIT } from "@/lib/format";
import { useCaptains } from "@/lib/useCaptains";
import { useClaimable, usePending } from "@/lib/usePending";
import { Icon } from "@/components/brand";

const QUOTE_ADDRESS = "0x000000000000000000000000000000000000dEaD";

/// The Harbour pitch with its live ledger, right below the stock hero.
export function HarbourIntro() {
  return (
    <section className="home-hero" id="harbour-intro">
      <div className="home-pitch">
        <div className="eyebrow">Kraked Captains</div>
        <h2>
          Trade on Ink.
          <br />
          <span className="home-accent">Captain the Harbour.</span>
        </h2>
        <p>888 ranked captains. Anchor yours to share 1.95% of every trade.</p>
        <div className="row home-ctas">
          <Link className="btn btn-primary" href="/harbour">
            Buy captains
          </Link>
          <Link className="btn" href="/swap">
            Swap tokens
          </Link>
        </div>
      </div>
      {deployment ? <HarbourLedger d={deployment} /> : <HarbourFacts />}
    </section>
  );
}

/// The Harbour right now, every figure read from the contracts at one block.
function HarbourLedger({ d }: { d: Deployment }) {
  const block = useBlockNumber({
    watch: false,
    query: { refetchInterval: 15_000 },
  });
  const reads = useReadContracts({
    contracts: [
      { address: d.captain, abi: captainAbi, functionName: "isLaunched" },
      {
        address: d.quoter,
        abi: quoterAbi,
        functionName: "quoteBuyExactCaptain",
        args: [UNIT, QUOTE_ADDRESS],
      },
      { address: d.captain, abi: captainAbi, functionName: "totalAnchored" },
      { address: d.tide, abi: tideAbi, functionName: "totalTided" },
      { address: d.hook, abi: hookAbi, functionName: "plunderPot" },
    ],
    query: { refetchInterval: 15_000 },
  });
  const r = reads.data;
  const ok = <T,>(i: number) =>
    r?.[i]?.status === "success" ? (r[i].result as T) : undefined;
  const launched = ok<boolean>(0);
  const quote = ok<readonly [bigint, ...unknown[]]>(1);
  const anchored = ok<bigint>(2);
  const tided = ok<bigint>(3);
  const pot = ok<bigint>(4);
  const val = (v: string | undefined) =>
    v === undefined ? reads.isError ? "—" : <span className="skel" /> : v;

  return (
    <aside className="card ledger" aria-label="The Harbour, live">
      <div className="ledger-head">
        <h2>The Harbour, live</h2>
        <span className={launched === false ? "badge" : "badge badge-live"}>
          {launched === false ? (
            "Not launched"
          ) : (
            <>
              <span className="live-dot" aria-hidden /> Live
            </>
          )}
        </span>
      </div>
      <dl className="ledger-rows">
        <dt>1 captain costs</dt>
        <dd className="money">
          {launched === false
            ? "At launch"
            : val(quote ? `${fmt(quote[0], 5)} ETH` : undefined)}
        </dd>
        <dt>Captains anchored</dt>
        <dd>{val(anchored !== undefined ? `${anchored} / 888` : undefined)}</dd>
        <dt>Paid to captains</dt>
        <dd className="money">
          {val(tided !== undefined ? `${fmt(tided, 4)} ETH` : undefined)}
        </dd>
        <dt>Next tide</dt>
        <dd className="money">
          {val(pot !== undefined ? `${fmt(pot, 4)} ETH` : undefined)}
        </dd>
      </dl>
      <p className="small muted ledger-foot">
        {chain.name}
        {block.data ? ` · block ${block.data.toLocaleString("en-US")}` : ""}
      </p>
      <Link className="btn btn-block btn-gold" href="/captains">
        All captains
      </Link>
    </aside>
  );
}

/// Before the contracts exist there is nothing live to read: only the rules
/// fixed at deploy, labelled as such.
function HarbourFacts() {
  return (
    <aside className="card ledger" aria-label="The Harbour">
      <div className="ledger-head">
        <h2>The Harbour</h2>
        <span className="badge">Not launched</span>
      </div>
      <dl className="ledger-rows">
        <dt>Captains</dt>
        <dd>888</dd>
        <dt>Trade fee</dt>
        <dd>3%</dd>
        <dt>To anchored captains</dt>
        <dd className="money">1.95%</dd>
      </dl>
      <Link className="btn btn-block btn-gold" href="/docs">
        How it works
      </Link>
    </aside>
  );
}

/// A connected holder's captains and what they can claim, as a one-line strip.
export function FleetStrip() {
  const { address } = useAccount();
  if (!deployment || !address) return null;
  return <Fleet d={deployment} account={address} />;
}

function Fleet({ d, account }: { d: Deployment; account: `0x${string}` }) {
  const { loading, adrift, anchored } = useCaptains(d, account);
  const pending = usePending(d, anchored);
  if (loading)
    return (
      <div className="card fleet-strip" aria-busy>
        <span className="skel" style={{ width: "50%" }} />
      </div>
    );
  const total = adrift.length + anchored.length;
  const claim = useClaimable(d, pending);
  if (total === 0) {
    return (
      <div className="card fleet-strip">
        <span>
          <strong>No captains in this wallet yet.</strong>{" "}
          <span className="muted">Each whole CAPTAIN you buy draws one.</span>
        </span>
        <Link className="btn btn-small btn-primary" href="/harbour">
          Buy captains
        </Link>
      </div>
    );
  }
  return (
    <div className="card fleet-strip">
      <span>
        <strong>
          Your fleet: {total} captain{total === 1 ? "" : "s"}
        </strong>{" "}
        <span className="muted">
          ({anchored.length} anchored, {adrift.length} adrift)
        </span>
        {anchored.length > 0 && (
          <>
            {" · "}
            {claim.known ? (
              <span className="money">{claim.parts.length ? `${claim.text} to claim` : "nothing to claim yet"}</span>
            ) : (
              <span className="skel" style={{ width: 90 }} />
            )}
          </>
        )}
      </span>
      <span className="row" style={{ gap: 8 }}>
        <Link className="btn btn-small" href="/portfolio">
          Portfolio
        </Link>
        {anchored.length > 0 ? (
          <Link className="btn btn-small btn-primary" href="/plunder">
            Claim
          </Link>
        ) : (
          <Link className="btn btn-small btn-primary" href="/harbour">
            Anchor
          </Link>
        )}
      </span>
    </div>
  );
}

const PRODUCTS: {
  href: string;
  title: string;
  icon: () => ReactElement;
  line: string;
  tag: string;
}[] = [
  {
    href: "/harbour",
    title: "Harbour",
    icon: Icon.anchor,
    line: "Buy captains with ETH.",
    tag: "CAPTAIN / ETH",
  },
  {
    href: "/swap",
    title: "Swap",
    icon: Icon.swap,
    line: "Any token on Ink.",
    tag: "Ink tokens",
  },
  {
    href: "/bridge",
    title: "Bridge",
    icon: Icon.ship,
    line: "Move funds to Ink.",
    tag: "8 networks",
  },
  {
    href: "/storms",
    title: "Storms",
    icon: Icon.storm,
    line: "Spot stocks on an order book.",
    tag: "Nado",
  },
];

export function Products() {
  return (
    <section className="home-section">
      <h2>Set sail</h2>
      <div className="products">
        {PRODUCTS.map((p) => (
          <Link key={p.href} href={p.href} className="product card">
            <span className="product-icon" aria-hidden>
              {p.icon()}
            </span>
            <span className="product-title">
              {p.title}
              <span className="product-tag">{p.tag}</span>
            </span>
            <span className="product-line">{p.line}</span>
            <span className="product-go" aria-hidden>
              →
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}
