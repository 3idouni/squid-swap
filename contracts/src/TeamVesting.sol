// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

interface ICaptainVesting {
    function launchedAt() external view returns (uint256);
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
}

/// @title TeamVesting
/// @notice Holds the team's CAPTAIN and releases it linearly over `duration`,
/// starting at launch. Anyone may call `release()`; the tokens can only go to
/// `beneficiary`. Before launch nothing is releasable.
/// @dev Decision 6 (2026-11-16): the team keeps at most 5% of captains, the 4
/// Legends plus 40 CAPTAIN vesting linearly over 30 days, no cliff. No owner,
/// nothing settable, no rescue. The deploy script marks this contract
/// ERC-721 exempt, so it holds plain CAPTAIN and draws no captain until the
/// beneficiary receives whole units. CAPTAIN sent here later vests on the
/// same schedule (the total is released + current balance).
contract TeamVesting {
    ICaptainVesting public immutable captain;
    address public immutable beneficiary;
    uint256 public immutable duration;
    uint256 public released;
    uint256 private _lock = 1;

    event Released(address indexed beneficiary, uint256 amount, uint256 totalReleased);

    error ZeroAddress();
    error ZeroDuration();
    error NothingToRelease();
    error TransferFailed();
    error Reentrancy();

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(address captain_, address beneficiary_, uint256 duration_) {
        if (captain_ == address(0) || beneficiary_ == address(0)) revert ZeroAddress();
        if (duration_ == 0) revert ZeroDuration();
        captain = ICaptainVesting(captain_);
        beneficiary = beneficiary_;
        duration = duration_;
    }

    /// @notice CAPTAIN vested by `timestamp`, released or not.
    function vestedAmount(uint256 timestamp) public view returns (uint256) {
        uint256 start = captain.launchedAt();
        if (start == 0 || timestamp <= start) return 0;
        uint256 total = captain.balanceOf(address(this)) + released;
        if (timestamp >= start + duration) return total;
        return (total * (timestamp - start)) / duration;
    }

    function releasable() public view returns (uint256) {
        return vestedAmount(block.timestamp) - released;
    }

    function release() external nonReentrant returns (uint256 amount) {
        amount = releasable();
        if (amount == 0) revert NothingToRelease();
        released += amount;
        if (!captain.transfer(beneficiary, amount)) revert TransferFailed();
        emit Released(beneficiary, amount, released);
    }
}
