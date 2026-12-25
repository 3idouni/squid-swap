// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ICreatorTransferValidator} from "../CaptainMirror.sol";
import {ILaunchToken} from "./ILaunch.sol";

/// @title LaunchNFT
/// @notice ERC-721 face of a launchpad collection. One small fixed copy per
/// collection. No admin, no mint, no upgrade.
/// @dev From CaptainMirror, without freezing. The transfer validator (OpenSea's
/// registry) is fixed in the shared code and used only when the collection has
/// a royalty, and only for marketplaces: a holder moving their own NFT is never
/// checked.
contract LaunchNFT {
    address public immutable royaltyRegistry;

    ILaunchToken public base;
    bool public enforcesRoyalty;

    mapping(uint256 => address) public getApproved;
    mapping(address => mapping(address => bool)) public isApprovedForAll;

    event Transfer(address indexed from, address indexed to, uint256 indexed id);
    event Approval(address indexed owner, address indexed approved, uint256 indexed id);
    event ApprovalForAll(address indexed owner, address indexed operator, bool approved);
    event MetadataUpdate(uint256 id); // ERC-4906
    event TransferValidatorUpdated(address oldValidator, address newValidator);

    error AlreadyInitialized();
    error NotBase();
    error NotAuthorized();
    error UnsafeReceiver();
    error InvalidOperator();
    error ZeroAddress();
    error NotMinted();
    error WrongFrom();

    constructor(address royaltyRegistry_) {
        royaltyRegistry = royaltyRegistry_;
        base = ILaunchToken(address(1)); // the shared code itself can never be used
    }

    function initialize(address base_, bool enforcesRoyalty_) external {
        if (address(base) != address(0)) revert AlreadyInitialized();
        if (base_ == address(0)) revert ZeroAddress();
        base = ILaunchToken(base_);
        enforcesRoyalty = enforcesRoyalty_ && royaltyRegistry != address(0);
        if (enforcesRoyalty) emit TransferValidatorUpdated(address(0), royaltyRegistry);
    }

    function name() external view returns (string memory) {
        return base.name();
    }

    function symbol() external view returns (string memory) {
        return base.symbol();
    }

    /// @notice Always nobody. OpenSea's registry lets a collection's owner
    /// change its transfer rules, which would let a creator freeze every holder
    /// (test_fork_creatorCannotFreezeHolders).
    function owner() external pure returns (address) {
        return address(0);
    }

    function ownerOf(uint256 id) public view returns (address owner_) {
        owner_ = base.ownerOfId(id);
        if (owner_ == address(0)) revert NotMinted();
    }

    function balanceOf(address account) external view returns (uint256) {
        if (account == address(0)) revert ZeroAddress();
        return base.nftBalanceOf(account);
    }

    function tokenURI(uint256 id) external view returns (string memory) {
        return base.tokenURI(id);
    }

    function contractURI() external view returns (string memory) {
        return base.contractURI();
    }

    function royaltyInfo(uint256, uint256 salePrice) external view returns (address, uint256) {
        return (base.creator(), salePrice * base.royaltyBps() / 10_000);
    }

    function getTransferValidator() public view returns (address) {
        return enforcesRoyalty ? royaltyRegistry : address(0);
    }

    function getTransferValidationFunction() external pure returns (bytes4 functionSignature, bool isViewFunction) {
        return (ICreatorTransferValidator.validateTransfer.selector, true);
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == 0x01ffc9a7 // ERC-165
            || interfaceId == 0x80ac58cd // ERC-721
            || interfaceId == 0x5b5e139f // ERC-721 Metadata
            || interfaceId == 0x2a55205a // ERC-2981
            || interfaceId == 0x49064906 // ERC-4906
            || interfaceId == 0xad0d7f6c; // ICreatorToken
    }

    function approve(address spender, uint256 id) external {
        address owner_ = ownerOf(id);
        if (spender == owner_) revert InvalidOperator();
        if (msg.sender != owner_ && !isApprovedForAll[owner_][msg.sender]) revert NotAuthorized();
        getApproved[id] = spender;
        emit Approval(owner_, spender, id);
    }

    function setApprovalForAll(address operator, bool approved) external {
        if (operator == msg.sender) revert InvalidOperator();
        isApprovedForAll[msg.sender][operator] = approved;
        emit ApprovalForAll(msg.sender, operator, approved);
    }

    function transferFrom(address from, address to, uint256 id) public {
        if (to == address(0)) revert ZeroAddress();
        address owner_ = ownerOf(id);
        if (owner_ != from) revert WrongFrom();
        if (msg.sender != owner_ && msg.sender != getApproved[id] && !isApprovedForAll[owner_][msg.sender]) {
            revert NotAuthorized();
        }
        address validator = getTransferValidator();
        if (validator != address(0) && msg.sender != owner_) {
            ICreatorTransferValidator(validator).validateTransfer(msg.sender, from, to, id);
        }
        _clearApproval(owner_, id);
        base.mirrorTransfer(from, to, id);
        emit Transfer(from, to, id);
    }

    function safeTransferFrom(address from, address to, uint256 id) external {
        safeTransferFrom(from, to, id, "");
    }

    function safeTransferFrom(address from, address to, uint256 id, bytes memory data) public {
        transferFrom(from, to, id);
        if (to.code.length != 0) {
            (bool ok, bytes memory result) = to.call(abi.encodeWithSelector(0x150b7a02, msg.sender, from, id, data));
            if (!ok || result.length < 32 || bytes4(abi.decode(result, (bytes32))) != bytes4(0x150b7a02)) {
                revert UnsafeReceiver();
            }
        }
    }

    /// @dev Every mint or burn made by the token clears the approval, so an old
    /// approval can never reach an NFT's next holder.
    function emitTransfer(address from, address to, uint256 id) external {
        if (msg.sender != address(base)) revert NotBase();
        _clearApproval(from, id);
        emit Transfer(from, to, id);
    }

    /// @dev Tells marketplaces to refresh an NFT once its artwork is drawn.
    function emitMetadataUpdate(uint256 id) external {
        if (msg.sender != base.rewards()) revert NotBase();
        emit MetadataUpdate(id);
    }

    function _clearApproval(address owner_, uint256 id) internal {
        if (getApproved[id] != address(0)) {
            delete getApproved[id];
            if (owner_ != address(0)) emit Approval(owner_, address(0), id);
        }
    }
}
