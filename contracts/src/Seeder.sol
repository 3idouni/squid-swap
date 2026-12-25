// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "v4-core/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";
import {ModifyLiquidityParams} from "v4-core/types/PoolOperation.sol";
import {BalanceDelta, BalanceDeltaLibrary} from "v4-core/types/BalanceDelta.sol";
import {Currency} from "v4-core/types/Currency.sol";

interface IERC20Seeder {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @title Seeder — add-only launch liquidity
/// @notice Seeds the CAPTAIN/WETH pool before launch. There is deliberately
/// NO remove function and no way to withdraw a position: liquidity added
/// through this contract is locked forever, enforced by the absence of the
/// code that could break it.
/// @dev Ported from QuotronSeeder. The Seeder must be `setupAllowed` on
/// Captain404 while it seeds (pre-launch only) so CAPTAIN can reach the
/// PoolManager without a hook authorization. Two-step ownership added.
contract Seeder is IUnlockCallback {
    using BalanceDeltaLibrary for BalanceDelta;

    IPoolManager public immutable pm;
    address public owner;
    address public pendingOwner;

    event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event Seeded(bytes32 indexed poolId, int24 tickLower, int24 tickUpper, int256 liquidity);

    error NotOwner();
    error NotPendingOwner();
    error NotPoolManager();
    error TransferFailed();
    error ZeroAddress();

    constructor(address pm_) {
        if (pm_ == address(0)) revert ZeroAddress();
        pm = IPoolManager(pm_);
        owner = msg.sender;
        emit OwnershipTransferred(address(0), msg.sender);
    }

    function transferOwnership(address newOwner) external {
        if (msg.sender != owner) revert NotOwner();
        if (newOwner == address(0)) revert ZeroAddress();
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner) revert NotPendingOwner();
        emit OwnershipTransferred(owner, msg.sender);
        owner = msg.sender;
        pendingOwner = address(0);
    }

    struct Seed {
        PoolKey key;
        int24 tickLower;
        int24 tickUpper;
        int256 liquidity;
        address payer;
    }

    /// @notice Add liquidity to a pool. Tokens are pulled from the caller,
    /// who must have approved this contract. One-way.
    function addLiquidity(PoolKey calldata key, int24 tickLower, int24 tickUpper, int256 liquidity) external {
        if (msg.sender != owner) revert NotOwner();
        pm.unlock(abi.encode(Seed(key, tickLower, tickUpper, liquidity, msg.sender)));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(pm)) revert NotPoolManager();
        Seed memory s = abi.decode(data, (Seed));
        (BalanceDelta delta,) = pm.modifyLiquidity(
            s.key,
            ModifyLiquidityParams({
                tickLower: s.tickLower, tickUpper: s.tickUpper, liquidityDelta: s.liquidity, salt: 0
            }),
            ""
        );
        if (delta.amount0() < 0) {
            _settle(s.key.currency0, s.payer, uint256(uint128(-delta.amount0())));
        }
        if (delta.amount1() < 0) {
            _settle(s.key.currency1, s.payer, uint256(uint128(-delta.amount1())));
        }
        emit Seeded(
            keccak256(abi.encode(s.key)), s.tickLower, s.tickUpper, s.liquidity
        );
        return "";
    }

    function _settle(Currency c, address payer, uint256 amount) internal {
        pm.sync(c);
        if (!IERC20Seeder(Currency.unwrap(c)).transferFrom(payer, address(pm), amount)) {
            revert TransferFailed();
        }
        pm.settle();
    }
}
