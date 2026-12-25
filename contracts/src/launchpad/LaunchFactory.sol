// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {TickMath} from "v4-core/libraries/TickMath.sol";
import {LaunchHook} from "./LaunchHook.sol";
import {LaunchLocker} from "./LaunchLocker.sol";
import {LaunchNFT} from "./LaunchNFT.sol";
import {LaunchRewards} from "./LaunchRewards.sol";
import {LaunchToken} from "./LaunchToken.sol";
import {IWETH} from "./ILaunch.sol";

/// @title LaunchFactory
/// @notice Creates a launchpad collection in one transaction: token, NFT,
/// rewards, pool, and the whole supply locked in that pool. The creator gets no
/// tokens; they buy like everyone else.
///
/// Launches are by application (owner, 2026-12-25): the owner approves one
/// wallet for one exact collection, and nothing else can be launched.
///
/// The factory has no power over a collection once it exists. Its owner can
/// only approve launches, pause NEW ones (24 hours at most, then a 7-day
/// wait), set the launch fee up to MAX_LAUNCH_FEE, and choose where Squid's
/// own share goes.
contract LaunchFactory {
    uint256 public constant MIN_COUNT = 100;
    uint256 public constant MAX_COUNT = 1_000;
    uint256 public constant MIN_START_PRICE = 0.0005 ether;
    uint256 public constant MAX_START_PRICE = 0.05 ether;
    uint256 public constant MAX_TIERS = 5;
    uint256 public constant MIN_WEIGHT = 10; // tenths: 1x
    uint256 public constant MAX_WEIGHT = 100; // 10x
    uint256 public constant MAX_ROYALTY_BPS = 500;
    uint256 public constant MAX_LAUNCH_FEE = 0.05 ether;
    uint256 public constant PAUSE_MAX = 24 hours;
    uint256 public constant PAUSE_COOLDOWN = 7 days;
    uint256 public constant APPROVAL_TIME = 30 days;

    address public immutable weth;
    IPoolManager public immutable poolManager;
    LaunchHook public immutable hook;
    LaunchLocker public immutable locker;
    address public immutable tokenCode;
    address public immutable nftCode;
    address public immutable rewardsCode;

    address public owner;
    address public pendingOwner;
    address public treasury;
    uint256 public launchFee;
    uint256 public pausedUntil;

    PoolKey[] private _stockKeys;
    mapping(bytes32 => bool) public reservedSymbol;
    /// @notice By launchId: the last second an approved launch can happen.
    /// 0 when never approved, cancelled or already launched.
    mapping(bytes32 => uint256) public approvedUntil;

    struct Params {
        string name;
        string symbol;
        /// ipfs://<folder>/ holding sealed.json, collection.json and 1.json …
        string baseURI;
        uint32[] tierCounts; // NFTs per tier; the first tier is artworks 1..tierCounts[0]
        uint32[] tierWeights; // in tenths: 10 = 1x
        uint256 startPrice; // ETH per NFT
        uint256 reward; // 0 = WETH, otherwise a stock from stocks()
        uint16 royaltyBps;
    }

    struct Collection {
        address token;
        address nft;
        address rewards;
        address creator; // at launch
        uint256 launchedAt;
    }

    Collection[] private _collections;

    event Launched(
        address indexed token,
        address indexed creator,
        address nft,
        address rewards,
        string name,
        string symbol,
        uint256 count,
        uint256 startPrice,
        address rewardAsset
    );
    event LaunchApproved(bytes32 indexed id, address indexed creator, uint256 until);
    event ApprovalCancelled(bytes32 indexed id);
    event LaunchFeeSet(uint256 fee);
    event TreasurySet(address treasury);
    event LaunchesPaused(uint256 until);
    event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    error NotOwner();
    error NotPendingOwner();
    error ZeroAddress();
    error LaunchFeeTooHigh();
    error WrongLaunchFee();
    error NotApproved();
    error Paused();
    error NotPaused();
    error PauseCooldown();
    error InvalidName();
    error InvalidSymbol();
    error ReservedSymbol();
    error InvalidBaseURI();
    error InvalidTiers();
    error InvalidStartPrice();
    error InvalidReward();
    error InvalidRoyalty();
    error InvalidStockKey();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(
        LaunchHook hook_,
        address tokenCode_,
        address nftCode_,
        address rewardsCode_,
        address owner_,
        address treasury_,
        uint256 launchFee_,
        PoolKey[] memory stockKeys_,
        string[] memory reserved
    ) {
        if (
            tokenCode_ == address(0) || nftCode_ == address(0) || rewardsCode_ == address(0) || owner_ == address(0)
                || treasury_ == address(0)
        ) revert ZeroAddress();
        if (launchFee_ > MAX_LAUNCH_FEE) revert LaunchFeeTooHigh();
        hook = hook_;
        weth = hook_.weth();
        poolManager = hook_.poolManager();
        locker = new LaunchLocker(address(poolManager));
        tokenCode = tokenCode_;
        nftCode = nftCode_;
        rewardsCode = rewardsCode_;
        owner = owner_;
        treasury = treasury_;
        launchFee = launchFee_;
        for (uint256 i; i < stockKeys_.length; ++i) {
            // Claims pay native ETH in and take the stock out.
            if (
                Currency.unwrap(stockKeys_[i].currency0) != address(0)
                    || Currency.unwrap(stockKeys_[i].currency1) == address(0)
            ) revert InvalidStockKey();
            _stockKeys.push(stockKeys_[i]);
        }
        for (uint256 i; i < reserved.length; ++i) {
            reservedSymbol[keccak256(bytes(reserved[i]))] = true;
        }
        emit OwnershipTransferred(address(0), owner_);
        emit TreasurySet(treasury_);
        emit LaunchFeeSet(launchFee_);
    }

    // ── launch ──────────────────────────────────────────────────────

    /// @notice Create the collection the owner approved for this wallet, with
    /// exactly those settings. Send exactly `launchFee`.
    function launch(Params calldata p) external payable returns (Collection memory c) {
        if (block.timestamp < pausedUntil) revert Paused();
        bytes32 id = launchId(msg.sender, p);
        if (block.timestamp > approvedUntil[id]) revert NotApproved();
        delete approvedUntil[id]; // one approval, one launch
        if (msg.value != launchFee) revert WrongLaunchFee();
        uint256 count = _check(p);

        c = Collection(_cloneToken(), Clones.clone(nftCode), Clones.clone(rewardsCode), msg.sender, block.timestamp);
        _collections.push(c);

        _initialize(p, c, count);
        _openPool(c, count, p.startPrice);

        if (msg.value != 0) {
            IWETH(weth).deposit{value: msg.value}();
            IWETH(weth).transfer(treasury, msg.value);
        }
    }

    function _initialize(Params calldata p, Collection memory c, uint256 count) internal {
        PoolKey memory stockKey;
        if (p.reward != 0) stockKey = _stockKeys[p.reward - 1];

        LaunchNFT(c.nft).initialize(c.token, p.royaltyBps != 0);
        LaunchRewards(payable(c.rewards)).initialize(c.token, c.nft, count, p.tierCounts, p.tierWeights, stockKey);
        LaunchToken(c.token).initialize(
            LaunchToken.Init({
                name: p.name,
                symbol: p.symbol,
                baseURI: p.baseURI,
                nft: c.nft,
                rewards: c.rewards,
                creator: c.creator,
                locker: address(locker),
                count: count,
                royaltyBps: p.royaltyBps
            })
        );
        emit Launched(
            c.token,
            c.creator,
            c.nft,
            c.rewards,
            p.name,
            p.symbol,
            count,
            p.startPrice,
            p.reward == 0 ? weth : Currency.unwrap(stockKey.currency1)
        );
    }

    function _openPool(Collection memory c, uint256 count, uint256 startPrice) internal {
        // In the first minutes: 1% of the collection per wallet (at least one
        // NFT, as a collection has at least 100).
        hook.register(c.token, c.rewards, count * 1e18 / 100);
        PoolKey memory key = hook.poolKey(c.token);
        int24 startTick = _startTick(startPrice);
        poolManager.initialize(key, TickMath.getSqrtPriceAtTick(startTick));
        locker.lock(key, startTick);
    }

    /// @dev Pools are always WETH / token, so the token must sort after WETH.
    /// On Ink about 3 addresses in 4 do.
    function _cloneToken() internal returns (address) {
        for (uint256 i;; ++i) {
            bytes32 salt = keccak256(abi.encode(_collections.length, i));
            if (Clones.predictDeterministicAddress(tokenCode, salt) > weth) {
                return Clones.cloneDeterministic(tokenCode, salt);
            }
        }
    }

    /// @dev Tick of `tokens per WETH`, rounded down to the pool's spacing, so
    /// the real start price is at most 0.6% above the one asked for.
    function _startTick(uint256 startPrice) internal pure returns (int24 tick) {
        uint256 sqrtPrice = Math.sqrt(Math.mulDiv(1e18, 1 << 192, startPrice));
        tick = TickMath.getTickAtSqrtPrice(uint160(sqrtPrice)) / 60 * 60;
    }

    function _check(Params calldata p) internal view returns (uint256 count) {
        _checkName(bytes(p.name));
        _checkSymbol(bytes(p.symbol));
        _checkBaseURI(bytes(p.baseURI));

        uint256 tiers = p.tierCounts.length;
        if (tiers == 0 || tiers > MAX_TIERS || p.tierWeights.length != tiers) revert InvalidTiers();
        for (uint256 i; i < tiers; ++i) {
            if (p.tierCounts[i] == 0 || p.tierWeights[i] < MIN_WEIGHT || p.tierWeights[i] > MAX_WEIGHT) {
                revert InvalidTiers();
            }
            count += p.tierCounts[i];
        }
        if (count < MIN_COUNT || count > MAX_COUNT) revert InvalidTiers();
        if (p.startPrice < MIN_START_PRICE || p.startPrice > MAX_START_PRICE) revert InvalidStartPrice();
        if (p.reward > _stockKeys.length) revert InvalidReward();
        if (p.royaltyBps > MAX_ROYALTY_BPS) revert InvalidRoyalty();
    }

    /// @dev Printable ASCII only, so no look-alike letters and no hidden
    /// characters; and none of the characters that matter in HTML or JSON.
    function _checkName(bytes calldata s) internal pure {
        if (s.length == 0 || s.length > 32 || s[0] == " " || s[s.length - 1] == " ") revert InvalidName();
        for (uint256 i; i < s.length; ++i) {
            bytes1 c = s[i];
            if (c < 0x20 || c > 0x7e || c == '"' || c == "\\" || c == "<" || c == ">" || c == "&" || c == "`") {
                revert InvalidName();
            }
        }
    }

    function _checkSymbol(bytes calldata s) internal view {
        if (s.length < 2 || s.length > 10) revert InvalidSymbol();
        for (uint256 i; i < s.length; ++i) {
            bytes1 c = s[i];
            if (!((c >= "A" && c <= "Z") || (c >= "0" && c <= "9"))) revert InvalidSymbol();
        }
        if (reservedSymbol[keccak256(s)]) revert ReservedSymbol();
    }

    /// @dev Only ipfs://…/ : an IPFS address is the fingerprint of its content,
    /// so the artwork cannot be changed later.
    function _checkBaseURI(bytes calldata s) internal pure {
        if (s.length < 40 || s.length > 128 || bytes7(s[:7]) != "ipfs://" || s[s.length - 1] != "/") {
            revert InvalidBaseURI();
        }
        for (uint256 i = 7; i < s.length; ++i) {
            bytes1 c = s[i];
            bool ok = (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9") || c == "/"
                || c == "-" || c == "_";
            if (!ok) revert InvalidBaseURI();
        }
    }

    // ── views ───────────────────────────────────────────────────────

    /// @notice What an approval covers: one wallet and every setting.
    function launchId(address creator, Params calldata p) public pure returns (bytes32) {
        return keccak256(abi.encode(creator, p));
    }

    function collectionCount() external view returns (uint256) {
        return _collections.length;
    }

    function collections(uint256 from, uint256 max) external view returns (Collection[] memory list) {
        uint256 length = _collections.length;
        if (from >= length) return list;
        uint256 size = length - from < max ? length - from : max;
        list = new Collection[](size);
        for (uint256 i; i < size; ++i) {
            list[i] = _collections[from + i];
        }
    }

    /// @notice Stocks a collection can pay; `reward` in Params is index + 1.
    function stocks() external view returns (address[] memory list) {
        list = new address[](_stockKeys.length);
        for (uint256 i; i < list.length; ++i) {
            list[i] = Currency.unwrap(_stockKeys[i].currency1);
        }
    }

    // ── owner ───────────────────────────────────────────────────────

    /// @notice Let `creator` launch exactly `p`, once, within APPROVAL_TIME.
    /// The settings are passed in full so the owner signs what they can read.
    function approveLaunch(address creator, Params calldata p) external onlyOwner returns (bytes32 id) {
        if (creator == address(0)) revert ZeroAddress();
        _check(p);
        id = launchId(creator, p);
        approvedUntil[id] = block.timestamp + APPROVAL_TIME;
        emit LaunchApproved(id, creator, approvedUntil[id]);
    }

    /// @notice Take an approval back before it is used.
    function cancelApproval(bytes32 id) external onlyOwner {
        if (approvedUntil[id] == 0) revert NotApproved();
        delete approvedUntil[id];
        emit ApprovalCancelled(id);
    }

    function setLaunchFee(uint256 fee) external onlyOwner {
        if (fee > MAX_LAUNCH_FEE) revert LaunchFeeTooHigh();
        launchFee = fee;
        emit LaunchFeeSet(fee);
    }

    /// @notice Where Squid's own 0.5% and the launch fees go.
    function setTreasury(address treasury_) external onlyOwner {
        if (treasury_ == address(0)) revert ZeroAddress();
        treasury = treasury_;
        emit TreasurySet(treasury_);
    }

    /// @notice Stops new launches only. Existing collections keep trading.
    function pauseLaunches() external onlyOwner {
        if (pausedUntil != 0 && block.timestamp < pausedUntil + PAUSE_COOLDOWN) revert PauseCooldown();
        pausedUntil = block.timestamp + PAUSE_MAX;
        emit LaunchesPaused(pausedUntil);
    }

    function resumeLaunches() external onlyOwner {
        if (block.timestamp >= pausedUntil) revert NotPaused();
        pausedUntil = block.timestamp;
        emit LaunchesPaused(block.timestamp);
    }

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
}
