// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "v4-core/types/PoolId.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {StateLibrary} from "v4-core/libraries/StateLibrary.sol";
import {SwapMath} from "v4-core/libraries/SwapMath.sol";
import {TickMath} from "v4-core/libraries/TickMath.sol";
import {TickBitmap} from "v4-core/libraries/TickBitmap.sol";
import {BitMath} from "v4-core/libraries/BitMath.sol";
import {LiquidityMath} from "v4-core/libraries/LiquidityMath.sol";
import {ProtocolFeeLibrary} from "v4-core/libraries/ProtocolFeeLibrary.sol";
import {SafeCast} from "v4-core/libraries/SafeCast.sol";
import {FullMath} from "v4-core/libraries/FullMath.sol";
import {LaunchFees} from "./LaunchFees.sol";
import {LaunchHook} from "./LaunchHook.sol";

/// @title LaunchQuoter
/// @notice Exact quotes for LaunchRouter trades, read-only.
/// @dev The pool simulation is HarbourQuoter's, for any launchpad pool.
contract LaunchQuoter {
    using PoolIdLibrary for PoolKey;
    using ProtocolFeeLibrary for uint16;
    using ProtocolFeeLibrary for uint24;

    uint256 private constant MAX_STEPS = 1024;

    IPoolManager public immutable poolManager;
    LaunchHook public immutable hook;

    error NotALaunch();
    error InvalidAmount();
    error PartialFill();
    error InvalidFeeForExactOut();
    error PriceLimitAlreadyExceeded();
    error PriceLimitOutOfBounds();
    error InsufficientLiquidity();

    struct SwapState {
        PoolId poolId;
        int256 amountSpecifiedRemaining;
        int256 amountCalculated;
        uint160 sqrtPriceX96;
        int24 tick;
        uint128 liquidity;
        uint24 swapFee;
        int24 tickSpacing;
        uint160 sqrtPriceLimitX96;
        bool zeroForOne;
        bool exactInput;
    }

    constructor(LaunchHook hook_) {
        hook = hook_;
        poolManager = hook_.poolManager();
    }

    /// @notice Tokens bought with exactly `ethIn`, fee included in it.
    function quoteBuyExactEth(address token, uint256 ethIn) external view returns (uint256 tokensOut, uint256 fee) {
        PoolId id = _pool(token, ethIn);
        fee = FullMath.mulDiv(ethIn, LaunchFees.FEE_BPS, LaunchFees.BPS);
        tokensOut = _swapExactIn(id, true, ethIn - fee);
    }

    /// @notice ETH needed for exactly `tokensOut`, fee included.
    function quoteBuyExactTokens(address token, uint256 tokensOut) external view returns (uint256 ethIn, uint256 fee) {
        uint256 net = _swapExactOut(_pool(token, tokensOut), true, tokensOut);
        fee = FullMath.mulDivRoundingUp(net, LaunchFees.FEE_BPS, LaunchFees.BPS - LaunchFees.FEE_BPS);
        ethIn = net + fee;
    }

    /// @notice ETH received for exactly `tokensIn`, after the fee.
    function quoteSellExactTokens(address token, uint256 tokensIn) external view returns (uint256 ethOut, uint256 fee) {
        uint256 gross = _swapExactIn(_pool(token, tokensIn), false, tokensIn);
        fee = FullMath.mulDiv(gross, LaunchFees.FEE_BPS, LaunchFees.BPS);
        ethOut = gross - fee;
    }

    function _pool(address token, uint256 amount) internal view returns (PoolId) {
        if (!hook.isLaunch(token)) revert NotALaunch();
        if (amount == 0 || amount > uint128(type(int128).max)) revert InvalidAmount();
        return hook.poolKey(token).toId();
    }

    function _swapExactIn(PoolId poolId, bool zeroForOne, uint256 amountIn) internal view returns (uint256 amountOut) {
        (int256 specifiedDelta, int256 unspecifiedDelta) = _simulate(poolId, zeroForOne, -int256(amountIn));
        if (specifiedDelta >= 0 || uint256(-specifiedDelta) != amountIn) revert PartialFill();
        if (unspecifiedDelta <= 0) revert InvalidAmount();
        amountOut = uint256(unspecifiedDelta);
    }

    function _swapExactOut(PoolId poolId, bool zeroForOne, uint256 amountOut) internal view returns (uint256 amountIn) {
        (int256 specifiedDelta, int256 unspecifiedDelta) = _simulate(poolId, zeroForOne, int256(amountOut));
        if (specifiedDelta <= 0 || uint256(specifiedDelta) != amountOut) revert PartialFill();
        if (unspecifiedDelta >= 0) revert InvalidAmount();
        amountIn = uint256(-unspecifiedDelta);
    }

    function _simulate(PoolId poolId, bool zeroForOne, int256 amountSpecified)
        internal
        view
        returns (int256 specifiedDelta, int256 unspecifiedDelta)
    {
        SwapState memory state = _initSwapState(poolId, zeroForOne, amountSpecified);
        uint256 steps;

        while (!(state.amountSpecifiedRemaining == 0 || state.sqrtPriceX96 == state.sqrtPriceLimitX96)) {
            if (++steps > MAX_STEPS) revert InsufficientLiquidity();
            _step(state);
        }

        specifiedDelta = amountSpecified - state.amountSpecifiedRemaining;
        unspecifiedDelta = state.amountCalculated;
    }

    function _initSwapState(PoolId poolId, bool zeroForOne, int256 amountSpecified)
        internal
        view
        returns (SwapState memory state)
    {
        state.poolId = poolId;
        uint24 protocolFee;
        (state.sqrtPriceX96, state.tick, protocolFee,) = StateLibrary.getSlot0(poolManager, poolId);
        state.liquidity = StateLibrary.getLiquidity(poolManager, poolId);
        state.tickSpacing = 60;
        state.sqrtPriceLimitX96 = zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1;
        state.zeroForOne = zeroForOne;
        state.exactInput = amountSpecified < 0;
        state.amountSpecifiedRemaining = amountSpecified;

        uint16 protocolFeeForDirection = zeroForOne
            ? ProtocolFeeLibrary.getZeroForOneFee(protocolFee)
            : ProtocolFeeLibrary.getOneForZeroFee(protocolFee);
        state.swapFee = protocolFeeForDirection == 0 ? 0 : protocolFeeForDirection.calculateSwapFee(0);

        if (state.swapFee >= SwapMath.MAX_SWAP_FEE && !state.exactInput) revert InvalidFeeForExactOut();
        if (amountSpecified == 0) revert InvalidAmount();

        if (zeroForOne) {
            if (state.sqrtPriceLimitX96 >= state.sqrtPriceX96) revert PriceLimitAlreadyExceeded();
            if (state.sqrtPriceLimitX96 <= TickMath.MIN_SQRT_PRICE) revert PriceLimitOutOfBounds();
        } else {
            if (state.sqrtPriceLimitX96 <= state.sqrtPriceX96) revert PriceLimitAlreadyExceeded();
            if (state.sqrtPriceLimitX96 >= TickMath.MAX_SQRT_PRICE) revert PriceLimitOutOfBounds();
        }
    }

    function _step(SwapState memory state) internal view {
        uint160 sqrtPriceStartX96 = state.sqrtPriceX96;
        (int24 tickNext, bool initialized) =
            _nextInitializedTickWithinOneWord(state.poolId, state.tick, state.tickSpacing, state.zeroForOne);
        if (tickNext <= TickMath.MIN_TICK) tickNext = TickMath.MIN_TICK;
        if (tickNext >= TickMath.MAX_TICK) tickNext = TickMath.MAX_TICK;

        uint160 sqrtPriceNextX96 = TickMath.getSqrtPriceAtTick(tickNext);
        uint256 amountIn;
        uint256 amountOut;
        uint256 feeAmount;
        (state.sqrtPriceX96, amountIn, amountOut, feeAmount) = SwapMath.computeSwapStep(
            state.sqrtPriceX96,
            SwapMath.getSqrtPriceTarget(state.zeroForOne, sqrtPriceNextX96, state.sqrtPriceLimitX96),
            state.liquidity,
            state.amountSpecifiedRemaining,
            state.swapFee
        );

        if (state.exactInput) {
            unchecked {
                state.amountSpecifiedRemaining += SafeCast.toInt256(amountIn + feeAmount);
            }
            state.amountCalculated += SafeCast.toInt256(amountOut);
        } else {
            unchecked {
                state.amountSpecifiedRemaining -= SafeCast.toInt256(amountOut);
            }
            state.amountCalculated -= SafeCast.toInt256(amountIn + feeAmount);
        }

        if (state.sqrtPriceX96 == sqrtPriceNextX96) {
            if (initialized) {
                (, int128 liquidityNet) = StateLibrary.getTickLiquidity(poolManager, state.poolId, tickNext);
                unchecked {
                    if (state.zeroForOne) liquidityNet = -liquidityNet;
                }
                state.liquidity = LiquidityMath.addDelta(state.liquidity, liquidityNet);
            }
            unchecked {
                state.tick = state.zeroForOne ? tickNext - 1 : tickNext;
            }
        } else if (state.sqrtPriceX96 != sqrtPriceStartX96) {
            state.tick = TickMath.getTickAtSqrtPrice(state.sqrtPriceX96);
        }
    }

    function _nextInitializedTickWithinOneWord(PoolId poolId, int24 tick, int24 tickSpacing, bool lte)
        internal
        view
        returns (int24 next, bool initialized)
    {
        unchecked {
            int24 compressed = TickBitmap.compress(tick, tickSpacing);

            if (lte) {
                (int16 wordPos, uint8 bitPos) = TickBitmap.position(compressed);
                uint256 mask = type(uint256).max >> (uint256(type(uint8).max) - bitPos);
                uint256 masked = StateLibrary.getTickBitmap(poolManager, poolId, wordPos) & mask;
                initialized = masked != 0;
                next = initialized
                    ? (compressed - int24(uint24(bitPos - BitMath.mostSignificantBit(masked)))) * tickSpacing
                    : (compressed - int24(uint24(bitPos))) * tickSpacing;
            } else {
                (int16 wordPos, uint8 bitPos) = TickBitmap.position(++compressed);
                uint256 mask = ~((1 << bitPos) - 1);
                uint256 masked = StateLibrary.getTickBitmap(poolManager, poolId, wordPos) & mask;
                initialized = masked != 0;
                next = initialized
                    ? (compressed + int24(uint24(BitMath.leastSignificantBit(masked) - bitPos))) * tickSpacing
                    : (compressed + int24(uint24(type(uint8).max - bitPos))) * tickSpacing;
            }
        }
    }
}
