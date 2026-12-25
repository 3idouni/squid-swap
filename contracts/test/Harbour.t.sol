// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {PoolManager} from "v4-core/PoolManager.sol";
import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {IHooks} from "v4-core/interfaces/IHooks.sol";
import {IUnlockCallback} from "v4-core/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {SwapParams} from "v4-core/types/PoolOperation.sol";
import {LPFeeLibrary} from "v4-core/libraries/LPFeeLibrary.sol";
import {TickMath} from "v4-core/libraries/TickMath.sol";

import {Captain404} from "../src/Captain404.sol";
import {CaptainMirror} from "../src/CaptainMirror.sol";
import {HarbourHook} from "../src/HarbourHook.sol";
import {HarbourFeeLib} from "../src/HarbourFeeLib.sol";
import {Harbourmaster} from "../src/Harbourmaster.sol";
import {HarbourQuoter} from "../src/HarbourQuoter.sol";
import {HarbourLpVault} from "../src/HarbourLpVault.sol";
import {Plunder} from "../src/Plunder.sol";
import {Tide} from "../src/Tide.sol";
import {Seeder} from "../src/Seeder.sol";
import {MockWETH} from "./mocks/MockWETH.sol";
import {MockTerminalPot} from "./mocks/MockTerminalPot.sol";
import {MockSafe} from "./mocks/MockSafe.sol";
import {HookMiner} from "./utils/HookMiner.sol";
import {MockStock} from "./mocks/MockStock.sol";
import {FleetLiquidity} from "./utils/FleetLiquidity.sol";

/// @dev A contract that tries to swap on the Harbour pool without going
/// through the Harbourmaster. Must be refused by the hook.
contract RogueRouter is IUnlockCallback {
    IPoolManager internal immutable pm;
    PoolKey internal key;

    constructor(IPoolManager pm_, PoolKey memory key_) {
        pm = pm_;
        key = key_;
    }

    function attack() external {
        pm.unlock("");
    }

    function unlockCallback(bytes calldata) external returns (bytes memory) {
        pm.swap(
            key,
            SwapParams({zeroForOne: true, amountSpecified: -1e15, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1}),
            abi.encode(address(this), address(this))
        );
        return "";
    }
}

