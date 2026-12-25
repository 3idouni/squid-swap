// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "v4-core/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {SwapParams} from "v4-core/types/PoolOperation.sol";
import {BalanceDelta, BalanceDeltaLibrary} from "v4-core/types/BalanceDelta.sol";
import {TickMath} from "v4-core/libraries/TickMath.sol";

interface IHarbourPots {
    function pullPlunder(uint256 amount) external;
    function pullDonation(uint256 amount) external;
    function plunderPot() external view returns (uint256);
    function donationPot() external view returns (uint256);
    function captain() external view returns (address);
}

interface ILaunchedAt {
    function launchedAt() external view returns (uint256);
}

interface IPlunderFleets {
    function fleetCount() external view returns (uint256);
    function fleetTokens(uint256 fleetIdx) external view returns (address);
    function totalWeight() external view returns (uint256);
    function previewSplit(uint256 amount) external view returns (uint256 toLegends, uint256[] memory shares);
    function notifyStock(uint256[] calldata fleetStock, uint256[] calldata legendStock) external;
    function notifyWeth(uint256[] calldata fleetWeth, uint256 legendWeth) external;
}

interface IDonationPot {
    /// @dev Quotrons' `QuotronWethTerminalPot.donate(uint256)`: pulls WETH
    /// from msg.sender after approval, credits `donatedBy[msg.sender]`.
    function donate(uint256 amount) external;
}

interface IWETHTide {
    function approve(address spender, uint256 amount) external returns (bool);
    function deposit() external payable;
    function withdraw(uint256 amount) external;
}

