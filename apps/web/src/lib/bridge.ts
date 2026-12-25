"use client";

import { useQuery } from "@tanstack/react-query";
import { getAddress, zeroAddress, type Address, type Hash, type Hex } from "viem";
import { arbitrum, base, bsc, ink, mainnet, optimism, polygon, unichain } from "viem/chains";

/// Bridge into and out of Ink through LI.FI (owner decision 2026-12-02).
/// One side is always Ink: Squid Swap is an Ink product, and the server route
/// refuses any other pair.
const API = "/api/lifi";

export type BridgeChain = {
  id: number;
  name: string;
  /// LI.FI's router (Diamond) on that chain, read from LI.FI's /chains on
  /// 2026-12-02. A quote that targets or approves anything else is refused.
  diamond: Address;
  logo: string;
  explorer: string;
  /// Tokens offered on that chain, addresses checked against LI.FI's token
  /// API on 2026-12-02. Full lists run to megabytes; bridges move these.
  tokens: { address: Address; symbol: string; decimals: number }[];
};

const LOGO = (name: string) => `https://raw.githubusercontent.com/lifinance/types/main/src/assets/icons/chains/${name}.svg`;
const DIAMOND = "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE" as Address;
const NATIVE = zeroAddress;

export const BRIDGE_CHAINS: BridgeChain[] = [
  {
    id: ink.id,
    name: "Ink",
    diamond: "0x864b314D4C5a0399368609581d3E8933a63b9232",
    logo: LOGO("ink"),
    explorer: "https://explorer.inkonchain.com",
    tokens: [
      { address: NATIVE, symbol: "ETH", decimals: 18 },
      { address: "0x4200000000000000000000000000000000000006", symbol: "WETH", decimals: 18 },
      { address: "0x2D270e6886d130D724215A266106e6832161EAEd", symbol: "USDC", decimals: 6 },
      { address: "0x0200C29006150606B650577BBE7B6248F58470c1", symbol: "USD₮0", decimals: 6 },
    ],
  },
  {
    id: mainnet.id,
    name: "Ethereum",
    diamond: DIAMOND,
    logo: LOGO("ethereum"),
    explorer: "https://etherscan.io",
    tokens: [
      { address: NATIVE, symbol: "ETH", decimals: 18 },
      { address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", symbol: "WETH", decimals: 18 },
      { address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", symbol: "USDC", decimals: 6 },
      { address: "0xdAC17F958D2ee523a2206206994597C13D831ec7", symbol: "USDT", decimals: 6 },
    ],
  },
  {
    id: base.id,
    name: "Base",
    diamond: DIAMOND,
    logo: LOGO("base"),
    explorer: "https://basescan.org",
    tokens: [
      { address: NATIVE, symbol: "ETH", decimals: 18 },
      { address: "0x4200000000000000000000000000000000000006", symbol: "WETH", decimals: 18 },
      { address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", symbol: "USDC", decimals: 6 },
      { address: "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2", symbol: "USDT", decimals: 6 },
    ],
  },
  {
    id: arbitrum.id,
    name: "Arbitrum",
    diamond: DIAMOND,
    logo: LOGO("arbitrum"),
    explorer: "https://arbiscan.io",
    tokens: [
      { address: NATIVE, symbol: "ETH", decimals: 18 },
      { address: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1", symbol: "WETH", decimals: 18 },
      { address: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", symbol: "USDC", decimals: 6 },
      { address: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", symbol: "USDT0", decimals: 6 },
    ],
  },
  {
    id: optimism.id,
    name: "OP Mainnet",
    diamond: DIAMOND,
    logo: LOGO("optimism"),
    explorer: "https://optimistic.etherscan.io",
    tokens: [
      { address: NATIVE, symbol: "ETH", decimals: 18 },
      { address: "0x4200000000000000000000000000000000000006", symbol: "WETH", decimals: 18 },
      { address: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", symbol: "USDC", decimals: 6 },
      { address: "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58", symbol: "USDT", decimals: 6 },
    ],
  },
  {
    id: unichain.id,
    name: "Unichain",
    diamond: "0x864b314D4C5a0399368609581d3E8933a63b9232",
    logo: LOGO("unichain"),
    explorer: "https://uniscan.xyz",
    tokens: [
      { address: NATIVE, symbol: "ETH", decimals: 18 },
      { address: "0x4200000000000000000000000000000000000006", symbol: "WETH", decimals: 18 },
      { address: "0x078D782b760474a361dDA0AF3839290b0EF57AD6", symbol: "USDC", decimals: 6 },
      { address: "0x9151434b16b9763660705744891fA906F660EcC5", symbol: "USD₮0", decimals: 6 },
    ],
  },
  {
    id: polygon.id,
    name: "Polygon",
    diamond: DIAMOND,
    logo: LOGO("polygon"),
    explorer: "https://polygonscan.com",
    tokens: [
      { address: NATIVE, symbol: "POL", decimals: 18 },
      { address: "0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619", symbol: "WETH", decimals: 18 },
      { address: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", symbol: "USDC", decimals: 6 },
      { address: "0xc2132D05D31c914a87C6611C10748AEb04B58e8F", symbol: "USDT", decimals: 6 },
    ],
  },
  {
    id: bsc.id,
    name: "BNB Chain",
    diamond: DIAMOND,
    logo: LOGO("bsc"),
    explorer: "https://bscscan.com",
    tokens: [
      { address: NATIVE, symbol: "BNB", decimals: 18 },
      { address: "0x2170Ed0880ac9A755fd29B2688956BD959F933F8", symbol: "ETH", decimals: 18 },
      { address: "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", symbol: "USDC", decimals: 18 },
      { address: "0x55d398326f99059fF775485246999027B3197955", symbol: "USDT", decimals: 18 },
    ],
  },
];

export const INK_ID = ink.id;
export const bridgeChain = (id: number) => BRIDGE_CHAINS.find((c) => c.id === id);

/// The wagmi chain objects behind BRIDGE_CHAINS (Ink is configured apart).
export const BRIDGE_WAGMI_CHAINS = [mainnet, base, arbitrum, optimism, unichain, polygon, bsc] as const;

async function api<T>(path: string): Promise<T> {
  const res = await fetch(`${API}${path}`);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (body as { message?: string })?.message ?? "";
    if (/no available quotes|no routes|not find.*route|none of the available routes/i.test(msg)) throw new Error("No bridge route for this pair and amount.");
    if (/rate limit|too many/i.test(msg)) throw new Error("Too many requests. Wait a few seconds.");
    throw new Error(msg || "The bridge service did not answer.");
  }
  return body as T;
}

/// Token logos and USD prices from LI.FI (the list above fixes the addresses).
export function useBridgeTokenInfo(chainId: number, address: Address) {
  return useQuery({
    queryKey: ["lifi", "token", chainId, address],
    staleTime: 10 * 60_000,
    refetchInterval: false,
    queryFn: () => api<{ logoURI?: string; priceUSD?: string; name?: string }>(`/token?chain=${chainId}&token=${address}`),
  });
}

export type BridgeQuote = {
  toolName: string;
  tool: string;
  fromAmount: bigint;
  toAmount: bigint;
  toAmountMin: bigint;
  fromAmountUSD?: number;
  toAmountUSD?: number;
  gasUSD?: number;
  /// LI.FI's own estimate, in seconds. Shown as theirs, never as a promise.
  executionDuration?: number;
  fees: { name: string; percentage?: number; amountUSD?: number }[];
  squidFee: number;
  approvalAddress: Address;
  tx: { to: Address; data: Hex; value: bigint; gas?: bigint; chainId: number };
};

type RawQuote = {
  tool: string;
  toolDetails?: { name?: string };
  estimate: {
    approvalAddress: string;
    fromAmount: string;
    toAmount: string;
    toAmountMin: string;
    fromAmountUSD?: string;
    toAmountUSD?: string;
    executionDuration?: number;
    gasCosts?: { amountUSD?: string }[];
    feeCosts?: { name: string; percentage?: string; amountUSD?: string; included?: boolean }[];
  };
  transactionRequest: { to: string; data: Hex; value?: string; gasLimit?: string; chainId?: number };
  squidFee?: number;
};

const num = (s: string | undefined) => (s === undefined || s === "" ? undefined : Number(s));

export async function fetchBridgeQuote(p: {
  fromChain: number;
  toChain: number;
  fromToken: Address;
  toToken: Address;
  amount: bigint;
  account: Address | undefined;
  slippage: number;
}): Promise<BridgeQuote> {
  const src = bridgeChain(p.fromChain);
  if (!src) throw new Error("Unsupported network.");
  const q = new URLSearchParams({
    fromChain: String(p.fromChain),
    toChain: String(p.toChain),
    fromToken: p.fromToken,
    toToken: p.toToken,
    fromAmount: p.amount.toString(),
    fromAddress: p.account ?? "0x000000000000000000000000000000000000dEaD",
    slippage: String(p.slippage),
  });
  const r = await api<RawQuote>(`/quote?${q}`);
  const target = getAddress(r.transactionRequest.to);
  const spender = getAddress(r.estimate.approvalAddress);
  if (target !== getAddress(src.diamond) || spender !== getAddress(src.diamond)) {
    throw new Error("The bridge service returned an unknown contract. Not sending.");
  }
  return {
    tool: r.tool,
    toolName: r.toolDetails?.name ?? r.tool,
    fromAmount: BigInt(r.estimate.fromAmount),
    toAmount: BigInt(r.estimate.toAmount),
    toAmountMin: BigInt(r.estimate.toAmountMin),
    fromAmountUSD: num(r.estimate.fromAmountUSD),
    toAmountUSD: num(r.estimate.toAmountUSD),
    gasUSD: (r.estimate.gasCosts ?? []).reduce((s, g) => s + (num(g.amountUSD) ?? 0), 0),
    executionDuration: r.estimate.executionDuration,
    fees: (r.estimate.feeCosts ?? []).map((f) => ({ name: f.name, percentage: num(f.percentage), amountUSD: num(f.amountUSD) })),
    squidFee: r.squidFee ?? 0,
    approvalAddress: spender,
    tx: {
      to: target,
      data: r.transactionRequest.data,
      value: BigInt(r.transactionRequest.value ?? "0"),
      gas: r.transactionRequest.gasLimit ? BigInt(r.transactionRequest.gasLimit) : undefined,
      chainId: p.fromChain,
    },
  };
}

export function useBridgeQuote(p: {
  fromChain: number;
  toChain: number;
  fromToken: Address;
  toToken: Address;
  amount: bigint | null;
  account: Address | undefined;
  slippage: number;
}) {
  const enabled = !!p.amount && p.amount > 0n && p.fromChain !== p.toChain;
  return useQuery({
    queryKey: ["lifi", "bridge-quote", p.fromChain, p.toChain, p.fromToken, p.toToken, p.amount?.toString(), p.account, p.slippage],
    enabled,
    refetchInterval: 30_000,
    retry: false,
    queryFn: () => fetchBridgeQuote({ ...p, amount: p.amount! }),
  });
}

/// LI.FI's view of a cross-chain transfer.
export type BridgeStatus = {
  status: "NOT_FOUND" | "INVALID" | "PENDING" | "DONE" | "FAILED";
  substatus?: string;
  substatusMessage?: string;
  sending?: { txHash?: Hash; txLink?: string };
  receiving?: { txHash?: Hash; txLink?: string; amount?: string; token?: { symbol?: string; decimals?: number } };
};

export async function fetchBridgeStatus(p: { txHash: Hash; fromChain: number; toChain: number; bridge: string }): Promise<BridgeStatus> {
  const q = new URLSearchParams({ txHash: p.txHash, fromChain: String(p.fromChain), toChain: String(p.toChain), bridge: p.bridge });
  return api<BridgeStatus>(`/status?${q}`);
}
