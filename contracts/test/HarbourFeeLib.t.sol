// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {HarbourFeeLib} from "../src/HarbourFeeLib.sol";

/// @notice Fuzz properties of the fee policy and carve. HarbourFeeLib is
/// all-internal, so the test calls it directly (inlined).
contract HarbourFeeLibFuzzTest is Test {
    uint256 internal constant MAX_AMOUNT = 1e36; // far above any WETH supply

    // ── carve ───────────────────────────────────────────────────────

    function testFuzz_CarveSumsExactlyToFee(uint256 fee) public pure {
        fee = bound(fee, 0, MAX_AMOUNT);
        (uint256 p, uint256 lp, uint256 d, uint256 c) = HarbourFeeLib.carve(fee);
        assertEq(p + lp + d + c, fee, "no wei created or lost");
    }

    function testFuzz_CarvePartsAreFloorOfTheirShare(uint256 fee) public pure {
        fee = bound(fee, 0, MAX_AMOUNT);
        (uint256 p, uint256 lp, uint256 d, uint256 c) = HarbourFeeLib.carve(fee);
        assertEq(p, fee * 156 / 240, "plunder 156/240");
        assertEq(d, fee * 20 / 240, "donation 20/240");
        assertEq(c, fee * 24 / 240, "creator 24/240");
        // LP takes the remainder: its exact share plus at most 3 wei of dust.
        assertGe(lp, fee * 40 / 240, "lp at least 40/240");
        assertLe(lp, fee * 40 / 240 + 3, "lp dust at most 3 wei");
    }

    // ── fee from gross / net ────────────────────────────────────────

    function testFuzz_FeeFromGrossIsFloorAndNeverExceedsAmount(uint256 gross, uint256 bps) public pure {
        gross = bound(gross, 0, MAX_AMOUNT);
        bps = bound(bps, 0, 10_000);
        uint256 fee = HarbourFeeLib.feeFromGross(gross, bps);
        assertEq(fee, gross * bps / 10_000);
        assertLe(fee, gross);
    }

    /// @dev Exact-output: fee is added on top of the net pool input so that
    /// fee / (net + fee) >= bps, and it is the smallest such fee.
    function testFuzz_FeeFromNetIsSmallestFeeMeetingTheRate(uint256 net, uint256 bps) public pure {
        net = bound(net, 1, MAX_AMOUNT);
        bps = bound(bps, 1, 4_999); // the hook refuses exact-output at >= 50%
        uint256 fee = HarbourFeeLib.feeFromNet(net, bps);
        // fee * (BPS - bps) >= net * bps  <=>  fee / (net + fee) >= bps / BPS
        assertGe(fee * (10_000 - bps), net * bps, "rate met");
        if (fee > 0) {
            assertLt((fee - 1) * (10_000 - bps), net * bps, "and minimal");
        }
    }

    function testFuzz_FloorFeesAtThreePercent(uint256 net) public pure {
        net = bound(net, 1, MAX_AMOUNT);
        uint256 fee = HarbourFeeLib.feeFromNet(net, 300);
        // 300 / 9700 of net, rounded up.
        assertEq(fee, (net * 300 + 9_699) / 9_700);
    }

    // ── fee policy ──────────────────────────────────────────────────

    struct PolicyInput {
        address swapper;
        address keeper;
        bool finalized;
        uint64 launchedAt;
        uint64 markedUntil;
        uint64 nowTs;
        bool floorAllowed;
    }

    function _fee(PolicyInput memory i) internal pure returns (uint256) {
        return HarbourFeeLib.feeBps(
            i.swapper, i.keeper, i.finalized, i.launchedAt, i.markedUntil, i.nowTs, i.floorAllowed
        );
    }

    function testFuzz_PolicyOnlyEverReturnsFloorOrLaunch(PolicyInput memory i) public pure {
        uint256 f = _fee(i);
        assertTrue(f == 300 || f == 9_000);
    }

    function testFuzz_MarkOutranksEverything(PolicyInput memory i) public pure {
        vm.assume(i.markedUntil > i.nowTs);
        assertEq(_fee(i), 9_000, "marked pays 90% even as keeper, floor-allowed or after finalise");
    }

    function testFuzz_UnmarkedKeeperOrFloorAllowedPaysFloor(PolicyInput memory i) public pure {
        vm.assume(i.markedUntil <= i.nowTs);
        vm.assume(i.swapper == i.keeper || i.floorAllowed);
        assertEq(_fee(i), 300);
    }

    function testFuzz_FinalisedPaysFloorUnlessMarked(PolicyInput memory i) public pure {
        vm.assume(i.markedUntil <= i.nowTs);
        i.finalized = true;
        assertEq(_fee(i), 300);
    }

    /// @dev D-C: the public can never be held at 90% past the deadline.
    function testFuzz_DeadlineAutoFloors(PolicyInput memory i) public pure {
        vm.assume(i.markedUntil <= i.nowTs);
        vm.assume(i.launchedAt != 0);
        vm.assume(uint256(i.nowTs) >= uint256(i.launchedAt) + HarbourFeeLib.LAUNCH_FEE_DEADLINE);
        assertEq(_fee(i), 300);
    }

    function testFuzz_PublicPaysLaunchFeeInsideTheWindow(PolicyInput memory i) public pure {
        vm.assume(i.swapper != i.keeper);
        i.floorAllowed = false;
        i.finalized = false;
        vm.assume(i.launchedAt != 0);
        vm.assume(uint256(i.nowTs) < uint256(i.launchedAt) + HarbourFeeLib.LAUNCH_FEE_DEADLINE);
        vm.assume(i.markedUntil <= i.nowTs);
        assertEq(_fee(i), 9_000);
    }
}
