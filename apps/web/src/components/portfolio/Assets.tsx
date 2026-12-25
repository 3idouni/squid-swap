"use client";
/// Profile assets (owner, 2026-12-15): verified NFTs, Kraked Captains first.
/// Before the Harbour is deployed, Holdings isn't available, so this box also
/// lists the wallet's tokens and stocks on Ink.
import { erc20Abi, formatUnits, type Address } from "viem";
import { useBalance, useReadContracts } from "wagmi";
import { chain, deployment } from "@/lib/network";
import { STOCKS } from "@/lib/stocks";
import { VERIFIED_NFTS, useVerifiedNfts } from "@/lib/nfts";

/// Tokens shown before launch: the listed fee tokens on Ink plus the stocks.
const INK_TOKENS: { symbol: string; address: Address; decimals: number }[] = [
  { symbol: "WETH", address: "0x4200000000000000000000000000000000000006", decimals: 18 },
  { symbol: "USDC", address: "0x2D270e6886d130D724215A266106e6832161EAEd", decimals: 6 },
  { symbol: "USD₮0", address: "0x0200C29006150606B650577BBE7B6248F58470c1", decimals: 6 },
  { symbol: "wANTx", address: "0xabec6AeAb037b77c09a2a99264F9C81a35B02649", decimals: 18 },
  { symbol: "wGMEx", address: "0x459D3ae62B86cC6125e06260DddFd3AFED24A877", decimals: 18 },
  { symbol: "wRDDTx", address: "0x9ED51B856159c7CF26c1ecE673aBD248F21Bcc9E", decimals: 18 },
  ...STOCKS.map((s) => ({ symbol: s.symbol, address: s.address, decimals: s.decimals })),
];

const amt = (v: bigint, dec: number) => Number(formatUnits(v, dec)).toLocaleString("en-US", { maximumFractionDigits: 6 });

function Tokens({ account }: { account: Address }) {
  const eth = useBalance({ address: account, chainId: chain.id });
  const bal = useReadContracts({
    contracts: INK_TOKENS.map((t) => ({ address: t.address, abi: erc20Abi, functionName: "balanceOf", args: [account], chainId: chain.id }) as const),
  });
  const rows = [
    ...(eth.data && eth.data.value > 0n ? [{ symbol: "ETH", text: amt(eth.data.value, 18) }] : []),
    ...INK_TOKENS.flatMap((t, i) => {
      const v = bal.data?.[i]?.result as bigint | undefined;
      return v && v > 0n ? [{ symbol: t.symbol, text: amt(v, t.decimals) }] : [];
    }),
  ];
  if (eth.isLoading || bal.isLoading) return <p className="muted">Loading tokens…</p>;
  if (!rows.length) return <p className="muted">No ETH, stablecoins or stocks on {chain.name}.</p>;
  return (
    <dl className="kv">
      {rows.map((r) => (
        <div key={r.symbol} style={{ display: "contents" }}>
          <dt>{r.symbol}</dt>
          <dd>{r.text}</dd>
        </div>
      ))}
    </dl>
  );
}

function Nfts({ account }: { account: Address }) {
  const nfts = useVerifiedNfts(account);
  if (!VERIFIED_NFTS.length) return <p className="muted">Verified collections show here once Kraked Captains launch.</p>;
  if (nfts.isLoading) return <p className="muted">Loading NFTs…</p>;
  if (nfts.isError) return <p className="muted">NFTs are unavailable right now.</p>;
  const list = nfts.data ?? [];
  if (!list.length) return <p className="muted">No verified NFTs in this wallet.</p>;
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(96px, 1fr))", gap: 10 }}>
      {list.slice(0, 48).map((n) => (
        <div key={`${n.collection.address}:${n.id}`} className="stat" style={{ padding: 8 }}>
          {n.image ? (
            // Remote collection images: plain <img>, sized by the grid.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={n.image} alt={n.name ?? `${n.collection.name} #${n.id}`} style={{ width: "100%", aspectRatio: "1", objectFit: "cover", borderRadius: 8 }} />
          ) : (
            <div style={{ width: "100%", aspectRatio: "1", borderRadius: 8, background: "var(--bg-raised)" }} />
          )}
          <div className="small" style={{ marginTop: 6 }}>
            {n.collection.ours && <span className="badge" style={{ marginRight: 4 }}>Ours</span>}#{n.id}
          </div>
          <div className="small muted">{n.collection.name}</div>
        </div>
      ))}
      {list.length > 48 && <p className="small muted">+{list.length - 48} more</p>}
    </div>
  );
}

export function Assets({ account }: { account: Address }) {
  return (
    <section className="card">
      <div className="card-title">
        <h2>Assets</h2>
        <span className="small muted">Verified collections only</span>
      </div>
      {!deployment && (
        <>
          <h3 style={{ fontSize: 15, margin: "0 0 8px" }}>Tokens and stocks</h3>
          <Tokens account={account} />
          <h3 style={{ fontSize: 15, margin: "16px 0 8px" }}>NFTs</h3>
        </>
      )}
      <Nfts account={account} />
    </section>
  );
}
