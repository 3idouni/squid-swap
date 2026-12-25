/// Plunder.attributesOf(id) → (floorCode, rankIdx). Weights from
/// Plunder.rankWeights [100, 150, 250, 500]. A regular captain's floor code
/// is its stock fleet (1..4), fixed before launch; Legends earn from their
/// own pots (floor 10 = basket, 11 = gold), a basket of every stock.
export type Rank = { name: string; weight: string; legend: boolean; tone: string };

const RANKS: Rank[] = [
  { name: "Deckhand", weight: "×1", legend: false, tone: "deckhand" },
  { name: "Mate", weight: "×1.5", legend: false, tone: "mate" },
  { name: "Quartermaster", weight: "×2.5", legend: false, tone: "quartermaster" },
  { name: "Captain", weight: "×5", legend: false, tone: "captain" },
];

/// Fleet trait names, by Plunder.fleetTokens index: the order Deploy.s.sol
/// (inkFleets) and tools/gen-attributes.mjs both use.
export const FLEET_TICKERS = ["", "ANT", "AAPL", "GME", "RDDT"] as const;

/// "ANT" for a regular captain, "All four" for a Legend's basket.
export function fleetLabel(fleet: number | undefined): string {
  if (fleet === undefined) return "…";
  if (fleet === 0) return "All four";
  return FLEET_TICKERS[fleet] ?? `Fleet ${fleet}`;
}

/// The captain's stock fleet index (Plunder.fleetTokens), 0 for a Legend.
export function fleetOf(floorCode: number): number {
  return floorCode >= 10 ? 0 : floorCode;
}

export function rankOf(floorCode: number, rankIdx: number): Rank {
  if (floorCode === 10) return { name: "Basket Legend", weight: "12.5% shared", legend: true, tone: "legend" };
  if (floorCode === 11) return { name: "Gold Legend", weight: "5%", legend: true, tone: "legend" };
  return RANKS[rankIdx] ?? { name: "Unknown", weight: "", legend: false, tone: "deckhand" };
}
