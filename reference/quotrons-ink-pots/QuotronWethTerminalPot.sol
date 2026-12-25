// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "v4-core/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";
import {PoolId} from "v4-core/types/PoolId.sol";
import {SwapParams} from "v4-core/types/PoolOperation.sol";
import {BalanceDelta, BalanceDeltaLibrary} from "v4-core/types/BalanceDelta.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {TickMath} from "v4-core/libraries/TickMath.sol";
import {IHooks} from "v4-core/interfaces/IHooks.sol";
import {LPFeeLibrary} from "v4-core/libraries/LPFeeLibrary.sol";
import {StockRecoveryUpgradeable} from "./StockRecoveryUpgradeable.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts/proxy/utils/UUPSUpgradeable.sol";
import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";

interface IStockHookForWethPot {
    function pools(PoolId poolId)
        external
        view
        returns (
            address stock,
            address vault,
            bool usdgIsCurrency0,
            bool paused,
            bool registered,
            uint16 feeBps,
            uint16 terminalShareBps
        );
}

interface IStockFactoryForWethPot {
    function poolOf(address stock) external view returns (PoolId);
}

interface IWethPotDividends {
    function floorStocks(uint256 floorIdx) external view returns (address);
    function notify(uint8 floorIdx, address token, uint256 amount) external;
}

interface IV3PoolForWethPot {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function swap(
        address recipient,
        bool zeroForOne,
        int256 amountSpecified,
        uint160 sqrtPriceLimitX96,
        bytes calldata data
    ) external returns (int256 amount0, int256 amount1);
}

interface IERC20WethPot {
    function deposit() external payable;
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function approve(address spender, uint256 amount) external returns (bool);
}

