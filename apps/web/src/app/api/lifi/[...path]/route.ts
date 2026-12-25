import { getCloudflareContext } from "@opennextjs/cloudflare";
import { NextResponse, type NextRequest } from "next/server";
import { INK_WETH, isRewardStock } from "@/lib/stocks";

/// Server-side proxy to LI.FI for the Swap tab. It holds what must not reach
/// the browser: the API key (LI.FI: never expose it client-side), plus the
/// integrator name and the Squid fee, so the rate cannot be edited per request.
///
/// Server env (no NEXT_PUBLIC_ prefix):
///   LIFI_API_KEY     partner key from portal.li.fi (100 req/min for the site;
///                    without it LI.FI allows 75 quotes per 2 h per visitor IP)
///   LIFI_INTEGRATOR  integrator name registered there with the fee wallet
///   LIFI_FEE         optional override of the 0.25% Squid fee (0 = off)

const API = "https://li.quest/v1";
const INK = "57073";
/// Squid Swap's fee: 0.25% of the token sold (owner decision, 2026-11-17).
const FEE_RATE = 0.0025;
/// LI.FI's "integrator not configured for collecting fees".
const FEE_NOT_CONFIGURED = 1011;

/// Read per request: on Cloudflare the worker's vars and secrets are bound to
/// process.env when a request comes in, not necessarily when this loads.
function config() {
  const key = process.env.LIFI_API_KEY?.trim() || undefined;
  const integrator = process.env.LIFI_INTEGRATOR?.trim() || undefined;
  const fee = integrator ? (process.env.LIFI_FEE === undefined ? FEE_RATE : Number(process.env.LIFI_FEE) || 0) : 0;
  return { key, integrator, fee };
}

/// Networks the Bridge connects to Ink (owner decision 2026-12-02). Every
/// cross-chain request has Ink on one side.
const BRIDGE_CHAINS = new Set([INK, "1", "8453", "42161", "10", "130", "137", "56"]);

/// Only what the Swap and Bridge tabs call, only these parameters: the proxy
/// spends the site's rate limit, so it is not a general LI.FI relay.
///   quote   swaps on Ink, or a bridge with Ink on one side
///   tokens  Ink only (other chains' lists run to megabytes)
///   token   one token on Ink or a bridge network
///   status  a bridge transfer's progress
type Route = { params: string[]; allowed: (q: URLSearchParams) => boolean; cacheSeconds: number };
const ROUTES: Record<string, Route> = {
  quote: {
    params: ["fromChain", "toChain", "fromToken", "toToken", "fromAmount", "fromAddress", "slippage", "purpose"],
    allowed: (q) => {
      const from = q.get("fromChain") ?? "";
      const to = q.get("toChain") ?? "";
      if (from === to) return from === INK;
      return BRIDGE_CHAINS.has(from) && BRIDGE_CHAINS.has(to) && (from === INK || to === INK);
    },
    cacheSeconds: 0,
  },
  tokens: { params: ["chains"], allowed: (q) => q.get("chains") === INK, cacheSeconds: 600 },
  token: { params: ["chain", "token"], allowed: (q) => BRIDGE_CHAINS.has(q.get("chain") ?? ""), cacheSeconds: 600 },
  status: {
    params: ["txHash", "bridge", "fromChain", "toChain"],
    allowed: (q) =>
      /^0x[0-9a-fA-F]{64}$/.test(q.get("txHash") ?? "") &&
      BRIDGE_CHAINS.has(q.get("fromChain") ?? "") &&
      BRIDGE_CHAINS.has(q.get("toChain") ?? ""),
    cacheSeconds: 0,
  },
};

