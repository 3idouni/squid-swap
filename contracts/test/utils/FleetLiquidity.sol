// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "v4-core/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {ModifyLiquidityParams} from "v4-core/types/PoolOperation.sol";
import {BalanceDelta, BalanceDeltaLibrary} from "v4-core/types/BalanceDelta.sol";
import {MockStock} from "../mocks/MockStock.sol";

/// @dev Adds two-sided liquidity (native ETH + a stock) to a fleet pool.
contract FleetLiquidity is IUnlockCallback {
    using BalanceDeltaLibrary for BalanceDelta;

    IPoolManager internal immutable pm;

    constructor(IPoolManager pm_) {
        pm = pm_;
    }

    receive() external payable {}

    function add(PoolKey calldata key, int24 lo, int24 hi, int256 liquidity) external {
        pm.unlock(abi.encode(key, lo, hi, liquidity));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        (PoolKey memory key, int24 lo, int24 hi, int256 liquidity) = abi.decode(data, (PoolKey, int24, int24, int256));
        (BalanceDelta delta,) = pm.modifyLiquidity(
            key, ModifyLiquidityParams({tickLower: lo, tickUpper: hi, liquidityDelta: liquidity, salt: 0}), ""
        );
        uint256 owe0 = uint256(uint128(-delta.amount0()));
        uint256 owe1 = uint256(uint128(-delta.amount1()));
        pm.sync(key.currency0);
        pm.settle{value: owe0}();
        pm.sync(key.currency1);
        MockStock(Currency.unwrap(key.currency1)).transfer(address(pm), owe1);
        pm.settle();
        return "";
    }
}