/// @title QuotronWethTerminalPot
/// @notice A WETH-denominated faucet for hardwired terminal dividends —
/// the contribution rail the hook's swap-fee pot cannot provide (its
/// `terminalPot` is written only by the fee skim, so a raw transfer there is
/// stranded, not credited).
///
/// Anyone may `donate(weth)`. Each epoch the executor converts the pot
/// WETH -> USDT0 -> USDG across two external V3-style pools (Uniswap-V3
/// interface; route owner-settable so a deeper venue can take over — spec
/// X14), splits the USDG equally across the ten floors, and converts each
/// floor independently: listed floors buy their own wrapped xStock through
/// the Quotrons V4 pool (fee-exempt, so donated value is never taxed on the
/// way in), unlisted floors are paid in USDG. Proceeds land in this rail's
/// own dividends ledger — a second faucet beside the swap-fee ledger, the
/// same shape RHC already runs (swap reflections + royalty reflections).
///
/// This is also the converter the Ink QUOTRON pool's WETH reflections carve
/// will use once the collection bridges (spec X13).
contract QuotronWethTerminalPot is IUnlockCallback, StockRecoveryUpgradeable, Initializable, UUPSUpgradeable {
    using BalanceDeltaLibrary for BalanceDelta;

    uint256 public constant FLOOR_COUNT = 10;
    int24 internal constant TICK_SPACING = 60;
    uint256 internal constant MIN_EPOCH_FLOOR = 0.001 ether;
    uint256 internal constant MIN_EPOCH_CEIL = 100 ether;

    struct UnlockData {
        address stock;
        bool usdgIsCurrency0;
        uint256 usdgIn;
    }

    IPoolManager public poolManager;
    IStockHookForWethPot public hook;
    IStockFactoryForWethPot public factory;
    IWethPotDividends public dividends;
    address public weth;
    address public usdt0;
    address public usdg;

    address public owner;
    address public executor;
    address public wethUsdt0Pool;
    address public usdt0UsdgPool;
    uint256 public minEpochWeth;
    uint256 public maxEpochWeth;
    uint256 public minEpochInterval;
    bool public payoutInUsdg;
    bool public paused;

    uint256 public pot;
    uint256 public totalDonated;
    uint256[FLOOR_COUNT] public floorBudget;
    uint256 public budgetTotal;
    uint256 public lastEpochAt;
    uint256 public epochNumber;
    mapping(address => uint256) public donatedBy;
    /// @notice Sole authority for implementation upgrades — held by the
    /// admin Safe, deliberately separate from `owner` so the operational
    /// wallet can never swap the implementation.
    address public upgradeAdmin;
    bool public upgradesRenounced;
    uint256 private _lock;
    bool private _inSwap;

    /// @dev Storage gap: append new variables above this, never reorder the
    /// declarations above, or an upgrade will corrupt live state.
    uint256[41] private __gap;

    event Donated(address indexed from, uint256 amount, uint256 potAfter);
    event NativeWrapped(address indexed caller, uint256 amount, uint256 potAfter);
    event EpochOpened(uint256 indexed epoch, uint256 wethIn, uint256 usdgOut);
    event FloorConverted(
        uint256 indexed epoch, uint8 indexed floorIdx, address indexed token, uint256 usdgIn, uint256 amountOut
    );
    event RouteSet(address wethUsdt0Pool, address usdt0UsdgPool);
    event ExecutorSet(address indexed executor);
    event EpochParamsSet(uint256 minEpochWeth, uint256 maxEpochWeth, uint256 minEpochInterval);
    event PayoutModeSet(bool payoutInUsdg);
    event Paused(bool paused);
    event UpgradesRenounced();
    event UpgradeAdminSet(address indexed admin);

    error NotOwner();
    error NotExecutor();
    error NotPoolManager();
    error NotRoutePool();
    error Reentrancy();
    error NotUpgradeAdmin();
    error ZeroAddress();
    error ZeroAmount();
    error Paused_();
    error EpochTooSoon();
    error EpochSize();
    error InvalidFloor();
    error InsufficientBudget();
    error DeadlineExpired();
    error SlippageExceeded();
    error TokenTransferFailed();
    error AlreadyRenounced();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyExecutor() {
        if (msg.sender != executor) revert NotExecutor();
        _;
    }

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    /// @dev Locks the implementation; state lives in the proxy only.
    constructor() {
        _disableInitializers();
    }

    struct InitConfig {
        address poolManager;
        address hook;
        address factory;
        address dividends;
        address weth;
        address usdt0;
        address usdg;
        address wethUsdt0Pool;
        address usdt0UsdgPool;
        address owner;
        address upgradeAdmin;
    }

    function initialize(InitConfig calldata cfg) external initializer {
        if (
            cfg.poolManager == address(0) || cfg.hook == address(0) || cfg.factory == address(0)
                || cfg.dividends == address(0) || cfg.weth == address(0) || cfg.usdt0 == address(0)
                || cfg.usdg == address(0) || cfg.owner == address(0) || cfg.upgradeAdmin == address(0)
        ) revert ZeroAddress();
        upgradeAdmin = cfg.upgradeAdmin;
        emit UpgradeAdminSet(cfg.upgradeAdmin);
        __StockRecovery_init(cfg.owner);
        poolManager = IPoolManager(cfg.poolManager);
        hook = IStockHookForWethPot(cfg.hook);
        factory = IStockFactoryForWethPot(cfg.factory);
        dividends = IWethPotDividends(cfg.dividends);
        weth = cfg.weth;
        usdt0 = cfg.usdt0;
        usdg = cfg.usdg;
        _setRoute(cfg.wethUsdt0Pool, cfg.usdt0UsdgPool);
        _setEpochParams(0.01 ether, 10 ether, 300);
        owner = cfg.owner;
        executor = cfg.owner;
        _lock = 1;
    }

    // ── upgradeability (renounceable, per the hardening ladder) ─────

    /// @notice One-way. After this the implementation is frozen forever and
    /// this rail becomes as immutable as the swap-fee stack.
    modifier onlyUpgradeAdmin() {
        if (msg.sender != upgradeAdmin) revert NotUpgradeAdmin();
        _;
    }

    /// @notice Hand upgrade authority to another address (e.g. a new Safe).
    function setUpgradeAdmin(address admin_) external onlyUpgradeAdmin {
        if (admin_ == address(0)) revert ZeroAddress();
        if (upgradesRenounced) revert AlreadyRenounced();
        upgradeAdmin = admin_;
        emit UpgradeAdminSet(admin_);
    }

    /// @notice One-way. After this the implementation is frozen forever and
    /// this rail becomes as immutable as the swap-fee stack.
    function renounceUpgradeability() external onlyUpgradeAdmin {
        if (upgradesRenounced) revert AlreadyRenounced();
        upgradesRenounced = true;
        upgradeAdmin = address(0);
        emit UpgradesRenounced();
    }

    function _authorizeUpgrade(address) internal view override onlyUpgradeAdmin {
        if (upgradesRenounced) revert AlreadyRenounced();
    }

    // ── contributions ───────────────────────────────────────────────

    /// @notice Hold native ETH until wrapNative() credits it to the pot.
    /// No storage writes or sender attribution on receipt.
    receive() external payable {}

    /// @notice Wrap all held ETH and credit it once. Anyone may pay the gas;
    /// the caller is not attributed as the donor of these accumulated funds.
    function wrapNative() external nonReentrant {
        uint256 amount = address(this).balance;
        if (amount == 0) revert ZeroAmount();
        IERC20WethPot(weth).deposit{value: amount}();
        pot += amount;
        totalDonated += amount;
        emit NativeWrapped(msg.sender, amount, pot);
    }

    /// @notice Contribute WETH to hardwired terminal dividends. Permissionless
    /// and credited on-ledger (unlike a raw transfer to the hook, which is not).
    function donate(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        _safeTransferFrom(weth, msg.sender, address(this), amount);
        pot += amount;
        totalDonated += amount;
        donatedBy[msg.sender] += amount;
        emit Donated(msg.sender, amount, pot);
    }

    // ── owner configuration ─────────────────────────────────────────

    function setRoute(address wethUsdt0Pool_, address usdt0UsdgPool_) external onlyOwner {
        _setRoute(wethUsdt0Pool_, usdt0UsdgPool_);
    }

    function setExecutor(address executor_) external onlyOwner {
        if (executor_ == address(0)) revert ZeroAddress();
        executor = executor_;
        emit ExecutorSet(executor_);
    }

    function setEpochParams(uint256 minEpochWeth_, uint256 maxEpochWeth_, uint256 minEpochInterval_)
        external
        onlyOwner
    {
        _setEpochParams(minEpochWeth_, maxEpochWeth_, minEpochInterval_);
    }

    function setPayoutInUsdg(bool payoutInUsdg_) external onlyOwner {
        payoutInUsdg = payoutInUsdg_;
        emit PayoutModeSet(payoutInUsdg_);
    }

    function setPaused(bool paused_) external onlyOwner {
        paused = paused_;
        emit Paused(paused_);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        owner = newOwner;
    }

    // ── epoch: WETH -> USDT0 -> USDG, split across floors ───────────

    function openEpoch(uint256 minUsdgOut, uint256 deadline)
        external
        onlyExecutor
        nonReentrant
        returns (uint256 wethIn, uint256 usdgOut)
    {
        if (paused) revert Paused_();
        if (block.timestamp > deadline) revert DeadlineExpired();
        if (block.timestamp < lastEpochAt + minEpochInterval) revert EpochTooSoon();
        if (pot < minEpochWeth) revert InsufficientBudget();

        wethIn = pot > maxEpochWeth ? maxEpochWeth : pot;
        pot -= wethIn;

        uint256 usdt0Out = _v3Swap(wethUsdt0Pool, weth, usdt0, wethIn);
        usdgOut = _v3Swap(usdt0UsdgPool, usdt0, usdg, usdt0Out);
        if (usdgOut < minUsdgOut || usdgOut == 0) revert SlippageExceeded();

        uint256 each = usdgOut / FLOOR_COUNT;
        uint256 remainder = usdgOut - each * FLOOR_COUNT;
        for (uint256 i; i < FLOOR_COUNT; ++i) {
            floorBudget[i] += each;
        }
        floorBudget[0] += remainder;
        budgetTotal += usdgOut;
        lastEpochAt = block.timestamp;
        ++epochNumber;
        emit EpochOpened(epochNumber, wethIn, usdgOut);
    }

    /// @notice Converts part of one floor's budget: listed floors buy their
    /// own wrapped xStock through the Quotrons V4 pool (this contract must be
    /// fee-exempt on the hook); unlisted floors are paid in USDG.
    function convertFloor(uint8 floorIdx, uint256 usdgAmount, uint256 minStockOut, uint256 deadline)
        external
        onlyExecutor
        nonReentrant
        returns (uint256 amountOut)
    {
        if (paused) revert Paused_();
        if (floorIdx >= FLOOR_COUNT) revert InvalidFloor();
        if (block.timestamp > deadline) revert DeadlineExpired();
        if (usdgAmount == 0 || floorBudget[floorIdx] < usdgAmount) revert InsufficientBudget();

        floorBudget[floorIdx] -= usdgAmount;
        budgetTotal -= usdgAmount;

        (address stock, bool listed, bool usdgIsCurrency0) = _route(floorIdx);
        if (!listed || payoutInUsdg) {
            _forceApprove(usdg, address(dividends), usdgAmount);
            dividends.notify(floorIdx, usdg, usdgAmount);
            _forceApprove(usdg, address(dividends), 0);
            emit FloorConverted(epochNumber, floorIdx, usdg, usdgAmount, usdgAmount);
            return usdgAmount;
        }

        bytes memory result = poolManager.unlock(abi.encode(UnlockData(stock, usdgIsCurrency0, usdgAmount)));
        uint256 usdgConsumed;
        (amountOut, usdgConsumed) = abi.decode(result, (uint256, uint256));
        if (amountOut < minStockOut || amountOut == 0) revert SlippageExceeded();
        if (usdgConsumed > usdgAmount) revert EpochSize();

        // Partial fills re-credit, same invariant as the swap-fee converter.
        uint256 unconsumed = usdgAmount - usdgConsumed;
        if (unconsumed != 0) {
            floorBudget[floorIdx] += unconsumed;
            budgetTotal += unconsumed;
        }

        _forceApprove(stock, address(dividends), amountOut);
        dividends.notify(floorIdx, stock, amountOut);
        _forceApprove(stock, address(dividends), 0);
        emit FloorConverted(epochNumber, floorIdx, stock, usdgConsumed, amountOut);
    }

    function _route(uint8 floorIdx) internal view returns (address stock, bool listed, bool usdgIsCurrency0) {
        stock = dividends.floorStocks(floorIdx);
        if (stock == address(0)) return (address(0), false, false);
        PoolId poolId = factory.poolOf(stock);
        if (PoolId.unwrap(poolId) == bytes32(0)) return (stock, false, false);
        (,, bool usdgIsC0,, bool registered,,) = hook.pools(poolId);
        return (stock, registered, usdgIsC0);
    }

    // ── external V3-style hops ──────────────────────────────────────

    function _v3Swap(address pool, address tokenIn, address tokenOut, uint256 amountIn)
        internal
        returns (uint256 amountOut)
    {
        if (amountIn == 0) revert ZeroAmount();
        if (amountIn > uint256(type(int256).max)) revert EpochSize();
        bool zeroForOne = IV3PoolForWethPot(pool).token0() == tokenIn;

        uint256 balanceBefore = IERC20WethPot(tokenOut).balanceOf(address(this));
        _inSwap = true;
        IV3PoolForWethPot(pool).swap(
            address(this),
            zeroForOne,
            int256(amountIn),
            zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1,
            abi.encode(tokenIn, pool)
        );
        _inSwap = false;
        amountOut = IERC20WethPot(tokenOut).balanceOf(address(this)) - balanceBefore;
    }

    /// @notice V3 swap callback. Only reachable while this contract is mid-swap
    /// against a pool it selected, and pays only the token it named.
    function uniswapV3SwapCallback(int256 amount0Delta, int256 amount1Delta, bytes calldata data) external {
        if (!_inSwap) revert NotRoutePool();
        (address tokenIn, address pool) = abi.decode(data, (address, address));
        if (msg.sender != pool) revert NotRoutePool();
        uint256 owed = amount0Delta > 0 ? uint256(amount0Delta) : uint256(amount1Delta);
        _safeTransfer(tokenIn, msg.sender, owed);
    }

    // ── v4 USDG -> stock leg ────────────────────────────────────────

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        UnlockData memory request = abi.decode(data, (UnlockData));
        if (request.usdgIn == 0 || request.usdgIn > uint256(type(int256).max)) revert EpochSize();

        (address c0, address c1) = request.usdgIsCurrency0 ? (usdg, request.stock) : (request.stock, usdg);
        PoolKey memory key = PoolKey({
            currency0: Currency.wrap(c0),
            currency1: Currency.wrap(c1),
            fee: LPFeeLibrary.DYNAMIC_FEE_FLAG,
            tickSpacing: TICK_SPACING,
            hooks: IHooks(address(hook))
        });

        bool zeroForOne = request.usdgIsCurrency0;
        BalanceDelta delta = poolManager.swap(
            key,
            SwapParams({
                zeroForOne: zeroForOne,
                amountSpecified: -int256(request.usdgIn),
                sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            ""
        );

        int128 amount0 = delta.amount0();
        int128 amount1 = delta.amount1();
        uint256 stockOut;
        uint256 usdgConsumed;
        if (amount0 < 0) {
            uint256 amount = uint256(uint128(-amount0));
            _settle(key.currency0, amount);
            if (Currency.unwrap(key.currency0) == usdg) usdgConsumed = amount;
        }
        if (amount1 < 0) {
            uint256 amount = uint256(uint128(-amount1));
            _settle(key.currency1, amount);
            if (Currency.unwrap(key.currency1) == usdg) usdgConsumed = amount;
        }
        if (amount0 > 0) {
            uint256 amount = uint256(uint128(amount0));
            poolManager.take(key.currency0, address(this), amount);
            if (Currency.unwrap(key.currency0) == request.stock) stockOut = amount;
        }
        if (amount1 > 0) {
            uint256 amount = uint256(uint128(amount1));
            poolManager.take(key.currency1, address(this), amount);
            if (Currency.unwrap(key.currency1) == request.stock) stockOut = amount;
        }
        return abi.encode(stockOut, usdgConsumed);
    }

    // ── internals ───────────────────────────────────────────────────

    function _setRoute(address wethUsdt0Pool_, address usdt0UsdgPool_) internal {
        if (wethUsdt0Pool_ == address(0) || usdt0UsdgPool_ == address(0)) revert ZeroAddress();
        wethUsdt0Pool = wethUsdt0Pool_;
        usdt0UsdgPool = usdt0UsdgPool_;
        emit RouteSet(wethUsdt0Pool_, usdt0UsdgPool_);
    }

    function _setEpochParams(uint256 minEpochWeth_, uint256 maxEpochWeth_, uint256 minEpochInterval_) internal {
        if (
            minEpochWeth_ < MIN_EPOCH_FLOOR || minEpochWeth_ > MIN_EPOCH_CEIL || maxEpochWeth_ < minEpochWeth_
        ) revert EpochSize();
        minEpochWeth = minEpochWeth_;
        maxEpochWeth = maxEpochWeth_;
        minEpochInterval = minEpochInterval_;
        emit EpochParamsSet(minEpochWeth_, maxEpochWeth_, minEpochInterval_);
    }

    function _settle(Currency currency, uint256 amount) internal {
        poolManager.sync(currency);
        _safeTransfer(Currency.unwrap(currency), address(poolManager), amount);
        poolManager.settle();
    }

    function _forceApprove(address token, address spender, uint256 amount) internal {
        _safeApprove(token, spender, 0);
        if (amount != 0) _safeApprove(token, spender, amount);
    }

    function _safeApprove(address token, address spender, uint256 amount) internal {
        (bool ok, bytes memory data) = token.call(abi.encodeCall(IERC20WethPot.approve, (spender, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TokenTransferFailed();
    }

    function _safeTransfer(address token, address to, uint256 amount) internal {
        (bool ok, bytes memory data) = token.call(abi.encodeCall(IERC20WethPot.transfer, (to, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TokenTransferFailed();
    }

    function _safeTransferFrom(address token, address from, address to, uint256 amount) internal {
        (bool ok, bytes memory data) =
            token.call(abi.encodeCall(IERC20WethPot.transferFrom, (from, to, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TokenTransferFailed();
    }
}
