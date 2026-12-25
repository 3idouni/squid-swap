// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @dev Finds a CREATE2 salt whose resulting address carries exactly the
/// requested hook flags in its low 14 bits (HarbourHook asserts
/// `addr & 0x3FFF == 0x30CC`). `deployer` is the contract that will execute
/// `new HarbourHook{salt: salt}(...)` (in tests: the test contract; on-chain:
/// the CREATE2 deployer proxy 0x4e59b44847b379578588920cA78FbF26c0B4956C).
library HookMiner {
    uint160 internal constant FLAG_MASK = 0x3FFF;
    uint256 internal constant MAX_LOOP = 500_000;

    function find(address deployer, uint160 flags, bytes memory creationCode, bytes memory constructorArgs)
        internal
        pure
        returns (address hookAddress, bytes32 salt)
    {
        bytes32 initCodeHash = keccak256(abi.encodePacked(creationCode, constructorArgs));
        for (uint256 i; i < MAX_LOOP; ++i) {
            salt = bytes32(i);
            hookAddress = computeAddress(deployer, salt, initCodeHash);
            if (uint160(hookAddress) & FLAG_MASK == flags) return (hookAddress, salt);
        }
        revert("HookMiner: no salt found");
    }

    function computeAddress(address deployer, bytes32 salt, bytes32 initCodeHash) internal pure returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), deployer, salt, initCodeHash)))));
    }
}
