"use client";
/// Launchpad collections (LAUNCHPAD.md), read from the chain. A collection is
/// trusted only because our factory lists it: every address used by the pages
/// comes from that list, never from the page's link or from a token.
import { useQuery } from "@tanstack/react-query";
import { getAddress, isAddress, type Address } from "viem";
import { useReadContract, useReadContracts } from "wagmi";
import { launchFactoryAbi, launchHookAbi, launchRewardsAbi, launchTokenAbi } from "@/abi";
import type { LaunchpadDeployment } from "./network";
import { KNOWN } from "./fleets";
import { UNIT } from "./format";
import { INK_WETH } from "./stocks";

export type Collection = {
  index: number;
  token: Address;
  nft: Address;
  rewards: Address;
  /// The wallet that launched it.
  launcher: Address;
  launchedAt: number;
  name: string;
  symbol: string;
  count: number;
  baseURI: string;
};

/// Lowercase token addresses. We accept every collection before it launches
/// (applications.ts); these turned out wrong later (stolen or offensive art).
/// Kept out of the lists, artwork not shown. Holders can still trade, claim
/// and leave through the collection's own link.
const HIDDEN: string[] = [];
export const isHidden = (token: string) => HIDDEN.includes(token.toLowerCase());

/// Names people already know. A new collection that uses one gets a warning.
const KNOWN_NAMES = ["Kraked Captains", "Squid Swap", "InkySquad", "Quotrons", "Bloop", "Chimera", "Trident", "Kraken", "Bitcoin", "Ethereum", "Tether", "USD Coin", "Apple", "GameStop", "Reddit", "Anthropic"];
const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "").replace(/s$/, "");

/// Why a name may mislead: it matches a known one, or an earlier launch.
export function nameWarning(c: { name: string; symbol: string; index: number }, all: Collection[]): string | undefined {
  const known = KNOWN_NAMES.find((n) => plain(c.name) === plain(n) || (plain(n).length >= 6 && plain(c.name).includes(plain(n))));
  if (known) return `The name looks like ${known}, a different project. This collection is not linked to it unless they say so.`;
  const earlier = all.find((o) => o.index < c.index && (plain(o.name) === plain(c.name) || o.symbol === c.symbol));
  if (earlier) return `An earlier collection, ${earlier.name} (${earlier.symbol}), uses the same name or ticker. Check that this is the one you want.`;
  return undefined;
}

const PAGE = 200;

/// Every collection ever launched here. What it returns never changes for a
/// given collection, so only the count is refreshed.
export function useCollections(d: LaunchpadDeployment) {
  const total = useReadContract({
    address: d.factory,
    abi: launchFactoryAbi,
    functionName: "collectionCount",
    query: { refetchInterval: 15_000 },
  });
  const n = Number(total.data ?? 0n);
  const pages = useReadContracts({
    contracts: Array.from({ length: Math.ceil(n / PAGE) }, (_, i) => ({
      address: d.factory,
      abi: launchFactoryAbi,
      functionName: "collections" as const,
      // The size is part of the request, so a new launch is a new request.
      args: [BigInt(i * PAGE), BigInt(Math.min(PAGE, n - i * PAGE))] as const,
    })),
    // Collections are only ever added at the end, so the previous answer is
    // still right for the ones it holds.
    query: { enabled: n > 0, staleTime: Infinity, refetchInterval: false, placeholderData: (p) => p },
  });
  const raw = (pages.data ?? []).flatMap((p) => (p.status === "success" ? p.result : []));
  const info = useReadContracts({
    contracts: raw.flatMap((c) =>
      (["name", "symbol", "count", "baseURI"] as const).map((functionName) => ({ address: c.token, abi: launchTokenAbi, functionName })),
    ),
    query: { enabled: raw.length > 0, staleTime: Infinity, refetchInterval: false, placeholderData: (p) => p },
  });
  const list: Collection[] = raw.flatMap((c, i) => {
    const [name, symbol, count, baseURI] = [0, 1, 2, 3].map((k) => info.data?.[i * 4 + k]?.result);
    if (name === undefined || symbol === undefined || count === undefined || baseURI === undefined) return [];
    return [
      {
        index: i,
        token: c.token,
        nft: c.nft,
        rewards: c.rewards,
        launcher: c.creator,
        launchedAt: Number(c.launchedAt),
        name: String(name),
        symbol: String(symbol),
        count: Number(count),
        baseURI: String(baseURI),
      },
    ];
  });
  return {
    list,
    total: total.data === undefined ? undefined : n,
    loading: total.isLoading || (n > 0 && (pages.isLoading || info.isLoading)),
    error: total.isError || pages.isError || info.isError,
  };
}

/// ETH per token from the pool's square-root price (tokens per WETH).
export function priceOf(sqrtPriceX96: bigint | undefined): bigint | undefined {
  if (!sqrtPriceX96) return undefined;
  return ((UNIT << 192n) / sqrtPriceX96) / sqrtPriceX96;
}

export type Live = { price?: bigint; locked?: number; reward?: Address; mine: boolean };

