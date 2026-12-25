// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {HarbourFixture} from "./Harbour.t.sol";
import {HarbourHook} from "../src/HarbourHook.sol";
import {HarbourFeeLib} from "../src/HarbourFeeLib.sol";
import {Harbourmaster} from "../src/Harbourmaster.sol";

/// Inkysquad presale (DECISIONS 12): snapshot holders buy up to their
/// allowance at the 3% floor while the public pays the 90% launch fee.
contract PresaleTest is HarbourFixture {
    address internal carol = makeAddr("carol");
    bytes internal tooHighErr;
    bytes internal mismatchErr;
    bytes internal zeroErr;

    function _beforeLaunch() internal override {
        address[] memory a = new address[](2);
        uint256[] memory n = new uint256[](2);
        (a[0], n[0]) = (alice, 3);
        (a[1], n[1]) = (carol, 5);
        hook.setPresaleAllowances(a, n);

        // The limits, checked while the list is still open.
        n[1] = 6;
        try hook.setPresaleAllowances(a, n) {} catch (bytes memory e) { tooHighErr = e; }
        try hook.setPresaleAllowances(a, new uint256[](1)) {} catch (bytes memory e) { mismatchErr = e; }
        a[1] = address(0);
        n[1] = 1;
        try hook.setPresaleAllowances(a, n) {} catch (bytes memory e) { zeroErr = e; }
        vm.deal(carol, 100 ether);
    }

    function _sel(bytes memory e) internal pure returns (bytes4 s) {
        assembly { s := mload(add(e, 32)) }
    }

    function _buyExact(address who, uint256 captains) internal returns (uint256 spent) {
        vm.prank(who);
        spent = router.buyExactCaptain{value: 50 ether}(captains * UNIT, who, block.timestamp + 1);
    }

    function test_ListLimitsAndFreeze() public {
        assertEq(_sel(tooHighErr), HarbourHook.PresaleAllowanceTooHigh.selector, "max 5 per wallet");
        assertEq(_sel(mismatchErr), HarbourHook.LengthMismatch.selector);
        assertEq(_sel(zeroErr), HarbourHook.ZeroAddress.selector);
        assertEq(hook.presaleAllowance(alice), 3 * UNIT);
        assertEq(hook.presaleAllowance(carol), 5 * UNIT, "the failed calls changed nothing");

        address[] memory a = new address[](1);
        uint256[] memory n = new uint256[](1);
        (a[0], n[0]) = (bob, 1);
        vm.expectRevert(HarbourHook.AlreadyLaunched.selector);
        hook.setPresaleAllowances(a, n);
    }

    function test_HolderBuysAtFloorWhilePublicPaysLaunchFee() public {
        assertEq(hook.buyFeeBps(alice), HarbourFeeLib.FLOOR_FEE_BPS);
        assertEq(hook.buyFeeBps(bob), HarbourFeeLib.LAUNCH_FEE_BPS);
        assertEq(hook.presaleRemaining(alice), 3 * UNIT);

        (uint256 quoted,,,) = quoter.quoteBuyExactCaptain(2 * UNIT, alice);
        uint256 spent = _buyExact(alice, 2);
        assertEq(spent, quoted, "quote matches the presale buy");
        assertEq(captain.balanceOf(alice), 2 * UNIT);
        assertEq(captain.nftBalanceOf(alice), 2, "two captains drawn");
        assertEq(hook.presaleBought(alice), 2 * UNIT);
        assertEq(hook.presaleRemaining(alice), 1 * UNIT);
        assertFalse(hook.isTransferRestricted(alice), "floor buys mark nobody");

        // The fee is 3%, carved as usual (creator share paid out directly).
        uint256 fee = spent * 300 / 10_000; // 3% of what she paid
        assertApproxEqAbs(hook.plunderPot() + hook.lpPot() + hook.donationPot(), fee * 216 / 240, 2);
    }

    function test_BuyPastAllowanceReverts() public {
        vm.prank(alice);
        vm.expectRevert(); // PresaleCapExceeded, wrapped by the PoolManager
        router.buyExactCaptain{value: 50 ether}(4 * UNIT, alice, block.timestamp + 1);

        // An exact-ETH buy that would draw more than the allowance also fails.
        vm.prank(alice);
        vm.expectRevert();
        router.buyExactEth{value: 20 ether}(1, alice, block.timestamp + 1);
        assertEq(hook.presaleBought(alice), 0);
    }

    function test_SmallExactEthBuyCountsTowardAllowance() public {
        vm.prank(carol);
        uint256 out = router.buyExactEth{value: 0.5 ether}(1, carol, block.timestamp + 1);
        assertGt(out, 0);
        assertEq(hook.presaleBought(carol), out);
        assertFalse(hook.isTransferRestricted(carol));
    }

    function test_AfterAllowanceHolderPaysLaunchFee() public {
        _buyExact(alice, 3);
        assertEq(hook.presaleRemaining(alice), 0);
        assertEq(hook.buyFeeBps(alice), HarbourFeeLib.LAUNCH_FEE_BPS);
        vm.prank(alice);
        vm.expectRevert(Harbourmaster.ExactOutputUnavailable.selector);
        router.buyExactCaptain{value: 50 ether}(1 * UNIT, alice, block.timestamp + 1);
        // An exact-ETH buy goes through at 90% and marks her, like anyone.
        _buy(alice, 1 ether);
        assertTrue(hook.isTransferRestricted(alice));
        assertEq(hook.presaleBought(alice), 3 * UNIT, "90% buys do not count");
    }

    function test_PresaleRateOnlyWhenBuyingForYourself() public {
        assertEq(hook.plunderPot(), 0);
        vm.prank(alice);
        router.buyExactEth{value: 1 ether}(1, bob, block.timestamp + 1);
        (uint256 toPlunder,,,) = HarbourFeeLib.carve(0.9 ether);
        assertEq(hook.plunderPot(), toPlunder, "90% fee on a buy for someone else");
        assertEq(hook.presaleBought(alice), 0);

        vm.prank(alice);
        vm.expectRevert(Harbourmaster.ExactOutputUnavailable.selector);
        router.buyExactCaptain{value: 50 ether}(1 * UNIT, bob, block.timestamp + 1);
    }

    function test_SellsPayLaunchFee() public {
        _buyExact(alice, 1);
        assertEq(hook.currentFeeBps(alice), HarbourFeeLib.LAUNCH_FEE_BPS, "sell fee unchanged");
        (, uint256 feeBps,,) = quoter.quoteSellExactCaptain(UNIT / 2, alice);
        assertEq(feeBps, HarbourFeeLib.LAUNCH_FEE_BPS);
    }

    function test_PresaleEndsWithLaunchWindow() public {
        vm.warp(captain.launchedAt() + HarbourFeeLib.LAUNCH_FEE_DEADLINE);
        assertEq(hook.presaleRemaining(alice), 0);
        assertEq(hook.buyFeeBps(alice), HarbourFeeLib.FLOOR_FEE_BPS, "everyone at the floor");
        _buyExact(alice, 4);
        assertEq(captain.balanceOf(alice), 4 * UNIT, "no cap after the window");
        assertEq(hook.presaleBought(alice), 0, "not counted");
    }

    /// @dev Decision 12 (2026-12-24): six hours. The public can buy all along,
    /// at the 90% fee, and gets about a tenth of what 3% would buy.
    function test_PresaleLastsSixHours_PublicPaysNinetyPercent() public {
        uint256 start = captain.launchedAt();
        vm.warp(start + 6 hours - 1);
        assertTrue(hook.launchWindowOpen());
        assertEq(hook.buyFeeBps(alice), HarbourFeeLib.FLOOR_FEE_BPS, "holder, last second");
        assertEq(hook.buyFeeBps(bob), 9_000, "public, last second");

        (uint256 atPenalty,,,) = quoter.quoteBuyExactEth(0.01 ether, bob);
        uint256 snap = vm.snapshotState();
        vm.prank(bob);
        uint256 got = router.buyExactEth{value: 0.01 ether}(atPenalty, bob, block.timestamp + 1);
        assertEq(got, atPenalty, "the public can buy during the presale");
        assertTrue(hook.isTransferRestricted(bob), "marked for an hour");
        vm.revertToState(snap);

        vm.warp(start + 6 hours);
        assertFalse(hook.launchWindowOpen());
        assertEq(hook.buyFeeBps(bob), HarbourFeeLib.FLOOR_FEE_BPS, "normal on its own at 6 h");
        (uint256 atFloor,,,) = quoter.quoteBuyExactEth(0.01 ether, bob);
        assertApproxEqRel(atFloor, atPenalty * 97 / 10, 0.01e18, "9.7 times more captains at 3%");
    }

    function test_PresaleEndsAtFinalize() public {
        hook.finalizeLaunchFees();
        assertEq(hook.presaleRemaining(carol), 0);
        _buyExact(carol, 6);
        assertEq(hook.presaleBought(carol), 0);
    }
}

