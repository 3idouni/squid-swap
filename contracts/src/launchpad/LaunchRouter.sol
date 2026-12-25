// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "v4-core/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {SwapParams} from "v4-core/types/PoolOperation.sol";
import {BalanceDelta, BalanceDeltaLibrary} from "v4-core/types/BalanceDelta.sol";
import {TickMath} from "v4-core/libraries/TickMath.sol";
import {IWETH} from "./ILaunch.sol";

interface IERC20Launch {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

interface ILaunchHookPools {
    function isLaunch(address token) external view returns (bool);
    function poolKey(address token) external view returns (PoolKey memory);
}

/// @title LaunchRouter
/// @notice Buys and sells launchpad tokens with ETH. Works only with tokens the
/// launchpad created. No admin, no upgrade, and it holds nothing between
/// trades.
contract LaunchRouter is IUnlockCallback {
    using BalanceDeltaLibrary for BalanceDelta;

    IPoolManager public immutable poolManager;
    IWETH public immutable weth;
    ILaunchHookPools public immutable hook;

    struct Trade {
        PoolKey key;
        bool buy;
        int256 amountSpecified;
        address payer;
        address recipient;
        uint256 maxWeth;
    }

    uint256 private _lock = 1;

    event Bought(address indexed token, address indexed payer, address recipient, uint256 ethIn, uint256 tokensOut);
    event Sold(address indexed token, address indexed payer, address recipient, uint256 tokensIn, uint256 ethOut);

    error Reentrancy();
    error ZeroAddress();
    error NotPoolManager();
    error NotALaunch();
    error InvalidAmount();
    error InvalidRecipient();
    error DeadlineExpired();
    error SlippageExceeded();
    error PartialFill();
    error EthTransferFailed();
    error DirectEthRejected();

    modifier guarded(address token, address recipient, uint256 deadline) {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        if (block.timestamp > deadline) revert DeadlineExpired();
        if (!hook.isLaunch(token)) revert NotALaunch();
        if (recipient == address(0) || recipient == address(this) || recipient == address(poolManager)) {
            revert InvalidRecipient();
        }
        _;
        _lock = 1;
    }

    constructor(address poolManager_, address weth_, address hook_) {
        if (poolManager_ == address(0) || weth_ == address(0) || hook_ == address(0)) revert ZeroAddress();
        poolManager = IPoolManager(poolManager_);
        weth = IWETH(weth_);
        hook = ILaunchHookPools(hook_);
    }

    /// @notice Spend exactly the ETH sent.
    function buyExactEth(address token, uint256 minTokensOut, address recipient, uint256 deadline)
        external
        payable
        guarded(token, recipient, deadline)
        returns (uint256 tokensOut)
    {
        if (msg.value == 0 || msg.value > uint128(type(int128).max) || minTokensOut == 0) revert InvalidAmount();
        weth.deposit{value: msg.value}();
        uint256 spent;
        (spent, tokensOut) =
            _trade(Trade(hook.poolKey(token), true, -int256(msg.value), msg.sender, recipient, msg.value));
        if (spent != msg.value) revert PartialFill();
        if (tokensOut < minTokensOut) revert SlippageExceeded();
        emit Bought(token, msg.sender, recipient, spent, tokensOut);
    }

    /// @notice Buy exactly `tokensOut`; send the most you accept to pay, the
    /// rest is returned.
    function buyExactTokens(address token, uint256 tokensOut, address recipient, uint256 deadline)
        external
        payable
        guarded(token, recipient, deadline)
        returns (uint256 ethIn)
    {
        if (msg.value == 0 || tokensOut == 0 || tokensOut > uint128(type(int128).max)) revert InvalidAmount();
        weth.deposit{value: msg.value}();
        uint256 got;
        (ethIn, got) = _trade(Trade(hook.poolKey(token), true, int256(tokensOut), msg.sender, recipient, msg.value));
        if (got != tokensOut) revert PartialFill();
        emit Bought(token, msg.sender, recipient, ethIn, got);
        uint256 refund = msg.value - ethIn;
        if (refund != 0) {
            weth.withdraw(refund);
            _sendEth(msg.sender, refund);
        }
    }

    /// @notice Sell exactly `tokensIn` (approve this router first).
    function sellExactTokens(address token, uint256 tokensIn, uint256 minEthOut, address recipient, uint256 deadline)
        external
        guarded(token, recipient, deadline)
        returns (uint256 ethOut)
    {
        if (tokensIn == 0 || tokensIn > uint128(type(int128).max) || minEthOut == 0) revert InvalidAmount();
        uint256 sold;
        (ethOut, sold) = _trade(Trade(hook.poolKey(token), false, -int256(tokensIn), msg.sender, recipient, 0));
        if (sold != tokensIn) revert PartialFill();
        if (ethOut < minEthOut) revert SlippageExceeded();
        weth.withdraw(ethOut);
        emit Sold(token, msg.sender, recipient, tokensIn, ethOut);
        _sendEth(recipient, ethOut);
    }

    function _trade(Trade memory t) internal returns (uint256 wethAmount, uint256 tokenAmount) {
        return abi.decode(poolManager.unlock(abi.encode(t)), (uint256, uint256));
    }

    /// @dev Only this contract's own unlock() can lead here.
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        Trade memory t = abi.decode(data, (Trade));

        if (t.buy) {
            // Paid first, so the WETH is there when the hook takes its fee.
            poolManager.sync(t.key.currency0);
            weth.transfer(address(poolManager), t.maxWeth);
            poolManager.settle();
        }
        BalanceDelta delta = poolManager.swap(
            t.key,
            SwapParams({
                zeroForOne: t.buy,
                amountSpecified: t.amountSpecified,
                sqrtPriceLimitX96: t.buy ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            abi.encode(t.payer, t.recipient)
        );

        if (t.buy) {
            if (delta.amount0() > 0 || delta.amount1() <= 0) revert InvalidAmount();
            uint256 spent = uint256(uint128(-delta.amount0()));
            uint256 out = uint256(uint128(delta.amount1()));
            if (spent > t.maxWeth) revert SlippageExceeded();
            if (spent < t.maxWeth) poolManager.take(t.key.currency0, address(this), t.maxWeth - spent);
            poolManager.take(t.key.currency1, t.recipient, out);
            return abi.encode(spent, out);
        }

        if (delta.amount1() >= 0 || delta.amount0() <= 0) revert InvalidAmount();
        uint256 sold = uint256(uint128(-delta.amount1()));
        uint256 received = uint256(uint128(delta.amount0()));
        poolManager.sync(t.key.currency1);
        IERC20Launch(Currency.unwrap(t.key.currency1)).transferFrom(t.payer, address(poolManager), sold);
        poolManager.settle();
        poolManager.take(t.key.currency0, address(this), received);
        return abi.encode(received, sold);
    }

    function _sendEth(address to, uint256 amount) internal {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert EthTransferFailed();
    }

    receive() external payable {
        if (msg.sender != address(weth)) revert DirectEthRejected();
    }
}
