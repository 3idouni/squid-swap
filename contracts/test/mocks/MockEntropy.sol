// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

interface IEntropyConsumerLike {
    function _entropyCallback(uint64 sequence, address provider, bytes32 randomNumber) external;
}

/// @dev Stand-in for Pyth Entropy v2: numbers are delivered by the test, with
/// the same gas limit the request asked for.
contract MockEntropy {
    address public provider = address(0xBEEF);
    uint128 public fee = 0.000015 ether;
    bool public down;
    uint64 public next = 1;
    mapping(address => mapping(uint64 => address)) public requester;
    mapping(address => mapping(uint64 => uint32)) public gasLimits;

    function setProvider(address p, uint64 nextSequence) external {
        provider = p;
        next = nextSequence;
    }

    function setFee(uint128 f) external {
        fee = f;
    }

    function getDefaultProvider() external view returns (address) {
        return provider;
    }

    function getFeeV2(address, uint32) external view returns (uint128) {
        return fee;
    }

    function requestV2(address p, uint32 gasLimit) external payable returns (uint64 sequence) {
        require(msg.value == fee, "fee");
        sequence = next++;
        requester[p][sequence] = msg.sender;
        gasLimits[p][sequence] = gasLimit;
    }

    function deliver(address p, uint64 sequence, bytes32 number) public {
        address to = requester[p][sequence];
        require(to != address(0), "no request");
        delete requester[p][sequence];
        IEntropyConsumerLike(to)._entropyCallback{gas: gasLimits[p][sequence]}(sequence, p, number);
    }

    function deliver(uint64 sequence, bytes32 number) external {
        deliver(provider, sequence, number);
    }
}
