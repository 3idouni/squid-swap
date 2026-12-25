// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoolKey} from "v4-core/types/PoolKey.sol";
import {Currency} from "v4-core/types/Currency.sol";

import {Vm} from "forge-std/Vm.sol";
import {HarbourFixture} from "./Harbour.t.sol";
import {Plunder} from "../src/Plunder.sol";
import {Tide} from "../src/Tide.sol";

/// @notice Captain stock fleets (FLEETS.md): every regular captain's fleet is
/// a trait; rewards are paid in that stock only. Two stock fleets on a
/// stand-in for Calamari's PoolManager, 1 stock = 0.1 ETH.
contract FleetsTest is HarbourFixture {
    // ── helpers ─────────────────────────────────────────────────────

    /// @dev Anchors one of `who`'s regular captains whose trait is `fleet`.
    function _anchoredIn(address who, uint8 fleet) internal returns (uint256 id) {
        uint256[] memory adrift = captain.adriftOwned(who);
        for (uint256 i; i < adrift.length; ++i) {
            if (adrift[i] < 885 && plunder.fleetOf(adrift[i]) == fleet) {
                id = adrift[i];
                break;
            }
        }
        require(id != 0, "no captain of that fleet");
        vm.prank(who);
        captain.anchor(id);
    }

    function _one(uint256 id) internal pure returns (uint256[] memory ids) {
        ids = new uint256[](1);
        ids[0] = id;
    }

    function _minOuts(uint256 a, uint256 b) internal pure returns (uint256[] memory m) {
        m = new uint256[](3);
        m[1] = a;
        m[2] = b;
    }

    function _keeperTide(uint256[] memory minOuts) internal returns (uint256) {
        vm.prank(tideKeeper);
        return tide.openTide(minOuts, block.timestamp);
    }

    function _next() internal {
        vm.warp(block.timestamp + TIDE_INTERVAL);
        _buy(bob, 3 ether);
    }

    // ── the trait ───────────────────────────────────────────────────

    function test_Fleets_EveryRegularCaptainHasAStockTrait() public view {
        uint256[3] memory count;
        for (uint256 id = 1; id < 885; ++id) {
            uint8 f = plunder.fleetOf(id);
            assertTrue(f == 1 || f == 2, "a stock, never ETH");
            ++count[f];
        }
        assertApproxEqAbs(count[1], 442, 2, "the test fixture alternates blocks of four");
        assertEq(count[1] + count[2], 884);
        for (uint256 id = 885; id <= 888; ++id) {
            assertEq(plunder.fleetOf(id), 0, "Legends earn a basket");
        }
    }

    function test_Fleets_AnchoringJoinsTheTraitFleet() public {
        _pastLaunchFee();
        _buy(alice, 3 ether);
        uint256 a = _anchoredIn(alice, 2);
        (uint128 weight, uint8 fleet, bool active,,) = plunder.captains(a);
        assertTrue(active);
        assertEq(fleet, 2);
        (,, uint256 w2) = plunder.fleets(2);
        (,, uint256 w1) = plunder.fleets(1);
        assertEq(w2, weight);
        assertEq(w1, 0);
    }

    function test_Fleets_AttributesMustCarryAStock() public {
        Plunder p = new Plunder(address(captain));
        uint16[] memory ids = new uint16[](1);
        uint8[] memory packed = new uint8[](1);
        ids[0] = 1;
        packed[0] = 0x80 | 1;
        vm.expectRevert(Plunder.NotSealed.selector);
        p.setAttributes(ids, packed);

        address[] memory tokens = new address[](3);
        tokens[0] = address(weth);
        tokens[1] = address(ant);
        tokens[2] = address(aapl);
        p.setFleetTokens(tokens);
        packed[0] = 0x80;
        vm.expectRevert(Plunder.InvalidAttribute.selector);
        p.setAttributes(ids, packed);
        packed[0] = 0x80 | 3;
        vm.expectRevert(Plunder.InvalidAttribute.selector);
        p.setAttributes(ids, packed);
        packed[0] = 0x80 | 2;
        p.setAttributes(ids, packed);
        assertEq(p.fleetOf(1), 2);
    }

    // ── tides ───────────────────────────────────────────────────────

    function test_Fleets_TidePaysEachFleetInItsStockOnly() public {
        _pastLaunchFee();
        _buy(alice, 3 ether);
        _buy(bob, 3 ether);
        uint256 a = _anchoredIn(alice, 1);
        uint256 b = _anchoredIn(bob, 2);
        uint256 tided = _keeperTide(_minOuts(1, 1));

        (uint256 toLegends, uint256[] memory shares) = plunder.previewSplit(tided);
        assertEq(toLegends, tided * 1750 / 10_000);
        assertEq(shares[0], 0, "nothing to WETH");
        assertEq(shares[1] + shares[2], tided - toLegends);

        uint256[] memory pa = plunder.pendingAll(a);
        uint256[] memory pb = plunder.pendingAll(b);
        assertEq(pa[0] + pb[0], 0, "no WETH");
        assertEq(pa[2] + pb[1], 0, "no other fleet's stock");
        assertApproxEqRel(pa[1], shares[1] * 10, 0.01e18, "about 10 wANTx per WETH");
        assertApproxEqRel(pb[2], shares[2] * 10, 0.01e18, "about 10 wAAPLx per WETH");
        assertEq(weth.balanceOf(address(plunder)), 0, "Plunder holds no WETH");
        assertEq(tide.carried(), 0);
        assertEq(weth.balanceOf(address(tide)), 0);

        vm.prank(alice);
        plunder.claim(_one(a));
        assertEq(ant.balanceOf(alice), pa[1], "paid in the stock");
        assertEq(weth.balanceOf(alice), 0);
    }

    function test_Fleets_AFleetWithNoCaptainsGetsNoShare() public {
        _pastLaunchFee();
        _buy(alice, 3 ether);
        uint256 a = _anchoredIn(alice, 1);
        uint256 tided = _keeperTide(_minOuts(1, 1));
        (uint256 toLegends, uint256[] memory shares) = plunder.previewSplit(tided);
        assertEq(shares[2], 0);
        assertEq(shares[1], tided - toLegends, "the only fleet with weight takes it all");
        assertApproxEqRel(plunder.pendingAll(a)[1], shares[1] * 10, 0.01e18);
        // AAPL was still bought, for the Legends' basket.
        assertGt(plunder.goldPending(address(aapl)), 0);
    }

    function test_Fleets_QuoteIsExactlyWhatTheTideBuys() public {
        _pastLaunchFee();
        _buy(alice, 3 ether);
        _buy(bob, 3 ether);
        _anchoredIn(alice, 1);
        _anchoredIn(bob, 2);
        (uint256 amount, uint256[] memory outs) = tide.quoteTide();
        assertEq(amount, tide.nextTideAmount());
        assertGt(outs[1], 0);
        assertGt(outs[2], 0);
        assertEq(outs[0], 0);
        // Quoting changed nothing.
        assertEq(tide.tideNumber(), 0);
        assertEq(address(tide).balance, 0);

        // Minimums at exactly the quote: both fleets convert, to the wei.
        vm.recordLogs();
        uint256 tided = _keeperTide(outs);
        assertEq(tided, amount);
        uint256 seen;
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] != Tide.FleetSwapped.selector) continue;
            uint8 f = uint8(uint256(logs[i].topics[2]));
            (, uint256 out) = abi.decode(logs[i].data, (uint256, uint256));
            assertEq(out, outs[f], "quote equals the fill");
            ++seen;
        }
        assertEq(seen, 2, "both fleets bought");
    }

    function test_Fleets_QuoteFleetRefusesTheEthFleet() public {
        vm.expectRevert(abi.encodeWithSelector(Tide.BadFleetKey.selector, uint256(0)));
        tide.quoteFleet(0, 1 ether);
        vm.expectRevert(abi.encodeWithSelector(Tide.BadFleetKey.selector, uint256(3)));
        tide.quoteFleet(3, 1 ether);
    }

    function test_Fleets_QuoteFleetUndoneIsSelfOnly() public {
        vm.expectRevert(Tide.NotSelf.selector);
        tide.quoteFleetUndone(1, 1 ether);
    }

    function test_Fleets_MissedMinimumWaitsForTheNextTide() public {
        _pastLaunchFee();
        _buy(alice, 3 ether);
        _buy(bob, 3 ether);
        uint256 a = _anchoredIn(alice, 1);
        uint256 b = _anchoredIn(bob, 2);
        uint256 tided1 = _keeperTide(_minOuts(type(uint256).max, 1));
        (uint256 toLegends1, uint256[] memory s1) = plunder.previewSplit(tided1);

        uint256[] memory pa = plunder.pendingAll(a);
        assertEq(pa[0] + pa[1], 0, "ANT fleet paid nothing yet, and never WETH");
        assertGt(plunder.pendingAll(b)[2], 0, "AAPL fleet paid");
        assertEq(tide.carryFleet(1), s1[1], "the ANT share waits in the Tide");
        assertEq(tide.carryLegend(1), toLegends1 / 2, "with the Legends' ANT part");
        assertEq(weth.balanceOf(address(tide)), tide.carried());
        assertEq(address(tide).balance, 0, "no ETH left behind");

        // The next tide buys both tides' ANT in one swap.
        _next();
        (uint256[] memory fleetIn,) = tide.previewBuckets(tide.nextTideAmount());
        assertGt(fleetIn[1], s1[1], "this tide's share plus the carry");
        _keeperTide(_minOuts(1, 1));
        assertApproxEqRel(plunder.pendingAll(a)[1], fleetIn[1] * 10, 0.01e18);
        assertEq(tide.carried(), 0);
        assertEq(weth.balanceOf(address(tide)), 0);
    }

    function test_Fleets_ZeroMinimumSkipsThatSwap() public {
        _pastLaunchFee();
        _buy(alice, 3 ether);
        uint256 a = _anchoredIn(alice, 2);
        _keeperTide(_minOuts(1, 0));
        assertEq(plunder.pendingAll(a)[2], 0);
        assertGt(tide.carryFleet(2), 0);
        assertEq(plunder.pendingAll(a)[0], 0, "never WETH");
    }

    function test_Fleets_PausedStockWaitsInTheTide() public {
        _pastLaunchFee();
        _buy(alice, 3 ether);
        uint256 a = _anchoredIn(alice, 1);
        ant.setPaused(true);
        _keeperTide(_minOuts(1, 1));
        assertEq(plunder.pendingAll(a)[1], 0);
        assertEq(plunder.pendingAll(a)[0], 0, "not WETH instead");
        assertGt(tide.carryFleet(1), 0);

        ant.setPaused(false);
        _next();
        _keeperTide(_minOuts(1, 1));
        assertGt(plunder.pendingAll(a)[1], 0, "bought once the stock moves again");
        assertEq(tide.carried(), 0);
    }

    function test_Fleets_PausedStockOnlyDefersThatToken() public {
        _pastLaunchFee();
        _buy(alice, 3 ether);
        _anchoredIn(alice, 1);
        _keeperTide(_minOuts(1, 1));
        // The team holds the Gold Legend: a basket of both stocks.
        uint256 goldAnt = plunder.goldPending(address(ant));
        uint256 goldAapl = plunder.goldPending(address(aapl));
        assertGt(goldAnt, 0);
        assertGt(goldAapl, 0);

        ant.setPaused(true);
        plunder.claim(_one(888));
        assertEq(aapl.balanceOf(address(this)), goldAapl, "wAAPLx still paid");
        assertEq(ant.balanceOf(address(this)), 0);
        assertEq(plunder.goldPending(address(ant)), goldAnt, "wANTx kept for later");

        ant.setPaused(false);
        plunder.claim(_one(888));
        assertEq(ant.balanceOf(address(this)), goldAnt);
        assertEq(plunder.goldPending(address(ant)), 0);
    }

    // ── who opens a tide ────────────────────────────────────────────

    function test_Fleets_OnlyKeeperOrOwnerOpensTheStockTide() public {
        _pastLaunchFee();
        _buy(alice, 3 ether);
        _anchoredIn(alice, 1);
        vm.prank(alice);
        vm.expectRevert(Tide.NotKeeper.selector);
        tide.openTide(_minOuts(1, 1), block.timestamp);

        vm.prank(tideKeeper);
        vm.expectRevert(Tide.Expired.selector);
        tide.openTide(_minOuts(1, 1), block.timestamp - 1);

        vm.prank(tideKeeper);
        vm.expectRevert(Tide.MinOuts.selector);
        tide.openTide(new uint256[](2), block.timestamp);

        vm.prank(alice);
        vm.expectRevert(Tide.NotOwner.selector);
        tide.setKeeper(alice);
        tide.setKeeper(alice);
        vm.prank(alice);
        assertGt(tide.openTide(_minOuts(1, 1), block.timestamp), 0);
    }

    function test_Fleets_AnyoneOpensAWethTideAfterSevenDays() public {
        _pastLaunchFee();
        _buy(alice, 3 ether);
        uint256 a = _anchoredIn(alice, 1);
        // A first tide whose ANT swap misses: its share waits in the Tide.
        _keeperTide(_minOuts(type(uint256).max, 1));
        uint256 carriedAnt = tide.carryFleet(1);
        assertGt(carriedAnt, 0);
        assertEq(tide.KEEPER_GRACE(), 7 days);

        _buy(bob, 3 ether);
        uint256 due = tide.tideDueAt();
        vm.warp(due + 7 days - 1);
        vm.prank(bob);
        vm.expectRevert(Tide.TideTooSoon.selector);
        tide.openTideWeth();

        vm.warp(due + 7 days);
        uint256 amount = tide.nextTideAmount();
        (uint256[] memory fleetIn, uint256[] memory legendIn) = tide.previewBuckets(amount);
        vm.prank(bob);
        tide.openTideWeth();
        uint256[] memory pa = plunder.pendingAll(a);
        assertEq(pa[0], fleetIn[1], "this tide and the carry, in WETH");
        assertGt(pa[0], carriedAnt);
        assertEq(tide.carried(), 0);
        assertEq(weth.balanceOf(address(tide)), 0, "nothing left behind");
        assertEq(plunder.goldPending(address(weth)), (legendIn[1] + legendIn[2]) * 500 / 1750);

        vm.prank(alice);
        plunder.claim(_one(a));
        assertEq(weth.balanceOf(alice), pa[0]);
    }

    function test_Fleets_NoTideBeforeAnyoneAnchors() public {
        _pastLaunchFee();
        _buy(alice, 3 ether);
        vm.prank(tideKeeper);
        vm.expectRevert(Tide.NothingAnchored.selector);
        tide.openTide(_minOuts(1, 1), block.timestamp);
        vm.warp(tide.tideDueAt() + 7 days);
        vm.expectRevert(Tide.NothingAnchored.selector);
        tide.openTideWeth();
    }

    function test_Fleets_SwapFleetIsInternalOnly() public {
        vm.expectRevert(Tide.NotSelf.selector);
        tide.swapFleet(1, 1 ether, 0);
        vm.expectRevert(Tide.NotPoolManager.selector);
        tide.unlockCallback(abi.encode(uint8(1), uint256(1 ether), false));
    }

    // ── wiring checks ───────────────────────────────────────────────

    function test_Fleets_TideRefusesAKeyForAnotherToken() public {
        Plunder p = new Plunder(address(captain));
        address[] memory tokens = new address[](2);
        tokens[0] = address(weth);
        tokens[1] = address(ant);
        p.setFleetTokens(tokens);
        PoolKey[] memory keys = new PoolKey[](1);
        keys[0] = fleetKeyFor(address(aapl));
        vm.expectRevert(abi.encodeWithSelector(Tide.BadFleetKey.selector, 1));
        new Tide(_cfg(address(p), keys));

        keys[0] = fleetKeyFor(address(ant));
        keys[0].currency0 = Currency.wrap(address(weth));
        vm.expectRevert(abi.encodeWithSelector(Tide.BadFleetKey.selector, 1));
        new Tide(_cfg(address(p), keys));

        vm.expectRevert(Tide.FleetTokenMismatch.selector);
        new Tide(_cfg(address(p), new PoolKey[](0)));
    }

    function test_Fleets_PlunderRefusesBadFleetLists() public {
        Plunder p = new Plunder(address(captain));
        vm.expectRevert(Plunder.BadFleets.selector);
        p.setFleetTokens(new address[](0));
        address[] memory onlyWeth = new address[](1);
        onlyWeth[0] = address(weth);
        vm.expectRevert(Plunder.BadFleets.selector);
        p.setFleetTokens(onlyWeth);
        address[] memory dup = new address[](2);
        dup[0] = address(weth);
        dup[1] = address(weth);
        vm.expectRevert(Plunder.BadFleets.selector);
        p.setFleetTokens(dup);
        vm.expectRevert(Plunder.BadFleets.selector);
        p.setFleetTokens(new address[](9));
    }

    function test_Fleets_OnlyTideNotifies() public {
        vm.expectRevert(Plunder.NotTide.selector);
        plunder.notifyStock(new uint256[](3), new uint256[](3));
        vm.expectRevert(Plunder.NotTide.selector);
        plunder.notifyWeth(new uint256[](3), 0);
    }

    function _cfg(address p, PoolKey[] memory keys) internal view returns (Tide.Config memory) {
        return Tide.Config({
            hook: address(hook),
            plunder: p,
            donationTarget: address(pot),
            weth: address(weth),
            minTideWeth: MIN_TIDE,
            maxTideWeth: MAX_TIDE,
            minTideInterval: TIDE_INTERVAL,
            minDonationWeth: MIN_DONATION,
            firstTideDelay: FIRST_TIDE_DELAY,
            fleetPoolManager: address(fleetPm),
            keeper: tideKeeper,
            fleetKeys: keys
        });
    }

    // ── solvency ────────────────────────────────────────────────────

    function test_Fleets_PlunderAlwaysHoldsWhatItOwes() public {
        _pastLaunchFee();
        _buy(alice, 3 ether);
        _buy(bob, 3 ether);
        uint256 a = _anchoredIn(alice, 1);
        uint256 b = _anchoredIn(bob, 2);
        _keeperTide(_minOuts(1, 1));
        _next();
        _keeperTide(_minOuts(1, type(uint256).max));
        _next();
        _keeperTide(_minOuts(1, 1));

        uint256[3] memory owedAll;
        uint256[] memory ids = new uint256[](6);
        ids[0] = a;
        ids[1] = b;
        for (uint256 i; i < 4; ++i) {
            ids[2 + i] = 885 + i;
        }
        for (uint256 i; i < ids.length; ++i) {
            uint256[] memory p = plunder.pendingAll(ids[i]);
            for (uint256 f; f < 3; ++f) {
                owedAll[f] += p[f];
            }
        }
        assertEq(owedAll[0], 0, "no WETH owed");
        assertEq(weth.balanceOf(address(plunder)), 0);
        assertGe(ant.balanceOf(address(plunder)), owedAll[1], "wANTx");
        assertGe(aapl.balanceOf(address(plunder)), owedAll[2], "wAAPLx");
        assertLe(ant.balanceOf(address(plunder)) - owedAll[1], 10, "dust only");
        assertLe(aapl.balanceOf(address(plunder)) - owedAll[2], 10, "dust only");
    }

    /// @dev Every tide's WETH is either bought or carried, never lost.
    function testFuzz_Fleets_BucketsAddUp(uint256 extra) public {
        _pastLaunchFee();
        _buy(alice, 3 ether);
        _buy(bob, 3 ether);
        _anchoredIn(alice, 1);
        _anchoredIn(bob, 2);
        _keeperTide(_minOuts(type(uint256).max, 1));
        extra = bound(extra, MIN_TIDE, MAX_TIDE);
        (uint256[] memory fleetIn, uint256[] memory legendIn) = tide.previewBuckets(extra);
        uint256 sum;
        for (uint256 f = 1; f < 3; ++f) {
            sum += fleetIn[f] + legendIn[f];
        }
        assertEq(sum, extra + tide.carried());
    }
}