/// Per-visitor caps so one client cannot drain the site's LI.FI quota. On
/// Cloudflare its rate limiter counts (wrangler.jsonc "ratelimits", same
/// numbers); elsewhere, or if it fails, this instance's own count does.
const WINDOW_MS = 60_000;
const LIMITS = {
  quote: { binding: "LIFI_QUOTE_LIMIT", max: 40 },
  read: { binding: "LIFI_READ_LIMIT", max: 120 },
} as const;
type RateLimiter = { limit(o: { key: string }): Promise<{ success: boolean }> };
const hits = new Map<string, { start: number; count: number }>();
async function limited(kind: keyof typeof LIMITS, ip: string): Promise<boolean> {
  const { binding, max } = LIMITS[kind];
  try {
    const env = getCloudflareContext().env as unknown as Record<string, RateLimiter | undefined>;
    const limiter = env[binding];
    if (limiter) return !(await limiter.limit({ key: ip })).success;
  } catch {
    // Not on Cloudflare (next dev), or the limiter failed: count here.
  }
  const now = Date.now();
  const key = `${kind}:${ip}`;
  const h = hits.get(key);
  if (!h || now - h.start > WINDOW_MS) {
    if (hits.size > 10_000) hits.clear();
    hits.set(key, { start: now, count: 1 });
    return false;
  }
  h.count += 1;
  return h.count > max;
}

async function lifi(path: string, query: URLSearchParams, cacheSeconds: number) {
  const { key } = config();
  const res = await fetch(`${API}/${path}?${query}`, {
    headers: key ? { "x-lifi-api-key": key } : {},
    ...(cacheSeconds > 0 ? { next: { revalidate: cacheSeconds } } : { cache: "no-store" as const }),
  });
  const body = await res.json().catch(() => ({ message: "The swap service did not answer." }));
  return { status: res.status, body };
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params;
  const route = path.length === 1 ? ROUTES[path[0]] : undefined;
  if (!route) return NextResponse.json({ message: "Not found." }, { status: 404 });

  const ip = req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
  if (await limited(path[0] === "quote" ? "quote" : "read", ip)) {
    return NextResponse.json({ message: "Too many requests. Wait a minute and try again." }, { status: 429 });
  }

  const query = new URLSearchParams();
  for (const p of route.params) {
    const v = req.nextUrl.searchParams.get(p);
    if (v !== null) query.set(p, v);
  }
  if (!route.allowed(query)) {
    return NextResponse.json({ message: "Only Ink, or a bridge with Ink on one side, is supported." }, { status: 400 });
  }

  if (path[0] !== "quote") {
    const { status, body } = await lifi(path[0], query, route.cacheSeconds);
    return NextResponse.json(body, { status, headers: { "cache-control": `public, max-age=${route.cacheSeconds}` } });
  }

  const { integrator } = config();
  let { fee } = config();
  // Owner decision 2026-12-01: WETH into one of the listed stocks carries no
  // Squid fee when the site asks for it (captain rewards claimed as a stock,
  // the treasury rotating into stocks). Anyone can ask for this on that pair,
  // which only skips our own fee; LI.FI's stays.
  // Same-chain Ink only: a bridge never skips the fee.
  const sameChainInk = query.get("fromChain") === INK && query.get("toChain") === INK;
  if (query.get("purpose") === "stock" && sameChainInk) {
    if (query.get("fromToken")?.toLowerCase() === INK_WETH.toLowerCase() && isRewardStock(query.get("toToken") ?? "")) fee = 0;
  }
  query.delete("purpose");
  query.set("integrator", integrator ?? "squid-swap");
  let squidFee = 0;
  let result;
  if (fee > 0) {
    const withFee = new URLSearchParams(query);
    withFee.set("fee", String(fee));
    result = await lifi("quote", withFee, 0);
    if (result.status < 400) squidFee = fee;
    else if ((result.body as { code?: number })?.code === FEE_NOT_CONFIGURED) {
      // A broken fee setup at LI.FI must not take the Swap tab down.
      console.warn(`LI.FI: integrator "${integrator}" has no fee wallet; quoting without the Squid fee.`);
      result = await lifi("quote", query, 0);
    }
  } else {
    result = await lifi("quote", query, 0);
  }
  const body = result.status < 400 ? { ...(result.body as object), squidFee } : result.body;
  return NextResponse.json(body, { status: result.status, headers: { "cache-control": "no-store" } });
}
