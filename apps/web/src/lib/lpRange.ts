/// Math for the LP vault's compound(): a WETH-only range next to the current
/// price, and the liquidity a WETH amount buys in it. Pure functions, no I/O.
///
/// Uniswap's rule (v4 modifyLiquidity): a position needs token0 only while
/// tick < tickLower, both while tickLower <= tick < tickUpper, token1 only
/// once tick >= tickUpper. The vault reverts on any CAPTAIN, so:
///   WETH is token1 -> range entirely at or below the current tick
///   WETH is token0 -> range entirely above the current tick
/// Either way it sits on the side where CAPTAIN is cheaper: buy support.

export const MIN_TICK = -887272;
export const MAX_TICK = 887272;
const Q96 = 1n << 96n;
const Q32 = 1n << 32n;
const MAX_UINT256 = (1n << 256n) - 1n;

/// Uniswap's TickMath.getSqrtPriceAtTick, bit for bit (Q64.96).
export function sqrtPriceAtTick(tick: number): bigint {
  const abs = BigInt(Math.abs(tick));
  if (abs > BigInt(MAX_TICK)) throw new Error("tick out of range");
  let r = abs & 0x1n ? 0xfffcb933bd6fad37aa2d162d1a594001n : 0x100000000000000000000000000000000n;
  const steps: [bigint, bigint][] = [
    [0x2n, 0xfff97272373d413259a46990580e213an],
    [0x4n, 0xfff2e50f5f656932ef12357cf3c7fdccn],
    [0x8n, 0xffe5caca7e10e4e61c3624eaa0941cd0n],
    [0x10n, 0xffcb9843d60f6159c9db58835c926644n],
    [0x20n, 0xff973b41fa98c081472e6896dfb254c0n],
    [0x40n, 0xff2ea16466c96a3843ec78b326b52861n],
    [0x80n, 0xfe5dee046a99a2a811c461f1969c3053n],
    [0x100n, 0xfcbe86c7900a88aedcffc83b479aa3a4n],
    [0x200n, 0xf987a7253ac413176f2b074cf7815e54n],
    [0x400n, 0xf3392b0822b70005940c7a398e4b70f3n],
    [0x800n, 0xe7159475a2c29b7443b29c7fa6e889d9n],
    [0x1000n, 0xd097f3bdfd2022b8845ad8f792aa5825n],
    [0x2000n, 0xa9f746462d870fdf8a65dc1f90e061e5n],
    [0x4000n, 0x70d869a156d2a1b890bb3df62baf32f7n],
    [0x8000n, 0x31be135f97d08fd981231505542fcfa6n],
    [0x10000n, 0x9aa508b5b7a84e1c677de54f3e99bc9n],
    [0x20000n, 0x5d6af8dedb81196699c329225ee604n],
    [0x40000n, 0x2216e584f5fa1ea926041bedfe98n],
    [0x80000n, 0x48a170391f7dc42444e8fa2n],
  ];
  for (const [bit, mul] of steps) if (abs & bit) r = (r * mul) >> 128n;
  if (tick > 0) r = MAX_UINT256 / r;
  return (r >> 32n) + (r % Q32 === 0n ? 0n : 1n);
}

const floorTo = (t: number, s: number) => Math.floor(t / s) * s;
const ceilTo = (t: number, s: number) => Math.ceil(t / s) * s;

/// Ticks for a price move by `drop` (0.5 = CAPTAIN price halves).
export function ticksForDrop(drop: number): number {
  if (!(drop > 0 && drop < 1)) throw new Error("drop must be between 0 and 1");
  return Math.round(Math.log(1 / (1 - drop)) / Math.log(1.0001));
}

export type Range = { tickLower: number; tickUpper: number };

/// The WETH-only range from the current price down to (1 - drop) of it, in
/// CAPTAIN's WETH price, snapped to the pool's tick spacing.
export function wethOnlyRange(tick: number, spacing: number, wethIsCurrency0: boolean, drop: number): Range {
  const span = ticksForDrop(drop);
  const lo = ceilTo(MIN_TICK, spacing);
  const hi = floorTo(MAX_TICK, spacing);
  if (wethIsCurrency0) {
    // CAPTAIN is token1; its WETH price is 1 / 1.0001^tick, so it falls as the tick rises.
    const tickLower = floorTo(tick, spacing) + spacing;
    return { tickLower, tickUpper: Math.min(hi, Math.max(tickLower + spacing, ceilTo(tick + span, spacing))) };
  }
  const tickUpper = floorTo(tick, spacing);
  return { tickLower: Math.max(lo, Math.min(tickUpper - spacing, floorTo(tick - span, spacing))), tickUpper };
}

/// Liquidity for `weth` wei in a WETH-only range (Uniswap's LiquidityAmounts,
/// rounded down). The pool rounds the amount it takes up, so the caller
/// passes a hair less than its WETH cap.
export function liquidityForWeth(range: Range, wethIsCurrency0: boolean, weth: bigint): bigint {
  const a = sqrtPriceAtTick(range.tickLower);
  const b = sqrtPriceAtTick(range.tickUpper);
  if (wethIsCurrency0) return (weth * ((a * b) / Q96)) / (b - a);
  return (weth * Q96) / (b - a);
}

/// CAPTAIN's price in WETH at a tick (both tokens have 18 decimals).
export function captainPriceAtTick(tick: number, wethIsCurrency0: boolean): number {
  const p = Math.pow(1.0001, tick);
  return wethIsCurrency0 ? 1 / p : p;
}

/// Slot0 from PoolManager.extsload: sqrtPriceX96 in the low 160 bits, then a
/// signed 24-bit tick.
export function decodeSlot0(word: bigint): { sqrtPriceX96: bigint; tick: number } {
  const sqrtPriceX96 = word & ((1n << 160n) - 1n);
  let tick = Number((word >> 160n) & 0xffffffn);
  if (tick >= 0x800000) tick -= 0x1000000;
  return { sqrtPriceX96, tick };
}
