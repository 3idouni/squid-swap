// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IHooks} from "v4-core/interfaces/IHooks.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {LPFeeLibrary} from "v4-core/libraries/LPFeeLibrary.sol";
import {TickMath} from "v4-core/libraries/TickMath.sol";

import {HarbourFixture} from "./Harbour.t.sol";
import {Captain404} from "../src/Captain404.sol";
import {HarbourHook} from "../src/HarbourHook.sol";
import {HarbourFeeLib} from "../src/HarbourFeeLib.sol";
import {Harbourmaster} from "../src/Harbourmaster.sol";
import {HookMiner} from "./utils/HookMiner.sol";

/// @notice Regression tests for the 2026-10-18 independent review. Each test
/// states the behaviour the contracts must have; they were written to fail
/// against the code as reviewed.
contract ReviewFindingsTest is HarbourFixture {
    address internal attacker = makeAddr("attacker");

    // ── #1 HIGH: the 90% mark must not outlive the launch window ─────

    function test_Finding1_MarkCannotBeRenewedPastTheLaunchWindow() public {
        vm.deal(attacker, 10 ether);
        // Inside the window the attacker gets marked by buying dust.
        vm.prank(attacker);
        router.buyExactEth{value: 1e12}(1, attacker, block.timestamp + 1);
        assertTrue(hook.isTransferRestricted(attacker));

        // Renew every 59 minutes until well past the deadline.
        uint256 end = captain.launchedAt() + HarbourFeeLib.LAUNCH_FEE_DEADLINE + 3 days;
        while (block.timestamp < end) {
            vm.warp(block.timestamp + 59 minutes);
            vm.prank(attacker);
            router.buyExactEth{value: 1e12}(1, attacker, block.timestamp + 1);
        }

        // After the window plus one cooldown nobody may be marked or pay 90%.
        vm.prank(attacker);
        router.buyExactEth{value: 1e12}(1, bob, block.timestamp + 1);
        assertFalse(hook.isTransferRestricted(bob), "victim marked days after the deadline");
        assertEq(hook.currentFeeBps(bob), 300, "victim pays 90% days after the deadline");
        assertEq(hook.currentFeeBps(keeper), 300, "keeper pays 90% days after the deadline");
    }

    // ── #2 MEDIUM: only the owner may initialize the registered pool ─

    function test_Finding2_StrangerCannotInitializeTheRegisteredPool() public {
        // A fresh, registered but not yet initialized pool.
        Captain404 c2 = new Captain404(bytes32(0));
        bytes memory args = abi.encode(address(pm), address(c2), address(weth), keeper, address(this));
        (, bytes32 salt) = HookMiner.find(address(this), 0x30CC, type(HarbourHook).creationCode, args);
        HarbourHook h2 = new HarbourHook{salt: salt}(address(pm), address(c2), address(weth), keeper, address(this));
        bool c0 = address(c2) < address(weth);
        PoolKey memory k2 = PoolKey({
            currency0: Currency.wrap(c0 ? address(c2) : address(weth)),
            currency1: Currency.wrap(c0 ? address(weth) : address(c2)),
            fee: LPFeeLibrary.DYNAMIC_FEE_FLAG,
            tickSpacing: 60,
            hooks: IHooks(address(h2))
        });
        Harbourmaster r2 = new Harbourmaster(address(pm), address(c2), address(weth), k2);
        h2.configureHarbourmaster(address(r2));
        h2.registerPool(k2);

        vm.prank(attacker);
        vm.expectRevert();
        pm.initialize(k2, TickMath.MAX_SQRT_PRICE - 1);

        pm.initialize(k2, TickMath.getSqrtPriceAtTick(0)); // the owner still can
    }

    // ── #6 LOW: a pause must not be chainable ────────────────────────

    function test_Finding6_PauseCannotBeChained() public {
        captain.pause();
        vm.warp(block.timestamp + captain.PAUSE_MAX() - 1);
        vm.expectRevert();
        captain.pause();
    }

    function test_Finding6_HookPauseCannotBeChained() public {
        hook.pause();
        vm.warp(block.timestamp + hook.PAUSE_MAX() - 1);
        vm.expectRevert();
        hook.pause();
    }

    function test_Finding6_CannotBanAProtocolCodehash() public {
        vm.expectRevert();
        captain.banVenueCodehash(address(router).codehash, true);
        vm.expectRevert();
        captain.banVenueCodehash(address(pm).codehash, true);
    }

    function test_Finding6_PauseWorksAgainAfterTheCooldown() public {
        captain.pause();
        captain.unpause();
        vm.warp(block.timestamp + captain.PAUSE_COOLDOWN());
        captain.pause();
        assertTrue(captain.paused());
    }

    function test_Finding6_PlunderInflowPauseIsBounded() public {
        plunder.pauseInflows();
        assertTrue(plunder.inflowsPaused());
        vm.expectRevert(bytes4(keccak256("PauseCooldown()")));
        plunder.pauseInflows();
        vm.warp(block.timestamp + plunder.PAUSE_MAX() + 1);
        assertFalse(plunder.inflowsPaused(), "expires on its own");
    }

    // ── #1 continued: inside the window marking still works (anti-snipe)

    function test_Finding1_MarksStillApplyInsideTheWindow() public {
        _buy(alice, 1 ether);
        assertTrue(hook.isTransferRestricted(alice));
        hook.finalizeLaunchFees();
        vm.warp(block.timestamp + 1 hours + 1);
        vm.prank(bob);
        router.buyExactEth{value: 1 ether}(1, bob, block.timestamp + 1);
        assertFalse(hook.isTransferRestricted(bob), "no marks once finalised");
    }

    // ── #3 MEDIUM: no insider first-tide capture ─────────────────────

    function test_Finding3_NoTideBeforeEveryBuyerCanAnchor() public {
        // The keeper trades at 3% from the first block and is never marked.
        vm.deal(keeper, 10 ether);
        vm.prank(keeper);
        router.buyExactEth{value: 2 ether}(1, keeper, block.timestamp + 1);
        uint256 id = captain.adriftOwned(keeper)[0];
        vm.prank(keeper);
        captain.anchor(id);

        // The public buys at 90% and is marked for an hour.
        _buy(alice, 20 ether);
        assertGt(hook.plunderPot(), MIN_TIDE);

        vm.expectRevert(bytes4(keccak256("TooEarlyAfterLaunch()")));
        _tide();
        vm.warp(captain.launchedAt() + FIRST_TIDE_DELAY - 1);
        vm.expectRevert(bytes4(keccak256("TooEarlyAfterLaunch()")));
        _tide();

        // By the time a tide may open, the public can anchor too.
        vm.warp(captain.launchedAt() + FIRST_TIDE_DELAY);
        assertFalse(hook.isTransferRestricted(alice));
        uint256 aliceId = captain.adriftOwned(alice)[0];
        vm.prank(alice);
        captain.anchor(aliceId);
        _tide();
        (uint256 keeperOwed,) = plunder.pending(id);
        (uint256 aliceOwed,) = plunder.pending(aliceId);
        assertGt(aliceOwed, 0, "the public shares the first tide");
        assertGt(keeperOwed, 0);
    }

    // ── #9 LOW: launch must require sealed ranks and a wired hook ─────

    function test_Finding9_LaunchRequiresSealedPlunderAndHook() public {
        Captain404 c2 = new Captain404(bytes32(0));
        HookSealsStub stub = new HookSealsStub();
        c2.setPlunder(address(new PlunderSealsStub()));
        c2.configurePoolRouting(address(pm), address(stub), address(0xBEEF));
        c2.configureBlacklistGuardian(guardian);
        c2.setRoyaltyReceiver(creator);

        vm.expectRevert(Captain404.LaunchPreconditions.selector);
        c2.launch(); // plunder not sealed, sinks not sealed
    }
}

contract PlunderSealsStub {
    function wiringSealed() external pure returns (bool) {
        return false;
    }

    function attributesSealed() external pure returns (bool) {
        return false;
    }
}

contract HookSealsStub {
    function sinksSealed() external pure returns (bool) {
        return false;
    }

    function poolRegistered() external pure returns (bool) {
        return false;
    }

    function isTransferRestricted(address) external pure returns (bool) {
        return false;
    }
}

contract ReviewFindingsTailTest is HarbourFixture {
    // ── #10 INFO: an anchored captain must not be sendable into a dead end

    function test_Finding10_AnchoredCaptainCannotBeSentToAnExemptAccount() public {
        _pastLaunchFee();
        _buy(alice, 2 ether);
        uint256 id = captain.adriftOwned(alice)[0];
        vm.prank(alice);
        captain.anchor(id);
        vm.prank(alice);
        vm.expectRevert(Captain404.ExemptRecipient.selector);
        mirror.transferFrom(alice, address(router), id);
    }

    function test_Finding10_QuoterRefusesWhileTheTokenIsPaused() public {
        _pastLaunchFee();
        captain.pause();
        vm.expectRevert();
        quoter.quoteBuyExactEth(1 ether, alice);
    }
}
