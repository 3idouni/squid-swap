"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useAccount } from "wagmi";
import type { LaunchpadDeployment } from "@/lib/network";
import { fmt } from "@/lib/format";
import { isHidden, rewardName, useCollections, useLive, type Collection, type Live } from "@/lib/launch";
import { Artwork } from "./Artwork";

type Sort = "newest" | "locked" | "price";
type Show = "all" | "mine";
const PAGE = 24;

export function Browse({ d }: { d: LaunchpadDeployment }) {
  const { address } = useAccount();
  const { list, total, loading, error } = useCollections(d);
  const [show, setShow] = useState<Show>("all");
  const [sort, setSort] = useState<Sort>("newest");
  const [search, setSearch] = useState("");
  const [shown, setShown] = useState(PAGE);
  const visible = useMemo(() => list.filter((c) => !isHidden(c.token)), [list]);
  const live = useLive(d, visible, address);

  const q = search.trim().toLowerCase();
  const rows = visible
    .filter((c) => show === "all" || live.get(c.token)?.mine)
    .filter((c) => !q || c.name.toLowerCase().includes(q) || c.symbol.toLowerCase().includes(q) || c.token.toLowerCase() === q)
    .sort((a, b) => {
      const [x, y] = [live.get(a.token), live.get(b.token)];
      if (sort === "locked") return (y?.locked ?? 0) / b.count - (x?.locked ?? 0) / a.count || b.index - a.index;
      if (sort === "price") return Number((y?.price ?? 0n) - (x?.price ?? 0n)) || b.index - a.index;
      return b.index - a.index;
    });

  return (
    <>
      <div className="page-head">
        <div className="eyebrow">Launchpad</div>
        <h1>NFTs you can trade like tokens</h1>
        <p>One token is one NFT. Lock one in to draw its artwork and earn a share of every trade.</p>
        <Link href="/launch/apply" className="btn btn-primary" style={{ marginTop: 16 }}>
          Apply to launch
        </Link>
      </div>

      <div className="filters">
        <div className="chips" role="group" aria-label="Show">
          {(
            [
              ["all", "All"],
              ["mine", "Yours"],
            ] as const
          ).map(([k, label]) => (
            <button key={k} className={show === k ? "chip active" : "chip"} aria-pressed={show === k} onClick={() => setShow(k)}>
              {label}
            </button>
          ))}
        </div>
        <span className="spacer" />
        <input className="input launch-search" placeholder="Name, ticker or address" aria-label="Search collections" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className="input launch-sort" aria-label="Sort by" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
          <option value="newest">Newest</option>
          <option value="locked">Most locked in</option>
          <option value="price">Highest price</option>
        </select>
      </div>

      {error ? (
        <section className="card empty">
          <h2>Could not read the collections</h2>
          <p>The Ink network did not answer. It will try again on its own.</p>
        </section>
      ) : loading ? (
        <section className="card empty">
          <p>Loading collections…</p>
        </section>
      ) : rows.length === 0 ? (
        <section className="card empty">
          <h2>{total === 0 ? "No collections yet" : "Nothing here"}</h2>
          <p>
            {total === 0
              ? "The first ones are being chosen."
              : show === "mine"
                ? address
                  ? "You hold nothing from the launchpad yet."
                  : "Connect a wallet to see the collections you hold."
                : "No collection matches your search."}
          </p>
        </section>
      ) : (
        <>
          <div className="launch-grid">
            {rows.slice(0, shown).map((c) => (
              <Card key={c.token} c={c} live={live.get(c.token)} />
            ))}
          </div>
          {rows.length > shown && (
            <div style={{ textAlign: "center", marginTop: 20 }}>
              <button className="btn" onClick={() => setShown(shown + PAGE)}>
                Show more
              </button>
            </div>
          )}
        </>
      )}
      <p className="small muted" style={{ marginTop: 24, textAlign: "center" }}>
        We check the creator and the artwork of every collection before it launches. That is not investment advice: prices can fall to nothing.
      </p>
    </>
  );
}

function Card({ c, live }: { c: Collection; live: Live | undefined }) {
  return (
    <Link href={`/launch/${c.token}`} className="card launch-card card-hover">
      <div className="captain-art">
        <Artwork c={c} file="collection" alt={c.name} />
      </div>
      <div className="launch-card-body">
        <div className="launch-card-name">
          <strong>{c.name}</strong>
          <span className="muted small">{c.symbol}</span>
        </div>
        <dl className="kv small">
          <dt>Price</dt>
          <dd>{fmt(live?.price, 5)} ETH</dd>
          <dt>Locked</dt>
          <dd>
            {live?.locked ?? "…"} of {c.count}
          </dd>
          <dt>Pays</dt>
          <dd>{rewardName(live?.reward)}</dd>
        </dl>
      </div>
    </Link>
  );
}
