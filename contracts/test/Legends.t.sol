// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {HarbourFixture} from "./Harbour.t.sol";
import {MockStock} from "./mocks/MockStock.sol";

/// @notice Owner's decision 2026-12-03 (replaces decision 1): the three Basket
/// Legends (885..887) are in the random draw like any captain; only the Gold
/// Legend (888) exists from deployment, anchored and held by the team. A Basket
/// Legend's share builds up while nobody has it anchored, for whoever does.
contract LegendsTest is HarbourFixture {
    function test_OnlyTheGoldLegendExistsFromDeploy() public view {
        assertTrue(captain.isAnchored(888));
        assertEq(captain.ownerOfId(888), address(this));
        assertEq(mirror.ownerOf(888), address(this));
        assertFalse(captain.isIdAvailable(888), "not in the draw pool");
        for (uint256 id = 885; id <= 887; ++id) {
            assertFalse(captain.isAnchored(id));
            assertEq(captain.ownerOfId(id), address(0), "Basket Legends start unminted");
            assertTrue(captain.isIdAvailable(id), "Basket Legends wait in the draw pool");
        }
        assertEq(captain.totalAnchored(), 1);
        assertEq(captain.economicUnits(), 888 * UNIT, "887 tokens + 1 anchored");
    }

    function test_DrawPoolHoldsIdsOneTo887() public view {
        assertEq(captain.poolSize(), 887);
        assertTrue(captain.isIdAvailable(1));
        assertTrue(captain.isIdAvailable(887));
        assertFalse(captain.isIdAvailable(888));
    }

    /// @dev Buys until some buyer draws a Basket Legend; returns that buyer
    /// and the id. Never draws the Gold Legend.
    function _drawABasketLegend() internal returns (address finder, uint256 legend) {
        for (uint256 i; i < 12 && legend == 0; ++i) {
            address buyer = makeAddr(string.concat("legend-buyer-", vm.toString(i)));
            vm.deal(buyer, 100 ether);
            vm.prank(buyer);
            router.buyExactEth{value: 40 ether}(1, buyer, block.timestamp + 1);
            uint256[] memory ids = captain.adriftOwned(buyer);
            for (uint256 j; j < ids.length; ++j) {
                assertTrue(ids[j] != 888, "the Gold Legend is never drawn");
                if (legend == 0 && ids[j] >= 885 && ids[j] <= 887) (finder, legend) = (buyer, ids[j]);
            }
        }
        assertTrue(legend != 0, "a Basket Legend can be drawn");
    }

    function test_BuyersCanDrawABasketLegendButNeverTheGold() public {
        _pastLaunchFee();
        (address finder, uint256 legend) = _drawABasketLegend();
        assertEq(captain.ownerOfId(legend), finder);
        assertFalse(captain.isAnchored(legend), "drawn adrift, like any captain");
    }

    function test_BasketShareBuildsUpForWhoeverAnchorsIt() public {
        _pastLaunchFee();
        _buy(alice, 3 ether);
        uint256 first = captain.adriftOwned(alice)[0];
        if (first >= 885) first = captain.adriftOwned(alice)[1];
        vm.prank(alice);
        captain.anchor(first);
        _tide();
        uint256[] memory basketEach = new uint256[](fleetN);
        uint256[] memory gold = new uint256[](fleetN);
        for (uint256 f = 1; f < fleetN; ++f) {
            address t = plunder.fleetTokens(f);
            basketEach[f] = plunder.basketAcc(t) / 3;
            gold[f] = plunder.goldPot(t);
            assertGt(basketEach[f], 0);
            for (uint256 id = 885; id <= 887; ++id) {
                assertEq(plunder.basketPending(id, t), basketEach[f], "accrues before anyone holds it");
            }
        }

        (address finder, uint256 legend) = _drawABasketLegend();
        uint256[] memory ids = new uint256[](1);
        ids[0] = legend;

        // Adrift, it cannot claim yet.
        vm.prank(finder);
        vm.expectRevert();
        plunder.claim(ids);

        vm.prank(finder);
        captain.anchor(legend);
        vm.prank(finder);
        plunder.claim(ids);
        for (uint256 f = 1; f < fleetN; ++f) {
            assertEq(
                MockStock(plunder.fleetTokens(f)).balanceOf(finder),
                basketEach[f],
                "the finder claims the whole backlog"
            );
        }

        // The team still holds the Gold Legend and claims its basket.
        ids[0] = 888;
        plunder.claim(ids);
        for (uint256 f = 1; f < fleetN; ++f) {
            assertEq(MockStock(plunder.fleetTokens(f)).balanceOf(address(this)), gold[f]);
        }
    }
}
