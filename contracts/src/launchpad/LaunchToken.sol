// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {FullMath} from "v4-core/libraries/FullMath.sol";
import {LaunchFees} from "./LaunchFees.sol";
import {ILaunchNFT, ILaunchRewards, ILaunchHook, IWETH} from "./ILaunch.sol";

/// @title LaunchToken
/// @notice The token half of a launchpad collection: 1 whole token = 1 NFT.
/// One small fixed copy per collection.
///
/// An NFT is either
///  - loose: appears with a whole token, disappears when that token leaves.
///    All loose NFTs look the same and earn nothing; or
///  - locked in: its token was burned. It has its own artwork and rarity,
///    earns a share of every trade, and can be turned back into a full token
///    for a fee in ETH.
///
/// There is no owner, mint, tax, pause, freeze or upgrade. The creator can
/// only hand over the right to receive their fee share.
///
/// @dev A locked-in NFT gets a number that has never been used and never will
/// be again. If numbers came back, someone could leave with a rare #5, get #5
/// back as a common one and accept an old offer made for the rare one.
contract LaunchToken {
    uint256 public constant UNIT = 1e18;
    /// @notice Loose NFTs are numbered 1..count, locked-in ones above this.
    uint256 public constant LOCKED_BASE = 1_000_000;
    /// @notice Leaving costs 3% of the token's price, never less than this.
    uint256 public constant MIN_EXIT_FEE = 0.0007 ether;
    uint8 public constant decimals = 18;

    address public immutable poolManager;
    address public immutable router;
    address public immutable hook;
    address public immutable weth;

    struct Init {
        string name;
        string symbol;
        string baseURI;
        address nft;
        address rewards;
        address creator;
        address locker;
        uint256 count;
        uint16 royaltyBps;
    }

    string public name;
    string public symbol;
    string public baseURI;

    ILaunchNFT public nft;
    ILaunchRewards private _rewards;
    address public locker;
    address public creator;
    address public pendingCreator;
    uint16 public royaltyBps;
    /// @notice NFTs in the collection; the supply can never exceed this many tokens.
    uint256 public count;

    uint256 public totalSupply;
    uint256 public totalLocked;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    mapping(uint256 => address) private _ownerOf;
    mapping(address => uint256[]) private _looseOwned;
    mapping(address => uint256[]) private _lockedOwned;
    mapping(uint256 => uint256) private _indexOf;

    uint256[] private _freeIds;
    uint256 private _lastLooseId;
    uint256 private _lastLockedId;

    bytes32 private constant LOCK_SLOT = keccak256("squid.launch.token.reentrancy");

    event Transfer(address indexed from, address indexed to, uint256 amount);
    event Approval(address indexed owner, address indexed spender, uint256 amount);
    event LockedIn(uint256 indexed id, address indexed owner, uint256 looseId);
    event Unlocked(uint256 indexed id, address indexed owner, uint256 fee);
    event CreatorTransferStarted(address indexed creator, address indexed pendingCreator);
    event CreatorTransferred(address indexed previousCreator, address indexed newCreator);

    error AlreadyInitialized();
    error ZeroAddress();
    error InvalidRecipient();
    error InsufficientBalance();
    error InsufficientFee();
    error NotNftOwner();
    error NotLoose();
    error NotLocked();
    error NotNft();
    error NotMinted();
    error NotCreator();
    error EthTransferFailed();
    error Reentrancy();

    modifier nonReentrant() {
        bytes32 slot = LOCK_SLOT;
        bool entered;
        assembly ("memory-safe") {
            entered := tload(slot)
        }
        if (entered) revert Reentrancy();
        assembly ("memory-safe") {
            tstore(slot, 1)
        }
        _;
        assembly ("memory-safe") {
            tstore(slot, 0)
        }
    }

    constructor(address poolManager_, address router_, address hook_, address weth_) {
        if (poolManager_ == address(0) || router_ == address(0) || hook_ == address(0) || weth_ == address(0)) {
            revert ZeroAddress();
        }
        poolManager = poolManager_;
        router = router_;
        hook = hook_;
        weth = weth_;
        count = 1; // the shared code itself can never be used
    }

    /// @dev The factory creates and initializes each copy in one transaction.
    /// The whole supply goes to the locker, which puts it in the pool.
    function initialize(Init calldata p) external {
        if (count != 0) revert AlreadyInitialized();
        if (
            p.count == 0 || p.nft == address(0) || p.rewards == address(0) || p.creator == address(0)
                || p.locker == address(0)
        ) revert ZeroAddress();
        name = p.name;
        symbol = p.symbol;
        baseURI = p.baseURI;
        nft = ILaunchNFT(p.nft);
        _rewards = ILaunchRewards(p.rewards);
        creator = p.creator;
        locker = p.locker;
        count = p.count;
        royaltyBps = p.royaltyBps;
        _lastLockedId = LOCKED_BASE;

        uint256 supply = p.count * UNIT;
        totalSupply = supply;
        balanceOf[p.locker] = supply;
        emit Transfer(address(0), p.locker, supply);
        emit CreatorTransferred(address(0), p.creator);
    }

    // ── creator's fee right ─────────────────────────────────────────

    function transferCreator(address newCreator) external {
        if (msg.sender != creator) revert NotCreator();
        pendingCreator = newCreator;
        emit CreatorTransferStarted(creator, newCreator);
    }

    function acceptCreator() external {
        if (msg.sender != pendingCreator) revert NotCreator();
        emit CreatorTransferred(creator, msg.sender);
        creator = msg.sender;
        pendingCreator = address(0);
    }

    // ── ERC-20 ──────────────────────────────────────────────────────

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _transfer(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) {
            allowance[from][msg.sender] = allowed - amount;
        }
        _transfer(from, to, amount);
        return true;
    }

    function _transfer(address from, address to, uint256 amount) internal {
        if (to == address(0) || to == address(this)) revert InvalidRecipient();
        uint256 fromBalance = balanceOf[from];
        if (fromBalance < amount) revert InsufficientBalance();
        unchecked {
            balanceOf[from] = fromBalance - amount;
            balanceOf[to] += amount;
        }
        emit Transfer(from, to, amount);
        _syncDown(from);
        _syncUp(to);
    }

    // ── lock in and leave ───────────────────────────────────────────

    /// @notice Burn the token behind a loose NFT. A new, numbered NFT replaces
    /// it, earns from now on, and gets its artwork from an outside random
    /// source shortly after. Send at least `rewards.drawFee()`; the rest is
    /// returned.
    function lockIn(uint256 looseId) external payable nonReentrant returns (uint256 id) {
        if (_ownerOf[looseId] != msg.sender) revert NotNftOwner();
        if (looseId > LOCKED_BASE) revert NotLoose();
        uint256 fee = _rewards.drawFee();
        if (msg.value < fee) revert InsufficientFee();

        balanceOf[msg.sender] -= UNIT;
        totalSupply -= UNIT;
        emit Transfer(msg.sender, address(0), UNIT);
        _burnLoose(msg.sender, looseId);

        id = ++_lastLockedId;
        ++totalLocked;
        _ownerOf[id] = msg.sender;
        _add(_lockedOwned[msg.sender], id);
        nft.emitTransfer(address(0), msg.sender, id);
        emit LockedIn(id, msg.sender, looseId);

        _rewards.onLock{value: fee}(id);
        _refund(msg.value - fee);
    }

    /// @notice Turn a locked-in NFT back into one full token. Costs `exitFee()`
    /// in ETH, shared like the trading fee; anything above it is returned.
    /// Rewards earned so far stay claimable.
    function unlock(uint256 id) external payable nonReentrant {
        if (_ownerOf[id] != msg.sender) revert NotNftOwner();
        if (id <= LOCKED_BASE) revert NotLocked();
        uint256 fee = exitFee();
        if (msg.value < fee) revert InsufficientFee();

        _rewards.onUnlock(id, msg.sender);
        _remove(_lockedOwned[msg.sender], id);
        delete _ownerOf[id];
        --totalLocked;
        nft.emitTransfer(msg.sender, address(0), id);
        emit Unlocked(id, msg.sender, fee);

        balanceOf[msg.sender] += UNIT;
        totalSupply += UNIT;
        emit Transfer(address(0), msg.sender, UNIT);
        _syncUp(msg.sender);

        (uint256 toHolders, uint256 toCreator, uint256 toSquid) = LaunchFees.split(fee);
        IWETH(weth).deposit{value: fee}();
        IWETH(weth).transfer(address(_rewards), toHolders);
        IWETH(weth).transfer(creator, toCreator);
        IWETH(weth).transfer(ILaunchHook(hook).treasury(), toSquid);
        _refund(msg.value - fee);
    }

    /// @notice 3% of one token's price in the pool, at least MIN_EXIT_FEE.
    /// Uses the price from the end of an earlier block, so it cannot be lowered
    /// by moving the price in the same block.
    function exitFee() public view returns (uint256 fee) {
        uint256 sqrtPrice = ILaunchHook(hook).priorSqrtPriceX96(address(this)); // tokens per WETH
        uint256 price = FullMath.mulDiv(FullMath.mulDiv(UNIT, 1 << 96, sqrtPrice), 1 << 96, sqrtPrice);
        fee = price * LaunchFees.FEE_BPS / LaunchFees.BPS;
        if (fee < MIN_EXIT_FEE) fee = MIN_EXIT_FEE;
    }

    // ── NFT views and transfers ─────────────────────────────────────

    function rewards() external view returns (address) {
        return address(_rewards);
    }

    function ownerOfId(uint256 id) external view returns (address) {
        return _ownerOf[id];
    }

    function nftBalanceOf(address account) external view returns (uint256) {
        return _looseOwned[account].length + _lockedOwned[account].length;
    }

    function looseOwned(address account) external view returns (uint256[] memory) {
        return _looseOwned[account];
    }

    function lockedOwned(address account) external view returns (uint256[] memory) {
        return _lockedOwned[account];
    }

    /// @notice Accounts that hold tokens without NFTs: the pool and our own
    /// contracts. Fixed for every collection.
    function isNftExempt(address account) public view returns (bool) {
        return account == poolManager || account == router || account == locker || account == address(_rewards)
            || account == hook;
    }

    function tokenURI(uint256 id) external view returns (string memory) {
        if (_ownerOf[id] == address(0)) revert NotMinted();
        uint256 artwork = id > LOCKED_BASE ? _rewards.artworkOf(id) : 0;
        return string.concat(baseURI, artwork == 0 ? "sealed" : _toString(artwork), ".json");
    }

    function contractURI() external view returns (string memory) {
        return string.concat(baseURI, "collection.json");
    }

    function mirrorTransfer(address from, address to, uint256 id) external {
        if (msg.sender != address(nft)) revert NotNft();
        if (_ownerOf[id] != from) revert NotNftOwner();
        if (to == address(0) || to == address(this) || isNftExempt(to)) revert InvalidRecipient();
        if (from == to) return;

        if (id > LOCKED_BASE) {
            _remove(_lockedOwned[from], id);
            _add(_lockedOwned[to], id);
            _ownerOf[id] = to;
            _rewards.onLockedTransfer(id, from);
            return;
        }

        // A loose NFT moves with its token. Both sides stay in step: `from`
        // had at least as many tokens as loose NFTs, and each loses one.
        balanceOf[from] -= UNIT;
        balanceOf[to] += UNIT;
        emit Transfer(from, to, UNIT);
        _remove(_looseOwned[from], id);
        _add(_looseOwned[to], id);
        _ownerOf[id] = to;
    }

    // ── keeping tokens and loose NFTs in step ───────────────────────

    function _syncDown(address account) internal {
        uint256 target = balanceOf[account] / UNIT;
        uint256[] storage ids = _looseOwned[account];
        while (ids.length > target) {
            _burnLoose(account, ids[ids.length - 1]);
        }
    }

    function _syncUp(address account) internal {
        if (isNftExempt(account)) return;
        uint256 target = balanceOf[account] / UNIT;
        uint256[] storage ids = _looseOwned[account];
        while (ids.length < target) {
            uint256 id;
            uint256 free = _freeIds.length;
            if (free == 0) {
                // Every earlier number is in use, and loose NFTs never exceed
                // whole tokens, so this stays within 1..count.
                id = ++_lastLooseId;
            } else {
                id = _freeIds[free - 1];
                _freeIds.pop();
            }
            _ownerOf[id] = account;
            _add(ids, id);
            nft.emitTransfer(address(0), account, id);
        }
    }

    function _burnLoose(address account, uint256 id) internal {
        _remove(_looseOwned[account], id);
        delete _ownerOf[id];
        _freeIds.push(id);
        nft.emitTransfer(account, address(0), id);
    }

    function _add(uint256[] storage ids, uint256 id) internal {
        _indexOf[id] = ids.length;
        ids.push(id);
    }

    function _remove(uint256[] storage ids, uint256 id) internal {
        uint256 index = _indexOf[id];
        uint256 lastId = ids[ids.length - 1];
        ids[index] = lastId;
        _indexOf[lastId] = index;
        ids.pop();
        delete _indexOf[id];
    }

    function _refund(uint256 amount) internal {
        if (amount == 0) return;
        (bool ok,) = msg.sender.call{value: amount}("");
        if (!ok) revert EthTransferFailed();
    }

    function _toString(uint256 value) internal pure returns (string memory) {
        uint256 length;
        for (uint256 v = value; v != 0; v /= 10) {
            ++length;
        }
        bytes memory buffer = new bytes(length);
        while (value != 0) {
            buffer[--length] = bytes1(uint8(48 + value % 10));
            value /= 10;
        }
        return string(buffer);
    }
}
