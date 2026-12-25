"use client";

import { useState } from "react";
import Link from "next/link";
import type { CaptainView } from "@/lib/useCaptains";
import { fmt } from "@/lib/format";
import { CaptainCard } from "@/components/CaptainCard";

const RANK_ORDER = ["Gold Legend", "Basket Legend", "Captain", "Quartermaster", "Mate", "Deckhand"];
type Filter = "all" | "anchored" | "adrift";

/// Every captain the account holds, best rank first, with what each anchored
/// one has earned and not yet claimed.
export function Fleet({
  adrift,
  pending,
  loading,
  symbols,
}: {
  adrift: CaptainView[];
  pending: { c: CaptainView; owed?: bigint[] }[];
  loading: boolean;
  /// Plunder.fleetTokens symbols, by index.
  symbols: string[];
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [rank, setRank] = useState<string | null>(null);

  const earned = new Map(
    pending.map((p) => [
      String(p.c.id),
      p.owed === undefined
        ? "…"
        : p.owed.some((x) => x > 0n)
          ? p.owed.map((x, i) => (x > 0n ? `${fmt(x, 6)} ${symbols[i] ?? ""}` : "")).filter(Boolean).join(" + ")
          : "nothing yet",
    ]),
  );
  const all = [...pending.map((p) => p.c), ...adrift];
  const byRank = RANK_ORDER.map((name) => ({ name, count: all.filter((c) => c.rank?.name === name).length })).filter(
    (r) => r.count > 0,
  );
  const shown = all
    .filter((c) => (filter === "all" ? true : filter === "anchored" ? c.anchored : !c.anchored))
    .filter((c) => !rank || c.rank?.name === rank)
    .sort((a, b) => {
      const ra = RANK_ORDER.indexOf(a.rank?.name ?? "");
      const rb = RANK_ORDER.indexOf(b.rank?.name ?? "");
      return ra - rb || Number(a.id - b.id);
    });

  const tabs: { key: Filter; label: string }[] = [
    { key: "all", label: `All ${all.length}` },
    { key: "anchored", label: `Anchored ${pending.length}` },
    { key: "adrift", label: `Adrift ${adrift.length}` },
  ];

  return (
    <section className="card">
      <div className="card-title">
        <h2>Captains</h2>
        <span className="muted small">
          <Link href="/harbour">Anchor in the Harbour</Link> · <Link href="/plunder">Claim in Plunder</Link>
        </span>
      </div>
      <div className="tabs" role="tablist">
        {tabs.map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={filter === t.key}
            className={filter === t.key ? "tab active" : "tab"}
            onClick={() => setFilter(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {byRank.length > 1 && (
        <div className="chips">
          {byRank.map((r) => (
            <button
              key={r.name}
              className={rank === r.name ? "chip active" : "chip"}
              aria-pressed={rank === r.name}
              onClick={() => setRank(rank === r.name ? null : r.name)}
            >
              {r.name} <span className="muted">{r.count}</span>
            </button>
          ))}
        </div>
      )}
      {loading ? (
        <p className="muted">Loading…</p>
      ) : all.length === 0 ? (
        <p className="muted">
          No captains yet. <Link href="/harbour">Buy whole CAPTAIN in the Harbour</Link> to draw some.
        </p>
      ) : shown.length === 0 ? (
        <p className="muted">None match this filter.</p>
      ) : (
        <div className="captains">
          {shown.map((c) => (
            <CaptainCard key={String(c.id)} c={c}>
              {c.anchored ? (
                <div className="small">
                  <span className="badge">Anchored</span>{" "}
                  <span className="muted">{earned.get(String(c.id))} to claim</span>
                </div>
              ) : (
                <div className="small">
                  <span className="badge">Adrift</span> <span className="muted">not earning</span>
                </div>
              )}
            </CaptainCard>
          ))}
        </div>
      )}
    </section>
  );
}
