"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { zeroAddress, type Address } from "viem";
import { useAccount, useReadContract, useReadContracts } from "wagmi";
import { captainAbi, plunderAbi, quoterAbi } from "@/abi";
import { explorerAddress, OPENSEA_COLLECTION_URL, type Deployment } from "@/lib/network";
import { FLEET_TICKERS, fleetLabel, fleetOf, rankOf, type Rank } from "@/lib/ranks";
import { useFleets } from "@/lib/fleets";
import { fmt, shortAddress, UNIT } from "@/lib/format";
import { Portal } from "../Portal";
import { CaptainCard } from "@/components/CaptainCard";

const MAX_ID = 888;
const PAGE = 60;
type Status = "anchored" | "adrift" | "pool";
type Row = { id: bigint; rank: Rank | undefined; fleet: number | undefined; status: Status | undefined; owner: Address | undefined };

const STATUS_LABEL: Record<Status, string> = { anchored: "Anchored", adrift: "Adrift", pool: "In the pool" };
const RANK_FILTERS = ["Deckhand", "Mate", "Quartermaster", "Captain", "Legend"] as const;

/// Every captain, read on-chain: rank (Plunder.attributesOf), owner and
/// anchored flag (Captain404). 888 ids, three views each, a few multicalls.
function useCollection(d: Deployment) {
  const ids = useMemo(() => Array.from({ length: MAX_ID }, (_, i) => BigInt(i + 1)), []);
  const ranks = useReadContracts({
    contracts: ids.map((id) => ({ address: d.plunder, abi: plunderAbi, functionName: "attributesOf" as const, args: [id] as const })),
    batchSize: 64_000,
    query: { staleTime: Infinity, refetchInterval: false },
  });
  const state = useReadContracts({
    contracts: ids.flatMap((id) => [
      { address: d.captain, abi: captainAbi, functionName: "ownerOfId" as const, args: [id] as const },
      { address: d.captain, abi: captainAbi, functionName: "isAnchored" as const, args: [id] as const },
    ]),
    batchSize: 64_000,
    query: { refetchInterval: 30_000 },
  });
  const rows: Row[] = ids.map((id, i) => {
    const r = ranks.data?.[i];
    const o = state.data?.[i * 2];
    const a = state.data?.[i * 2 + 1];
    const owner = o?.status === "success" ? (o.result as Address) : undefined;
    const anchored = a?.status === "success" ? (a.result as boolean) : undefined;
    const status: Status | undefined =
      anchored === undefined || owner === undefined ? undefined : anchored ? "anchored" : owner === zeroAddress ? "pool" : "adrift";
    const ok = r?.status === "success";
    return {
      id,
      rank: ok ? rankOf(Number(r.result[0]), Number(r.result[1])) : undefined,
      fleet: ok ? fleetOf(Number(r.result[0])) : undefined,
      status,
      owner,
    };
  });
  return { rows, loading: ranks.isLoading || state.isLoading, error: ranks.isError || state.isError };
}

