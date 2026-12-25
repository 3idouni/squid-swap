"use client";

import Link from "next/link";
import { useReadContract, useReadContracts } from "wagmi";
import { launchHookAbi, launchRewardsAbi, launchTokenAbi } from "@/abi";
import { explorerAddress, type LaunchpadDeployment } from "@/lib/network";
import { fmt, shortAddress } from "@/lib/format";
import { isHidden, nameWarning, parseToken, rewardLongName, rewardName, useCollections, useLive, weightLabel, type Collection } from "@/lib/launch";
import { Artwork } from "./Artwork";
import { Holdings, LauncherFacts, StuckDraw } from "./Holdings";
import { LaunchTrade } from "./Trade";

export function CollectionPage({ d, raw }: { d: LaunchpadDeployment; raw: string }) {
  const { list, loading, error } = useCollections(d);
  const token = parseToken(raw);
  const c = token && list.find((x) => x.token === token);
  if (!c) {
    const waiting = !!token && (loading || error);
    return (
      <section className="card empty">
        <h2>{waiting ? "Loading…" : "Not a Squid launchpad collection"}</h2>
        <p>
          {waiting
            ? "Reading the collection from Ink."
            : "This address was not launched here. Do not buy it from a link someone sent you without checking."}
        </p>
        {!waiting && (
          <Link href="/launch" className="btn">
            See all collections
          </Link>
        )}
      </section>
    );
  }
  return <View d={d} c={c} all={list} />;
}

function View({ d, c, all }: { d: LaunchpadDeployment; c: Collection; all: Collection[] }) {
  const live = useLive(d, [c]).get(c.token);
  const warning = nameWarning(c, all);
  const tiers = useReadContract({ address: c.rewards, abi: launchRewardsAbi, functionName: "tiers", query: { staleTime: Infinity, refetchInterval: false } });
  const more = useReadContracts({
    contracts: [
      { address: c.token, abi: launchTokenAbi, functionName: "royaltyBps" },
      { address: c.token, abi: launchTokenAbi, functionName: "creator" },
    ],
    query: { refetchInterval: 60_000 },
  });
  const royalty = more.data?.[0]?.result as number | undefined;
  const feeWallet = more.data?.[1]?.result as string | undefined;
  const [ends, weights] = tiers.data ?? [];
  const totalWeight = ends && weights ? ends.reduce((s, end, i) => s + (end - (i ? ends[i - 1] : 0)) * weights[i], 0) : 0;

  return (
    <>
      <Link href="/launch" className="link-btn launch-back">
        ‹ All collections
      </Link>
      <section className="card launch-hero">
        <div className="captain-art">
          <Artwork c={c} file="collection" alt={c.name} />
        </div>
        <div className="launch-hero-text">
          <div className="row">
            <h1>{c.name}</h1>
          </div>
          <p className="muted">
            {c.symbol} · {c.count} NFTs · launched {new Date(c.launchedAt * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })} by{" "}
            <Address a={c.launcher} />
          </p>
          <div className="stats">
            <Stat label="Price per NFT" value={`${fmt(live?.price, 5)} ETH`} />
            <Stat label="Locked in" value={live?.locked === undefined ? "…" : `${live.locked} of ${c.count}`} />
            <Stat label="Holders are paid in" value={rewardName(live?.reward)} />
          </div>
        </div>
      </section>

      {isHidden(c.token) && (
        <div className="notice notice-danger launch-note">
          We took this collection off our lists and do not show its artwork. If you hold it, you can still sell, claim and turn NFTs back into tokens here.
        </div>
      )}
      {warning && <div className="notice notice-warn launch-note">{warning}</div>}

      <div className="grid launch-body">
        <div>
          <LaunchTrade d={d} c={c} />
          <section className="card">
            <h2>Rarity</h2>
            <p className="small muted">Drawn at random when an NFT is locked in. A rarer one earns a bigger share.</p>
            {ends && weights && (
              <div className="launch-tiers">
                {ends.map((end, i) => {
                  const first = i ? ends[i - 1] + 1 : 1;
                  const size = end - first + 1;
                  return (
                    <div key={end} className="launch-tier">
                      <div className="captain-art">
                        <Artwork c={c} file={String(first)} alt={`Artwork ${first}`} />
                      </div>
                      <strong>{weightLabel(weights[i])}</strong>
                      <span className="small muted">
                        {size} NFT{size === 1 ? "" : "s"} · {((size / c.count) * 100).toFixed(size / c.count < 0.1 ? 1 : 0)}%
                      </span>
                      <span className="small muted">{((size * weights[i] * 100) / totalWeight).toFixed(0)}% of rewards if all are locked in</span>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
          <section className="card">
            <h2>Facts</h2>
            <dl className="kv launch-facts">
              <dt>Fee on every trade</dt>
              <dd>3%: 2% holders, 0.5% creator, 0.5% Squid</dd>
              <dt>Rewards</dt>
              <dd>{live?.reward ? rewardLongName(live.reward) === live.reward ? rewardName(live.reward) : rewardLongName(live.reward) : "…"}</dd>
              <dt>Royalty on NFT sales</dt>
              <dd>{royalty === undefined ? "…" : `${royalty / 100}%`}</dd>
              <LauncherFacts c={c} hook={{ address: d.hook, abi: launchHookAbi }} />
              {feeWallet && feeWallet !== c.launcher && (
                <>
                  <dt>Creator fees now go to</dt>
                  <dd>
                    <Address a={feeWallet} />
                  </dd>
                </>
              )}
              <dt>Token contract</dt>
              <dd>
                <Address a={c.token} />
              </dd>
              <dt>NFT contract</dt>
              <dd>
                <Address a={c.nft} />
              </dd>
            </dl>
            <p className="small muted" style={{ marginTop: 12 }}>
              The whole supply went into a pool whose liquidity can never be removed. The creator got no free tokens and cannot mint, freeze or change the art. The
              price can still fall to almost nothing.
            </p>
          </section>
        </div>
        <div>
          <StuckDraw c={c} />
          <Holdings c={c} reward={live?.reward} />
        </div>
      </div>
    </>
  );
}

function Address({ a }: { a: string }) {
  const url = explorerAddress(a);
  return url ? (
    <a href={url} target="_blank" rel="noreferrer" className="mono">
      {shortAddress(a)}
    </a>
  ) : (
    <span title={a}>{shortAddress(a)}</span>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
    </div>
  );
}
