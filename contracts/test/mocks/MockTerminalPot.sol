// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

interface IERC20Pot {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @dev Mirrors the verified `QuotronWethTerminalPot.donate()` on Ink
/// (impl 0x3229e13feba7888cbbf47d022fa6dbaa725ab0cf): pulls WETH from
/// msg.sender, credits `donatedBy[msg.sender]`, emits Donated(from, …).
contract MockTerminalPot {
    address public immutable weth;
    uint256 public pot;
    uint256 public totalDonated;
    mapping(address => uint256) public donatedBy;

    event Donated(address indexed from, uint256 amount, uint256 potAfter);

    error ZeroAmount();

    constructor(address weth_) {
        weth = weth_;
    }

    function donate(uint256 amount) external {
        if (amount == 0) revert ZeroAmount();
        require(IERC20Pot(weth).transferFrom(msg.sender, address(this), amount), "pull");
        pot += amount;
        totalDonated += amount;
        donatedBy[msg.sender] += amount;
        emit Donated(msg.sender, amount, pot);
    }
}
