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

interface IStockHookForSink {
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

interface IStockFactoryForSink {
    function poolOf(address stock) external view returns (PoolId);
    function vaultOf(address stock) external view returns (address);
    function allStocks(uint256 index) external view returns (address);
    function stockCount() external view returns (uint256);
}

interface IStockVaultForSink {
    function deposit(uint256 amount0Max, uint256 amount1Max, uint256 minShares, uint256 deadline)
        external
        returns (uint256 sharesOut, uint256 paid0, uint256 paid1);
    function harvest() external;
    function claim() external returns (uint256);
    function shares(address account) external view returns (uint256);
    function pendingDividends(address account) external view returns (uint256);
}

interface IV3PoolForSink {
    function token0() external view returns (address);
    function swap(
        address recipient,
        bool zeroForOne,
        int256 amountSpecified,
        uint160 sqrtPriceLimitX96,
        bytes calldata data
    ) external returns (int256 amount0, int256 amount1);
}

interface IERC20Sink {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function approve(address spender, uint256 amount) external returns (bool);
}

/// @title QuotronLiquidityGrowthSink
/// @notice The protocol-owned-liquidity rail (spec X12), funded by anyone.
///
/// Contribute WETH; each epoch the pot is converted WETH -> USDT0 -> USDG and
/// split equally across every live Quotrons market (including markets listed
/// in the future — the set is read from the factory, not hardcoded). Per
/// market the budget is halved: one half buys that market's wrapped xStock
/// through its own pool (fee-exempt, so a contribution is never taxed on the
/// way in), and both halves are then deposited two-sided into the market's LP
/// vault.
///
/// **The shares are permanently locked.** This contract has no withdraw and
/// no share-transfer path, so contributed depth can never leave the venue —
/// it is a one-way commitment, not a position. The LP dividends those shares
/// earn are claimed back into the budget and redeployed as more liquidity,
/// so the depth compounds on its own.
///
/// Caveat stated plainly: the disclosed {StockRecoveryUpgradeable} admin can
/// sweep *idle balances* held by this contract (the stranded-funds hatch). It
/// can never reach the vault shares or the pool position. Renouncing recovery
/// makes the lock absolute.
contract QuotronLiquidityGrowthSink is IUnlockCallback, StockRecoveryUpgradeable, Initializable, UUPSUpgradeable {
    using BalanceDeltaLibrary for BalanceDelta;

    int24 internal constant TICK_SPACING = 60;
    uint16 internal constant BPS = 10_000;
    uint256 internal constant MIN_EPOCH_FLOOR = 0.001 ether;
    uint256 internal constant MIN_EPOCH_CEIL = 100 ether;

    struct UnlockData {
        address stock;
        bool usdgIsCurrency0;
        uint256 usdgIn;
    }

    struct InitConfig {
        address poolManager;
        address hook;
        address factory;
        address weth;
        address usdt0;
        address usdg;
        address wethUsdt0Pool;
        address usdt0UsdgPool;
        address owner;
        address upgradeAdmin;
    }

    IPoolManager public poolManager;
    IStockHookForSink public hook;
    IStockFactoryForSink public factory;
    address public weth;
    address public usdt0;
    address public usdg;

    address public owner;
    address public executor;
    address public upgradeAdmin;
    bool public upgradesRenounced;
    address public wethUsdt0Pool;
    address public usdt0UsdgPool;
    uint256 public minEpochWeth;
    uint256 public maxEpochWeth;
    uint256 public minEpochInterval;
    /// @notice Share of each market's budget spent buying stock; the rest is
    /// paired as USDG. 5000 = the 50/50 default.
    uint16 public buyBps;
    bool public paused;

    uint256 public pot;
    uint256 public totalDonated;
    uint256 public budgetTotal;
    uint256 public lastEpochAt;
    uint256 public epochNumber;
    uint256 public totalLiquidityAdded;
    mapping(address => uint256) public donatedBy;
    mapping(address => uint256) public marketBudget;
    mapping(address => uint256) public stockOnHand;
    uint256 private _lock;
    bool private _inSwap;

    /// @dev Storage gap: append new variables above this, never reorder.
    uint256[40] private __gap;

    event Donated(address indexed from, uint256 amount, uint256 potAfter);
    event EpochOpened(uint256 indexed epoch, uint256 wethIn, uint256 usdgOut, uint256 marketCount);
    event StockBought(address indexed stock, uint256 usdgSpent, uint256 stockBought);
    event MarketGrown(
        uint256 indexed epoch, address indexed stock, uint256 sharesMinted, uint256 usdgPaired, uint256 stockPaired
    );
    event DividendsCompounded(address indexed stock, uint256 usdgClaimed);
    event RouteSet(address wethUsdt0Pool, address usdt0UsdgPool);
    event BuyBpsSet(uint16 buyBps);
    event ExecutorSet(address indexed executor);
    event EpochParamsSet(uint256 minEpochWeth, uint256 maxEpochWeth, uint256 minEpochInterval);
    event UpgradeAdminSet(address indexed admin);
    event UpgradesRenounced();
    event Paused(bool paused);

    error NotOwner();
    error NotExecutor();
    error NotUpgradeAdmin();
    error NotPoolManager();
    error NotRoutePool();
    error Reentrancy();
    error ZeroAddress();
    error ZeroAmount();
    error Paused_();
    error EpochTooSoon();
    error EpochSize();
    error NoMarkets();
    error UnknownMarket();
    error InsufficientBudget();
    error DeadlineExpired();
    error SlippageExceeded();
    error AlreadyRenounced();
    error InvalidSplit();
    error TokenTransferFailed();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyExecutor() {
        if (msg.sender != executor) revert NotExecutor();
        _;
    }

    modifier onlyUpgradeAdmin() {
        if (msg.sender != upgradeAdmin) revert NotUpgradeAdmin();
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

    function initialize(InitConfig calldata cfg) external initializer {
        if (
            cfg.poolManager == address(0) || cfg.hook == address(0) || cfg.factory == address(0)
                || cfg.weth == address(0) || cfg.usdt0 == address(0) || cfg.usdg == address(0)
                || cfg.owner == address(0) || cfg.upgradeAdmin == address(0)
        ) revert ZeroAddress();
        upgradeAdmin = cfg.upgradeAdmin;
        emit UpgradeAdminSet(cfg.upgradeAdmin);
        __StockRecovery_init(cfg.owner);
        poolManager = IPoolManager(cfg.poolManager);
        hook = IStockHookForSink(cfg.hook);
        factory = IStockFactoryForSink(cfg.factory);
        weth = cfg.weth;
        usdt0 = cfg.usdt0;
        usdg = cfg.usdg;
        _setRoute(cfg.wethUsdt0Pool, cfg.usdt0UsdgPool);
        _setEpochParams(0.01 ether, 10 ether, 300);
        buyBps = 5000;
        owner = cfg.owner;
        executor = cfg.owner;
        _lock = 1;
    }

    // ── contributions ───────────────────────────────────────────────

    /// @notice Contribute WETH to permanent protocol-owned liquidity across
    /// every Quotrons market. Contributions can never be withdrawn.
    function donate(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        _safeTransferFrom(weth, msg.sender, address(this), amount);
        pot += amount;
        totalDonated += amount;
        donatedBy[msg.sender] += amount;
        emit Donated(msg.sender, amount, pot);
    }

    // ── epoch: WETH -> USDG, split across every live market ─────────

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

        uint256 marketCount = factory.stockCount();
        if (marketCount == 0) revert NoMarkets();

        wethIn = pot > maxEpochWeth ? maxEpochWeth : pot;
        pot -= wethIn;

        uint256 usdt0Out = _v3Swap(wethUsdt0Pool, weth, usdt0, wethIn);
        usdgOut = _v3Swap(usdt0UsdgPool, usdt0, usdg, usdt0Out);
        if (usdgOut < minUsdgOut || usdgOut == 0) revert SlippageExceeded();

        uint256 each = usdgOut / marketCount;
        uint256 assigned;
        for (uint256 i; i < marketCount; ++i) {
            address stock = factory.allStocks(i);
            marketBudget[stock] += each;
            assigned += each;
        }
        // Remainder rides with the first market rather than being stranded.
        if (usdgOut > assigned) marketBudget[factory.allStocks(0)] += usdgOut - assigned;

        budgetTotal += usdgOut;
        lastEpochAt = block.timestamp;
        ++epochNumber;
        emit EpochOpened(epochNumber, wethIn, usdgOut, marketCount);
    }

    /// @notice Deploys one market's budget: buys `buyBps` of it as stock
    /// through that market's own pool, then deposits stock + remaining USDG
    /// two-sided into the market's LP vault. Whatever the vault does not
    /// consume (the range's current ratio decides) stays credited here and is
    /// redeployed next round.
    function growMarket(address stock, uint256 usdgAmount, uint256 minStockOut, uint256 deadline)
        external
        onlyExecutor
        nonReentrant
        returns (uint256 sharesMinted)
    {
        if (paused) revert Paused_();
        if (block.timestamp > deadline) revert DeadlineExpired();
        if (usdgAmount == 0 || marketBudget[stock] < usdgAmount) revert InsufficientBudget();

        address vault = factory.vaultOf(stock);
        if (vault == address(0)) revert UnknownMarket();
        PoolId poolId = factory.poolOf(stock);
        (,, bool usdgIsCurrency0,, bool registered,,) = hook.pools(poolId);
        if (!registered) revert UnknownMarket();

        marketBudget[stock] -= usdgAmount;
        budgetTotal -= usdgAmount;

        uint256 usdgConsumed = _buyLeg(stock, usdgIsCurrency0, (usdgAmount * buyBps) / BPS, minStockOut);
        sharesMinted = _liquidityLeg(stock, vault, usdgIsCurrency0, usdgAmount - usdgConsumed, deadline);
        totalLiquidityAdded += sharesMinted;
    }

    /// @dev Buys stock through the market's own pool; returns USDG consumed.
    function _buyLeg(address stock, bool usdgIsCurrency0, uint256 buyAmount, uint256 minStockOut)
        internal
        returns (uint256 usdgConsumed)
    {
        if (buyAmount == 0) return 0;
        bytes memory result = poolManager.unlock(abi.encode(UnlockData(stock, usdgIsCurrency0, buyAmount)));
        (uint256 bought, uint256 consumed) = abi.decode(result, (uint256, uint256));
        if (bought < minStockOut) revert SlippageExceeded();
        if (consumed > buyAmount) revert EpochSize();
        stockOnHand[stock] += bought;
        emit StockBought(stock, consumed, bought);
        return consumed;
    }

    /// @dev Deposits stock + USDG two-sided; re-credits whatever the range's
    /// current ratio did not absorb so it is redeployed next round.
    function _liquidityLeg(address stock, address vault, bool usdgIsCurrency0, uint256 usdgForLp, uint256 deadline)
        internal
        returns (uint256 sharesMinted)
    {
        uint256 stockForLp = stockOnHand[stock];
        if (usdgForLp == 0 && stockForLp == 0) return 0;

        _forceApprove(usdg, vault, usdgForLp);
        _forceApprove(stock, vault, stockForLp);
        uint256 paid0;
        uint256 paid1;
        {
            (uint256 max0, uint256 max1) = usdgIsCurrency0 ? (usdgForLp, stockForLp) : (stockForLp, usdgForLp);
            (sharesMinted, paid0, paid1) = IStockVaultForSink(vault).deposit(max0, max1, 0, deadline);
        }
        _forceApprove(usdg, vault, 0);
        _forceApprove(stock, vault, 0);

        (uint256 usdgPaid, uint256 stockPaid) = usdgIsCurrency0 ? (paid0, paid1) : (paid1, paid0);
        stockOnHand[stock] = stockForLp - stockPaid;
        uint256 usdgLeft = usdgForLp - usdgPaid;
        if (usdgLeft != 0) {
            marketBudget[stock] += usdgLeft;
            budgetTotal += usdgLeft;
        }
        emit MarketGrown(epochNumber, stock, sharesMinted, usdgPaid, stockPaid);
    }

    /// @notice Claims the LP dividends these locked shares have earned and
    /// credits them back as budget, so contributed depth compounds itself.
    function compoundDividends(address stock) external nonReentrant returns (uint256 claimed) {
        address vault = factory.vaultOf(stock);
        if (vault == address(0)) revert UnknownMarket();
        IStockVaultForSink(vault).harvest();
        claimed = IStockVaultForSink(vault).claim();
        if (claimed != 0) {
            marketBudget[stock] += claimed;
            budgetTotal += claimed;
        }
        emit DividendsCompounded(stock, claimed);
    }

    // ── views ───────────────────────────────────────────────────────

    function sharesIn(address stock) external view returns (uint256) {
        address vault = factory.vaultOf(stock);
        return vault == address(0) ? 0 : IStockVaultForSink(vault).shares(address(this));
    }

    function pendingIn(address stock) external view returns (uint256) {
        address vault = factory.vaultOf(stock);
        return vault == address(0) ? 0 : IStockVaultForSink(vault).pendingDividends(address(this));
    }

    // ── owner / admin configuration ─────────────────────────────────

    function setRoute(address wethUsdt0Pool_, address usdt0UsdgPool_) external onlyOwner {
        _setRoute(wethUsdt0Pool_, usdt0UsdgPool_);
    }

    function setBuyBps(uint16 buyBps_) external onlyOwner {
        if (buyBps_ > BPS) revert InvalidSplit();
        buyBps = buyBps_;
        emit BuyBpsSet(buyBps_);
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

    function setPaused(bool paused_) external onlyOwner {
        paused = paused_;
        emit Paused(paused_);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        owner = newOwner;
    }

    function setUpgradeAdmin(address admin_) external onlyUpgradeAdmin {
        if (admin_ == address(0)) revert ZeroAddress();
        if (upgradesRenounced) revert AlreadyRenounced();
        upgradeAdmin = admin_;
        emit UpgradeAdminSet(admin_);
    }

    /// @notice One-way. Freezes the implementation forever.
    function renounceUpgradeability() external onlyUpgradeAdmin {
        if (upgradesRenounced) revert AlreadyRenounced();
        upgradesRenounced = true;
        upgradeAdmin = address(0);
        emit UpgradesRenounced();
    }

    function _authorizeUpgrade(address) internal view override onlyUpgradeAdmin {
        if (upgradesRenounced) revert AlreadyRenounced();
    }

    // ── external V3-style hops ──────────────────────────────────────

    function _v3Swap(address pool, address tokenIn, address tokenOut, uint256 amountIn)
        internal
        returns (uint256 amountOut)
    {
        if (amountIn == 0) revert ZeroAmount();
        if (amountIn > uint256(type(int256).max)) revert EpochSize();
        bool zeroForOne = IV3PoolForSink(pool).token0() == tokenIn;

        uint256 balanceBefore = IERC20Sink(tokenOut).balanceOf(address(this));
        _inSwap = true;
        IV3PoolForSink(pool).swap(
            address(this),
            zeroForOne,
            int256(amountIn),
            zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1,
            abi.encode(tokenIn, pool)
        );
        _inSwap = false;
        amountOut = IERC20Sink(tokenOut).balanceOf(address(this)) - balanceBefore;
    }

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
        if (minEpochWeth_ < MIN_EPOCH_FLOOR || minEpochWeth_ > MIN_EPOCH_CEIL || maxEpochWeth_ < minEpochWeth_) {
            revert EpochSize();
        }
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
        (bool ok, bytes memory data) = token.call(abi.encodeCall(IERC20Sink.approve, (spender, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TokenTransferFailed();
    }

    function _safeTransfer(address token, address to, uint256 amount) internal {
        (bool ok, bytes memory data) = token.call(abi.encodeCall(IERC20Sink.transfer, (to, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TokenTransferFailed();
    }

    function _safeTransferFrom(address token, address from, address to, uint256 amount) internal {
        (bool ok, bytes memory data) = token.call(abi.encodeCall(IERC20Sink.transferFrom, (from, to, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TokenTransferFailed();
    }
}
