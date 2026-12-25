"use client";

import { useQuery } from "@tanstack/react-query";
import { getAddress, isAddress, zeroAddress, type Address, type Hex } from "viem";
import { ink } from "viem/chains";

/// The Swap tab trades any Ink token through LI.FI, which routes across the
/// DEXs on Ink. LI.FI is mainnet only, so this tab always uses Ink mainnet
/// (chain 57073), whatever network the rest of the site points at.
export const SWAP_CHAIN = ink;
/// Our own server route (src/app/api/lifi), which adds the API key, the
/// integrator name and the Squid fee, none of which may reach the browser.
const API = "/api/lifi";

export const NATIVE = zeroAddress;
/// LI.FI's router (Diamond) on Ink, read from its quotes on 2026-11-17. A quote
/// that asks to approve or call anything else is refused, so a bad API answer
/// cannot point a wallet at another contract.
export const LIFI_DIAMOND: Address = "0x864b314D4C5a0399368609581d3E8933a63b9232";

export type Token = {
  address: Address;
  symbol: string;
  name: string;
  decimals: number;
  priceUSD?: string;
  logoURI?: string;
  verificationStatus?: "verified" | "unverified" | "flagged";
};

/// Shown first in the picker, in this order.
const PINNED = [
  NATIVE,
  "0x4200000000000000000000000000000000000006", // WETH
  "0x0200C29006150606B650577BBE7B6248F58470c1", // USD₮0
  "0xF1815bd50389c46847f0Bda824eC8da914045D14", // USDC.e
  "0x2D270e6886d130D724215A266106e6832161EAEd", // USDC
  "0x73E0C0d45E048D25Fc26Fa3159b0aA04BfA4Db98", // kBTC
].map((a) => a.toLowerCase());

/// LI.FI's flags come from automated scanners; the native coin is flagged by
/// one of them, which is plainly wrong, so it is always trusted.
export function isTrusted(t: Token): boolean {
  return t.address === NATIVE || t.verificationStatus === "verified";
}

async function api<T>(path: string): Promise<T> {
  const res = await fetch(`${API}${path}`);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(lifiMessage(body));
  return body as T;
}

function lifiMessage(body: unknown): string {
  const msg = (body as { message?: string })?.message ?? "";
  if (/no available quotes|no routes|not find.*route/i.test(msg)) return "No route for this pair and amount.";
  if (/rate limit|too many/i.test(msg)) return "Too many quote requests. Wait a few seconds.";
  return msg || "The swap service did not answer.";
}

/// Ink's tokens as LI.FI knows them: pinned ones first, then verified tokens
/// with a logo, then everything else (only reachable by search).
export function useTokens() {
  return useQuery({
    queryKey: ["lifi", "tokens"],
    staleTime: 10 * 60_000,
    refetchInterval: false,
    queryFn: async () => {
      const { tokens } = await api<{ tokens: Record<string, Token[]> }>(`/tokens?chains=${SWAP_CHAIN.id}`);
      const list = (tokens[String(SWAP_CHAIN.id)] ?? []).map((t) => ({ ...t, address: getAddress(t.address) }));
      const rank = (t: Token) => {
        const pin = PINNED.indexOf(t.address.toLowerCase());
        if (pin >= 0) return pin;
        if (isTrusted(t) && t.logoURI) return 100;
        if (t.logoURI) return 200;
        return 300;
      };
      return list.sort((a, b) => rank(a) - rank(b) || a.symbol.localeCompare(b.symbol));
    },
  });
}

/// A token LI.FI did not list, looked up by address.
export async function lookupToken(address: string): Promise<Token> {
  if (!isAddress(address)) throw new Error("Not an address.");
  const t = await api<Token>(`/token?chain=${SWAP_CHAIN.id}&token=${address}`);
  return { ...t, address: getAddress(t.address) };
}

