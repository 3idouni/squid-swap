"use client";
/// Verified NFTs for the profile (owner, 2026-12-15: our own list; Kraked
/// Captains first). Collections not on this list never show, so spam
/// airdrops stay out of the profile.
import { useQuery } from "@tanstack/react-query";
import { chain, deployment } from "@/lib/network";

export type VerifiedCollection = { address: string; name: string; ours?: boolean };

/// Ink collections the owner has approved. Add entries here (lowercase
/// address) after checking the contract on the explorer.
const APPROVED: VerifiedCollection[] = [];

export const VERIFIED_NFTS: VerifiedCollection[] = [
  ...(deployment?.mirror ? [{ address: deployment.mirror.toLowerCase(), name: "Kraked Captains", ours: true }] : []),
  ...APPROVED,
];

export type OwnedNft = { collection: VerifiedCollection; id: string; image?: string; name?: string };

/// Ink's explorer (Blockscout) lists a wallet's NFTs; only Ink mainnet.
const EXPLORER_API = chain.id === 57073 ? "https://explorer.inkonchain.com/api/v2" : undefined;

type ExplorerNft = {
  id: string;
  image_url?: string | null;
  metadata?: { name?: string; image?: string } | null;
  token: { address_hash?: string; address?: string };
};

export function useVerifiedNfts(owner?: string) {
  return useQuery({
    queryKey: ["nfts", owner?.toLowerCase(), VERIFIED_NFTS.map((c) => c.address).join()],
    enabled: !!owner && !!EXPLORER_API && VERIFIED_NFTS.length > 0,
    staleTime: 60_000,
    queryFn: async (): Promise<OwnedNft[]> => {
      const out: OwnedNft[] = [];
      let next: string | null = `${EXPLORER_API}/addresses/${owner}/nft?type=ERC-721%2CERC-1155`;
      for (let page = 0; next && page < 5; page++) {
        const res: Response = await fetch(next);
        if (!res.ok) throw new Error(`explorer ${res.status}`);
        const j: { items: ExplorerNft[]; next_page_params: Record<string, string> | null } = await res.json();
        for (const it of j.items) {
          const addr = (it.token.address_hash ?? it.token.address ?? "").toLowerCase();
          const c = VERIFIED_NFTS.find((v) => v.address === addr);
          if (c) out.push({ collection: c, id: it.id, image: it.image_url ?? it.metadata?.image ?? undefined, name: it.metadata?.name });
        }
        next = j.next_page_params
          ? `${EXPLORER_API}/addresses/${owner}/nft?type=ERC-721%2CERC-1155&${new URLSearchParams(j.next_page_params)}`
          : null;
      }
      // Ours first, then by collection, then by id.
      return out.sort(
        (a, b) =>
          Number(!!b.collection.ours) - Number(!!a.collection.ours) ||
          a.collection.name.localeCompare(b.collection.name) ||
          Number(a.id) - Number(b.id),
      );
    },
  });
}
