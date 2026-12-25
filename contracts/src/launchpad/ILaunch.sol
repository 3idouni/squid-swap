// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

interface IWETH {
    function deposit() external payable;
    function withdraw(uint256 amount) external;
    function transfer(address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

interface ILaunchToken {
    function creator() external view returns (address);
    function rewards() external view returns (address);
    function ownerOfId(uint256 id) external view returns (address);
    function nftBalanceOf(address account) external view returns (uint256);
    function tokenURI(uint256 id) external view returns (string memory);
    function contractURI() external view returns (string memory);
    function royaltyBps() external view returns (uint16);
    function name() external view returns (string memory);
    function symbol() external view returns (string memory);
    function mirrorTransfer(address from, address to, uint256 id) external;
}

interface ILaunchNFT {
    function emitTransfer(address from, address to, uint256 id) external;
    function emitMetadataUpdate(uint256 id) external;
}

interface ILaunchRewards {
    function drawFee() external view returns (uint256);
    function artworkOf(uint256 id) external view returns (uint256);
    function onLock(uint256 id) external payable;
    function onUnlock(uint256 id, address owner) external;
    function onLockedTransfer(uint256 id, address from) external;
}

interface ILaunchHook {
    function treasury() external view returns (address);
    function isLaunch(address token) external view returns (bool);
    function priorSqrtPriceX96(address token) external view returns (uint160);
}

interface ILaunchFactory {
    function treasury() external view returns (address);
}

/// @dev Pyth Entropy v2, the calls we use.
interface IEntropyV2 {
    function getDefaultProvider() external view returns (address);
    function getFeeV2(address provider, uint32 gasLimit) external view returns (uint128);
    function requestV2(address provider, uint32 gasLimit) external payable returns (uint64 sequenceNumber);
}
