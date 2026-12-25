"use client";
/// Launch applications (applications.mjs answers them, LAUNCHPAD.md). The
/// server keeps what creators sent; whether one is approved or launched is
/// only ever read from the chain.
import { useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { encodeAbiParameters, getAbiItem, keccak256, type Address, type Hex } from "viem";
import { useAccount, useReadContracts, useSignMessage } from "wagmi";
import { launchFactoryAbi } from "@/abi";
import type { LaunchpadDeployment } from "./network";
import { useCollections, type Collection } from "./launch";
import { SIGN_IN_SECONDS, signInMessage } from "./signin";

/// LaunchFactory.Params as JSON: the price in wei as text.
export type Settings = {
  name: string;
  symbol: string;
  baseURI: string;
  tierCounts: number[];
  tierWeights: number[];
  startPrice: string;
  reward: number;
  royaltyBps: number;
};
export type About = { who: string; about: string; links: string[]; contact: string };
export type Application = {
  id: Hex;
  creator: Address;
  settings: Settings;
  about: About;
  createdAt: number;
  declinedAt: number | null;
  note: string | null;
};
export type Status = "waiting" | "approved" | "expired" | "launched" | "declined";
export type Tracked = Application & { status: Status; approvalId: Hex; until: number; collection?: Collection };

export const contractParams = (s: Settings) => ({ ...s, startPrice: BigInt(s.startPrice), reward: BigInt(s.reward) });

/// LaunchFactory.launchId, worked out here from the settings on screen, so an
/// approval is always looked up for exactly what is shown.
export const launchId = (creator: Address, s: Settings): Hex =>
  keccak256(encodeAbiParameters(getAbiItem({ abi: launchFactoryAbi, name: "launchId" }).inputs, [creator, contractParams(s)]));

// ── signing in ──────────────────────────────────────────────────────
/// One free signature, good for an hour. Kept in memory only: closing or
/// reloading the page signs out.
let session: { wallet: Address; header: string; ends: number } | undefined;
const listeners = new Set<() => void>();
function setSession(s: typeof session) {
  session = s;
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export function useSignIn() {
  const { address } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const s = useSyncExternalStore(subscribe, () => session, () => undefined);
  const header = s && s.wallet === address && s.ends > Date.now() ? s.header : undefined;
  async function signIn(): Promise<string> {
    if (header) return header;
    if (!address) throw new Error("Connect a wallet first.");
    const time = Math.floor(Date.now() / 1000);
    const signature = await signMessageAsync({ message: signInMessage(window.location.host, address, time) });
    const fresh = { wallet: address, header: `${address}|${time}|${signature}`, ends: (time + SIGN_IN_SECONDS - 60) * 1000 };
    setSession(fresh);
    return fresh.header;
  }
  return { header, signIn };
}

export async function ask<T>(header: string, path: "mine" | "all" | "apply" | "withdraw" | "decline", body?: unknown): Promise<T> {
  const res = await fetch(`/api/applications/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "x-squid-signin": header, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  const data = (await res.json().catch(() => ({}))) as { message?: string };
  if (res.status === 401) setSession(undefined);
  if (!res.ok) throw new Error(data.message ?? "The server did not answer. Try again in a minute.");
  return data as T;
}

// ── reading ─────────────────────────────────────────────────────────

/// "mine": the connected wallet's applications. "all": everyone's, for the
/// launchpad's owner.
export function useApplications(d: LaunchpadDeployment, scope: "mine" | "all") {
  const { address } = useAccount();
  const { header } = useSignIn();
  const sent = useQuery({
    queryKey: ["applications", scope, address],
    enabled: !!header,
    queryFn: () => ask<{ applications: Application[] }>(header!, scope).then((r) => r.applications),
    refetchInterval: 30_000,
    retry: false,
  });
  const apps = header ? (sent.data ?? []) : [];
  const ids = apps.map((a) => launchId(a.creator, a.settings));
  const approvals = useReadContracts({
    contracts: ids.map((id) => ({ address: d.factory, abi: launchFactoryAbi, functionName: "approvedUntil" as const, args: [id] as const })),
    query: { enabled: ids.length > 0, refetchInterval: 10_000 },
  });
  const { list, loading } = useCollections(d);
  const now = Date.now() / 1000;
  const tracked = apps.map((a, i): Tracked => {
    const until = Number(approvals.data?.[i]?.result ?? 0n);
    const collection = list.find(
      (c) => c.launcher.toLowerCase() === a.creator.toLowerCase() && c.symbol === a.settings.symbol && c.name === a.settings.name && c.baseURI === a.settings.baseURI,
    );
    const status: Status = until > now ? "approved" : collection ? "launched" : a.declinedAt ? "declined" : until > 0 ? "expired" : "waiting";
    return { ...a, status, approvalId: ids[i], until, collection };
  });
  return {
    apps: tracked,
    // Never show "waiting" before the chain has answered.
    loading: sent.isLoading || (ids.length > 0 && !approvals.data) || loading,
    error: sent.error instanceof Error ? sent.error.message : approvals.isError ? "Ink did not answer. It will try again on its own." : undefined,
  };
}

export const day = (seconds: number) => new Date(seconds * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
