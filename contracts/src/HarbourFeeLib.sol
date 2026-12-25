// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {FullMath} from "v4-core/libraries/FullMath.sol";

/// @title HarbourFeeLib
/// @notice Launch-phase fee policy and permanent floor-fee carve.
/// Ported from QuotronV2FeeLib with Squid's carve (D-D) and one addition
/// (D-C): the launch fee ends on its own after LAUNCH_FEE_DEADLINE.
///
/// Public accounts pay a true 90% fee until one-way finalization or the
/// deadline. The keeper and floor-allowed accounts always pay the 3% floor.
/// A recipient that actually received a 90%-fee buy stays at 90% for one
/// hour (the mark outranks keeper and floor-allowed status, as in the
/// reference).
library HarbourFeeLib {
    uint256 internal constant BPS = 10_000;
    uint256 internal constant FLOOR_FEE_BPS = 300;
    uint256 internal constant LAUNCH_FEE_BPS = 9_000;
    uint256 internal constant BUYER_COOLDOWN = 1 hours;
    /// @dev Also the length of the Inkysquad presale (owner, 2026-12-24: 1 h -> 6 h).
    uint256 internal constant LAUNCH_FEE_DEADLINE = 6 hours;

    // Parts per 240 of every fee. At the 3% floor these equal:
    // 1.9500% plunder, 0.5000% locked LP, 0.2500% Quotrons donation,
    // 0.3000% creator. (Owner, 2026-12-05: donation 0.45% -> 0.25%, the
    // 0.20% difference to anchored captains; was 140 / 40 / 36 / 24.)
    uint256 internal constant PLUNDER_PARTS = 156;
    uint256 internal constant DONATION_PARTS = 20;
    uint256 internal constant CREATOR_PARTS = 24;
    uint256 internal constant TOTAL_PARTS = 240;
    // LP = 240 - 156 - 20 - 24 = 40, taken as the remainder.

    function feeBps(
        address swapper,
        address keeper,
        bool launchFeesFinalized,
        uint256 launchedAt,
        uint256 markedUntil,
        uint256 nowTs,
        bool floorAllowed
    ) internal pure returns (uint256) {
        if (markedUntil > nowTs) return LAUNCH_FEE_BPS;
        if (swapper == keeper || floorAllowed) return FLOOR_FEE_BPS;
        if (launchFeesFinalized) return FLOOR_FEE_BPS;
        if (launchedAt != 0 && nowTs >= launchedAt + LAUNCH_FEE_DEADLINE) return FLOOR_FEE_BPS;
        return LAUNCH_FEE_BPS;
    }

    /// @notice Fee deducted from a gross WETH output or gross user budget.
    function feeFromGross(uint256 grossAmount, uint256 bps) internal pure returns (uint256) {
        return FullMath.mulDiv(grossAmount, bps, BPS);
    }

    /// @notice Fee added to a net WETH pool input.
    function feeFromNet(uint256 netAmount, uint256 bps) internal pure returns (uint256) {
        return FullMath.mulDivRoundingUp(netAmount, bps, BPS - bps);
    }

    function carve(uint256 fee)
        internal
        pure
        returns (uint256 toPlunder, uint256 toLp, uint256 toDonation, uint256 toCreator)
    {
        toPlunder = FullMath.mulDiv(fee, PLUNDER_PARTS, TOTAL_PARTS);
        toDonation = FullMath.mulDiv(fee, DONATION_PARTS, TOTAL_PARTS);
        toCreator = FullMath.mulDiv(fee, CREATOR_PARTS, TOTAL_PARTS);
        toLp = fee - toPlunder - toDonation - toCreator;
    }

    function launchFeeBps() internal pure returns (uint256) {
        return LAUNCH_FEE_BPS;
    }

    function buyerCooldown() internal pure returns (uint256) {
        return BUYER_COOLDOWN;
    }
}
