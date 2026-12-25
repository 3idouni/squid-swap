// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice The one fee rule of the launchpad: 3%, split 2% to locked-in
/// holders, 0.5% to the creator, 0.5% to Squid (owner decision 2026-12-22).
/// Constants, so no collection's fee can ever change.
library LaunchFees {
    uint256 internal constant BPS = 10_000;
    uint256 internal constant FEE_BPS = 300;

    /// @dev Rounding goes to the holders.
    function split(uint256 total) internal pure returns (uint256 holders, uint256 creator, uint256 squid) {
        creator = total / 6;
        squid = total / 6;
        holders = total - creator - squid;
    }
}
