// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoolKey} from "v4-core/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "v4-core/types/PoolId.sol";
import {SwapParams} from "v4-core/types/PoolOperation.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary, toBeforeSwapDelta} from "v4-core/types/BeforeSwapDelta.sol";
import {BalanceDelta, BalanceDeltaLibrary} from "v4-core/types/BalanceDelta.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {IHooks} from "v4-core/interfaces/IHooks.sol";
import {LPFeeLibrary} from "v4-core/libraries/LPFeeLibrary.sol";
import {HarbourFeeLib} from "./HarbourFeeLib.sol";

interface IHarbourHookToken {
    function isLaunched() external view returns (bool);
    function launchedAt() external view returns (uint256);
    function authorizePoolTransfer(int128 captainDelta) external;
}

interface IERC20HarbourHook {
    function transfer(address to, uint256 amount) external returns (bool);
}

/// @title HarbourHook
/// @notice The only authorized trading pool: CAPTAIN/WETH. It takes the 3%
/// economic carve in WETH, leaves conversion outside swap callbacks, and
/// exposes three destination-locked pots with no arbitrary sweep.
///
/// @dev Ported from QuotronWethHook. Differences, decided 2026-10-18:
///  - carve 156/40/20/24 (plunder / locked LP / Quotrons donation / creator;
///    140/40/36/24 until 2026-12-05);
///  - launch fee ends on its own after LAUNCH_FEE_DEADLINE (HarbourFeeLib);
///  - pause is bounded by PAUSE_MAX;
///  - the whitelist is an in-contract mapping frozen at launch, not an
///    external contract;
///  - two-step ownership.
/// The pool's own LP fee is forced to 0 on every swap; pool LPs are paid
/// from the LP pot, not in-pool. Unchanged from the reference.
contract HarbourHook {
    using PoolIdLibrary for PoolKey;
    using BalanceDeltaLibrary for BalanceDelta;

    /// @dev BEFORE_INITIALIZE | AFTER_INITIALIZE | BEFORE_SWAP | AFTER_SWAP
    ///      | BEFORE_SWAP_RETURNS_DELTA | AFTER_SWAP_RETURNS_DELTA, no others.
    uint160 internal constant FLAGS = 0x30CC;
    uint256 public constant PAUSE_MAX = 24 hours;
    /// @dev A new pause may start only this long after the previous one ended,
    /// so pauses cannot be chained into an indefinite halt.
    uint256 public constant PAUSE_COOLDOWN = 7 days;

    address public immutable poolManager;
    address public immutable weth;
    address public immutable keeper;
    IHarbourHookToken public immutable captain;

    address public owner;
    address public pendingOwner;
    address public harbourmaster;
    address public creator;
    address public plunderSink;
    address public lpSink;
    address public donationSink;
    bool public sinksSealed;
    uint256 public pausedUntil;
    bool public launchFeesFinalized;
    mapping(address => uint256) public markedUntil;
    mapping(address => bool) public floorAllowed;
    /// @notice Inkysquad presale (DECISIONS 12): CAPTAIN (wei) a snapshot
    /// holder may buy for itself at the floor fee while the launch window is
    /// open. Written before launch, frozen at launch.
    mapping(address => uint256) public presaleAllowance;
    /// @notice CAPTAIN (wei) bought at the presale rate so far.
    mapping(address => uint256) public presaleBought;
    /// @notice No wallet may be granted more than this many captains.
    uint256 public constant PRESALE_MAX_CAPTAINS = 5;

    PoolId public registeredPool;
    bool public poolRegistered;
    bool public wethIsCurrency0;

    uint256 public plunderPot;
    uint256 public lpPot;
    uint256 public donationPot;
    uint256 private _lock = 1;

    event PoolRegistered(PoolId indexed poolId, bool wethIsCurrency0);
    event HarbourmasterConfigured(address indexed router);
    event SinksSealed(address indexed plunder, address indexed lp, address indexed donation, address creator);
    event FloorAllowedSet(address indexed account, bool allowed);
    event PresaleAllowanceSet(address indexed account, uint256 captains);
    event PresaleBuy(address indexed buyer, uint256 captainOut, uint256 boughtTotal);
    event FeeTaken(
        PoolId indexed poolId,
        address indexed swapper,
        uint256 feeBps,
        uint256 total,
        uint256 toPlunder,
        uint256 toLp,
        uint256 toDonation,
        uint256 toCreator
    );
    event PotPulled(uint8 indexed pot, address indexed sink, uint256 amount);
    event Paused(uint256 pausedUntil);
    event LaunchFeesFinalized();
    event BuyerMarked(address indexed buyer, uint256 markedUntil);
    event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    error NotPoolManager();
    error NotOwner();
    error NotPendingOwner();
    error NotRouter();
    error NotSink();
    error BadHookAddress();
    error NotDynamicFee();
    error PoolNotRegistered();
    error PoolAlreadyRegistered();
    error InvalidPool();
    error TradingNotOpen();
    error FeeOverflow();
    error AlreadySealed();
    error NotSealed();
    error Paused_();
    error ZeroAddress();
    error InsufficientPot();
    error Reentrancy();
    error TokenTransferFailed();
    error AlreadyFinalized();
    error AlreadyLaunched();
    error InvalidHookData();
    error ExactOutputFeeTooHigh();
    error PauseCooldown();
    error NotPaused();
    error LengthMismatch();
    error PresaleAllowanceTooHigh();
    error PresaleCapExceeded();

    modifier onlyPoolManager() {
        if (msg.sender != poolManager) revert NotPoolManager();
        _;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(address poolManager_, address captain_, address weth_, address keeper_, address owner_) {
        if (uint160(address(this)) & 0x3FFF != FLAGS) revert BadHookAddress();
        if (
            poolManager_ == address(0) || captain_ == address(0) || weth_ == address(0) || keeper_ == address(0)
                || owner_ == address(0)
        ) {
            revert ZeroAddress();
        }
        poolManager = poolManager_;
        captain = IHarbourHookToken(captain_);
        weth = weth_;
        keeper = keeper_;
        owner = owner_;
        emit OwnershipTransferred(address(0), owner_);
    }

    // ── ownership (two-step) ────────────────────────────────────────

    function transferOwnership(address newOwner) external onlyOwner {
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

    // ── one-time configuration ──────────────────────────────────────

    function registerPool(PoolKey calldata key) external onlyOwner {
        if (poolRegistered) revert PoolAlreadyRegistered();
        if (harbourmaster == address(0)) revert NotRouter();
        if (key.fee != LPFeeLibrary.DYNAMIC_FEE_FLAG) revert NotDynamicFee();
        if (address(key.hooks) != address(this)) revert InvalidPool();

        address currency0 = Currency.unwrap(key.currency0);
        address currency1 = Currency.unwrap(key.currency1);
        address token = address(captain);
        bool valid = (currency0 == weth && currency1 == token) || (currency0 == token && currency1 == weth);
        if (!valid) revert InvalidPool();

        registeredPool = key.toId();
        wethIsCurrency0 = currency0 == weth;
        poolRegistered = true;
        emit PoolRegistered(registeredPool, wethIsCurrency0);
    }

    function configureHarbourmaster(address router_) external onlyOwner {
        if (harbourmaster != address(0) || poolRegistered) revert AlreadySealed();
        if (router_ == address(0)) revert ZeroAddress();
        harbourmaster = router_;
        emit HarbourmasterConfigured(router_);
    }

    function configureAndSealSinks(address plunderSink_, address lpSink_, address donationSink_, address creator_)
        external
        onlyOwner
    {
        if (sinksSealed) revert AlreadySealed();
        if (
            plunderSink_ == address(0) || lpSink_ == address(0) || donationSink_ == address(0)
                || creator_ == address(0)
        ) {
            revert ZeroAddress();
        }
        plunderSink = plunderSink_;
        lpSink = lpSink_;
        donationSink = donationSink_;
        creator = creator_;
        sinksSealed = true;
        emit SinksSealed(plunderSink_, lpSink_, donationSink_, creator_);
    }

    /// @notice Accounts that pay the floor during the launch window (the
    /// Seeder, the LP vault). Frozen once the token launches.
    function setFloorAllowed(address account, bool allowed) external onlyOwner {
        if (captain.isLaunched()) revert AlreadyLaunched();
        if (account == address(0)) revert ZeroAddress();
        floorAllowed[account] = allowed;
        emit FloorAllowedSet(account, allowed);
    }

    /// @notice Writes presale allowances in whole captains (0 removes one).
    /// Before launch only; the list is frozen once the token launches.
    function setPresaleAllowances(address[] calldata accounts, uint256[] calldata captains) external onlyOwner {
        if (captain.isLaunched()) revert AlreadyLaunched();
        if (accounts.length != captains.length) revert LengthMismatch();
        for (uint256 i; i < accounts.length; ++i) {
            if (accounts[i] == address(0)) revert ZeroAddress();
            if (captains[i] > PRESALE_MAX_CAPTAINS) revert PresaleAllowanceTooHigh();
            presaleAllowance[accounts[i]] = captains[i] * 1e18;
            emit PresaleAllowanceSet(accounts[i], captains[i]);
        }
    }

    /// @notice Bounded emergency pause: expires after PAUSE_MAX on its own, and
    /// the next one cannot start until PAUSE_COOLDOWN after this one ends.
    function pause() external onlyOwner {
        if (pausedUntil != 0 && block.timestamp < pausedUntil + PAUSE_COOLDOWN) revert PauseCooldown();
        pausedUntil = block.timestamp + PAUSE_MAX;
        emit Paused(pausedUntil);
    }

    /// @notice Ends the pause early. The cooldown runs from now.
    function unpause() external onlyOwner {
        if (!paused()) revert NotPaused();
        pausedUntil = block.timestamp;
        emit Paused(block.timestamp);
    }

    function paused() public view returns (bool) {
        return pausedUntil > block.timestamp;
    }

    function finalizeLaunchFees() external onlyOwner {
        if (launchFeesFinalized) revert AlreadyFinalized();
        if (!captain.isLaunched()) revert TradingNotOpen();
        launchFeesFinalized = true;
        emit LaunchFeesFinalized();
    }

    // ── hook entrypoints ────────────────────────────────────────────

    /// @dev Only the owner may initialize: otherwise anyone could front-run the
    /// deployer between registerPool and initialize and fix an absurd price
    /// that one-shot wiring can never undo.
    function beforeInitialize(address sender, PoolKey calldata key, uint160)
        external
        view
        onlyPoolManager
        returns (bytes4)
    {
        if (sender != owner) revert NotOwner();
        _requirePool(key);
        if (key.fee != LPFeeLibrary.DYNAMIC_FEE_FLAG) revert NotDynamicFee();
        return IHooks.beforeInitialize.selector;
    }

    function afterInitialize(address, PoolKey calldata key, uint160, int24)
        external
        view
        onlyPoolManager
        returns (bytes4)
    {
        _requirePool(key);
        return IHooks.afterInitialize.selector;
    }

    function beforeSwap(address sender, PoolKey calldata key, SwapParams calldata params, bytes calldata hookData)
        external
        onlyPoolManager
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        if (sender != harbourmaster) revert NotRouter();
        _requireLivePool(key);
        uint24 lpOverride = LPFeeLibrary.OVERRIDE_FEE_FLAG;

        if (!_wethIsSpecified(params)) {
            return (IHooks.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, lpOverride);
        }

        uint256 specified =
            params.amountSpecified < 0 ? uint256(-params.amountSpecified) : uint256(params.amountSpecified);
        uint256 total = _skimForSwap(key, params, hookData, specified);
        if (total == 0) {
            return (IHooks.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, lpOverride);
        }
        return (IHooks.beforeSwap.selector, toBeforeSwapDelta(_toInt128(total), 0), lpOverride);
    }

    function afterSwap(
        address sender,
        PoolKey calldata key,
        SwapParams calldata params,
        BalanceDelta delta,
        bytes calldata hookData
    ) external onlyPoolManager returns (bytes4, int128) {
        if (sender != harbourmaster) revert NotRouter();
        _requireLivePool(key);
        int128 captainDelta = wethIsCurrency0 ? delta.amount1() : delta.amount0();
        captain.authorizePoolTransfer(captainDelta);
        // Same answer beforeSwap got: presaleBought only changes below.
        (address payer, address recipient) = _decodeFeeContext(hookData);
        bool presale = _isPresaleBuy(payer, recipient, _wethIsInput(params));

        uint256 total;
        if (!_wethIsSpecified(params)) {
            int128 wethDelta = wethIsCurrency0 ? delta.amount0() : delta.amount1();
            uint256 absoluteWeth = wethDelta < 0 ? uint256(uint128(-wethDelta)) : uint256(uint128(wethDelta));
            total = _skimForSwap(key, params, hookData, absoluteWeth);
        }
        if (presale) _recordPresale(payer, captainDelta);
        return (IHooks.afterSwap.selector, total == 0 ? int128(0) : _toInt128(total));
    }

    // ── WETH fee accounting ─────────────────────────────────────────

    function _skimForSwap(PoolKey calldata key, SwapParams calldata params, bytes calldata hookData, uint256 wethAmount)
        internal
        returns (uint256)
    {
        (address payer, address recipient) = _decodeFeeContext(hookData);
        bool wethInput = _wethIsInput(params);
        bool feeOnGross = params.amountSpecified < 0;
        return _skim(key.toId(), key, payer, recipient, wethAmount, wethInput, feeOnGross);
    }

    function _skim(
        PoolId id,
        PoolKey calldata key,
        address payer,
        address recipient,
        uint256 wethAmount,
        bool wethInput,
        bool feeOnGross
    ) internal returns (uint256 total) {
        uint256 feeBps = _isPresaleBuy(payer, recipient, wethInput) ? HarbourFeeLib.FLOOR_FEE_BPS : _feeBps(payer);
        if (!feeOnGross && feeBps >= 5_000) revert ExactOutputFeeTooHigh();
        total = feeOnGross
            ? HarbourFeeLib.feeFromGross(wethAmount, feeBps)
            : HarbourFeeLib.feeFromNet(wethAmount, feeBps);
        if (total == 0) return 0;

        // Mark only while the launch window is open. Marking because the payer
        // was itself marked would let one launch-window mark be renewed and
        // passed to anyone forever, past the deadline. Mark only a buyer
        // receiving its own captains (decision 7, 2026-11-16): otherwise anyone
        // could buy dust to someone else's wallet and lock it for an hour.
        if (wethInput && recipient == payer && feeBps == HarbourFeeLib.launchFeeBps() && launchWindowOpen()) {
            uint256 until = block.timestamp + HarbourFeeLib.buyerCooldown();
            if (until > markedUntil[recipient]) {
                markedUntil[recipient] = until;
                emit BuyerMarked(recipient, until);
            }
        }

        (uint256 toPlunder, uint256 toLp, uint256 toDonation, uint256 toCreator) = HarbourFeeLib.carve(total);

        uint256 retained = toPlunder + toLp + toDonation;
        Currency wethCurrency = wethIsCurrency0 ? key.currency0 : key.currency1;
        if (retained != 0) {
            IPoolManager(poolManager).take(wethCurrency, address(this), retained);
            plunderPot += toPlunder;
            lpPot += toLp;
            donationPot += toDonation;
        }
        if (toCreator != 0) {
            IPoolManager(poolManager).take(wethCurrency, creator, toCreator);
        }

        emit FeeTaken(id, payer, feeBps, total, toPlunder, toLp, toDonation, toCreator);
    }

    function pullPlunder(uint256 amount) external nonReentrant {
        if (msg.sender != plunderSink) revert NotSink();
        if (plunderPot < amount) revert InsufficientPot();
        plunderPot -= amount;
        _safeTransferWeth(msg.sender, amount);
        emit PotPulled(0, msg.sender, amount);
    }

    function pullLp(uint256 amount) external nonReentrant {
        if (msg.sender != lpSink) revert NotSink();
        if (lpPot < amount) revert InsufficientPot();
        lpPot -= amount;
        _safeTransferWeth(msg.sender, amount);
        emit PotPulled(1, msg.sender, amount);
    }

    function pullDonation(uint256 amount) external nonReentrant {
        if (msg.sender != donationSink) revert NotSink();
        if (donationPot < amount) revert InsufficientPot();
        donationPot -= amount;
        _safeTransferWeth(msg.sender, amount);
        emit PotPulled(2, msg.sender, amount);
    }

    // ── views / helpers ─────────────────────────────────────────────

    function currentFeeBps(address account) external view returns (uint256) {
        return _feeBps(account);
    }

    /// @notice The fee an account pays to buy captains for itself right now:
    /// currentFeeBps, or the floor while it has presale allowance left.
    function buyFeeBps(address account) external view returns (uint256) {
        return _isPresaleBuy(account, account, true) ? HarbourFeeLib.FLOOR_FEE_BPS : _feeBps(account);
    }

    /// @notice CAPTAIN (wei) an account can still buy at the presale rate
    /// (0 outside the launch window).
    function presaleRemaining(address account) external view returns (uint256) {
        if (!launchWindowOpen() && captain.isLaunched()) return 0;
        uint256 allowance = presaleAllowance[account];
        uint256 bought = presaleBought[account];
        return allowance > bought ? allowance - bought : 0;
    }

    function markedTimeRemaining(address account) external view returns (uint256) {
        uint256 until = markedUntil[account];
        return until > block.timestamp ? until - block.timestamp : 0;
    }

    function isTransferRestricted(address account) external view returns (bool) {
        return markedUntil[account] > block.timestamp;
    }

    /// @notice True while the public still pays the launch fee: launched, not
    /// finalised, and before LAUNCH_FEE_DEADLINE. New marks only happen here,
    /// so no mark can outlive the window by more than BUYER_COOLDOWN.
    function launchWindowOpen() public view returns (bool) {
        uint256 launchedAt = captain.launchedAt();
        return launchedAt != 0 && !launchFeesFinalized
            && block.timestamp < launchedAt + HarbourFeeLib.LAUNCH_FEE_DEADLINE;
    }

    /// @dev A snapshot holder buying for itself, with allowance left, while
    /// the public pays the launch fee. A marked wallet (one that took a 90%
    /// buy) keeps paying 90% until its mark ends, as in the base rule.
    function _isPresaleBuy(address payer, address recipient, bool wethInput) internal view returns (bool) {
        // Cheapest checks first: most buyers have no allowance.
        return wethInput && recipient == payer && presaleBought[payer] < presaleAllowance[payer]
            && markedUntil[payer] <= block.timestamp && launchWindowOpen()
            && _feeBps(payer) == HarbourFeeLib.launchFeeBps();
    }

    /// @dev A presale buy may not take more captains than the allowance left.
    function _recordPresale(address buyer, int128 captainDelta) internal {
        uint256 got = captainDelta > 0 ? uint256(uint128(captainDelta)) : 0;
        uint256 bought = presaleBought[buyer] + got;
        if (bought > presaleAllowance[buyer]) revert PresaleCapExceeded();
        presaleBought[buyer] = bought;
        emit PresaleBuy(buyer, got, bought);
    }

    function _feeBps(address account) internal view returns (uint256) {
        return HarbourFeeLib.feeBps(
            account,
            keeper,
            launchFeesFinalized,
            captain.launchedAt(),
            markedUntil[account],
            block.timestamp,
            floorAllowed[account]
        );
    }

    function _requirePool(PoolKey calldata key) internal view {
        if (!poolRegistered || PoolId.unwrap(key.toId()) != PoolId.unwrap(registeredPool)) {
            revert PoolNotRegistered();
        }
    }

    function _requireLivePool(PoolKey calldata key) internal view {
        _requirePool(key);
        if (!sinksSealed) revert NotSealed();
        if (paused()) revert Paused_();
        if (!captain.isLaunched()) revert TradingNotOpen();
    }

    function _wethIsSpecified(SwapParams calldata params) internal view returns (bool) {
        bool exactIn = params.amountSpecified < 0;
        bool specifiedIsCurrency0 = exactIn ? params.zeroForOne : !params.zeroForOne;
        return specifiedIsCurrency0 == wethIsCurrency0;
    }

    function _wethIsInput(SwapParams calldata params) internal view returns (bool) {
        return params.zeroForOne == wethIsCurrency0;
    }

    function _decodeFeeContext(bytes calldata hookData) internal pure returns (address payer, address recipient) {
        if (hookData.length != 64) revert InvalidHookData();
        (payer, recipient) = abi.decode(hookData, (address, address));
        if (payer == address(0) || recipient == address(0)) revert InvalidHookData();
    }

    function _toInt128(uint256 value) internal pure returns (int128) {
        if (value > uint128(type(int128).max)) revert FeeOverflow();
        return int128(uint128(value));
    }

    function _safeTransferWeth(address to, uint256 amount) internal {
        (bool ok, bytes memory data) = weth.call(abi.encodeCall(IERC20HarbourHook.transfer, (to, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) {
            revert TokenTransferFailed();
        }
    }
}
