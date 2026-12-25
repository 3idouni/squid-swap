import type { Address } from "viem";

/// The stocks a captain holder can take their rewards in ("Claim as stock",
/// owner decision 2026-12-01). Rewards accrue in WETH; the holder's own
/// wallet swaps them through LI.FI at claim time, with its own price limit.
///
/// These are the wrapped xStocks (Backed's xStocks in a non-rebasing wrapper),
/// the same tokens Nado lists as spot markets, so a holder can trade them in
/// the Storms. Addresses from Nado's product list, symbols and decimals read
/// on-chain (Ink, 2026-12-01). Only stocks LI.FI had a WETH route to that day
/// are listed; wGOOGLx 0xf8c5…a6f, wMETAx 0xe840…e56, wAMZNx 0x910c…f90 and
/// wMSFTx 0x166f…1d0 had none. Add them here once they route.
/// `nadoProductId`: the same token's spot market on Nado, used to price it.
export type Stock = { ticker: string; symbol: string; name: string; address: Address; decimals: number; nadoProductId: number };

export const STOCKS: Stock[] = [
  { ticker: "SPY", symbol: "wSPYx", name: "S&P 500", address: "0xE7E553Cd128F0011777323A0b44a7b96EA1CB540", decimals: 18, nadoProductId: 117 },
  { ticker: "QQQ", symbol: "wQQQx", name: "Nasdaq 100", address: "0x4C1AE29c159838fC1b224636E28E086EB69101f7", decimals: 18, nadoProductId: 115 },
  { ticker: "NVDA", symbol: "wNVDAx", name: "NVIDIA", address: "0xa8ddb5Cd96b5222AFe198316E9A57CAA642850D5", decimals: 18, nadoProductId: 153 },
  { ticker: "TSLA", symbol: "wTSLAx", name: "Tesla", address: "0xc3FdBe3A68EE5dE461D30415a8165cf9Aefe1171", decimals: 18, nadoProductId: 155 },
  { ticker: "AAPL", symbol: "wAAPLx", name: "Apple", address: "0x943BF64D566c32A2Bcd41AC92FB63C111cC9De8f", decimals: 18, nadoProductId: 143 },
];

/// WETH on Ink (OP predeploy): what rewards are paid in.
export const INK_WETH: Address = "0x4200000000000000000000000000000000000006";

export function isRewardStock(address: string): boolean {
  return STOCKS.some((s) => s.address.toLowerCase() === address.toLowerCase());
}
