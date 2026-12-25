// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice Plunder engine callbacks + views the Captain404 core and the
/// frontend depend on. Implemented by Plunder. Ported from Quotrons'
/// IQuotronReflections (Robinhood Chain, verified source), names changed.
interface IPlunder {
    /// @dev Called by Captain404 when an id is anchored (burn done).
    function onAnchor(uint256 id, address owner) external;

    /// @dev Called by Captain404 when an ANCHORED id changes owner —
    /// checkpoints accrual and re-reads the new owner's boost.
    function onAnchoredTransfer(uint256 id, address from, address to) external;

    /// @notice Pending plunder for a captain, in its fleet's token.
    function pending(uint256 id) external view returns (uint256 amount, address token);

    /// @notice Claim plunder for owned anchored ids.
    function claim(uint256[] calldata ids) external;

    /// @notice Live weight (rank base x boost) for an anchored id.
    function weightOf(uint256 id) external view returns (uint256);

    /// @notice Re-price a stale boost. Callable by anyone.
    function poke(uint256 id) external;
}