export function Collection({ d }: { d: Deployment }) {
  const { address } = useAccount();
  const { rows, loading, error } = useCollection(d);
  const [status, setStatus] = useState<Status | "all">("all");
  const [rank, setRank] = useState<(typeof RANK_FILTERS)[number] | "all">("all");
  const [stock, setStock] = useState<number | "all">("all");
  const [mine, setMine] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const [open, setOpen] = useState<Row | null>(null);
  useEffect(() => setShown(PAGE), [status, rank, stock, mine]);

  const price = useReadContract({
    address: d.quoter,
    abi: quoterAbi,
    functionName: "quoteBuyExactCaptain",
    args: [UNIT, address ?? "0x000000000000000000000000000000000000dEaD"],
    query: { refetchInterval: 15_000 },
  });

  const count = (s: Status) => rows.filter((r) => r.status === s).length;
  const filtered = rows.filter(
    (r) =>
      (status === "all" || r.status === status) &&
      (rank === "all" || (rank === "Legend" ? r.rank?.legend : r.rank?.name === rank)) &&
      (stock === "all" || r.fleet === stock) &&
      (!mine || (address && r.owner?.toLowerCase() === address.toLowerCase())),
  );

  return (
    <>
      <div className="stats" style={{ marginBottom: 20 }}>
        <Stat label="Captains" value="888" />
        <Stat label="Anchored" value={loading ? undefined : String(count("anchored"))} />
        <Stat label="Adrift (held)" value={loading ? undefined : String(count("adrift"))} />
        <Stat label="In the pool" value={loading ? undefined : String(count("pool"))} />
        <Stat
          label="Harbour price, 1 captain"
          value={price.data ? `${fmt(price.data[0], 5)} ETH` : price.isError ? "—" : undefined}
          money
        />
      </div>

      <div className="filters">
        <div className="chips" role="group" aria-label="Status">
          {(["all", "anchored", "adrift", "pool"] as const).map((s) => (
            <button key={s} className={status === s ? "chip active" : "chip"} onClick={() => setStatus(s)} aria-pressed={status === s}>
              {s === "all" ? "All" : STATUS_LABEL[s]}
            </button>
          ))}
        </div>
        <div className="chips" role="group" aria-label="Rank">
          <button className={rank === "all" ? "chip active" : "chip"} onClick={() => setRank("all")} aria-pressed={rank === "all"}>
            Every rank
          </button>
          {RANK_FILTERS.map((r) => (
            <button key={r} className={rank === r ? "chip active" : "chip"} onClick={() => setRank(r)} aria-pressed={rank === r}>
              {r}
            </button>
          ))}
        </div>
        <div className="chips" role="group" aria-label="Stock">
          <button className={stock === "all" ? "chip active" : "chip"} onClick={() => setStock("all")} aria-pressed={stock === "all"}>
            Every stock
          </button>
          {FLEET_TICKERS.slice(1).map((t, i) => (
            <button key={t} className={stock === i + 1 ? "chip active" : "chip"} onClick={() => setStock(i + 1)} aria-pressed={stock === i + 1}>
              {t}
            </button>
          ))}
        </div>
        {address && (
          <label className="row small" style={{ gap: 6, cursor: "var(--cursor-click)" }}>
            <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Only mine
          </label>
        )}
      </div>

      {error && <div className="notice notice-danger">Could not read the collection from the chain. Retrying…</div>}

      {loading ? (
        <div className="captains gallery">
          {Array.from({ length: 12 }, (_, i) => (
            <div key={i} className="captain surface" aria-hidden>
              <div className="captain-art skel" style={{ minWidth: 0, height: "auto", borderRadius: 12 }} />
              <span className="skel" style={{ width: "60%" }} />
              <span className="skel" style={{ width: "40%", height: 10 }} />
            </div>
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <section className="card empty">
          <h2>No captains match</h2>
          <p>Try another filter.</p>
        </section>
      ) : (
        <>
          <p className="small muted" style={{ margin: "0 0 10px" }}>
            {filtered.length} captain{filtered.length === 1 ? "" : "s"}
          </p>
          <div className="captains gallery">
            {filtered.slice(0, shown).map((r) => (
              <button key={String(r.id)} className="captain-btn" onClick={() => setOpen(r)} aria-label={`Captain #${r.id}, ${r.rank?.name ?? "rank loading"}`}>
                <CaptainCard c={{ id: r.id, anchored: r.status === "anchored", rank: r.rank, fleet: r.fleet }}>
                  <span className={`badge status-${r.status ?? "pool"}`}>{r.status ? STATUS_LABEL[r.status] : "…"}</span>
                </CaptainCard>
              </button>
            ))}
          </div>
          {filtered.length > shown && (
            <div style={{ textAlign: "center", marginTop: 18 }}>
              <button className="btn" onClick={() => setShown(shown + PAGE)}>
                Show more ({filtered.length - shown} left)
              </button>
            </div>
          )}
        </>
      )}

      {open && <CaptainDetail d={d} row={open} mine={!!address && open.owner?.toLowerCase() === address.toLowerCase()} onClose={() => setOpen(null)} />}
    </>
  );
}

function Stat({ label, value, money }: { label: string; value: string | undefined; money?: boolean }) {
  return (
    <div className="stat surface">
      <div className="stat-label">{label}</div>
      <div className={money ? "stat-value money" : "stat-value"}>{value ?? <span className="skel" />}</div>
    </div>
  );
}

function CaptainDetail({ d, row, mine, onClose }: { d: Deployment; row: Row; mine: boolean; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  // A Legend's basket accrues from the first tide, anchored or not: a Basket
  // Legend's waits for whoever draws and anchors it (decision 2026-12-03).
  const legend = !!row.rank?.legend;
  const pending = useReadContract({
    address: d.plunder,
    abi: plunderAbi,
    functionName: "pendingAll",
    args: [row.id],
    query: { enabled: row.status === "anchored" || legend },
  });
  const { fleets } = useFleets(d);
  const owedText = pending.data
    ? pending.data
        .map((x, i) => (x > 0n ? `${fmt(x, 6)} ${fleets[i]?.symbol ?? ""}` : ""))
        .filter(Boolean)
        .join(" + ") || "nothing yet"
    : undefined;
  const ownerLink = row.owner && row.owner !== zeroAddress ? explorerAddress(row.owner) : null;
  return (
    <Portal>
      <div className="modal-backdrop" onClick={onClose}>
        <div className="modal" role="dialog" aria-modal="true" aria-label={`Captain #${row.id}`} onClick={(e) => e.stopPropagation()} style={{ maxWidth: 420 }}>
          <div className="modal-head">
            <h2>Captain #{String(row.id)}</h2>
            <button className="icon-btn" onClick={onClose} aria-label="Close">
              ✕
            </button>
          </div>
          <div className={`captain rank-${row.rank?.tone ?? "deckhand"}`} style={{ padding: 0, border: 0, background: "none" }}>
            <CaptainCard c={{ id: row.id, anchored: row.status === "anchored", rank: row.rank, fleet: row.fleet }} />
          </div>
          <dl className="kv">
            <dt>Rank</dt>
            <dd>{row.rank?.name ?? "…"}</dd>
            <dt>Paid in</dt>
            <dd>{legend ? "A basket of all four stocks" : fleetLabel(row.fleet)}</dd>
            <dt>{row.rank?.legend ? "Share" : "Reward weight"}</dt>
            <dd>{row.rank?.weight ?? "…"}</dd>
            <dt>Status</dt>
            <dd>{row.status ? STATUS_LABEL[row.status] : "…"}</dd>
            <dt>Owner</dt>
            <dd>
              {row.status === "pool"
                ? "Nobody (drawn on a buy)"
                : row.owner
                  ? ownerLink
                    ? <a href={ownerLink} target="_blank" rel="noreferrer">{mine ? "You" : shortAddress(row.owner)}</a>
                    : mine ? "You" : shortAddress(row.owner)
                  : "…"}
            </dd>
            {owedText !== undefined && (
              <>
                <dt>{row.status === "anchored" ? "Unclaimed rewards" : "Waiting for whoever anchors it"}</dt>
                <dd className="money">{owedText}</dd>
              </>
            )}
          </dl>
          <p className="small muted" style={{ margin: 0 }}>
            {row.status === "anchored"
              ? "Anchored captains are permanent and earn a share of every Harbour trade. They trade as NFTs only."
              : row.status === "adrift"
                ? "Adrift captains move with their owner's CAPTAIN balance. Selling below a whole token dissolves one back into the pool."
                : "This captain waits in the pool and is drawn at random when someone buys a whole CAPTAIN."}
          </p>
          <div className="row">
            {mine && row.status === "adrift" && (
              <Link className="btn btn-primary" href="/harbour">
                Anchor it in the Harbour
              </Link>
            )}
            {mine && row.status === "anchored" && (
              <Link className="btn btn-primary" href="/plunder">
                Claim rewards
              </Link>
            )}
            {OPENSEA_COLLECTION_URL && row.status === "anchored" && (
              <a className="btn" href={OPENSEA_COLLECTION_URL} target="_blank" rel="noreferrer">
                OpenSea ↗
              </a>
            )}
          </div>
        </div>
      </div>
    </Portal>
  );
}

/// The rank table is fixed at deploy (decision 4, 2026-11-02): shown before
/// launch too.
export function RankTable() {
  const rows = [
    { name: "Deckhand", tone: "deckhand", count: 442, weight: "×1" },
    { name: "Mate", tone: "mate", count: 266, weight: "×1.5" },
    { name: "Quartermaster", tone: "quartermaster", count: 132, weight: "×2.5" },
    { name: "Captain", tone: "captain", count: 44, weight: "×5" },
    { name: "Legend", tone: "legend", count: 4, weight: "own pots" },
  ];
  return (
    <section className="card">
      <h2>Ranks</h2>
      <p className="small muted">
        887 captains are drawn at random as CAPTAIN is bought, the 3 Basket Legends included; the Gold Legend was created
        anchored for the team. The rank seed is the hash of a future Ethereum block, announced before launch.
      </p>
      <div className="rank-bars">
        {rows.map((r) => (
          <div key={r.name} className={`rank-bar rank-${r.tone}`}>
            <span className="rank-name">{r.name}</span>
            <span className="rank-track">
              <span style={{ width: `${Math.max(1.2, (r.count / 442) * 100)}%` }} />
            </span>
            <span className="tabular rank-count">{r.count}</span>
            <span className="muted small rank-weight">{r.weight}</span>
          </div>
        ))}
      </div>
    </section>
  );
}
