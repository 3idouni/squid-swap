"use client";
/// Trident points: reads the public points API (points/ worker, TRIDENT.md).
import { useQuery } from "@tanstack/react-query";
import { isLocal } from "@/lib/network";

/// The points worker's address. Public: it serves only public data.
export const POINTS_API: string | undefined =
  process.env.NEXT_PUBLIC_POINTS_API?.replace(/\/+$/, "") || (isLocal ? "http://localhost:8788" : undefined);

export type PointsRow = { rank: number; wallet: string; total: number; trade: number; crew: number; pending: number };
export type PointsFull = PointsRow & { feesUsd: { swap: number; bridge: number; harbour: number } };
export type PointsStatus = {
  season: 0 | 1;
  season0Start: number;
  season1Start: number | null;
  week: string;
  weekEnds: number;
  lastRun: number | null;
  pendingHours: number;
  scoring: { rate: number; boost: number; ceiling: number; minFee: number; crew: { ratio: number } };
  pointsPer100: { swap: number; bridge: number; harbour: number };
};
export type Leaderboard = {
  scope: "week" | "all";
  season: number;
  week?: string;
  final?: boolean;
  sha256?: string | null;
  wallets: number;
  rows: PointsRow[];
};
export type WalletPoints = {
  wallet: string;
  season: number;
  week: string;
  thisWeek: PointsFull | null;
  allTime: PointsFull | null;
  season0: { total: number; rank: number } | null;
  earlySailor: boolean;
  excluded: string | null;
  history: { week: string; total: number; pending: number }[];
};
export type Weeks = { season: number; weeks: { week: string; wallets: number; total: number; final: boolean; sha256: string | null }[] };

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${POINTS_API}${path}`);
  if (!res.ok) throw new Error(`points API ${res.status}`);
  return res.json() as Promise<T>;
}
const opts = { enabled: !!POINTS_API, refetchInterval: 60_000, staleTime: 30_000, retry: 1 } as const;

export function usePointsStatus() {
  return useQuery({ queryKey: ["points", "status"], queryFn: () => get<PointsStatus>("/v1/status"), ...opts });
}
export function useLeaderboard(scope: "week" | "all", week?: string, season?: number) {
  const q = new URLSearchParams({ scope, limit: "100" });
  if (week) q.set("week", week);
  if (season !== undefined) q.set("season", String(season));
  return useQuery({ queryKey: ["points", "lb", scope, week, season], queryFn: () => get<Leaderboard>(`/v1/leaderboard?${q}`), ...opts });
}
export function useWeeks(season?: number) {
  return useQuery({
    queryKey: ["points", "weeks", season],
    queryFn: () => get<Weeks>(`/v1/weeks${season !== undefined ? `?season=${season}` : ""}`),
    ...opts,
  });
}
export function useWalletPoints(address?: string) {
  return useQuery({
    queryKey: ["points", "wallet", address?.toLowerCase()],
    queryFn: () => get<WalletPoints>(`/v1/wallet/${address}`),
    ...opts,
    enabled: !!POINTS_API && !!address,
  });
}
export function useExclusions() {
  return useQuery({
    queryKey: ["points", "exclusions"],
    queryFn: () => get<{ addresses: { address: string; reason: string }[] }>("/v1/exclusions"),
    ...opts,
  });
}

export function fmtPoints(n: number | undefined | null): string {
  if (n === undefined || n === null || !Number.isFinite(n)) return "—";
  return n.toLocaleString("en-US", { maximumFractionDigits: n < 100 ? 1 : 0 });
}

/// "Mon 4 Jan" style label for a week id (the Monday, YYYY-MM-DD).
export function weekLabel(week: string): string {
  const d = new Date(`${week}T00:00:00Z`);
  return `Week of ${d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}`;
}