/// @notice Full-stack fixture: real v4 PoolManager, every Squid contract,
/// seeded CAPTAIN-only liquidity at 1 CAPTAIN = 1 WETH, launched.
contract HarbourFixture is Test {
    uint160 internal constant HOOK_FLAGS = 0x30CC;
    uint256 internal constant UNIT = 1e18;

    PoolManager internal pm;
    MockWETH internal weth;
    Captain404 internal captain;
    CaptainMirror internal mirror;
    HarbourHook internal hook;
    Harbourmaster internal router;
    HarbourQuoter internal quoter;
    HarbourLpVault internal lpVault;
    Plunder internal plunder;
    Tide internal tide;
    Seeder internal seeder;
    MockTerminalPot internal pot;
    PoolKey internal key;
    bool internal captainIsCurrency0;

    address internal keeper = makeAddr("keeper");
    address internal tideKeeper = makeAddr("tideKeeper");
    /// @dev Stand-in for Calamari's PoolManager; only used when there are stock fleets.
    PoolManager internal fleetPm;
    uint256 internal fleetN;
    /// @dev Two stock fleets on a stand-in for Calamari's PoolManager,
    /// 1 stock = 0.1 ETH (unless a test overrides _fleetStocks).
    MockStock internal ant;
    MockStock internal aapl;
    FleetLiquidity internal fleetLp;
    /// @dev tick for 10 stock per ETH (currency1 per currency0), a multiple of 60.
    int24 internal constant POOL_TICK = 23040;
    address internal creator = makeAddr("creator");
    address internal guardian = makeAddr("guardian");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");

    uint256 internal constant MIN_TIDE = 0.01 ether;
    uint256 internal constant MAX_TIDE = 10 ether;
    uint256 internal constant TIDE_INTERVAL = 1 hours;
    uint256 internal constant MIN_DONATION = 0.001 ether;
    uint256 internal constant FIRST_TIDE_DELAY = 25 hours;

    function setUp() public virtual {
        pm = new PoolManager(address(this));
        weth = new MockWETH();
        captain = new Captain404(keccak256("kraken-captains-assignment-v1"));
        mirror = captain.mirror();
        plunder = new Plunder(address(captain));

        // Mine a hook address with exactly the six required flags.
        bytes memory ctorArgs = abi.encode(address(pm), address(captain), address(weth), keeper, address(this));
        (address hookAddress, bytes32 salt) =
            HookMiner.find(address(this), HOOK_FLAGS, type(HarbourHook).creationCode, ctorArgs);
        hook = new HarbourHook{salt: salt}(address(pm), address(captain), address(weth), keeper, address(this));
        assertEq(address(hook), hookAddress, "hook address");

        captainIsCurrency0 = address(captain) < address(weth);
        (Currency c0, Currency c1) = captainIsCurrency0
            ? (Currency.wrap(address(captain)), Currency.wrap(address(weth)))
            : (Currency.wrap(address(weth)), Currency.wrap(address(captain)));
        key = PoolKey({
            currency0: c0,
            currency1: c1,
            fee: LPFeeLibrary.DYNAMIC_FEE_FLAG,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });

        router = new Harbourmaster(address(pm), address(captain), address(weth), key);
        quoter = new HarbourQuoter(address(router));
        hook.configureHarbourmaster(address(router));
        hook.registerPool(key);

        lpVault = new HarbourLpVault(address(pm), address(hook), address(captain), address(weth), key, address(this));
        pot = new MockTerminalPot(address(weth));

        address[] memory stocks = _fleetStocks();
        address[] memory fleetTokens = new address[](stocks.length + 1);
        fleetTokens[0] = address(weth);
        PoolKey[] memory fleetKeys = new PoolKey[](stocks.length);
        for (uint256 i; i < stocks.length; ++i) {
            fleetTokens[i + 1] = stocks[i];
            fleetKeys[i] = fleetKeyFor(stocks[i]);
        }
        plunder.setFleetTokens(fleetTokens);
        fleetN = fleetTokens.length;
        tide = new Tide(
            Tide.Config({
                hook: address(hook),
                plunder: address(plunder),
                donationTarget: address(pot),
                weth: address(weth),
                minTideWeth: MIN_TIDE,
                maxTideWeth: MAX_TIDE,
                minTideInterval: TIDE_INTERVAL,
                minDonationWeth: MIN_DONATION,
                firstTideDelay: FIRST_TIDE_DELAY,
                fleetPoolManager: address(fleetPm),
                keeper: tideKeeper,
                fleetKeys: fleetKeys
            })
        );
        plunder.setTide(address(tide));
        plunder.sealWiring();
        _setAttributes();
        plunder.sealAttributes();

        hook.configureAndSealSinks(address(tide), address(lpVault), address(tide), creator);
        _seedFleetPools(stocks);

        captain.setPlunder(address(plunder));
        captain.configurePoolRouting(address(pm), address(hook), address(router));
        captain.configureBlacklistGuardian(guardian);
        captain.setRoyaltyReceiver(creator);
        captain.setExempt(address(pm), true);
        captain.setExempt(address(router), true);

        // Seed CAPTAIN-only liquidity entirely above the 1:1 price.
        seeder = new Seeder(address(pm));
        captain.setSetupAllowed(address(seeder), true);
        pm.initialize(key, TickMath.getSqrtPriceAtTick(0));
        captain.approve(address(seeder), type(uint256).max);
        (int24 lo, int24 hi) = captainIsCurrency0 ? (int24(60), int24(6000)) : (int24(-6000), int24(-60));
        seeder.addLiquidity(key, lo, hi, 3e21); // ~770 of the 887 fungible CAPTAIN
        captain.setSetupAllowed(address(seeder), false);

        _beforeLaunch();
        captain.launch();

        vm.deal(alice, 100 ether);
        vm.deal(bob, 100 ether);
    }

    /// @dev Ranks cycle 0..3 over ids 1..884; fleets alternate in blocks of
    /// four ids, so each fleet has every rank; 885-887 basket; 888 gold.
    function _setAttributes() internal {
        uint256 stocks = fleetN - 1;
        uint16[] memory ids = new uint16[](888);
        uint8[] memory packed = new uint8[](888);
        for (uint256 i; i < 888; ++i) {
            uint16 id = uint16(i + 1);
            ids[i] = id;
            if (id >= 885 && id <= 887) packed[i] = 0x80 | 10;
            else if (id == 888) packed[i] = 0x80 | 11;
            else packed[i] = uint8(0x80 | ((id % 4) << 4) | (1 + (id / 4) % stocks));
        }
        plunder.setAttributes(ids, packed);
    }

    /// @dev Last setup step before launch (presale allowances, for instance).
    function _beforeLaunch() internal virtual {}

    function _buy(address who, uint256 ethIn) internal returns (uint256 out) {
        vm.prank(who);
        out = router.buyExactEth{value: ethIn}(1, who, block.timestamp + 1);
    }

    /// @dev Past the launch-fee deadline and the first-tide delay.
    function _pastLaunchFee() internal {
        vm.warp(captain.launchedAt() + FIRST_TIDE_DELAY + 1);
    }

    /// @dev Stock fleets' tokens: two mock stocks by default.
    function _fleetStocks() internal virtual returns (address[] memory s) {
        fleetPm = new PoolManager(address(this));
        ant = new MockStock("wANTx");
        aapl = new MockStock("wAAPLx");
        s = new address[](2);
        s[0] = address(ant);
        s[1] = address(aapl);
    }

    /// @dev Deep two-sided pools for the mock stocks.
    function _seedFleetPools(address[] memory stocks) internal virtual {
        fleetLp = new FleetLiquidity(fleetPm);
        vm.deal(address(fleetLp), 1_000 ether);
        for (uint256 i; i < stocks.length; ++i) {
            MockStock(stocks[i]).mint(address(fleetLp), 1e24);
            PoolKey memory k = fleetKeyFor(stocks[i]);
            fleetPm.initialize(k, TickMath.getSqrtPriceAtTick(POOL_TICK));
            fleetLp.add(k, POOL_TICK - 6000, POOL_TICK + 6000, 1e21);
        }
    }

    /// @dev Minimums of 1: every bucket converts.
    function _anyMinOuts() internal view returns (uint256[] memory m) {
        m = new uint256[](fleetN);
        for (uint256 f = 1; f < fleetN; ++f) {
            m[f] = 1;
        }
    }

    function fleetKeyFor(address stock) public pure returns (PoolKey memory) {
        return PoolKey({
            currency0: Currency.wrap(address(0)),
            currency1: Currency.wrap(stock),
            fee: 3000,
            tickSpacing: 60,
            hooks: IHooks(address(0))
        });
    }

    /// @dev A tide opened by the owner (this contract), converting.
    function _tide() internal returns (uint256) {
        return tide.openTide(_anyMinOuts(), block.timestamp);
    }
}

