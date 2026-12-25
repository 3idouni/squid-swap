// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPlunder} from "./interfaces/IPlunder.sol";

interface ICaptain404View {
    function ownerOfId(uint256 id) external view returns (address);
    function isAnchored(uint256 id) external view returns (bool);
}

interface IERC721Balance {
    function balanceOf(address owner) external view returns (uint256);
}

interface IERC20Plunder {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @title Plunder
/// @notice Fee rewards for anchored captains, paid in stock. Every regular
/// captain belongs to one stock fleet, fixed as a trait when the ranks are
/// drawn (`fleetOf`); fleetTokens[1..] are the stocks (wrapped xStocks).
/// At each tide the Tide hands over the plunder already bought in stock:
/// each fleet's share by its total rank weight, and the Legends' 17.5% as a
/// basket of every stock (12.5% to the three basket Legends, 5% to the gold
/// Legend). fleetTokens[0] is WETH, used only by the emergency tide (Tide:
/// no keeper tide for 7 days past due), so rewards are never stuck.
///
/// @dev Ported from QuotronReflectionsV2. Differences:
///  - the fleet is a trait (the reference's floor code), stocks only, and
///    Legends earn a basket of every fleet token (owner, 2026-12-15);
///  - each fleet keeps two MasterChef accumulators, stock and (emergency)
///    WETH; earned rewards settle into `owed[id][token]`;
///  - a claim pays each token separately and defers a stock whose transfer
///    fails (wrapped xStocks can pause or refuse sanctioned addresses), so
///    one token never blocks the others;
///  - no migrator / legacy credit; optional boost source; two-step ownership.
/// As in the reference: no retroactive rewards (debt = acc on anchor); only
/// the current owner of an anchored id can claim. The Tide opens no tide
/// while nothing is anchored, so there is no unowned pot.
contract Plunder is IPlunder {
    uint256 public constant BASKET_BPS = 1250;
    uint256 public constant GOLD_BPS = 500;
    uint256 public constant BOOST_NUM = 125;
    uint256 public constant BOOST_DEN = 100;
    uint256 internal constant ACC_SCALE = 1e18;

    uint8 public constant MAX_FLEETS = 8;
    uint8 public constant FLOOR_BASKET = 10;
    uint8 public constant FLOOR_GOLD = 11;
    uint256 public constant MAX_ID = 888;
    uint256 public constant BASKET_FIRST_ID = 885;
    uint256 public constant BASKET_LAST_ID = 887;
    uint256 public constant GOLD_ID = 888;

    address public owner;
    address public pendingOwner;
    address public tide;
    ICaptain404View public immutable captain;
    IERC721Balance public boostSource;
    bool public wiringSealed;
    /// @dev Inflow pauses are bounded like the token and hook pauses.
    uint256 public constant PAUSE_MAX = 24 hours;
    uint256 public constant PAUSE_COOLDOWN = 7 days;
    uint256 public inflowsPausedUntil;

    /// @notice fleetTokens[0] is WETH (emergency only); the others are the
    /// stock fleets' tokens.
    address[] public fleetTokens;
    bool public tokensSet;

    /// @dev packed: 0x80 set flag | floorCode (low nibble) | rankIdx << 4.
    mapping(uint256 => uint8) public packedAttr;
    uint256 public attrCount;
    bool public attributesSealed;
    uint16[4] public rankWeights = [100, 150, 250, 500];

    struct Fleet {
        uint256 accWeth;
        uint256 accStock;
        uint256 totalWeight;
    }

    Fleet[MAX_FLEETS] public fleets;
    /// @notice Sum of every fleet's weight.
    uint256 public totalWeight;

    struct Captain {
        uint128 weight;
        uint8 fleet;
        bool active;
        uint256 debtWeth;
        uint256 debtStock;
    }

    mapping(uint256 => Captain) public captains;
    /// @notice Settled, unclaimed rewards per id and token.
    mapping(uint256 => mapping(address => uint256)) public owed;

    /// @dev Legends' baskets, per token: the three basket Legends share
    /// basketAcc[token] equally; the gold Legend takes goldPot[token].
    mapping(address => uint256) public basketAcc;
    mapping(uint256 => mapping(address => uint256)) public basketClaimed;
    mapping(address => uint256) public goldPot;
    mapping(address => uint256) public goldClaimed;

    event FleetCredited(uint8 indexed fleet, address token, uint256 amount, uint256 fleetWeight);
    event LegendsCredited(address indexed token, uint256 toBasket, uint256 toGold);
    event Claimed(uint256 indexed id, address indexed to, address token, uint256 amount);
    event ClaimDeferred(uint256 indexed id, address indexed to, address token, uint256 amount);
    event Poked(uint256 indexed id, uint256 oldWeight, uint256 newWeight);
    event WiringSealed(address indexed tide, address indexed boostSource);
    event InflowsPaused(uint256 pausedUntil);
    event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    error NotOwner();
    error NotPendingOwner();
    error NotTide();
    error NotCaptain();
    error AlreadySet();
    error NotSealed();
    error AttributesSealed_();
    error InvalidAttribute();
    error NotAnchoredId();
    error NotIdOwner();
    error InflowsArePaused();
    error PauseCooldown();
    error NotPaused();
    error Reentrancy();
    error TokenTransferFailed();
    error ZeroAddress();
    error BadFleets();
    error EmptyFleet(uint8 fleet);

    uint256 private _lock = 1;

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(address captain_) {
        if (captain_ == address(0)) revert ZeroAddress();
        owner = msg.sender;
        emit OwnershipTransferred(address(0), msg.sender);
        captain = ICaptain404View(captain_);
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

    // ── one-time wiring ─────────────────────────────────────────────

    function setTide(address tide_) external onlyOwner {
        if (wiringSealed || tide != address(0)) revert AlreadySet();
        if (tide_ == address(0)) revert ZeroAddress();
        tide = tide_;
    }

    /// @notice tokens[0] = WETH, then one token per stock fleet (at least
    /// one). Set once.
    function setFleetTokens(address[] calldata tokens) external onlyOwner {
        if (wiringSealed || tokensSet) revert AlreadySet();
        if (tokens.length < 2 || tokens.length > MAX_FLEETS) revert BadFleets();
        for (uint256 i; i < tokens.length; ++i) {
            if (tokens[i] == address(0)) revert ZeroAddress();
            for (uint256 j; j < i; ++j) {
                if (tokens[j] == tokens[i]) revert BadFleets();
            }
            fleetTokens.push(tokens[i]);
        }
        tokensSet = true;
    }

    /// @notice Optional. An ERC-721 whose holders earn x1.25. Zero = none.
    function setBoostSource(address source) external onlyOwner {
        if (wiringSealed) revert AlreadySet();
        boostSource = IERC721Balance(source);
    }

    function sealWiring() external onlyOwner {
        if (wiringSealed) revert AlreadySet();
        if (tide == address(0) || !tokensSet) revert NotSealed();
        wiringSealed = true;
        emit WiringSealed(tide, address(boostSource));
    }

    /// @notice Bounded: expires after PAUSE_MAX, and the next one cannot start
    /// until PAUSE_COOLDOWN after this one ends. Claims are never paused.
    function pauseInflows() external onlyOwner {
        if (inflowsPausedUntil != 0 && block.timestamp < inflowsPausedUntil + PAUSE_COOLDOWN) revert PauseCooldown();
        inflowsPausedUntil = block.timestamp + PAUSE_MAX;
        emit InflowsPaused(inflowsPausedUntil);
    }

    function unpauseInflows() external onlyOwner {
        if (!inflowsPaused()) revert NotPaused();
        inflowsPausedUntil = block.timestamp;
        emit InflowsPaused(block.timestamp);
    }

    function inflowsPaused() public view returns (bool) {
        return inflowsPausedUntil > block.timestamp;
    }

    // ── immutable attributes ────────────────────────────────────────

    /// @dev A regular id's floor code is its stock fleet, 1..fleetCount-1.
    function setAttributes(uint16[] calldata ids, uint8[] calldata packed) external onlyOwner {
        if (attributesSealed) revert AttributesSealed_();
        if (!tokensSet) revert NotSealed();
        uint256 n = fleetTokens.length;
        require(ids.length == packed.length, "len");
        for (uint256 i; i < ids.length; ++i) {
            uint256 id = ids[i];
            uint8 value = packed[i];
            require(id >= 1 && id <= MAX_ID, "id");
            uint8 floorCode = value & 0x0f;
            uint8 rankIdx = (value >> 4) & 0x07;
            bool basketId = id >= BASKET_FIRST_ID && id <= BASKET_LAST_ID;
            if (
                value & 0x80 == 0 || rankIdx > 3 || (basketId && floorCode != FLOOR_BASKET)
                    || (id == GOLD_ID && floorCode != FLOOR_GOLD) || (id >= BASKET_FIRST_ID && rankIdx != 0)
                    || (id < BASKET_FIRST_ID && (floorCode == 0 || floorCode >= n))
            ) {
                revert InvalidAttribute();
            }
            if (packedAttr[id] == 0) ++attrCount;
            packedAttr[id] = value;
        }
    }

    function sealAttributes() external onlyOwner {
        require(attrCount == MAX_ID, "incomplete");
        attributesSealed = true;
    }

    function attributesOf(uint256 id) public view returns (uint8 floorCode, uint8 rankIdx) {
        uint8 packed = packedAttr[id];
        require(packed != 0, "unset");
        floorCode = packed & 0x0f;
        rankIdx = (packed >> 4) & 0x07;
    }

    function fleetCount() public view returns (uint256) {
        return fleetTokens.length;
    }

    function weth() public view returns (address) {
        return fleetTokens[0];
    }

    // ── inflows ─────────────────────────────────────────────────────

    /// @notice How a tide of `amount` WETH is split right now: the Legends'
    /// carve, then each stock fleet's share by its weight (rounding dust to
    /// the first fleet with weight). All zero while nothing is anchored.
    function previewSplit(uint256 amount) public view returns (uint256 toLegends, uint256[] memory shares) {
        uint256 n = fleetTokens.length;
        shares = new uint256[](n);
        uint256 total = totalWeight;
        if (total == 0) return (0, shares);
        toLegends = (amount * (BASKET_BPS + GOLD_BPS)) / 10_000;
        uint256 toFleets = amount - toLegends;
        uint256 given;
        uint256 first = n;
        for (uint256 f = 1; f < n; ++f) {
            uint256 w = fleets[f].totalWeight;
            if (w == 0) continue;
            if (first == n) first = f;
            shares[f] = (toFleets * w) / total;
            given += shares[f];
        }
        shares[first] += toFleets - given;
    }

    /// @notice Called by the sealed Tide with a tide's stock: `fleetStock[f]`
    /// for fleet f's captains and `legendStock[f]` for the Legends, both in
    /// fleet f's token. Index 0 (WETH) must be zero here.
    function notifyStock(uint256[] calldata fleetStock, uint256[] calldata legendStock) external nonReentrant {
        uint256 n = _checkInflow(fleetStock.length);
        require(legendStock.length == n && fleetStock[0] == 0 && legendStock[0] == 0, "input");
        for (uint256 f = 1; f < n; ++f) {
            uint256 total = fleetStock[f] + legendStock[f];
            if (total == 0) continue;
            address token = fleetTokens[f];
            _safeTransferFrom(token, msg.sender, address(this), total);
            _creditFleet(uint8(f), token, fleetStock[f]);
            _creditLegends(token, legendStock[f]);
        }
    }

    /// @notice The emergency tide (Tide: no keeper tide for 7 days past
    /// due): the same split, paid in WETH.
    function notifyWeth(uint256[] calldata fleetWeth, uint256 legendWeth) external nonReentrant {
        uint256 n = _checkInflow(fleetWeth.length);
        require(fleetWeth[0] == 0, "input");
        address wethToken = fleetTokens[0];
        uint256 total = legendWeth;
        for (uint256 f = 1; f < n; ++f) {
            total += fleetWeth[f];
        }
        _safeTransferFrom(wethToken, msg.sender, address(this), total);
        for (uint256 f = 1; f < n; ++f) {
            _creditFleet(uint8(f), wethToken, fleetWeth[f]);
        }
        _creditLegends(wethToken, legendWeth);
    }

    function _checkInflow(uint256 len) internal view returns (uint256 n) {
        if (msg.sender != tide) revert NotTide();
        if (!wiringSealed || !attributesSealed) revert NotSealed();
        if (inflowsPaused()) revert InflowsArePaused();
        n = fleetTokens.length;
        require(len == n, "input");
    }

    /// @dev Adds `amount` of `token` (WETH or fleet f's stock) to fleet f.
    function _creditFleet(uint8 f, address token, uint256 amount) internal {
        if (amount == 0) return;
        Fleet storage fleet = fleets[f];
        uint256 w = fleet.totalWeight;
        if (w == 0) revert EmptyFleet(f);
        if (token == fleetTokens[0]) fleet.accWeth += (amount * ACC_SCALE) / w;
        else fleet.accStock += (amount * ACC_SCALE) / w;
        emit FleetCredited(f, token, amount, w);
    }

    function _creditLegends(address token, uint256 amount) internal {
        if (amount == 0) return;
        uint256 toGold = (amount * GOLD_BPS) / (BASKET_BPS + GOLD_BPS);
        uint256 toBasket = amount - toGold;
        basketAcc[token] += toBasket;
        goldPot[token] += toGold;
        emit LegendsCredited(token, toBasket, toGold);
    }

    // ── Captain404 callbacks ────────────────────────────────────────

    function onAnchor(uint256 id, address owner_) external {
        if (msg.sender != address(captain)) revert NotCaptain();
        if (!wiringSealed || !attributesSealed) revert NotSealed();
        (uint8 floorCode, uint8 rankIdx) = attributesOf(id);
        if (floorCode >= FLOOR_BASKET) return;

        Fleet storage fleet = fleets[floorCode];
        uint256 weight = uint256(rankWeights[rankIdx]) * _boost(owner_) / BOOST_DEN;
        Captain storage c = captains[id];
        c.active = true;
        c.fleet = floorCode;
        c.weight = uint128(weight);
        c.debtWeth = fleet.accWeth;
        c.debtStock = fleet.accStock;
        fleet.totalWeight += weight;
        totalWeight += weight;
    }

    function onAnchoredTransfer(uint256 id, address, address to) external {
        if (msg.sender != address(captain)) revert NotCaptain();
        _reprice(id, to);
    }

    // ── fleets ──────────────────────────────────────────────────────

    /// @notice A regular captain's stock fleet (its trait, set before launch,
    /// anchored or not). 0 for a Legend, which earns a basket of every stock.
    function fleetOf(uint256 id) external view returns (uint8) {
        (uint8 floorCode,) = attributesOf(id);
        return floorCode >= FLOOR_BASKET ? 0 : floorCode;
    }

    // ── views + claims ──────────────────────────────────────────────

    function _boost(address account) internal view returns (uint256) {
        IERC721Balance source = boostSource;
        if (address(source) == address(0)) return BOOST_DEN;
        return source.balanceOf(account) > 0 ? BOOST_NUM : BOOST_DEN;
    }

    function weightOf(uint256 id) external view returns (uint256) {
        Captain storage c = captains[id];
        if (!c.active) return 0;
        (, uint8 rankIdx) = attributesOf(id);
        return uint256(rankWeights[rankIdx]) * _boost(captain.ownerOfId(id)) / BOOST_DEN;
    }

    /// @notice Everything a captain can claim, per fleet token (index 0 =
    /// WETH, from emergency tides only). Legends included.
    function pendingAll(uint256 id) public view returns (uint256[] memory amounts) {
        uint256 n = fleetTokens.length;
        amounts = new uint256[](n);
        (uint8 floorCode,) = attributesOf(id);
        if (floorCode >= FLOOR_BASKET) {
            for (uint256 f; f < n; ++f) {
                amounts[f] = floorCode == FLOOR_BASKET ? basketPending(id, fleetTokens[f]) : goldPending(fleetTokens[f]);
            }
            return amounts;
        }
        for (uint256 f; f < n; ++f) {
            amounts[f] = owed[id][fleetTokens[f]];
        }
        Captain storage c = captains[id];
        if (!c.active) return amounts;
        Fleet storage fleet = fleets[c.fleet];
        amounts[0] += (uint256(c.weight) * (fleet.accWeth - c.debtWeth)) / ACC_SCALE;
        amounts[c.fleet] += (uint256(c.weight) * (fleet.accStock - c.debtStock)) / ACC_SCALE;
    }

    /// @notice A regular captain's pending stock and its token (Legends and
    /// any emergency WETH: pendingAll).
    function pending(uint256 id) external view returns (uint256 amount, address token) {
        (uint8 floorCode,) = attributesOf(id);
        if (floorCode >= FLOOR_BASKET) return (0, fleetTokens[0]);
        token = fleetTokens[floorCode];
        amount = pendingAll(id)[floorCode];
    }

    function claim(uint256[] calldata ids) external nonReentrant {
        for (uint256 i; i < ids.length; ++i) {
            uint256 id = ids[i];
            if (!captain.isAnchored(id)) revert NotAnchoredId();
            address idOwner = captain.ownerOfId(id);
            if (idOwner != msg.sender) revert NotIdOwner();

            (uint8 floorCode,) = attributesOf(id);
            if (floorCode < FLOOR_BASKET) {
                _settle(id);
                _repriceStored(id, idOwner);
                _payOwed(id, idOwner);
            } else if (floorCode == FLOOR_BASKET) {
                _claimBasket(id, idOwner);
            } else {
                _claimGold(idOwner);
            }
        }
    }

    function _payOwed(uint256 id, address to) internal {
        uint256 n = fleetTokens.length;
        for (uint256 f; f < n; ++f) {
            address token = fleetTokens[f];
            uint256 amount = owed[id][token];
            if (amount == 0) continue;
            owed[id][token] = 0;
            if (!_payOrDefer(f, token, to, amount, id)) owed[id][token] = amount;
        }
    }

    function basketPending(uint256 id, address token) public view returns (uint256) {
        return basketAcc[token] / 3 - basketClaimed[id][token];
    }

    function goldPending(address token) public view returns (uint256) {
        return goldPot[token] - goldClaimed[token];
    }

    function _claimBasket(uint256 id, address to) internal {
        uint256 n = fleetTokens.length;
        for (uint256 f; f < n; ++f) {
            address token = fleetTokens[f];
            uint256 fresh = basketPending(id, token);
            if (fresh == 0) continue;
            basketClaimed[id][token] += fresh;
            if (!_payOrDefer(f, token, to, fresh, id)) basketClaimed[id][token] -= fresh;
        }
    }

    function _claimGold(address to) internal {
        uint256 n = fleetTokens.length;
        for (uint256 f; f < n; ++f) {
            address token = fleetTokens[f];
            uint256 fresh = goldPending(token);
            if (fresh == 0) continue;
            goldClaimed[token] += fresh;
            if (!_payOrDefer(f, token, to, fresh, GOLD_ID)) goldClaimed[token] -= fresh;
        }
    }

    /// @dev WETH must transfer; a stock that cannot move right now is left
    /// owed (returns false) so the other tokens still pay.
    function _payOrDefer(uint256 f, address token, address to, uint256 amount, uint256 id) internal returns (bool) {
        if (f == 0) {
            _safeTransfer(token, to, amount);
        } else if (!_tryTransfer(token, to, amount)) {
            emit ClaimDeferred(id, to, token, amount);
            return false;
        }
        emit Claimed(id, to, token, amount);
        return true;
    }

    // ── settlement + boost repricing ────────────────────────────────

    function poke(uint256 id) external {
        if (!captain.isAnchored(id)) revert NotAnchoredId();
        _reprice(id, captain.ownerOfId(id));
    }

    function _reprice(uint256 id, address currentOwner) internal {
        (uint8 floorCode,) = attributesOf(id);
        if (floorCode >= FLOOR_BASKET) return;
        _settle(id);
        _repriceStored(id, currentOwner);
    }

    /// @dev Moves everything accrued in the captain's fleet into `owed`.
    function _settle(uint256 id) internal {
        Captain storage c = captains[id];
        if (!c.active) return;
        Fleet storage fleet = fleets[c.fleet];
        uint256 w = c.weight;
        uint256 inWeth = (w * (fleet.accWeth - c.debtWeth)) / ACC_SCALE;
        uint256 inStock = (w * (fleet.accStock - c.debtStock)) / ACC_SCALE;
        c.debtWeth = fleet.accWeth;
        c.debtStock = fleet.accStock;
        if (inWeth != 0) owed[id][fleetTokens[0]] += inWeth;
        if (inStock != 0) owed[id][fleetTokens[c.fleet]] += inStock;
    }

    function _repriceStored(uint256 id, address currentOwner) internal {
        Captain storage c = captains[id];
        if (!c.active) return;
        (, uint8 rankIdx) = attributesOf(id);
        uint256 newWeight = uint256(rankWeights[rankIdx]) * _boost(currentOwner) / BOOST_DEN;
        uint256 oldWeight = c.weight;
        if (newWeight != oldWeight) {
            Fleet storage fleet = fleets[c.fleet];
            fleet.totalWeight = fleet.totalWeight - oldWeight + newWeight;
            totalWeight = totalWeight - oldWeight + newWeight;
            c.weight = uint128(newWeight);
            emit Poked(id, oldWeight, newWeight);
        }
    }

    // ── token helpers ───────────────────────────────────────────────

    function _tryTransfer(address token, address to, uint256 amount) internal returns (bool) {
        (bool ok, bytes memory data) = token.call(abi.encodeCall(IERC20Plunder.transfer, (to, amount)));
        return ok && (data.length == 0 || (data.length >= 32 && abi.decode(data, (bool)))) && token.code.length != 0;
    }

    function _safeTransfer(address token, address to, uint256 amount) internal {
        if (!_tryTransfer(token, to, amount)) revert TokenTransferFailed();
    }

    function _safeTransferFrom(address token, address from, address to, uint256 amount) internal {
        (bool ok, bytes memory data) = token.call(abi.encodeCall(IERC20Plunder.transferFrom, (from, to, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) {
            revert TokenTransferFailed();
        }
    }
}