/// Early wallets (DECISIONS 16), with no contract code of their own: the hook's
/// floor list, frozen at launch, lets ten wallets buy 15 captains each at 3%
/// right after launch(), before the site opens to everyone.
contract EarlyWalletsTest is HarbourFixture {
    address internal holder = makeAddr("inkysquad holder");

    function _early(uint256 i) internal pure returns (address) {
        return address(uint160(0xEA4170 + i));
    }

    function _beforeLaunch() internal override {
        for (uint256 i; i < 10; ++i) {
            hook.setFloorAllowed(_early(i), true);
            vm.deal(_early(i), 1000 ether);
        }
        address[] memory a = new address[](1);
        uint256[] memory n = new uint256[](1);
        (a[0], n[0]) = (holder, 5);
        hook.setPresaleAllowances(a, n);
    }

    function test_TenWalletsBuyFifteenEachRightAfterLaunch() public {
        for (uint256 i; i < 10; ++i) {
            address w = _early(i);
            assertEq(hook.buyFeeBps(w), HarbourFeeLib.FLOOR_FEE_BPS);
            vm.prank(w);
            uint256 spent = router.buyExactCaptain{value: 100 ether}(15 * UNIT, w, block.timestamp);
            assertEq(w.balance, 1000 ether - spent, "the rest of the ETH comes back");
            uint256[] memory ids = captain.adriftOwned(w);
            assertEq(ids.length, 15);
            assertFalse(hook.isTransferRestricted(w), "not marked");
            vm.prank(w);
            captain.anchor(ids[0]);
        }
        // Everyone else is where decision 12 puts them.
        assertEq(hook.buyFeeBps(bob), HarbourFeeLib.LAUNCH_FEE_BPS);
        assertEq(hook.buyFeeBps(holder), HarbourFeeLib.FLOOR_FEE_BPS);
        assertEq(hook.presaleRemaining(holder), 5 * UNIT);
        vm.expectRevert(HarbourHook.AlreadyLaunched.selector);
        hook.setFloorAllowed(bob, true);
    }

    /// @dev What the floor list does not do, so nobody relies on it: no limit
    /// of 15, sells at 3% during the presale too, and it reserves nothing.
    function test_FloorListHasNoCapAndReservesNothing() public {
        address w = _early(0);
        vm.startPrank(w);
        router.buyExactCaptain{value: 100 ether}(16 * UNIT, w, block.timestamp);
        assertEq(hook.currentFeeBps(w), HarbourFeeLib.FLOOR_FEE_BPS, "sells at 3%");
        vm.stopPrank();
        vm.deal(holder, 100 ether);
        vm.prank(holder);
        router.buyExactCaptain{value: 100 ether}(5 * UNIT, holder, block.timestamp);
        assertEq(captain.balanceOf(holder), 5 * UNIT, "a holder can buy as soon as launch() is mined");
    }
}