/// @title Tide (v1, stock fleets)
/// @notice Moves the hook's WETH pots to where they belong, in rate-limited
/// batches.
///  - `openTide(minOuts, deadline)` (keeper or owner) pulls the plunder
///    carve and, for each stock fleet, buys in one swap through that fleet's
///    pool (Quotrons' ETH/xStock pools on Calamari) its captains' share plus
///    an equal part of the Legends' carve, then hands the stock
///    to Plunder. `minOuts[f]` is the least stock fleet f's swap must
///    return; 0 skips it. A skipped, failed or short swap leaves that WETH
///    here (`carryFleet` / `carryLegend`) and the next tide buys it.
///  - `openTideWeth()` (anyone) is the emergency path: once a tide has been
///    due for KEEPER_GRACE (7 days) with no keeper tide, anyone can open one
///    that pays that tide and everything carried in WETH. Rewards are never
///    stuck; in normal operation they are paid in stock only.
///  - `donate()` (anyone) sends the donation carve to Quotrons' Terminal pot.
///    This contract is the address Quotrons credits (`Donated.from`), and the
///    one whose swaps route through their pools.
///  - No tide opens until `firstTideDelay` after launch (insider
///    first-anchor protection), nor while no captain is anchored.
/// @dev The keeper and owner choose only *when* a tide opens and the minimum
/// outputs; no caller can choose an amount or a recipient. Pool keys are
/// fixed at construction.
contract Tide is IUnlockCallback {
    using BalanceDeltaLibrary for BalanceDelta;

    uint256 public constant KEEPER_GRACE = 7 days;

    IHarbourPots public immutable hook;
    IPlunderFleets public immutable plunder;
    IDonationPot public immutable donationTarget;
    address public immutable weth;
    uint256 public immutable minTideWeth;
    uint256 public immutable maxTideWeth;
    uint256 public immutable minTideInterval;
    uint256 public immutable minDonationWeth;
    uint256 public immutable firstTideDelay;
    /// @notice The PoolManager the stock fleets' pools live in (Calamari's
    /// v4 deployment on Ink, not the Harbour's). Zero when there are none.
    IPoolManager public immutable fleetPoolManager;
    uint256 public immutable fleetCount;

    address public owner;
    address public pendingOwner;
    address public keeper;

    /// @dev fleetKeys[f - 1] is fleet f's pool: native ETH / its stock.
    PoolKey[] internal fleetKeys;

    uint256 public lastTideAt;
    uint256 public tideNumber;
    uint256 public totalTided;
    uint256 public totalDonated;
    uint256 private _lock = 1;
    uint256 private _swapFleet;

    /// @notice WETH waiting here for fleet f's next swap: its captains' part
    /// and the Legends' part. Their sum is `carried`, all WETH this holds.
    mapping(uint256 => uint256) public carryFleet;
    mapping(uint256 => uint256) public carryLegend;
    uint256 public carried;

    struct Config {
        address hook;
        address plunder;
        address donationTarget;
        address weth;
        uint256 minTideWeth;
        uint256 maxTideWeth;
        uint256 minTideInterval;
        uint256 minDonationWeth;
        uint256 firstTideDelay;
        address fleetPoolManager;
        address keeper;
        PoolKey[] fleetKeys;
    }

    event TideOpened(uint256 indexed tide, uint256 amount, bool converted);
    event FleetSwapped(uint256 indexed tide, uint8 indexed fleet, uint256 wethIn, uint256 stockOut);
    event FleetSwapSkipped(uint256 indexed tide, uint8 indexed fleet, uint256 wethIn, bytes reason);
    event FleetCarried(uint256 indexed tide, uint8 indexed fleet, uint256 fleetWeth, uint256 legendWeth);
    event Donated(uint256 amount, uint256 totalDonated);
    event KeeperSet(address indexed keeper);
    event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    error ZeroAddress();
    error TideSize();
    error TideTooSoon();
    error InsufficientPot();
    error Reentrancy();
    error TokenApproveFailed();
    error FleetTokenMismatch();
    error BadFleetKey(uint256 fleet);
    error TooEarlyAfterLaunch();
    error NothingAnchored();
    error NotKeeper();
    error NotOwner();
    error NotPendingOwner();
    error NotSelf();
    error NotPoolManager();
    error Expired();
    error MinOuts();
    error BelowMinimum(uint256 out, uint256 minOut);
    error BadDelta();
    error UnexpectedEth();
    /// @dev Carries a quote out of the undone swap; never seen by callers.
    error Quote(uint256 spent, uint256 out);

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(Config memory cfg) {
        if (
            cfg.hook == address(0) || cfg.plunder == address(0) || cfg.donationTarget == address(0)
                || cfg.weth == address(0)
        ) {
            revert ZeroAddress();
        }
        if (cfg.minTideWeth == 0 || cfg.maxTideWeth < cfg.minTideWeth || cfg.maxTideWeth % cfg.minTideWeth != 0) {
            revert TideSize();
        }
        if (cfg.minDonationWeth == 0) revert TideSize();
        IPlunderFleets p = IPlunderFleets(cfg.plunder);
        if (p.fleetTokens(0) != cfg.weth) revert FleetTokenMismatch();
        uint256 n = p.fleetCount();
        if (cfg.fleetKeys.length + 1 != n) revert FleetTokenMismatch();
        if (n > 1 && cfg.fleetPoolManager == address(0)) revert ZeroAddress();
        for (uint256 i; i < cfg.fleetKeys.length; ++i) {
            PoolKey memory k = cfg.fleetKeys[i];
            if (Currency.unwrap(k.currency0) != address(0) || Currency.unwrap(k.currency1) != p.fleetTokens(i + 1)) {
                revert BadFleetKey(i + 1);
            }
            fleetKeys.push(k);
        }

        hook = IHarbourPots(cfg.hook);
        plunder = p;
        donationTarget = IDonationPot(cfg.donationTarget);
        weth = cfg.weth;
        minTideWeth = cfg.minTideWeth;
        maxTideWeth = cfg.maxTideWeth;
        minTideInterval = cfg.minTideInterval;
        minDonationWeth = cfg.minDonationWeth;
        firstTideDelay = cfg.firstTideDelay;
        fleetPoolManager = IPoolManager(cfg.fleetPoolManager);
        fleetCount = n;
        owner = msg.sender;
        emit OwnershipTransferred(address(0), msg.sender);
        keeper = cfg.keeper;
        emit KeeperSet(cfg.keeper);
    }

    // ── ownership + keeper ──────────────────────────────────────────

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

    /// @notice Zero = only the owner opens converting tides.
    function setKeeper(address keeper_) external onlyOwner {
        keeper = keeper_;
        emit KeeperSet(keeper_);
    }

    function fleetKey(uint256 fleet) external view returns (PoolKey memory) {
        return fleetKeys[fleet - 1];
    }

    // ── tides ───────────────────────────────────────────────────────

    /// @notice When the next tide may open (0 = not launched yet).
    function tideDueAt() public view returns (uint256) {
        uint256 launchedAt = ILaunchedAt(hook.captain()).launchedAt();
        if (launchedAt == 0) return 0;
        uint256 first = launchedAt + firstTideDelay;
        uint256 next = lastTideAt + minTideInterval;
        return first > next ? first : next;
    }

    /// @notice What the next tide moves: the pot in whole minTideWeth
    /// steps, capped at maxTideWeth (0 = not enough yet).
    function nextTideAmount() public view returns (uint256 amount) {
        amount = (hook.plunderPot() / minTideWeth) * minTideWeth;
        if (amount > maxTideWeth) amount = maxTideWeth;
    }

    /// @notice What each stock fleet's swap would buy with next tide's
    /// `amount`: the captains' share plus an equal part of the Legends'
    /// carve, each with what is carried over from earlier tides.
    function previewBuckets(uint256 amount) public view returns (uint256[] memory fleetIn, uint256[] memory legendIn) {
        (uint256 toLegends, uint256[] memory shares) = plunder.previewSplit(amount);
        uint256 n = shares.length;
        fleetIn = new uint256[](n);
        legendIn = new uint256[](n);
        uint256 each = toLegends / (n - 1);
        for (uint256 f = 1; f < n; ++f) {
            fleetIn[f] = shares[f] + carryFleet[f];
            legendIn[f] = each + carryLegend[f];
        }
        legendIn[1] += toLegends - each * (n - 1);
    }

    /// @notice For eth_call by the keeper: the next tide's amount and what
    /// each stock fleet's swap buys right now (index 0 unused). Set
    /// openTide's minimums from these, less a tolerance. Changes nothing.
    function quoteTide() external returns (uint256 amount, uint256[] memory outs) {
        amount = plunder.totalWeight() == 0 ? 0 : nextTideAmount();
        (uint256[] memory fleetIn, uint256[] memory legendIn) = previewBuckets(amount);
        outs = new uint256[](fleetIn.length);
        for (uint256 f = 1; f < fleetIn.length; ++f) {
            uint256 amountIn = fleetIn[f] + legendIn[f];
            if (amountIn == 0) continue;
            // A pool that cannot be quoted reads 0: that swap waits.
            try this.quoteFleet(uint8(f), amountIn) returns (uint256 o) {
                outs[f] = o;
            } catch {}
        }
    }

    /// @notice The keeper's tide: buys each stock fleet's bucket with the
    /// given minimums (index 0 is ignored).
    function openTide(uint256[] calldata minOuts, uint256 deadline) external nonReentrant returns (uint256 amount) {
        if (msg.sender != keeper && msg.sender != owner) revert NotKeeper();
        if (block.timestamp > deadline) revert Expired();
        if (minOuts.length != fleetCount) revert MinOuts();
        amount = _pull();
        uint256 tideId = tideNumber + 1;
        (uint256[] memory fleetStock, uint256[] memory legendStock) = _buyAll(tideId, amount, minOuts);
        _hand(fleetStock, legendStock);
        plunder.notifyStock(fleetStock, legendStock);
        _unhand(fleetStock, legendStock);
        _close(tideId, amount, true);
    }

    /// @notice The emergency tide: anyone, once a tide has been due for
    /// KEEPER_GRACE (7 days) with no keeper tide. Pays this tide and
    /// everything carried in WETH.
    function openTideWeth() external nonReentrant returns (uint256 amount) {
        uint256 due = tideDueAt();
        if (due == 0) revert TooEarlyAfterLaunch();
        if (block.timestamp < due + KEEPER_GRACE) revert TideTooSoon();
        amount = _pull();
        uint256 tideId = tideNumber + 1;
        (uint256[] memory fleetIn, uint256[] memory legendIn) = previewBuckets(amount);
        uint256 legendWeth;
        uint256 total;
        for (uint256 f = 1; f < fleetIn.length; ++f) {
            legendWeth += legendIn[f];
            total += fleetIn[f] + legendIn[f];
            carryFleet[f] = 0;
            carryLegend[f] = 0;
        }
        carried = 0;
        _forceApprove(weth, address(plunder), total);
        plunder.notifyWeth(fleetIn, legendWeth);
        _forceApprove(weth, address(plunder), 0);
        _close(tideId, amount, false);
    }

    /// @dev Gating shared by both tides; pulls the tide's WETH from the hook.
    function _pull() internal returns (uint256 amount) {
        uint256 due = tideDueAt();
        if (due == 0) revert TooEarlyAfterLaunch();
        if (block.timestamp < due) {
            if (lastTideAt == 0) revert TooEarlyAfterLaunch();
            revert TideTooSoon();
        }
        if (plunder.totalWeight() == 0) revert NothingAnchored();
        amount = nextTideAmount();
        if (amount == 0) revert InsufficientPot();
        hook.pullPlunder(amount);
    }

    function _close(uint256 tideId, uint256 amount, bool converted) internal {
        lastTideAt = block.timestamp;
        tideNumber = tideId;
        totalTided += amount;
        emit TideOpened(tideId, amount, converted);
    }

    function _buyAll(uint256 tideId, uint256 amount, uint256[] calldata minOuts)
        internal
        returns (uint256[] memory fleetStock, uint256[] memory legendStock)
    {
        (uint256[] memory fleetIn, uint256[] memory legendIn) = previewBuckets(amount);
        uint256 n = fleetIn.length;
        fleetStock = new uint256[](n);
        legendStock = new uint256[](n);
        uint256 carriedNow;
        for (uint256 f = 1; f < n; ++f) {
            (fleetStock[f], legendStock[f]) = _buyBucket(tideId, uint8(f), fleetIn[f], legendIn[f], minOuts[f]);
            carriedNow += carryFleet[f] + carryLegend[f];
        }
        carried = carriedNow;
    }

    /// @dev One swap for fleet f's bucket. The stock is split between the
    /// captains and the Legends in proportion to what each put in; any WETH
    /// not swapped (skipped, failed, short, or not taken by the pool) is
    /// carried, split the same way.
    function _buyBucket(uint256 tideId, uint8 f, uint256 fleetIn, uint256 legendIn, uint256 minOut)
        internal
        returns (uint256 fleetStock, uint256 legendStock)
    {
        uint256 amountIn = fleetIn + legendIn;
        carryFleet[f] = 0;
        carryLegend[f] = 0;
        if (amountIn == 0) return (0, 0);
        uint256 spent;
        uint256 out;
        if (minOut != 0) {
            try this.swapFleet(f, amountIn, minOut) returns (uint256 s_, uint256 o_) {
                (spent, out) = (s_, o_);
                emit FleetSwapped(tideId, f, s_, o_);
            } catch (bytes memory reason) {
                emit FleetSwapSkipped(tideId, f, amountIn, reason);
            }
        }
        legendStock = (out * legendIn) / amountIn;
        fleetStock = out - legendStock;
        uint256 left = amountIn - spent;
        if (left != 0) {
            uint256 carryL = (left * legendIn) / amountIn;
            carryLegend[f] = carryL;
            carryFleet[f] = left - carryL;
            emit FleetCarried(tideId, f, left - carryL, carryL);
        }
    }

    function _hand(uint256[] memory fleetStock, uint256[] memory legendStock) internal {
        for (uint256 f = 1; f < fleetStock.length; ++f) {
            uint256 total = fleetStock[f] + legendStock[f];
            if (total != 0) _forceApprove(plunder.fleetTokens(f), address(plunder), total);
        }
    }

    function _unhand(uint256[] memory fleetStock, uint256[] memory legendStock) internal {
        for (uint256 f = 1; f < fleetStock.length; ++f) {
            if (fleetStock[f] + legendStock[f] != 0) _forceApprove(plunder.fleetTokens(f), address(plunder), 0);
        }
    }

    /// @notice Only callable by this contract, inside a tide, so a failed
    /// swap can be caught and that fleet paid in WETH instead. Spends at most
    /// `amountIn` WETH; any part the pool could not take is wrapped back.
    function swapFleet(uint8 fleet, uint256 amountIn, uint256 minOut) external returns (uint256 spent, uint256 out) {
        if (msg.sender != address(this)) revert NotSelf();
        IWETHTide(weth).withdraw(amountIn);
        _swapFleet = fleet;
        (spent, out) = abi.decode(fleetPoolManager.unlock(abi.encode(fleet, amountIn, false)), (uint256, uint256));
        _swapFleet = 0;
        if (out < minOut) revert BelowMinimum(out, minOut);
        if (spent < amountIn) IWETHTide(weth).deposit{value: amountIn - spent}();
    }

    /// @notice What `amountIn` WETH buys in stock fleet `fleet`'s pool right
    /// now, after the pool's and its hook's fees: the exact swap a tide would
    /// make, run and then undone. Meant for eth_call; the keeper sets each
    /// openTide minimum from it, less a tolerance. Changes nothing.
    function quoteFleet(uint8 fleet, uint256 amountIn) public returns (uint256 out) {
        if (fleet == 0 || fleet > fleetKeys.length) revert BadFleetKey(fleet);
        try this.quoteFleetUndone(fleet, amountIn) {
            revert BadDelta();
        } catch (bytes memory r) {
            if (r.length != 68 || bytes4(r) != Quote.selector) {
                assembly {
                    revert(add(r, 32), mload(r))
                }
            }
            assembly {
                out := mload(add(r, 68))
            }
        }
    }

    /// @dev Self-only. Always reverts, with Quote(spent, out) on success.
    function quoteFleetUndone(uint8 fleet, uint256 amountIn) external {
        if (msg.sender != address(this)) revert NotSelf();
        _swapFleet = fleet;
        fleetPoolManager.unlock(abi.encode(fleet, amountIn, true));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(fleetPoolManager)) revert NotPoolManager();
        (uint8 fleet, uint256 amountIn, bool quote) = abi.decode(data, (uint8, uint256, bool));
        if (fleet == 0 || _swapFleet != fleet) revert NotSelf();
        PoolKey memory key = fleetKeys[fleet - 1];
        BalanceDelta delta = fleetPoolManager.swap(
            key,
            SwapParams({
                zeroForOne: true, amountSpecified: -int256(amountIn), sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );
        int128 a0 = delta.amount0();
        int128 a1 = delta.amount1();
        if (a0 > 0 || a1 < 0) revert BadDelta();
        uint256 spent = uint256(uint128(-a0));
        uint256 out = uint256(uint128(a1));
        if (spent > amountIn) revert BadDelta();
        if (quote) revert Quote(spent, out);
        if (spent != 0) {
            fleetPoolManager.sync(key.currency0);
            fleetPoolManager.settle{value: spent}();
        }
        if (out != 0) fleetPoolManager.take(key.currency1, address(this), out);
        return abi.encode(spent, out);
    }

    /// @dev ETH arrives only from unwrapping WETH for a fleet swap.
    receive() external payable {
        if (msg.sender != weth) revert UnexpectedEth();
    }

    // ── donation ────────────────────────────────────────────────────

    /// @notice Sends the whole donation carve to Quotrons' Terminal pot.
    function donate() external nonReentrant returns (uint256 amount) {
        amount = hook.donationPot();
        if (amount < minDonationWeth) revert InsufficientPot();

        hook.pullDonation(amount);
        _forceApprove(weth, address(donationTarget), amount);
        donationTarget.donate(amount);
        _forceApprove(weth, address(donationTarget), 0);

        totalDonated += amount;
        emit Donated(amount, totalDonated);
    }

    function _forceApprove(address token, address spender, uint256 amount) internal {
        _safeApprove(token, spender, 0);
        if (amount != 0) _safeApprove(token, spender, amount);
    }

    function _safeApprove(address token, address spender, uint256 amount) internal {
        (bool ok, bytes memory data) = token.call(abi.encodeCall(IWETHTide.approve, (spender, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) {
            revert TokenApproveFailed();
        }
    }
}