/// What moves: price and how many are locked in, and whether `account` is
/// part of it. Two separate reads, so connecting a wallet never disturbs the
/// first, and no placeholder data: answers are matched by position, and an
/// earlier answer can have another shape or belong to another collection.
export function useLive(d: LaunchpadDeployment, list: Collection[], account?: Address) {
  const shared = useReadContracts({
    contracts: list.flatMap((c) => [
      { address: d.hook, abi: launchHookAbi, functionName: "priorSqrtPriceX96" as const, args: [c.token] as const },
      { address: c.token, abi: launchTokenAbi, functionName: "totalLocked" as const },
      { address: c.rewards, abi: launchRewardsAbi, functionName: "stockKey" as const },
    ]),
    query: { enabled: list.length > 0, refetchInterval: 15_000 },
  });
  const own = useReadContracts({
    contracts: list.flatMap((c) => [
      { address: c.token, abi: launchTokenAbi, functionName: "balanceOf" as const, args: [account ?? ZERO] as const },
      { address: c.token, abi: launchTokenAbi, functionName: "lockedOwned" as const, args: [account ?? ZERO] as const },
    ]),
    query: { enabled: !!account && list.length > 0, refetchInterval: 15_000 },
  });
  return new Map<Address, Live>(
    list.map((c, i) => {
      const at = (k: number) => shared.data?.[i * 3 + k]?.result as unknown;
      const key = at(2) as readonly [Address, Address, number, number, Address] | undefined;
      const held = own.data?.[i * 2]?.result as bigint | undefined;
      const lockedIds = own.data?.[i * 2 + 1]?.result as readonly bigint[] | undefined;
      return [
        c.token,
        {
          price: priceOf(at(0) as bigint | undefined),
          locked: at(1) === undefined ? undefined : Number(at(1)),
          reward: key ? rewardOf(key[1]) : undefined,
          mine: !!account && ((held ?? 0n) > 0n || (lockedIds?.length ?? 0) > 0 || c.launcher.toLowerCase() === account.toLowerCase()),
        },
      ];
    }),
  );
}

const ZERO = "0x0000000000000000000000000000000000000000";
/// The empty stock pool of a WETH collection has no currency.
export const rewardOf = (currency1: Address): Address => (currency1 === ZERO ? INK_WETH : currency1);
export const isWethReward = (reward?: string) => reward?.toLowerCase() === INK_WETH.toLowerCase();

export function rewardName(reward?: string): string {
  if (!reward) return "…";
  if (isWethReward(reward)) return "WETH";
  return KNOWN[reward.toLowerCase()]?.ticker ?? "a stock";
}
export function rewardLongName(reward: string): string {
  const k = KNOWN[reward.toLowerCase()];
  return k ? (k.name === k.ticker ? `${k.ticker} (${k.symbol})` : `${k.name} (${k.symbol})`) : reward;
}

/// 10 → "1×", 25 → "2.5×".
export const weightLabel = (tenths: number | bigint) => `${Number(tenths) / 10}×`;

export function parseToken(raw: string): Address | undefined {
  return isAddress(raw, { strict: false }) ? getAddress(raw) : undefined;
}

// ── Artwork on IPFS ───────────────────────────────────────────────
/// Where pictures are read from, tried in order. Our own paid gateway comes
/// first once there is one: the free ones are slow and may refuse at any time
/// (ipfs.io and dweb.link stopped serving files to websites, seen 2026-12-22).
/// The local build uses a stand-in on this computer.
export const GATEWAYS = [
  ...(process.env.NEXT_PUBLIC_NETWORK === "local" ? ["http://127.0.0.1:8790/ipfs/"] : []),
  ...(process.env.NEXT_PUBLIC_IPFS_GATEWAY ? [process.env.NEXT_PUBLIC_IPFS_GATEWAY] : []),
  "https://ipfs.filebase.io/ipfs/",
  "https://gateway.pinata.cloud/ipfs/",
];

/// The part after ipfs://, or undefined for anything else. Metadata is written
/// by strangers: only IPFS addresses in plain characters are ever followed, so
/// a picture can never be a tracking link or point at another site.
export function ipfsPath(uri: unknown): string | undefined {
  if (typeof uri !== "string" || uri.length > 300) return undefined;
  const m = uri.match(/^ipfs:\/\/((?:Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{50,70})(?:\/[A-Za-z0-9._ -]+)*\/?)$/);
  if (!m || m[1].split("/").includes("..") || m[1].split("/").includes(".")) return undefined;
  return m[1].split("/").map(encodeURIComponent).join("/");
}

/// A picture address, if the file is a kind we accept (no SVG).
export function imagePath(uri: unknown): string | undefined {
  const p = ipfsPath(uri);
  return p && !/\.(svgz?|html?|xml)$/i.test(p) ? p : undefined;
}

const MAX_METADATA = 100_000;

export async function fetchMetadata(baseURI: string, file: string): Promise<{ image?: string }> {
  const path = ipfsPath(`${baseURI}${file}.json`);
  if (!path) throw new Error("not an IPFS address");
  let last: unknown = new Error("no gateway answered");
  for (const g of GATEWAYS) {
    try {
      const res = await fetch(g + path, { signal: AbortSignal.timeout(20_000), credentials: "omit", referrerPolicy: "no-referrer" });
      if (!res.ok) throw new Error(`gateway ${res.status}`);
      const text = await res.text();
      if (text.length > MAX_METADATA) throw new Error("metadata too large");
      const json: unknown = JSON.parse(text);
      return { image: imagePath((json as { image?: unknown } | null)?.image) };
    } catch (e) {
      last = e;
    }
  }
  throw last;
}

/// The picture of one file of a collection's folder: "collection", "sealed" or
/// an artwork number. It never changes, so it is read once.
export function useArtwork(baseURI: string | undefined, file: string) {
  return useQuery({
    queryKey: ["launch-art", baseURI, file],
    enabled: !!baseURI,
    staleTime: Infinity,
    gcTime: Infinity,
    refetchInterval: false,
    retry: 1,
    queryFn: () => fetchMetadata(baseURI!, file),
  });
}
