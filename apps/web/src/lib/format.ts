import { formatUnits, parseUnits } from "viem";

export const UNIT = 10n ** 18n;
export const FLOOR_FEE_BPS = 300n;
/// HarbourFeeLib.LAUNCH_FEE_DEADLINE: the Inkysquad presale, while the public pays 90%.
export const PRESALE_SECONDS = 6 * 3600;
/// Gas caps one buy at about 200 whole captains (DECISIONS.md §5).
export const MAX_CAPTAINS_PER_BUY = 200n;

export function fmt(value: bigint | undefined, digits = 4, decimals = 18): string {
  if (value === undefined) return "…";
  const n = Number(formatUnits(value, decimals));
  if (n === 0) return "0";
  if (Math.abs(n) < 10 ** -digits) return `<${(10 ** -digits).toFixed(digits)}`;
  return n.toLocaleString("en-US", { maximumFractionDigits: digits });
}

export function parseAmount(text: string, decimals = 18): bigint | null {
  const t = text.trim();
  if (!/^\d*\.?\d*$/.test(t) || t === "" || t === ".") return null;
  try {
    return parseUnits(t, decimals);
  } catch {
    return null;
  }
}

/// What an amount field may hold: digits and one decimal point. Returns the
/// cleaned text, or null when it is not a number.
/// A comma counts as the decimal point, except as thousands in "1,234.56".
export function cleanAmount(text: string): string | null {
  let t = text.replace(/\s/g, "");
  if (/^\d{1,3}(,\d{3})+\.\d*$/.test(t)) t = t.replace(/,/g, "");
  t = t.replace(",", ".");
  return /^\d*\.?\d*$/.test(t) ? t : null;
}

export function pct(bps: bigint | undefined): string {
  if (bps === undefined) return "…";
  return `${Number(bps) / 100}%`;
}

export function shortAddress(a: string): string {
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}

export function duration(seconds: bigint | number): string {
  const s = Number(seconds);
  if (s <= 0) return "now";
  // Round up to whole minutes before splitting, so 23 h 59.5 min reads 1 d, not 23 h 60 min.
  const total = Math.ceil(s / 60);
  const d = Math.floor(total / 1440);
  const h = Math.floor((total % 1440) / 60);
  const m = total % 60;
  return [d && `${d} d`, h && `${h} h`, m && `${m} min`].filter(Boolean).join(" ");
}

export function withSlippage(amount: bigint, bps: bigint, up: boolean): bigint {
  return up ? (amount * (10_000n + bps)) / 10_000n : (amount * (10_000n - bps)) / 10_000n;
}
