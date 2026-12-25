// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {IHooks} from "v4-core/interfaces/IHooks.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";
import {PoolIdLibrary} from "v4-core/types/PoolId.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {SwapParams} from "v4-core/types/PoolOperation.sol";
import {BalanceDelta, BalanceDeltaLibrary} from "v4-core/types/BalanceDelta.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary, toBeforeSwapDelta} from "v4-core/types/BeforeSwapDelta.sol";
import {StateLibrary} from "v4-core/libraries/StateLibrary.sol";
import {FullMath} from "v4-core/libraries/FullMath.sol";
import {LaunchFees} from "./LaunchFees.sol";
import {ILaunchToken, ILaunchFactory} from "./ILaunch.sol";

/// @title LaunchHook
/// @notice One Uniswap v4 hook shared by every launchpad pool. It takes 3% of
/// each trade in WETH and pays it out in the same transaction, so it never
/// holds money. For the first minutes it limits how much one wallet can buy.
///
/// No owner, no pause, no way to change a fee or a pool. Only the factory can
/// open a pool on it. After the first minutes any router may trade.
///
/// @dev Every pool is WETH (currency0) / token (currency1): the factory only
/// creates tokens whose address sorts after WETH.
contract LaunchHook {
    using PoolIdLibrary for PoolKey;
    using BalanceDeltaLibrary for BalanceDelta;
    using StateLibrary for IPoolManager;

    /// @dev BEFORE_INITIALIZE | BEFORE_SWAP | AFTER_SWAP
    ///      | BEFORE_SWAP_RETURNS_DELTA | AFTER_SWAP_RETURNS_DELTA, no others.
    uint160 public constant FLAGS = 0x20CC;
    uint256 public constant BUY_LIMIT_WINDOW = 10 minutes;

    IPoolManager public immutable poolManager;
    address public immutable weth;
    address private immutable deployer;

    /// @notice Set once by the deployer, before the first launch.
    address public factory;
    address public router;

    struct Launch {
        uint40 launchedAt;
        uint128 maxBuy; // tokens one wallet can buy during the first minutes
        uint48 priceBlock; // last block that traded
        address rewards;
        uint160 priorSqrtPrice; // price before that block's first trade
    }

    mapping(address => Launch) public launches; // by token
    mapping(address => mapping(address => uint256)) public earlyBought; // token → wallet

    event Wired(address factory, address router);
    event Registered(address indexed token, address indexed rewards, uint256 maxBuy);
    /// @param payer The trader when our router was used, otherwise zero.
    event FeeTaken(
        address indexed token, address indexed payer, uint256 total, uint256 holders, uint256 creator, uint256 squid
    );

    error InvalidHookAddress();
    error ZeroAddress();
    error NotDeployer();
    error AlreadyWired();
    error NotFactory();
    error NotPoolManager();
    error UseRouterAtLaunch();
    error EarlyBuyLimit();
    error PartialFill();
    error FeeOverflow();

    modifier onlyPoolManager() {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        _;
    }

    constructor(address poolManager_, address weth_, address deployer_) {
        if (poolManager_ == address(0) || weth_ == address(0) || deployer_ == address(0)) revert ZeroAddress();
        if (uint160(address(this)) & 0x3FFF != FLAGS) revert InvalidHookAddress();
        poolManager = IPoolManager(poolManager_);
        weth = weth_;
        deployer = deployer_;
    }

    function wire(address factory_, address router_) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (factory != address(0)) revert AlreadyWired();
        if (factory_ == address(0) || router_ == address(0)) revert ZeroAddress();
        factory = factory_;
        router = router_;
        emit Wired(factory_, router_);
    }

    /// @dev The factory registers a token right before it opens its pool.
    function register(address token, address rewards, uint256 maxBuy) external {
        if (msg.sender != factory) revert NotFactory();
        launches[token] = Launch(uint40(block.timestamp), uint128(maxBuy), 0, rewards, 0);
        emit Registered(token, rewards, maxBuy);
    }

    // ── views ───────────────────────────────────────────────────────

    function treasury() external view returns (address) {
        return ILaunchFactory(factory).treasury();
    }

    function isLaunch(address token) public view returns (bool) {
        return launches[token].launchedAt != 0;
    }

    function poolKey(address token) public view returns (PoolKey memory) {
        return PoolKey(Currency.wrap(weth), Currency.wrap(token), 0, 60, IHooks(address(this)));
    }

    function buyLimitActive(address token) public view returns (bool) {
        return block.timestamp < uint256(launches[token].launchedAt) + BUY_LIMIT_WINDOW;
    }

    /// @notice Tokens an account can still buy during the first minutes;
    /// unlimited afterwards.
    function earlyBuyRemaining(address token, address account) external view returns (uint256) {
        if (!buyLimitActive(token)) return type(uint256).max;
        uint256 maxBuy = launches[token].maxBuy;
        uint256 bought = earlyBought[token][account];
        return maxBuy > bought ? maxBuy - bought : 0;
    }

    /// @notice The pool price (tokens per WETH, square root, Q96) as it stood
    /// before this block's first trade.
    function priorSqrtPriceX96(address token) external view returns (uint160 price) {
        Launch storage l = launches[token];
        if (l.priceBlock == block.number) return l.priorSqrtPrice;
        (price,,,) = poolManager.getSlot0(poolKey(token).toId());
    }

    // ── hook ────────────────────────────────────────────────────────

    function beforeInitialize(address sender, PoolKey calldata, uint160)
        external
        view
        onlyPoolManager
        returns (bytes4)
    {
        if (sender != factory) revert NotFactory();
        return IHooks.beforeInitialize.selector;
    }

    function beforeSwap(address sender, PoolKey calldata key, SwapParams calldata params, bytes calldata hookData)
        external
        onlyPoolManager
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        address token = Currency.unwrap(key.currency1);
        Launch storage l = launches[token];
        if (l.priceBlock != block.number) {
            (uint160 price,,,) = poolManager.getSlot0(key.toId());
            l.priceBlock = uint48(block.number);
            l.priorSqrtPrice = price;
        }
        // Buys (WETH in) go through our router at first: only it can tell the
        // hook who is buying.
        if (params.zeroForOne && sender != router && buyLimitActive(token)) revert UseRouterAtLaunch();

        BeforeSwapDelta delta = BeforeSwapDeltaLibrary.ZERO_DELTA;
        if (_wethSpecified(params)) {
            uint256 fee = _specifiedFee(params);
            _takeFee(token, l.rewards, _payer(sender, hookData), key.currency0, fee);
            delta = toBeforeSwapDelta(_toInt128(fee), 0);
        }
        return (IHooks.beforeSwap.selector, delta, 0);
    }

    function afterSwap(
        address sender,
        PoolKey calldata key,
        SwapParams calldata params,
        BalanceDelta delta,
        bytes calldata hookData
    ) external onlyPoolManager returns (bytes4, int128) {
        address token = Currency.unwrap(key.currency1);
        uint256 wethMoved = _abs(delta.amount0());

        if (params.zeroForOne && buyLimitActive(token)) {
            (, address recipient) = abi.decode(hookData, (address, address));
            uint256 bought = earlyBought[token][recipient] + _abs(delta.amount1());
            if (bought > launches[token].maxBuy) revert EarlyBuyLimit();
            earlyBought[token][recipient] = bought;
        }

        if (_wethSpecified(params)) {
            // The fee was charged on the whole amount, so the whole amount
            // must have traded.
            uint256 fee = _specifiedFee(params);
            uint256 expected =
                params.amountSpecified < 0 ? uint256(-params.amountSpecified) - fee : uint256(params.amountSpecified) + fee;
            if (wethMoved != expected) revert PartialFill();
            return (IHooks.afterSwap.selector, 0);
        }

        uint256 total = params.amountSpecified < 0 ? _feeFromGross(wethMoved) : _feeFromNet(wethMoved);
        _takeFee(token, launches[token].rewards, _payer(sender, hookData), key.currency0, total);
        return (IHooks.afterSwap.selector, _toInt128(total));
    }

    // ── fees ────────────────────────────────────────────────────────

    function _takeFee(address token, address rewards, address payer, Currency wethCurrency, uint256 total) internal {
        if (total == 0) return;
        (uint256 holders, uint256 creator, uint256 squid) = LaunchFees.split(total);
        poolManager.take(wethCurrency, rewards, holders);
        if (creator != 0) {
            poolManager.take(wethCurrency, ILaunchToken(token).creator(), creator);
            poolManager.take(wethCurrency, ILaunchFactory(factory).treasury(), squid);
        }
        emit FeeTaken(token, payer, total, holders, creator, squid);
    }

    /// @dev WETH in: the fee is part of it. WETH out: the fee comes on top of
    /// what the seller receives. Either way it is 3% of the larger amount.
    function _specifiedFee(SwapParams calldata params) internal pure returns (uint256) {
        return params.amountSpecified < 0
            ? _feeFromGross(uint256(-params.amountSpecified))
            : _feeFromNet(uint256(params.amountSpecified));
    }

    function _feeFromGross(uint256 gross) internal pure returns (uint256) {
        return FullMath.mulDiv(gross, LaunchFees.FEE_BPS, LaunchFees.BPS);
    }

    function _feeFromNet(uint256 net) internal pure returns (uint256) {
        return FullMath.mulDivRoundingUp(net, LaunchFees.FEE_BPS, LaunchFees.BPS - LaunchFees.FEE_BPS);
    }

    function _wethSpecified(SwapParams calldata params) internal pure returns (bool) {
        return params.zeroForOne == (params.amountSpecified < 0);
    }

    function _payer(address sender, bytes calldata hookData) internal view returns (address payer) {
        if (sender == router) (payer,) = abi.decode(hookData, (address, address));
    }

    function _abs(int128 value) internal pure returns (uint256) {
        return value < 0 ? uint256(-int256(value)) : uint256(uint128(value));
    }

    function _toInt128(uint256 value) internal pure returns (int128) {
        if (value > uint128(type(int128).max)) revert FeeOverflow();
        return int128(uint128(value));
    }
}
