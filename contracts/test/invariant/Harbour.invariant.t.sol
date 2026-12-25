// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {HarbourFixture} from "../Harbour.t.sol";
import {HarbourHandler} from "./HarbourHandler.sol";

/// @notice Stateful invariants over the whole Harbour: the captain pool
/// shuffle, the economic cap, fee conservation, pot solvency and Plunder
/// solvency. The handler is the only fuzz target.
///
/// Runs at the floor fee (launch fees finalised in setUp) so every buyer can
/// trade immediately; the launch-window mark is covered by unit tests.
interface IERC20Balance {
    function balanceOf(address) external view returns (uint256);
}

contract HarbourInvariantTest is HarbourFixture {
    HarbourHandler internal handler;

    function setUp() public override {
        super.setUp();
        hook.finalizeLaunchFees();
        vm.warp(captain.launchedAt() + FIRST_TIDE_DELAY + 1);
        handler = new HarbourHandler(captain, hook, router, quoter, plunder, tide, weth);
        tide.setKeeper(address(handler));
        targetContract(address(handler));
    }

    // ── ERC-404 accounting ──────────────────────────────────────────

    /// @dev Burn-to-anchor never creates or destroys economic units.
    function invariant_EconomicCapIsExact() public view {
        assertEq(captain.totalSupply() + captain.totalAnchored() * UNIT, 888 * UNIT);
        assertEq(captain.economicUnits(), 888 * UNIT);
    }

    /// @dev Every id 1..4444 is in exactly one of: the pool, someone's
    /// adrift list, someone's anchored list. Only handler actors can hold
    /// drawn captains (the Basket Legends included); the deployer holds
    /// the Gold Legend, anchored from deploy (the PoolManager and router are exempt and hold none).
    function invariant_EveryIdInExactlyOnePlace() public view {
        uint256 adrift;
        uint256 anchored = captain.anchoredOwned(address(this)).length;
        for (uint256 i; i < 4; ++i) {
            address a = handler.actorAt(i);
            adrift += captain.adriftOwned(a).length;
            anchored += captain.anchoredOwned(a).length;
        }
        assertEq(anchored, captain.totalAnchored(), "anchored lists == totalAnchored");
        assertEq(captain.poolSize() + adrift + anchored, 888, "pool + adrift + anchored == 888");
        assertEq(captain.nftBalanceOf(address(this)), 1, "deployer holds exactly the Gold Legend");
        assertEq(captain.nftBalanceOf(address(pm)), 0);
        assertEq(captain.nftBalanceOf(address(router)), 0);
    }

    /// @dev For every non-exempt holder: one adrift captain per whole token,
    /// each owned id points back at its holder and is not in the pool.
    function invariant_PortfolioMatchesBalance() public view {
        for (uint256 i; i < 4; ++i) {
            address a = handler.actorAt(i);
            uint256[] memory adrift = captain.adriftOwned(a);
            assertEq(adrift.length, captain.balanceOf(a) / UNIT, "adrift == floor(balance)");
            uint256[] memory ids = captain.ownedIds(a);
            for (uint256 j; j < ids.length; ++j) {
                assertEq(captain.ownerOfId(ids[j]), a, "owner back-pointer");
                assertEq(mirror.ownerOf(ids[j]), a, "mirror agrees");
                assertFalse(captain.isIdAvailable(ids[j]), "owned id not in pool");
            }
        }
    }

    function invariant_AnchoredIsPermanent() public view {
        uint256[] memory ids = handler.anchoredIds();
        for (uint256 i; i < ids.length; ++i) {
            assertTrue(captain.isAnchored(ids[i]), "no un-anchor path");
            assertTrue(captain.ownerOfId(ids[i]) != address(0), "anchored never dissolves");
        }
    }

    // ── fee conservation and solvency ───────────────────────────────

    /// @dev Every wei of fee the quoter predicted is in exactly one place:
    /// the creator, a hook pot, Plunder (via tides) or Quotrons' pot (via
    /// donations). The LP vault is not driven by the handler.
    function invariant_FeesAreConserved() public view {
        uint256 accounted = weth.balanceOf(creator) + hook.plunderPot() + hook.lpPot() + hook.donationPot()
            + tide.totalTided() + tide.totalDonated();
        assertEq(accounted, handler.ghostFees());
        assertEq(weth.balanceOf(address(pot)), tide.totalDonated(), "donations reach the pot");
    }

    /// @dev The hook holds exactly its three pots, nothing more, nothing less.
    function invariant_HookHoldsExactlyItsPots() public view {
        assertEq(weth.balanceOf(address(hook)), hook.plunderPot() + hook.lpPot() + hook.donationPot());
    }

    /// @dev Plunder can always pay everything it owes, in every token, and
    /// holds exactly what tides brought in less what claims paid out.
    function invariant_PlunderIsSolvent() public view {
        uint256 n = plunder.fleetCount();
        uint256[] memory owed = new uint256[](n);
        uint256[] memory ids = handler.anchoredIds();
        for (uint256 i; i < ids.length; ++i) {
            if (ids[i] >= 885) continue; // a drawn Basket Legend: counted below
            uint256[] memory p = plunder.pendingAll(ids[i]);
            for (uint256 f; f < n; ++f) {
                owed[f] += p[f];
            }
        }
        for (uint256 id = 885; id <= 888; ++id) {
            uint256[] memory p = plunder.pendingAll(id);
            for (uint256 f; f < n; ++f) {
                owed[f] += p[f];
            }
        }
        for (uint256 f; f < n; ++f) {
            address t = plunder.fleetTokens(f);
            uint256 held = IERC20Balance(t).balanceOf(address(plunder));
            assertGe(held, owed[f], "plunder solvent");
            assertEq(held + handler.ghostClaimed(t), handler.ghostIn(t), "plunder in == held + paid out");
        }
        assertEq(owed[0], 0, "no WETH outside an emergency tide");
    }

    /// @dev The Tide holds exactly the WETH it carries to the next tide.
    function invariant_TideHoldsOnlyItsCarry() public view {
        assertEq(weth.balanceOf(address(tide)), tide.carried());
        assertEq(address(tide).balance, 0);
    }

    /// @dev The router is a pass-through: it never keeps tokens or ETH.
    function invariant_RouterHoldsNothing() public view {
        assertEq(captain.balanceOf(address(router)), 0);
        assertEq(weth.balanceOf(address(router)), 0);
        assertEq(address(router).balance, 0);
    }

    /// @dev The handler swallows reverts so the fuzzer keeps exploring. This
    /// proves every action path actually succeeds, so the invariants above
    /// are not passing over a handler that silently does nothing.
    function test_HandlerActionsAllSucceed() public {
        handler.buy(0, 3 ether);
        handler.buy(1, 3 ether);
        handler.sell(1, 0.5 ether);
        handler.transfer(0, 2, 1e18);
        handler.transferCaptain(2, 3, 0);
        handler.anchor(0, 0);
        handler.openTide();
        handler.donate();
        handler.claim(0);
        handler.poke(0);
        string[9] memory names =
            ["buy", "sell", "transfer", "transferCaptain", "anchor", "tide", "donate", "claim", "poke"];
        for (uint256 i; i < names.length; ++i) {
            assertGt(handler.calls(bytes32(bytes(names[i]))), 0, names[i]);
        }
        invariant_EveryIdInExactlyOnePlace();
        invariant_PortfolioMatchesBalance();
        invariant_FeesAreConserved();
        invariant_PlunderIsSolvent();
    }
}