contract HarbourTest is HarbourFixture {
    // ── deployment + launch ───────────────────────────────────────

    function test_HookAddressHasExactlySixFlags() public view {
        assertEq(uint160(address(hook)) & 0x3FFF, 0x30CC);
    }

    function test_LaunchState() public view {
        assertTrue(captain.isLaunched());
        assertEq(captain.economicUnits(), 888 * UNIT);
        assertEq(captain.setupAllowedCount(), 0);
        assertTrue(hook.poolRegistered());
        assertTrue(hook.sinksSealed());
        assertTrue(plunder.wiringSealed());
        assertTrue(plunder.attributesSealed());
        // The PoolManager holds the seeded CAPTAIN without materialising captains.
        assertGt(captain.balanceOf(address(pm)), 700 * UNIT);
        assertEq(captain.nftBalanceOf(address(pm)), 0);
    }

    function test_SetFloorAllowedFrozenAfterLaunch() public {
        vm.expectRevert(HarbourHook.AlreadyLaunched.selector);
        hook.setFloorAllowed(alice, true);
    }

    // ── launch fee: 90% switch, recipient mark, 24h deadline ───────

    function test_BuyAtLaunchFee_90Percent_MarksRecipient() public {
        assertEq(hook.currentFeeBps(alice), HarbourFeeLib.LAUNCH_FEE_BPS);
        uint256 creatorBefore = weth.balanceOf(creator);
        // 90% of 30 ETH is burned as fee; 3 WETH reach the pool, enough for whole captains.
        uint256 out = _buy(alice, 30 ether);

        uint256 fee = 27 ether;
        (uint256 toPlunder, uint256 toLp, uint256 toDonation, uint256 toCreator) = HarbourFeeLib.carve(fee);
        assertEq(hook.plunderPot(), toPlunder);
        assertEq(hook.lpPot(), toLp);
        assertEq(hook.donationPot(), toDonation);
        assertEq(weth.balanceOf(creator) - creatorBefore, toCreator);
        assertEq(toPlunder + toLp + toDonation + toCreator, fee);

        assertGt(out, 0);
        assertEq(captain.balanceOf(alice), out);
        assertEq(captain.nftBalanceOf(alice), out / UNIT, "captains materialised");
        assertTrue(hook.isTransferRestricted(alice), "recipient marked");
        assertEq(hook.markedUntil(alice), block.timestamp + 1 hours);

        // Marked: cannot anchor or transfer for an hour, then can.
        uint256[] memory ids = captain.adriftOwned(alice);
        vm.prank(alice);
        vm.expectRevert(Captain404.LaunchTransferRestricted.selector);
        captain.anchor(ids[0]);
        vm.warp(block.timestamp + 1 hours + 1);
        assertFalse(hook.isTransferRestricted(alice));
    }

    /// @dev Decision 7: buying to someone else's wallet in the launch window
    /// marks nobody, so a griefer cannot lock a fan, the keeper or a contract.
    function test_BuyToAnotherWalletAtLaunchFee_MarksNobody() public {
        vm.prank(alice);
        uint256 out = router.buyExactEth{value: 0.01 ether}(1, bob, block.timestamp + 1);
        assertGt(out, 0);
        assertFalse(hook.isTransferRestricted(bob), "recipient not marked");
        assertFalse(hook.isTransferRestricted(alice), "payer received nothing, not marked");
        assertEq(hook.markedUntil(bob), 0);
    }

    function test_ExactOutputUnavailableAtLaunchFee() public {
        vm.prank(alice);
        vm.expectRevert(Harbourmaster.ExactOutputUnavailable.selector);
        router.buyExactCaptain{value: 5 ether}(1 * UNIT, alice, block.timestamp + 1);
    }

    function test_LaunchFeeDeadlineAutoFloors() public {
        assertEq(hook.currentFeeBps(bob), 9_000);
        _pastLaunchFee();
        assertFalse(hook.launchFeesFinalized());
        assertEq(hook.currentFeeBps(bob), 300);
        uint256 out = _buy(bob, 1 ether);
        assertEq(hook.plunderPot(), 0.03 ether * 156 / 240);
        assertFalse(hook.isTransferRestricted(bob), "floor buys do not mark");
        assertGt(out, 0);
    }

    function test_FinalizeLaunchFeesIsOneWayAndImmediate() public {
        hook.finalizeLaunchFees();
        assertEq(hook.currentFeeBps(bob), 300);
        vm.expectRevert(HarbourHook.AlreadyFinalized.selector);
        hook.finalizeLaunchFees();
    }

    function test_KeeperAlwaysPaysFloor() public view {
        assertEq(hook.currentFeeBps(keeper), 300);
    }

    // ── quoter ──────────────────────────────────────────────────────

    function test_QuoterMatchesBuyExactEth() public {
        _pastLaunchFee();
        (uint256 quoted, uint256 feeBps, uint256 feeWeth, uint256 poolIn) = quoter.quoteBuyExactEth(1 ether, bob);
        assertEq(feeBps, 300);
        assertEq(feeWeth, 0.03 ether);
        assertEq(poolIn, 0.97 ether);
        uint256 out = _buy(bob, 1 ether);
        assertEq(out, quoted, "quote == execution");
    }

    function test_QuoterMatchesSell() public {
        _pastLaunchFee();
        uint256 out = _buy(bob, 1 ether);
        (uint256 quotedEth,,,) = quoter.quoteSellExactCaptain(out, bob);
        vm.startPrank(bob);
        captain.approve(address(router), out);
        uint256 ethBefore = bob.balance;
        uint256 ethOut = router.sellExactCaptainForEth(out, 1, bob, block.timestamp + 1);
        vm.stopPrank();
        assertEq(ethOut, quotedEth);
        assertEq(bob.balance - ethBefore, ethOut);
        assertEq(captain.balanceOf(bob), 0);
        assertEq(captain.nftBalanceOf(bob), 0, "captains dissolved on sell");
    }

    function test_BuyExactCaptainAtFloorRefundsBudget() public {
        _pastLaunchFee();
        (uint256 ethIn,,,) = quoter.quoteBuyExactCaptain(2 * UNIT, bob);
        uint256 before = bob.balance;
        vm.prank(bob);
        uint256 spent = router.buyExactCaptain{value: 5 ether}(2 * UNIT, bob, block.timestamp + 1);
        assertEq(spent, ethIn);
        assertEq(before - bob.balance, spent, "unused budget refunded");
        assertEq(captain.balanceOf(bob), 2 * UNIT);
        assertEq(captain.nftBalanceOf(bob), 2);
    }

    // ── anchor → tide → claim ───────────────────────────────────────

    function test_NoTideWhileNothingIsAnchored() public {
        _pastLaunchFee();
        _buy(alice, 2 ether);
        assertGt(hook.plunderPot(), MIN_TIDE);
        // Only the Gold Legend is anchored, and Legends carry no fleet weight.
        vm.expectRevert(Tide.NothingAnchored.selector);
        _tide();
        (uint256 amount, uint256[] memory outs) = tide.quoteTide();
        assertEq(amount, 0, "nothing to quote either");
        assertEq(outs[1] + outs[2], 0);
    }

    function test_AnchorTideClaim_PaysTheCaptainsStock() public {
        _pastLaunchFee();
        _buy(alice, 2 ether);
        uint256 plunderPotBefore = hook.plunderPot();

        uint256[] memory owned = captain.adriftOwned(alice);
        uint256 id = owned[0];
        uint256 supplyBefore = captain.totalSupply();
        uint256 balanceBefore = captain.balanceOf(alice);
        vm.prank(alice);
        captain.anchor(id);

        assertTrue(captain.isAnchored(id));
        assertEq(captain.totalAnchored(), 2, "the Gold Legend + this one");
        assertEq(captain.totalSupply(), supplyBefore - UNIT);
        assertEq(captain.economicUnits(), 888 * UNIT, "cap invariant");
        assertEq(captain.balanceOf(alice), balanceBefore - UNIT, "exactly one UNIT burned, fraction stays");
        assertEq(captain.adriftOwned(alice).length, owned.length - 1);
        assertEq(captain.nftBalanceOf(alice), owned.length, "anchored captain stays in wallet");
        assertEq(mirror.ownerOf(id), alice);

        uint8 fleet = plunder.fleetOf(id);
        assertTrue(fleet == 1 || fleet == 2, "a regular captain carries a stock trait");
        address stock = plunder.fleetTokens(fleet);

        uint256 tided = _tide();
        assertEq(tided, (plunderPotBefore / MIN_TIDE) * MIN_TIDE);
        (uint256 pendingAmt, address token) = plunder.pending(id);
        assertEq(token, stock, "paid in its trait's stock");
        // The only captain with weight takes the whole 82.5%, at about 10 stock per WETH.
        assertApproxEqRel(pendingAmt, tided * 8250 / 10_000 * 10, 0.01e18);
        assertEq(plunder.pendingAll(id)[0], 0, "no WETH");

        uint256[] memory ids = new uint256[](1);
        ids[0] = id;
        vm.prank(alice);
        plunder.claim(ids);
        assertEq(MockStock(stock).balanceOf(alice), pendingAmt);
        assertEq(weth.balanceOf(alice), 0, "never WETH");
        (uint256 after_,) = plunder.pending(id);
        assertEq(after_, 0);
    }

    function test_LegendsEarnABasketOfEveryStock() public {
        _pastLaunchFee();
        _buy(alice, 2 ether);
        uint256 id = captain.adriftOwned(alice)[0];
        vm.prank(alice);
        captain.anchor(id);
        uint256 tided = _tide();
        uint256 legendsWeth = tided * 1750 / 10_000;
        for (uint256 f = 1; f < fleetN; ++f) {
            address t = plunder.fleetTokens(f);
            uint256 basket = plunder.basketAcc(t);
            uint256 gold = plunder.goldPot(t);
            assertEq(gold, (basket + gold) * 500 / 1750, "gold : basket = 5 : 12.5");
            // An equal part of the Legends' carve per stock, at ~10 stock per WETH.
            assertApproxEqRel(basket + gold, legendsWeth / (fleetN - 1) * 10, 0.01e18);
            assertEq(plunder.basketPending(885, t), basket / 3);
            assertEq(plunder.goldPending(t), gold);
        }
        assertEq(plunder.basketAcc(address(weth)), 0, "no WETH");
        uint256[] memory p = plunder.pendingAll(888);
        assertEq(p[1], plunder.goldPending(plunder.fleetTokens(1)), "pendingAll covers Legends");
    }

    function test_TideRateLimited() public {
        _pastLaunchFee();
        _buy(alice, 2 ether);
        uint256 id = captain.adriftOwned(alice)[0];
        vm.prank(alice);
        captain.anchor(id);
        _tide();
        _buy(alice, 2 ether);
        vm.expectRevert(Tide.TideTooSoon.selector);
        _tide();
    }

    function test_CannotAnchorTwiceOrOthersCaptain() public {
        _pastLaunchFee();
        _buy(alice, 2 ether);
        uint256 id = captain.adriftOwned(alice)[0];
        vm.prank(bob);
        vm.expectRevert(Captain404.NotCaptainOwner.selector);
        captain.anchor(id);
        vm.prank(alice);
        captain.anchor(id);
        vm.prank(alice);
        vm.expectRevert(Captain404.AlreadyAnchored.selector);
        captain.anchor(id);
    }

    // ── donation rail ───────────────────────────────────────────────

    function test_DonateCreditsTideAtQuotronsPot() public {
        _pastLaunchFee();
        _buy(alice, 2 ether);
        uint256 donationPot = hook.donationPot();
        assertGt(donationPot, MIN_DONATION);
        uint256 sent = tide.donate();
        assertEq(sent, donationPot);
        assertEq(hook.donationPot(), 0);
        assertEq(pot.donatedBy(address(tide)), donationPot, "credited to the Tide = address to register");
        assertEq(weth.balanceOf(address(pot)), donationPot);
    }

    // ── locked LP ───────────────────────────────────────────────────

    function test_LpVaultLocksWethOnlyPosition() public {
        _pastLaunchFee();
        _buy(alice, 5 ether);
        uint256 lpPot = hook.lpPot();
        assertGt(lpPot, 0);
        (int24 lo, int24 hi) = captainIsCurrency0 ? (int24(-6000), int24(-60)) : (int24(60), int24(6000));
        uint256 spent = lpVault.compound(lpPot, lo, hi, 5e16, lpPot, block.timestamp + 1);
        assertGt(spent, 0);
        assertLe(spent, lpPot);
        assertEq(hook.lpPot(), 0);
        assertEq(lpVault.managedWeth(), lpPot - spent);
        assertEq(captain.balanceOf(address(lpVault)), 0, "never touches CAPTAIN");
    }

    // ── routing lock ────────────────────────────────────────────────

    function test_RoutingLock_RogueRouterIsRefused() public {
        _pastLaunchFee();
        RogueRouter rogue = new RogueRouter(pm, key);
        vm.expectRevert();
        rogue.attack();
    }

    function test_RoutingLock_DirectTransferToPoolManagerIsRefused() public {
        _pastLaunchFee();
        uint256 out = _buy(alice, 1 ether);
        vm.prank(alice);
        vm.expectRevert(Captain404.NotRouter.selector);
        captain.transfer(address(pm), out);
    }

    // ── bounded owner powers ────────────────────────────────────────

    function test_PauseExpiresOnItsOwn() public {
        _pastLaunchFee();
        uint256 out = _buy(alice, 1 ether);
        captain.pause();
        assertTrue(captain.paused());
        vm.prank(alice);
        vm.expectRevert(Captain404.ContractPaused.selector);
        captain.transfer(bob, out);
        vm.warp(block.timestamp + captain.PAUSE_MAX() + 1);
        assertFalse(captain.paused());
        vm.prank(alice);
        captain.transfer(bob, out);
        assertEq(captain.balanceOf(bob), out);
    }

    function test_HookPauseExpiresOnItsOwn() public {
        _pastLaunchFee();
        hook.pause();
        vm.prank(alice);
        vm.expectRevert();
        router.buyExactEth{value: 1 ether}(1, alice, block.timestamp + 1);
        vm.warp(block.timestamp + hook.PAUSE_MAX() + 1);
        _buy(alice, 1 ether);
    }

    function test_BlacklistFreezesSealedAtLaunch() public {
        // setUp has launched: nobody can freeze a holder any more.
        vm.prank(guardian);
        vm.expectRevert(Captain404.SealedAtLaunch.selector);
        captain.setBlacklisted(alice, true);
        vm.expectRevert(Captain404.SealedAtLaunch.selector);
        captain.setBlacklisted(alice, true);
        MockSafe safe = new MockSafe(2);
        _handOwnershipTo(address(safe));
        vm.expectRevert(Captain404.SealedAtLaunch.selector);
        safe.exec(address(captain), abi.encodeCall(Captain404.setBlacklisted, (alice, true)));
    }

    /// Before launch the D5 rules hold: the guardian only adds, and only a
    /// threshold-2 multisig owner removes.
    function test_BlacklistGuardianAddOnlyMultisigOwnerRemovesBeforeLaunch() public {
        Captain404 c2 = new Captain404(bytes32(0));
        c2.configureBlacklistGuardian(guardian);
        vm.prank(guardian);
        c2.setBlacklisted(alice, true);
        assertTrue(c2.blacklisted(alice));
        vm.prank(guardian);
        vm.expectRevert(Captain404.NotBlacklistAuthority.selector);
        c2.setBlacklisted(alice, false);

        // A single-key owner (this test contract) may not unfreeze.
        vm.expectRevert(Captain404.NotBlacklistAuthority.selector);
        c2.setBlacklisted(alice, false);

        // Nor may a 1-of-n multisig.
        MockSafe weak = new MockSafe(1);
        c2.transferOwnership(address(weak));
        weak.exec(address(c2), abi.encodeCall(Captain404.acceptOwnership, ()));
        vm.expectRevert(Captain404.NotBlacklistAuthority.selector);
        weak.exec(address(c2), abi.encodeCall(Captain404.setBlacklisted, (alice, false)));

        // A threshold-2 multisig owner can.
        MockSafe safe = new MockSafe(2);
        weak.exec(address(c2), abi.encodeCall(Captain404.transferOwnership, (address(safe))));
        safe.exec(address(c2), abi.encodeCall(Captain404.acceptOwnership, ()));
        safe.exec(address(c2), abi.encodeCall(Captain404.setBlacklisted, (alice, false)));
        assertFalse(c2.blacklisted(alice));

        vm.prank(guardian);
        vm.expectRevert(Captain404.ProtectedAccount.selector);
        c2.setBlacklisted(address(c2), true);
    }

    function test_VenueBansSealedAtLaunch() public {
        bytes32 someAmm = keccak256("some AMM pair code");
        vm.expectRevert(Captain404.SealedAtLaunch.selector);
        captain.banVenueCodehash(someAmm, true);
        // Lifting a ban stays open.
        captain.banVenueCodehash(someAmm, false);
        assertFalse(captain.bannedVenueCodehash(someAmm));
    }

    function _handOwnershipTo(address next) internal {
        captain.transferOwnership(next);
        MockSafe(next).exec(address(captain), abi.encodeCall(Captain404.acceptOwnership, ()));
    }

    function test_TwoStepOwnership() public {
        captain.transferOwnership(bob);
        assertEq(captain.owner(), address(this));
        vm.prank(alice);
        vm.expectRevert(Captain404.NotPendingOwner.selector);
        captain.acceptOwnership();
        vm.prank(bob);
        captain.acceptOwnership();
        assertEq(captain.owner(), bob);
    }

    function test_WiringIsFrozenAfterLaunch() public {
        vm.expectRevert(Captain404.AlreadyConfigured.selector);
        captain.configurePoolRouting(address(1), address(2), address(3));
        vm.expectRevert(Captain404.AlreadyConfigured.selector);
        captain.setPlunder(address(1));
        vm.expectRevert(Captain404.AlreadyLaunched.selector);
        captain.setSetupAllowed(address(1), true);
        vm.expectRevert(HarbourHook.AlreadySealed.selector);
        hook.configureAndSealSinks(address(1), address(2), address(3), address(4));
    }

    // ── ERC-404 mechanics ───────────────────────────────────────────

    function test_RerollOnTransfer() public {
        _pastLaunchFee();
        uint256 out = _buy(alice, 3 ether);
        uint256 whole = out / UNIT;
        assertGe(whole, 2);
        uint256 poolBefore = captain.poolSize();
        vm.prank(alice);
        captain.transfer(bob, UNIT);
        assertEq(captain.nftBalanceOf(alice), whole - 1);
        assertEq(captain.nftBalanceOf(bob), 1);
        assertEq(captain.poolSize(), poolBefore, "one dissolved, one drawn");
        uint256 bobId = captain.adriftOwned(bob)[0];
        assertEq(mirror.ownerOf(bobId), bob);
        vm.prank(bob);
        mirror.transferFrom(bob, alice, bobId);
        assertEq(mirror.ownerOf(bobId), alice);
        assertEq(captain.balanceOf(bob), 0);
    }

    function test_ApprovalDoesNotSurviveDissolve() public {
        _pastLaunchFee();
        _buy(alice, 2 ether);
        uint256 id = captain.adriftOwned(alice)[0];
        vm.prank(alice);
        mirror.approve(bob, id);
        assertEq(mirror.getApproved(id), bob);
        // Selling dissolves the captain; the approval must go with it.
        uint256 bal = captain.balanceOf(alice);
        vm.startPrank(alice);
        captain.approve(address(router), bal);
        router.sellExactCaptainForEth(bal, 1, alice, block.timestamp + 1);
        vm.stopPrank();
        assertEq(mirror.getApproved(id), address(0));
    }
}
