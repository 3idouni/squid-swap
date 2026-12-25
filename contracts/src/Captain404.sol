// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPlunder} from "./interfaces/IPlunder.sol";
import {CaptainMirror} from "./CaptainMirror.sol";

interface ILaunchTransferGuard {
    function isTransferRestricted(address account) external view returns (bool);
}

interface ILaunchSeals {
    function wiringSealed() external view returns (bool);
    function attributesSealed() external view returns (bool);
    function sinksSealed() external view returns (bool);
    function poolRegistered() external view returns (bool);
}

/// @title Captain404
/// @notice Kraked Captains: a capped ERC-404 core with burn-to-anchor,
/// bounded emergency pause, and immutable post-launch pool routing.
///
/// @dev Ported from Quotron404V2 (Robinhood Chain, Sourcify exact match,
/// MIT). Differences from the reference, all decided 2026-10-18:
///  - no migration roles or exact-id migration (Captains has no V1);
///  - no recovery admin and no admin transfers (nothing can move a holder's
///    tokens or captains);
///  - two-step ownership;
///  - pause is bounded: each pause lasts at most PAUSE_MAX;
///  - blacklist: a disclosed guardian may only ADD, the owner may remove;
///  - new freezes and venue bans are sealed at launch (lifting stays open).
/// Everything else (pool shuffle, draw, sync, anchor, routing lock, launch
/// gating, royalty) is the reference line for line.
contract Captain404 {
    string public constant name = "Kraked Captains";
    string public constant symbol = "CAPTAIN";
    uint8 public constant decimals = 18;
    uint256 public constant UNIT = 1e18;
    uint256 public constant MAX_ID = 888;
    /// @dev Ids 1..887 are drawn at random, the three Basket Legends
    /// (885..887) included: the public mints them like any captain (owner's
    /// decision 2026-12-03, replacing decision 1's "Legends out of the
    /// draw"). Only the Gold Legend (888) exists from deployment, anchored and
    /// held by the deployer for the team. Supply is 887 CAPTAIN + 1 anchored
    /// = 888.
    uint256 public constant DRAW_IDS = 887;
    uint256 public constant FIRST_LEGEND_ID = 885;
    uint256 public constant TEAM_LEGEND_ID = 888;
    uint256 public constant PAUSE_MAX = 24 hours;
    /// @dev A new pause may start only this long after the previous one ended.
    uint256 public constant PAUSE_COOLDOWN = 7 days;
    uint256 private constant REMOVED = type(uint256).max;

    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 amount);
    event Approval(address indexed owner, address indexed spender, uint256 amount);

    mapping(uint256 => address) internal _ownerOf;
    mapping(address => uint256[]) internal _adriftOwned;
    mapping(uint256 => uint256) internal _adriftIndex;
    mapping(address => uint256[]) internal _anchoredOwned;
    mapping(uint256 => uint256) internal _anchoredIndex;

    mapping(uint256 => bool) public isAnchored;
    uint256 public totalAnchored;
    mapping(address => bool) public erc721TransferExempt;

    /// @dev Lazy Fisher-Yates pool. Slot value 0 means id=(slot+1).
    uint256 public poolSize;
    mapping(uint256 => uint256) internal _poolSlot;
    /// @dev 0 means the id remains in its original slot, position+1 otherwise,
    /// REMOVED once assigned.
    mapping(uint256 => uint256) internal _poolPosition;
    uint256 internal _drawNonce;

    event Anchored(uint256 indexed id, address indexed owner);
    event CaptainMaterialized(uint256 indexed id, address indexed owner);
    event CaptainDissolved(uint256 indexed id, address indexed owner);

    address public owner;
    address public pendingOwner;
    CaptainMirror public immutable mirror;
    IPlunder public plunder;
    string public adriftBaseURI;
    string public anchoredBaseURI;
    bool public metadataFrozen;
    address public royaltyReceiver;
    uint96 public constant ROYALTY_BPS = 500;
    /// @dev Public commitment to the rank/legend assignment, set at deploy.
    bytes32 public immutable assignmentHash;

    bool public transfersLocked = true;
    uint256 public pausedUntil;
    uint256 public launchedAt;
    mapping(address => bool) public setupAllowed;
    uint256 public setupAllowedCount;

    address public blacklistGuardian;
    mapping(address => bool) public blacklisted;

    address public poolManager;
    address public harbourHook;
    address public harbourmaster;
    /// @dev Hook authorizations are direction- and amount-bound and may only
    /// be consumed in the transaction that created them. This prevents
    /// ERC-6909 claim settlement from banking permissions for a rogue pool.
    bytes32 private constant PM_SEND_AUTHORIZATION_SLOT = keccak256("squid.captain404.pool-manager.send.authorization");
    bytes32 private constant PM_RECEIVE_AUTHORIZATION_SLOT =
        keccak256("squid.captain404.pool-manager.receive.authorization");
    mapping(bytes32 => bool) public bannedVenueCodehash;

    event Launched(uint256 timestamp);
    event Paused(uint256 pausedUntil);
    event SetupAllowed(address indexed account, bool allowed);
    event BlacklistGuardianConfigured(address indexed guardian);
    event BlacklistUpdated(address indexed account, bool blacklisted, address indexed caller);
    event PoolRoutingConfigured(address indexed poolManager, address indexed hook, address indexed router);
    event VenueCodehashBanned(bytes32 indexed codehash, bool banned);
    event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    error NotOwner();
    error NotPendingOwner();
    error NotMirror();
    error NotBlacklistAuthority();
    error ZeroAddress();
    error NotCaptainOwner();
    error AlreadyAnchored();
    error MetadataIsFrozen();
    error InsufficientBalance();
    error TransfersAreLocked();
    error ContractPaused();
    error AlreadyLaunched();
    error UnauthorizedPoolSettlement();
    error BannedVenue();
    error NotHook();
    error NotRouter();
    error UnconsumedPoolAuthorization();
    error AlreadyConfigured();
    error ExemptRecipient();
    error PortfolioInvariant();
    error BlacklistedAccount();
    error ProtectedAccount();
    error LaunchTransferRestricted();
    error LaunchPreconditions();
    error PauseCooldown();
    error NotPaused();
    error SealedAtLaunch();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyMirror() {
        if (msg.sender != address(mirror)) revert NotMirror();
        _;
    }

    constructor(bytes32 assignmentHash_) {
        owner = msg.sender;
        emit OwnershipTransferred(address(0), msg.sender);
        assignmentHash = assignmentHash_;
        poolSize = DRAW_IDS;
        mirror = new CaptainMirror(address(this));

        erc721TransferExempt[msg.sender] = true;
        totalSupply = DRAW_IDS * UNIT;
        balanceOf[msg.sender] = totalSupply;
        emit Transfer(address(0), msg.sender, totalSupply);

        // The team's Gold Legend: anchored from the start, outside the draw pool.
        uint256[] storage held = _anchoredOwned[msg.sender];
        for (uint256 id = DRAW_IDS + 1; id <= MAX_ID; ++id) {
            isAnchored[id] = true;
            _ownerOf[id] = msg.sender;
            _anchoredIndex[id] = held.length;
            held.push(id);
            emit Anchored(id, msg.sender);
            mirror.emitTransfer(address(0), msg.sender, id);
        }
        totalAnchored = MAX_ID - DRAW_IDS;
    }

    // ── ownership (two-step) ────────────────────────────────────────

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner) revert NotPendingOwner();
        emit OwnershipTransferred(owner, msg.sender);
        owner = msg.sender;
        pendingOwner = address(0);
    }

    // ── pre-launch wiring / admin ───────────────────────────────────

    function setPlunder(address plunder_) external onlyOwner {
        if (!transfersLocked || address(plunder) != address(0)) revert AlreadyConfigured();
        if (plunder_ == address(0)) revert ZeroAddress();
        plunder = IPlunder(plunder_);
    }

    function configureBlacklistGuardian(address guardian) external onlyOwner {
        if (!transfersLocked || blacklistGuardian != address(0)) revert AlreadyConfigured();
        if (guardian == address(0)) revert ZeroAddress();
        blacklistGuardian = guardian;
        emit BlacklistGuardianConfigured(guardian);
    }

    /// @notice The guardian may only freeze. Only the owner may unfreeze, and
    /// only when the owner is a multisig (a contract reporting
    /// `getThreshold() >= 2`, as a Safe does), per plan decision D5.
    /// New freezes are sealed at launch (owner decision 2026-12-18): after
    /// `launch()` nobody can freeze a holder; the owner Safe can still lift a
    /// freeze set before launch.
    function setBlacklisted(address account, bool blocked) external {
        if (blacklistGuardian == address(0)) revert AlreadyConfigured();
        if (blocked && !transfersLocked) revert SealedAtLaunch();
        if (_isBlacklistProtected(account)) revert ProtectedAccount();
        if (msg.sender == blacklistGuardian) {
            if (!blocked) revert NotBlacklistAuthority();
        } else if (msg.sender != owner || !_isMultisig(msg.sender)) {
            revert NotBlacklistAuthority();
        }
        blacklisted[account] = blocked;
        emit BlacklistUpdated(account, blocked, msg.sender);
    }

    function setExempt(address account, bool exempt) external onlyOwner {
        if (!transfersLocked) revert AlreadyLaunched();
        if (account == address(0)) revert ZeroAddress();
        if (_adriftOwned[account].length != 0) revert PortfolioInvariant();
        erc721TransferExempt[account] = exempt;
    }

    function setSetupAllowed(address account, bool allowed) external onlyOwner {
        if (!transfersLocked) revert AlreadyLaunched();
        if (account == address(0)) revert ZeroAddress();
        bool current = setupAllowed[account];
        if (current == allowed) return;
        setupAllowed[account] = allowed;
        if (allowed) {
            ++setupAllowedCount;
        } else {
            --setupAllowedCount;
        }
        emit SetupAllowed(account, allowed);
    }

    function setBaseURIs(string calldata adrift_, string calldata anchored_) external onlyOwner {
        if (metadataFrozen) revert MetadataIsFrozen();
        adriftBaseURI = adrift_;
        anchoredBaseURI = anchored_;
    }

    function freezeMetadata() external onlyOwner {
        metadataFrozen = true;
    }

    function setRoyaltyReceiver(address receiver) external onlyOwner {
        if (!transfersLocked) revert AlreadyLaunched();
        if (receiver == address(0)) revert ZeroAddress();
        royaltyReceiver = receiver;
    }

    function configurePoolRouting(address manager, address hook_, address router_) external onlyOwner {
        if (!transfersLocked || poolManager != address(0)) revert AlreadyConfigured();
        if (manager == address(0) || hook_ == address(0) || router_ == address(0)) revert ZeroAddress();
        poolManager = manager;
        harbourHook = hook_;
        harbourmaster = router_;
        emit PoolRoutingConfigured(manager, hook_, router_);
    }

    /// @notice One-way. Every role must be wired and every seeding exemption
    /// cleared before transfers open.
    function launch() external onlyOwner {
        if (!transfersLocked) revert AlreadyLaunched();
        if (
            blacklistGuardian == address(0) || address(plunder) == address(0) || poolManager == address(0)
                || harbourHook == address(0) || harbourmaster == address(0) || royaltyReceiver == address(0)
                || setupAllowedCount != 0
        ) {
            revert LaunchPreconditions();
        }
        // Ranks must be sealed before anyone can draw a captain, and the hook
        // must be fully wired, or the owner could still change both after
        // seeing who drew what.
        if (
            !ILaunchSeals(address(plunder)).wiringSealed() || !ILaunchSeals(address(plunder)).attributesSealed()
                || !ILaunchSeals(harbourHook).sinksSealed() || !ILaunchSeals(harbourHook).poolRegistered()
        ) {
            revert LaunchPreconditions();
        }
        transfersLocked = false;
        launchedAt = block.timestamp;
        emit Launched(block.timestamp);
    }

    /// @notice Bounded emergency pause: expires after PAUSE_MAX on its own, and
    /// the next one cannot start until PAUSE_COOLDOWN after this one ends.
    function pause() external onlyOwner {
        if (pausedUntil != 0 && block.timestamp < pausedUntil + PAUSE_COOLDOWN) revert PauseCooldown();
        pausedUntil = block.timestamp + PAUSE_MAX;
        emit Paused(pausedUntil);
    }

    /// @notice Ends the pause early. The cooldown runs from now.
    function unpause() external onlyOwner {
        if (!paused()) revert NotPaused();
        pausedUntil = block.timestamp;
        emit Paused(block.timestamp);
    }

    function paused() public view returns (bool) {
        return pausedUntil > block.timestamp;
    }

    function isLaunched() external view returns (bool) {
        return !transfersLocked;
    }

    /// @notice Refuse a known non-v4 AMM's code. The Harbour's own contracts can
    /// never be banned, so this switch cannot be used to halt trading.
    /// New bans are sealed at launch (owner decision 2026-12-18): every Safe
    /// shares one proxy code, so a ban after launch could freeze every Safe
    /// holder. The owner can still lift a ban.
    function banVenueCodehash(bytes32 codehash, bool banned) external onlyOwner {
        if (banned && !transfersLocked) revert SealedAtLaunch();
        require(codehash != bytes32(0) && codehash != keccak256(""), "eoa hash");
        if (
            codehash == address(this).codehash || codehash == address(mirror).codehash
                || codehash == address(plunder).codehash || codehash == poolManager.codehash
                || codehash == harbourHook.codehash || codehash == harbourmaster.codehash
        ) {
            revert ProtectedAccount();
        }
        bannedVenueCodehash[codehash] = banned;
        emit VenueCodehashBanned(codehash, banned);
    }

    // ── protocol-owned pool routing ─────────────────────────────────

    function authorizePoolTransfer(int128 captainDelta) external {
        if (msg.sender != harbourHook) revert NotHook();
        if (captainDelta > 0) {
            uint256 authorized = _transientLoad(PM_SEND_AUTHORIZATION_SLOT);
            _transientStore(PM_SEND_AUTHORIZATION_SLOT, authorized + uint256(uint128(captainDelta)));
        } else if (captainDelta < 0) {
            uint256 authorized = _transientLoad(PM_RECEIVE_AUTHORIZATION_SLOT);
            _transientStore(PM_RECEIVE_AUTHORIZATION_SLOT, authorized + uint256(uint128(-captainDelta)));
        }
    }

    /// @notice Canonical-router end-of-callback assertion. Any nonzero value
    /// means a swap attempted claim settlement or otherwise failed to perform
    /// the exact ERC-20 settlement authorized by the registered hook.
    function assertPoolTransferAuthorizationConsumed() external view {
        if (msg.sender != harbourmaster) revert NotRouter();
        if (_transientLoad(PM_SEND_AUTHORIZATION_SLOT) != 0 || _transientLoad(PM_RECEIVE_AUTHORIZATION_SLOT) != 0) {
            revert UnconsumedPoolAuthorization();
        }
    }

    function _checkTransferAllowed(address from, address to, uint256 amount) internal {
        _requireNotBlacklisted(from);
        _requireNotBlacklisted(to);
        _requireNotBlacklisted(msg.sender);

        if (transfersLocked) {
            if (from == owner || to == owner || setupAllowed[from] || setupAllowed[to]) {
                return;
            }
            revert TransfersAreLocked();
        }

        if (paused() && !setupAllowed[from] && !setupAllowed[to]) {
            revert ContractPaused();
        }

        if (
            bannedVenueCodehash[from.codehash] || bannedVenueCodehash[to.codehash]
                || bannedVenueCodehash[msg.sender.codehash]
        ) {
            revert BannedVenue();
        }

        address manager = poolManager;
        if (from != manager && to != manager && ILaunchTransferGuard(harbourHook).isTransferRestricted(from)) {
            revert LaunchTransferRestricted();
        }
        if (from == manager) {
            if (setupAllowed[from] || setupAllowed[to]) return;
            uint256 authorized = _transientLoad(PM_SEND_AUTHORIZATION_SLOT);
            if (amount > authorized) revert UnauthorizedPoolSettlement();
            _transientStore(PM_SEND_AUTHORIZATION_SLOT, authorized - amount);
        } else if (to == manager) {
            if (setupAllowed[from] || setupAllowed[to]) return;
            if (msg.sender != harbourmaster) revert NotRouter();
            uint256 authorized = _transientLoad(PM_RECEIVE_AUTHORIZATION_SLOT);
            if (amount > authorized) revert UnauthorizedPoolSettlement();
            _transientStore(PM_RECEIVE_AUTHORIZATION_SLOT, authorized - amount);
        }
    }

    function _transientLoad(bytes32 slot) internal view returns (uint256 value) {
        assembly ("memory-safe") {
            value := tload(slot)
        }
    }

    function _transientStore(bytes32 slot, uint256 value) internal {
        assembly ("memory-safe") {
            tstore(slot, value)
        }
    }

    // ── ERC-20 surface ──────────────────────────────────────────────

    function approve(address spender, uint256 amount) external returns (bool) {
        _requireNotBlacklisted(msg.sender);
        _requireNotBlacklisted(spender);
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
            emit Approval(from, msg.sender, allowance[from][msg.sender]);
        }
        _transfer(from, to, amount);
        return true;
    }

    // ── captain views ───────────────────────────────────────────────

    function ownedIds(address account) external view returns (uint256[] memory ids) {
        uint256[] storage adrift = _adriftOwned[account];
        uint256[] storage anchored = _anchoredOwned[account];
        ids = new uint256[](adrift.length + anchored.length);
        for (uint256 i; i < adrift.length; ++i) {
            ids[i] = adrift[i];
        }
        for (uint256 i; i < anchored.length; ++i) {
            ids[adrift.length + i] = anchored[i];
        }
    }

    function adriftOwned(address account) external view returns (uint256[] memory) {
        return _adriftOwned[account];
    }

    function anchoredOwned(address account) external view returns (uint256[] memory) {
        return _anchoredOwned[account];
    }

    function ownerOfId(uint256 id) public view returns (address) {
        return _ownerOf[id];
    }

    function nftBalanceOf(address account) external view returns (uint256) {
        return _adriftOwned[account].length + _anchoredOwned[account].length;
    }

    function isIdAvailable(uint256 id) public view returns (bool) {
        if (id == 0 || id > DRAW_IDS || _poolPosition[id] == REMOVED) return false;
        uint256 position = _positionOf(id);
        return position < poolSize && _slotValue(position) == id;
    }

    function economicUnits() external view returns (uint256) {
        return totalSupply + totalAnchored * UNIT;
    }

    function tokenURI(uint256 id) external view returns (string memory) {
        require(_ownerOf[id] != address(0), "unminted");
        string memory base = isAnchored[id] ? anchoredBaseURI : adriftBaseURI;
        return string(abi.encodePacked(base, _toString(id), ".json"));
    }

    function royaltyInfo(uint256, uint256 salePrice) external view returns (address receiver, uint256 royaltyAmount) {
        receiver = royaltyReceiver;
        royaltyAmount = (salePrice * ROYALTY_BPS) / 10_000;
    }

    // ── anchor + mirror transfers ───────────────────────────────────

    /// @notice Drop anchor: burn the UNIT backing an adrift captain. The
    /// captain becomes permanent and starts earning plunder. One-way.
    function anchor(uint256 id) external {
        if (transfersLocked) revert TransfersAreLocked();
        if (paused()) revert ContractPaused();
        _requireNotBlacklisted(msg.sender);
        if (ILaunchTransferGuard(harbourHook).isTransferRestricted(msg.sender)) {
            revert LaunchTransferRestricted();
        }
        if (_ownerOf[id] != msg.sender) revert NotCaptainOwner();
        if (isAnchored[id]) revert AlreadyAnchored();
        if (balanceOf[msg.sender] < UNIT) revert InsufficientBalance();

        balanceOf[msg.sender] -= UNIT;
        totalSupply -= UNIT;
        emit Transfer(msg.sender, address(0), UNIT);

        _removeAdrift(msg.sender, id);
        isAnchored[id] = true;
        totalAnchored += 1;
        _anchoredIndex[id] = _anchoredOwned[msg.sender].length;
        _anchoredOwned[msg.sender].push(id);

        mirror.clearApproval(msg.sender, id);
        emit Anchored(id, msg.sender);
        plunder.onAnchor(id, msg.sender);
    }

    function mirrorTransfer(address from, address to, uint256 id) external onlyMirror {
        if (_ownerOf[id] != from) revert NotCaptainOwner();
        if (to == address(0)) revert ZeroAddress();
        _checkTransferAllowed(from, to, 0);

        if (isAnchored[id]) {
            // Exempt accounts (PoolManager, router, deployer) hold no captains;
            // an anchored one sent there would be stuck forever.
            if (erc721TransferExempt[to]) revert ExemptRecipient();
            _removeAnchored(from, id);
            _anchoredIndex[id] = _anchoredOwned[to].length;
            _anchoredOwned[to].push(id);
            _ownerOf[id] = to;
            plunder.onAnchoredTransfer(id, from, to);
            return;
        }

        if (erc721TransferExempt[to]) revert ExemptRecipient();
        if (balanceOf[from] < UNIT) revert InsufficientBalance();
        _requirePortfolioInvariant(from);
        _requirePortfolioInvariant(to);

        balanceOf[from] -= UNIT;
        balanceOf[to] += UNIT;
        emit Transfer(from, to, UNIT);

        _removeAdrift(from, id);
        _adriftIndex[id] = _adriftOwned[to].length;
        _adriftOwned[to].push(id);
        _ownerOf[id] = to;
    }

    // ── ERC-404 synchronization ─────────────────────────────────────

    function _transfer(address from, address to, uint256 amount) internal {
        if (to == address(0)) revert ZeroAddress();
        _checkTransferAllowed(from, to, amount);
        uint256 fromBalance = balanceOf[from];
        if (fromBalance < amount) revert InsufficientBalance();
        unchecked {
            balanceOf[from] = fromBalance - amount;
        }
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);

        if (!erc721TransferExempt[from]) _syncDown(from);
        if (!erc721TransferExempt[to]) _syncUp(to);
    }

    function _syncDown(address account) internal {
        uint256 target = balanceOf[account] / UNIT;
        uint256[] storage adrift = _adriftOwned[account];
        while (adrift.length > target) {
            uint256 id = adrift[adrift.length - 1];
            _removeAdrift(account, id);
            _ownerOf[id] = address(0);
            _returnToPool(id);
            emit CaptainDissolved(id, account);
            mirror.emitTransfer(account, address(0), id);
        }
    }

    function _syncUp(address account) internal {
        uint256 target = balanceOf[account] / UNIT;
        uint256[] storage adrift = _adriftOwned[account];
        while (adrift.length < target && poolSize > 0) {
            uint256 id = _draw(account);
            _adriftIndex[id] = adrift.length;
            adrift.push(id);
            _ownerOf[id] = account;
            emit CaptainMaterialized(id, account);
            mirror.emitTransfer(address(0), account, id);
        }
    }

    // ── exact-removable id pool ─────────────────────────────────────

    /// @dev Pseudorandom and predictable in-block, exactly like the
    /// reference. A contract recipient can simulate the draw. Disclosed.
    function _draw(address account) internal returns (uint256 id) {
        uint256 position = uint256(
            keccak256(abi.encodePacked(block.prevrandao, block.timestamp, block.number, account, ++_drawNonce))
        ) % poolSize;
        id = _slotValue(position);
        _removePoolPosition(position, id);
    }

    function _removePoolPosition(uint256 position, uint256 id) internal {
        uint256 lastPosition = poolSize - 1;
        uint256 lastId = _slotValue(lastPosition);

        if (position != lastPosition) {
            if (lastId == position + 1) {
                delete _poolSlot[position];
            } else {
                _poolSlot[position] = lastId;
            }
            _poolPosition[lastId] = position + 1;
        }

        delete _poolSlot[lastPosition];
        _poolPosition[id] = REMOVED;
        poolSize = lastPosition;
    }

    function _returnToPool(uint256 id) internal {
        if (_poolPosition[id] != REMOVED) revert PortfolioInvariant();
        uint256 position = poolSize;
        _poolSlot[position] = id;
        _poolPosition[id] = position + 1;
        poolSize = position + 1;
    }

    function _positionOf(uint256 id) internal view returns (uint256) {
        uint256 encoded = _poolPosition[id];
        if (encoded == REMOVED) revert PortfolioInvariant();
        return encoded == 0 ? id - 1 : encoded - 1;
    }

    function _slotValue(uint256 position) internal view returns (uint256) {
        uint256 value = _poolSlot[position];
        return value == 0 ? position + 1 : value;
    }

    // ── helpers ─────────────────────────────────────────────────────

    function _requirePortfolioInvariant(address account) internal view {
        if (erc721TransferExempt[account]) revert ExemptRecipient();
        if (_adriftOwned[account].length != balanceOf[account] / UNIT) {
            revert PortfolioInvariant();
        }
    }

    function isProtectedAccount(address account) external view returns (bool) {
        return _isBlacklistProtected(account);
    }

    /// @dev Same test the reference used for its recovery admin: a contract
    /// whose `getThreshold()` returns at least 2.
    function _isMultisig(address account) internal view returns (bool) {
        if (account.code.length == 0) return false;
        (bool ok, bytes memory result) = account.staticcall(abi.encodeWithSignature("getThreshold()"));
        return ok && result.length >= 32 && abi.decode(result, (uint256)) >= 2;
    }

    function _requireNotBlacklisted(address account) internal view {
        if (account != address(0) && blacklisted[account]) revert BlacklistedAccount();
    }

    function _isBlacklistProtected(address account) internal view returns (bool) {
        return account == address(0) || account == owner || account == blacklistGuardian || _isProtocolAccount(account);
    }

    function _isProtocolAccount(address account) internal view returns (bool) {
        return account == address(this) || account == address(mirror) || account == address(plunder)
            || account == poolManager || account == harbourHook || account == harbourmaster
            || account == royaltyReceiver;
    }

    function _removeAdrift(address account, uint256 id) internal {
        uint256[] storage ids = _adriftOwned[account];
        uint256 index = _adriftIndex[id];
        uint256 lastId = ids[ids.length - 1];
        ids[index] = lastId;
        _adriftIndex[lastId] = index;
        ids.pop();
        delete _adriftIndex[id];
    }

    function _removeAnchored(address account, uint256 id) internal {
        uint256[] storage ids = _anchoredOwned[account];
        uint256 index = _anchoredIndex[id];
        uint256 lastId = ids[ids.length - 1];
        ids[index] = lastId;
        _anchoredIndex[lastId] = index;
        ids.pop();
        delete _anchoredIndex[id];
    }

    function _toString(uint256 value) internal pure returns (string memory result) {
        if (value == 0) return "0";
        uint256 cursor = value;
        uint256 length;
        while (cursor != 0) {
            ++length;
            cursor /= 10;
        }
        bytes memory buffer = new bytes(length);
        while (value != 0) {
            --length;
            buffer[length] = bytes1(uint8(48 + (value % 10)));
            value /= 10;
        }
        result = string(buffer);
    }
}
