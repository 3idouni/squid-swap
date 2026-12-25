// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "v4-core/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {ModifyLiquidityParams} from "v4-core/types/PoolOperation.sol";
import {BalanceDelta, BalanceDeltaLibrary} from "v4-core/types/BalanceDelta.sol";
import {TickMath} from "v4-core/libraries/TickMath.sol";
import {FullMath} from "v4-core/libraries/FullMath.sol";

interface IERC20Locker {
    function transfer(address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

/// @title LaunchLocker
/// @notice Puts a new collection's whole supply in its pool and owns that
/// liquidity forever. There is no function that removes liquidity, and no
/// admin: it is locked by the absence of any code that could unlock it.
contract LaunchLocker is IUnlockCallback {
    using BalanceDeltaLibrary for BalanceDelta;

    IPoolManager public immutable poolManager;
    address public immutable factory;

    event Locked(address indexed token, uint128 liquidity, int24 tickLower, int24 tickUpper);

    error NotFactory();
    error NotPoolManager();
    error UnexpectedDelta();

    constructor(address poolManager_) {
        poolManager = IPoolManager(poolManager_);
        factory = msg.sender;
    }

    /// @param tickUpper The starting tick. All tokens sit below it, so the pool
    /// starts with tokens only and no WETH.
    function lock(PoolKey calldata key, int24 tickUpper) external {
        if (msg.sender != factory) revert NotFactory();
        poolManager.unlock(abi.encode(key, tickUpper));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        (PoolKey memory key, int24 tickUpper) = abi.decode(data, (PoolKey, int24));
        int24 tickLower = TickMath.minUsableTick(key.tickSpacing);
        IERC20Locker token = IERC20Locker(Currency.unwrap(key.currency1));
        uint128 liquidity = uint128(
            FullMath.mulDiv(
                token.balanceOf(address(this)),
                1 << 96,
                TickMath.getSqrtPriceAtTick(tickUpper) - TickMath.getSqrtPriceAtTick(tickLower)
            )
        );
        (BalanceDelta delta,) = poolManager.modifyLiquidity(
            key,
            ModifyLiquidityParams({
                tickLower: tickLower, tickUpper: tickUpper, liquidityDelta: int256(uint256(liquidity)), salt: 0
            }),
            ""
        );
        if (delta.amount0() != 0 || delta.amount1() >= 0) revert UnexpectedDelta();
        poolManager.sync(key.currency1);
        token.transfer(address(poolManager), uint256(uint128(-delta.amount1())));
        poolManager.settle();
        emit Locked(address(token), liquidity, tickLower, tickUpper);
        return "";
    }
}
