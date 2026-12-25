// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @dev Stands in for a Safe: reports a threshold and forwards calls from
/// whoever deployed it. Enough for Captain404's multisig check.
contract MockSafe {
    uint256 public immutable threshold;
    address internal immutable operator;

    constructor(uint256 threshold_) {
        threshold = threshold_;
        operator = msg.sender;
    }

    function getThreshold() external view returns (uint256) {
        return threshold;
    }

    function exec(address target, bytes calldata data) external returns (bytes memory) {
        require(msg.sender == operator, "operator");
        (bool ok, bytes memory ret) = target.call(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 32), mload(ret))
            }
        }
        return ret;
    }
}