export type Quote = {
  tool: string;
  toolName: string;
  fromAmount: bigint;
  toAmount: bigint;
  toAmountMin: bigint;
  fromAmountUSD?: number;
  toAmountUSD?: number;
  gasUSD?: number;
  /// As LI.FI itemises them; a Squid fee may be its own line or folded into
  /// a shared LI.FI line, depending on LI.FI's setup.
  fees: { name: string; percentage?: number; amountUSD?: number }[];
  /// The Squid fee this quote carries (0 if none).
  squidFee: number;
  approvalAddress: Address;
  tx: { to: Address; data: Hex; value: bigint; gas?: bigint };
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
    gasCosts?: { amountUSD?: string }[];
    feeCosts?: { name: string; percentage?: string; amountUSD?: string }[];
  };
  transactionRequest: { to: string; data: Hex; value?: string; gasLimit?: string };
  /// Added by our proxy: the Squid fee this quote carries.
  squidFee?: number;
};

const num = (s: string | undefined) => (s === undefined || s === "" ? undefined : Number(s));

/// With our fee on, LI.FI folds it into its own line ("LIFI Fixed Fee" at
/// 0.50% = its 0.25% + our 0.25%, seen 2026-11-17). Show the two apart so the
/// user sees who takes what; any other line passes through unchanged.
function splitFees(raw: NonNullable<RawQuote["estimate"]["feeCosts"]>, squidFee: number) {
  const fees = raw.map((f) => ({ name: f.name, percentage: num(f.percentage), amountUSD: num(f.amountUSD) }));
  if (squidFee <= 0 || fees.some((f) => /integrator/i.test(f.name))) return fees;
  return fees.flatMap((f) => {
    const p = f.percentage;
    if (!/lifi/i.test(f.name) || p === undefined || p <= squidFee) return [f];
    const share = (part: number) => (f.amountUSD === undefined ? undefined : (f.amountUSD * part) / p);
    return [
      { name: "LI.FI fee", percentage: p - squidFee, amountUSD: share(p - squidFee) },
      { name: "Squid Swap fee", percentage: squidFee, amountUSD: share(squidFee) },
    ];
  });
}

export type QuoteParams = {
  from: Token;
  to: Token;
  amount: bigint;
  account: Address | undefined;
  slippage: number;
  /// WETH into a listed stock (captain rewards, treasury rotation): quoted
  /// without the Squid fee (owner decision 2026-12-01).
  stock?: boolean;
};

/// One quote, checked: refused unless LI.FI's own router is both the target
/// and the spender.
export async function fetchQuote({ from, to, amount, account, slippage, stock = false }: QuoteParams): Promise<Quote> {
  const q = new URLSearchParams({
    fromChain: String(SWAP_CHAIN.id),
    toChain: String(SWAP_CHAIN.id),
    fromToken: from.address,
    toToken: to.address,
    fromAmount: amount.toString(),
    // Quotes need a sender; without a wallet, price against a burn address.
    fromAddress: account ?? "0x000000000000000000000000000000000000dEaD",
    slippage: String(slippage),
    ...(stock ? { purpose: "stock" } : {}),
  });
  const r = await api<RawQuote>(`/quote?${q}`);
  const target = getAddress(r.transactionRequest.to);
  const spender = getAddress(r.estimate.approvalAddress);
  if (target !== LIFI_DIAMOND || spender !== LIFI_DIAMOND) {
    throw new Error("The swap service returned an unknown contract. Not sending.");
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
    fees: splitFees(r.estimate.feeCosts ?? [], r.squidFee ?? 0),
    squidFee: r.squidFee ?? 0,
    approvalAddress: spender,
    tx: {
      to: target,
      data: r.transactionRequest.data,
      value: BigInt(r.transactionRequest.value ?? "0"),
      gas: r.transactionRequest.gasLimit ? BigInt(r.transactionRequest.gasLimit) : undefined,
    },
  };
}

/// A ready-to-send quote. Refreshed every 20 s; the price is only held for
/// the transaction LI.FI built, so a stale quote is refetched before sending.
export function useQuote(params: {
  from: Token | undefined;
  to: Token | undefined;
  amount: bigint | null;
  account: Address | undefined;
  slippage: number;
  stock?: boolean;
}) {
  const { from, to, amount, account, slippage, stock = false } = params;
  const enabled = !!from && !!to && !!amount && amount > 0n && from.address !== to.address;
  return useQuery({
    queryKey: ["lifi", "quote", from?.address, to?.address, amount?.toString(), account, slippage, stock],
    enabled,
    refetchInterval: 20_000,
    retry: false,
    queryFn: () => fetchQuote({ from: from!, to: to!, amount: amount!, account, slippage, stock }),
  });
}
