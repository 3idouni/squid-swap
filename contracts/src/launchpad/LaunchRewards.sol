// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "v4-core/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {SwapParams} from "v4-core/types/PoolOperation.sol";
import {BalanceDelta, BalanceDeltaLibrary} from "v4-core/types/BalanceDelta.sol";
import {TickMath} from "v4-core/libraries/TickMath.sol";
import {ILaunchToken, ILaunchNFT, IEntropyV2, IWETH} from "./ILaunch.sol";

interface ILaunchTokenNft {
    function nft() external view returns (ILaunchNFT);
}

/// @title LaunchRewards
/// @notice One collection's rewards and rarity draws. One small fixed copy per
/// collection, so a problem in one can never reach another's money.
///
/// Rewards arrive as WETH from every trade, are paid out evenly over 24 hours,
/// and are shared between locked-in NFTs by rarity weight. A holder claims in
/// WETH, or in the collection's stock, bought inside the claim with the
/// holder's own minimum.
///
/// There is no admin and no way to withdraw other than a holder's claim.
///
/// @dev Draws. Each lock-in asks Pyth Entropy for a random number and joins a
/// queue. Artwork given back by a leaving holder joins the same queue. The
/// queue is processed strictly in order, so when a random number becomes
/// known, everything that decides its result is already fixed.
contract LaunchRewards is IUnlockCallback {
    using BalanceDeltaLibrary for BalanceDelta;

    uint256 public constant STREAM = 24 hours;
    /// @notice Rewards start flowing once this many NFTs are locked in...
    uint256 public constant MIN_LOCKED = 5;
    /// @notice ...or this long after launch, so they can never be stuck.
    uint256 public constant OPEN_AFTER = 7 days;
    /// @notice A draw that has not arrived after this long can be asked for
    /// again, and its holder may leave without it.
    uint256 public constant DRAW_TIMEOUT = 1 days;
    /// @notice Weights are in tenths: 10 = 1x. Used until an NFT is drawn.
    uint256 public constant BASE_WEIGHT = 10;
    uint32 public constant CALLBACK_GAS = 500_000;
    uint256 private constant STEP_GAS = 220_000;
    uint256 private constant PRECISION = 1e27;

    address public immutable weth;
    IEntropyV2 public immutable entropy;
    /// @notice The PoolManager holding the ETH/stock pools.
    IPoolManager public immutable stockPoolManager;

    enum Step {
        None,
        Draw,
        Return,
        Cancelled
    }

    struct Op {
        Step step;
        bool seeded;
        uint32 ref; // locked NFT number for a draw, artwork number for a return
        uint40 lastRequest;
        uint64 sequence;
        address provider;
        bytes32 seed;
    }

    struct Stake {
        uint32 weight;
        uint32 artwork; // 0 until drawn
        uint40 lockedAt;
        uint64 op;
        uint256 paid;
        uint256 accrued;
    }

    ILaunchToken public token;
    ILaunchNFT public nft;
    /// @notice The collection's stock pool; empty when it pays WETH.
    PoolKey public stockKey;
    uint256 public openAt;
    bool public opened;

    uint32[] private _tierEnds; // last artwork number of each tier
    uint32[] private _tierWeights;

    // Rewards
    uint256 public totalWeight;
    uint256 public lockedCount;
    uint256 public accounted; // WETH already streaming, or owed to holders
    uint256 public streamLeft;
    uint256 public streamEnd;
    uint256 public lastSync;
    uint256 public accPerWeight;
    mapping(uint256 => Stake) public stakes;
    mapping(address => uint256) public owed;

    // Draws
    mapping(uint256 => Op) public ops;
    uint256 public opHead;
    uint256 public opTail;
    mapping(address => mapping(uint64 => uint256)) private _opOf; // provider, sequence → op + 1
    uint256 public artworksLeft;
    mapping(uint256 => uint256) private _artworkSlot; // 0 = untouched, holds position + 1

    uint256 private _entered;

    event DrawRequested(uint256 indexed id, uint256 indexed op, uint64 sequence);
    event Drawn(uint256 indexed id, uint256 artwork, uint256 weight);
    event Opened();
    event Claimed(address indexed account, uint256 wethAmount, address asset, uint256 paidOut);

    error AlreadyInitialized();
    error NotToken();
    error NotEntropy();
    error NotNftOwner();
    error NotPoolManager();
    error DrawPending();
    error TooEarly();
    error NothingToRetry();
    error NothingToClaim();
    error NoStock();
    error MinOutRequired();
    error SlippageExceeded();
    error PartialFill();
    error InsufficientFee();
    error EthTransferFailed();
    error DirectEthRejected();
    error Reentrancy();
    error Quote(uint256 out);

    modifier onlyToken() {
        if (msg.sender != address(token)) revert NotToken();
        _;
    }

    modifier nonReentrant() {
        if (_entered == 1) revert Reentrancy();
        _entered = 1;
        _;
        _entered = 0;
    }

    constructor(address weth_, address entropy_, address stockPoolManager_) {
        weth = weth_;
        entropy = IEntropyV2(entropy_);
        stockPoolManager = IPoolManager(stockPoolManager_);
        token = ILaunchToken(address(1)); // the shared code itself can never be used
    }

    function initialize(
        address token_,
        address nft_,
        uint256 count,
        uint32[] calldata tierCounts,
        uint32[] calldata tierWeights,
        PoolKey calldata stockKey_
    ) external {
        if (address(token) != address(0)) revert AlreadyInitialized();
        token = ILaunchToken(token_);
        nft = ILaunchNFT(nft_);
        stockKey = stockKey_;
        artworksLeft = count;
        uint32 end;
        for (uint256 i; i < tierCounts.length; ++i) {
            end += tierCounts[i];
            _tierEnds.push(end);
            _tierWeights.push(tierWeights[i]);
        }
        openAt = block.timestamp + OPEN_AFTER;
        lastSync = block.timestamp;
        streamEnd = block.timestamp;
    }

    // ── views ───────────────────────────────────────────────────────

    /// @notice What a random draw costs right now, in ETH.
    function drawFee() public view returns (uint256) {
        return entropy.getFeeV2(entropy.getDefaultProvider(), CALLBACK_GAS);
    }

    /// @notice An NFT's artwork number; 0 while its draw is pending.
    function artworkOf(uint256 id) external view returns (uint256) {
        return stakes[id].artwork;
    }

    function tiers() external view returns (uint32[] memory ends, uint32[] memory weights) {
        return (_tierEnds, _tierWeights);
    }

    function weightOf(uint256 artwork) public view returns (uint256) {
        uint256 last = _tierEnds.length - 1;
        for (uint256 i; i < last; ++i) {
            if (artwork <= _tierEnds[i]) return _tierWeights[i];
        }
        return _tierWeights[last];
    }

    /// @notice WETH an account can claim now: what it is owed plus what the
    /// given locked-in NFTs have earned.
    function claimable(address account, uint256[] calldata ids) external view returns (uint256 amount) {
        (,,, uint256 acc,) = _preview();
        amount = owed[account];
        for (uint256 i; i < ids.length; ++i) {
            Stake storage s = stakes[ids[i]];
            amount += s.accrued + s.weight * (acc - s.paid) / PRECISION;
        }
    }

    // ── called by the token ─────────────────────────────────────────

    function onLock(uint256 id) external payable onlyToken {
        _sync();
        _process(3);
        uint256 op = opTail++;
        Stake storage s = stakes[id];
        s.weight = uint32(BASE_WEIGHT);
        s.lockedAt = uint40(block.timestamp);
        s.op = uint64(op);
        s.paid = accPerWeight;
        totalWeight += BASE_WEIGHT;
        ++lockedCount;
        _tryOpen();

        ops[op].step = Step.Draw;
        ops[op].ref = uint32(id);
        _request(op, msg.value);
    }

    function onUnlock(uint256 id, address owner) external onlyToken {
        _sync();
        _process(3);
        Stake storage s = stakes[id];
        if (s.artwork == 0) {
            // Normally drawn within seconds. If the random source is down, the
            // holder is not trapped: after a day the draw is cancelled.
            if (block.timestamp < s.lockedAt + DRAW_TIMEOUT) revert DrawPending();
            ops[s.op].step = Step.Cancelled;
        } else {
            uint256 op = opTail++;
            ops[op].step = Step.Return;
            ops[op].ref = s.artwork;
        }
        _accrue(s);
        owed[owner] += s.accrued;
        totalWeight -= s.weight;
        --lockedCount;
        delete stakes[id];
        _process(3);
    }

    /// @dev Rewards earned before a sale stay with the seller.
    function onLockedTransfer(uint256 id, address from) external onlyToken {
        _sync();
        Stake storage s = stakes[id];
        _accrue(s);
        owed[from] += s.accrued;
        s.accrued = 0;
    }

    // ── draws ───────────────────────────────────────────────────────

    /// @notice Called by Pyth Entropy with a random number.
    /// @dev Never reverts for a known request, and stores the number before
    /// doing anything else, so a draw cannot be lost to a failing callback.
    function _entropyCallback(uint64 sequence, address provider, bytes32 randomNumber) external {
        if (msg.sender != address(entropy)) revert NotEntropy();
        uint256 op = _opOf[provider][sequence];
        if (op == 0) return;
        delete _opOf[provider][sequence];
        Op storage o = ops[--op];
        // Ignore a number for a draw that was cancelled or asked for again.
        if (o.step != Step.Draw || o.seeded || o.sequence != sequence || o.provider != provider) return;
        o.seeded = true;
        o.seed = randomNumber;
        _sync();
        _process(type(uint256).max);
    }

    /// @notice Work through waiting draws. Anyone may call it; it normally has
    /// nothing to do.
    function processDraws(uint256 max) external nonReentrant {
        _sync();
        _process(max);
    }

    /// @notice Ask again for a draw that never arrived. Anyone may pay for it.
    function retryDraw(uint256 op) external payable nonReentrant {
        Op storage o = ops[op];
        if (o.step != Step.Draw || o.seeded) revert NothingToRetry();
        if (block.timestamp < o.lastRequest + DRAW_TIMEOUT) revert TooEarly();
        uint256 fee = drawFee();
        if (msg.value < fee) revert InsufficientFee();
        delete _opOf[o.provider][o.sequence];
        _request(op, fee);
        if (msg.value > fee) {
            (bool ok,) = msg.sender.call{value: msg.value - fee}("");
            if (!ok) revert EthTransferFailed();
        }
    }

    function _request(uint256 op, uint256 fee) internal {
        address provider = entropy.getDefaultProvider();
        uint64 sequence = entropy.requestV2{value: fee}(provider, CALLBACK_GAS);
        _opOf[provider][sequence] = op + 1;
        Op storage o = ops[op];
        o.lastRequest = uint40(block.timestamp);
        o.sequence = sequence;
        o.provider = provider;
        emit DrawRequested(o.ref, op, sequence);
    }

    /// @dev Strictly in order; stops at the first draw still waiting for its
    /// number. Callers must have called _sync() first.
    function _process(uint256 max) internal {
        uint256 head = opHead;
        uint256 tail = opTail;
        while (head < tail && max != 0 && gasleft() > STEP_GAS) {
            Op storage o = ops[head];
            if (o.step == Step.Draw) {
                if (!o.seeded) break;
                _draw(o.ref, uint256(o.seed));
            } else if (o.step == Step.Return) {
                _artworkSlot[artworksLeft++] = o.ref;
            }
            delete ops[head];
            ++head;
            --max;
        }
        opHead = head;
    }

    /// @dev Takes one of the remaining artworks. There is always one: at this
    /// point of the queue at most count - 1 other NFTs hold an artwork.
    function _draw(uint256 id, uint256 seed) internal {
        uint256 left = artworksLeft;
        uint256 position = seed % left;
        uint256 artwork = _artworkAt(position);
        uint256 last = left - 1;
        if (position != last) _artworkSlot[position] = _artworkAt(last);
        delete _artworkSlot[last];
        artworksLeft = last;

        Stake storage s = stakes[id];
        _accrue(s);
        uint256 weight = weightOf(artwork);
        totalWeight = totalWeight - s.weight + weight;
        s.weight = uint32(weight);
        s.artwork = uint32(artwork);
        emit Drawn(id, artwork, weight);
        nft.emitMetadataUpdate(id);
    }

    function _artworkAt(uint256 position) internal view returns (uint256) {
        uint256 value = _artworkSlot[position];
        return value == 0 ? position + 1 : value;
    }

    // ── claims ──────────────────────────────────────────────────────

    /// @notice Claim in the collection's stock, bought here and now.
    /// @param minOut The least stock you accept; take it from `quoteStock`.
    function claimStock(uint256[] calldata ids, uint256 minOut) external nonReentrant returns (uint256 out) {
        address stock = Currency.unwrap(stockKey.currency1);
        if (stock == address(0)) revert NoStock();
        if (minOut == 0) revert MinOutRequired();
        uint256 amount = _take(ids);
        IWETH(weth).withdraw(amount);
        out = abi.decode(stockPoolManager.unlock(abi.encode(amount, msg.sender)), (uint256));
        if (out < minOut) revert SlippageExceeded();
        emit Claimed(msg.sender, amount, stock, out);
    }

    /// @notice Claim in WETH. The normal claim of a WETH collection, and the
    /// way out of a stock collection when its stock cannot be bought.
    function claimWeth(uint256[] calldata ids) external nonReentrant returns (uint256 amount) {
        amount = _take(ids);
        IWETH(weth).transfer(msg.sender, amount);
        emit Claimed(msg.sender, amount, weth, amount);
    }

    function _take(uint256[] calldata ids) internal returns (uint256 amount) {
        _sync();
        amount = owed[msg.sender];
        owed[msg.sender] = 0;
        for (uint256 i; i < ids.length; ++i) {
            if (token.ownerOfId(ids[i]) != msg.sender) revert NotNftOwner();
            Stake storage s = stakes[ids[i]];
            _accrue(s);
            amount += s.accrued;
            s.accrued = 0;
        }
        if (amount == 0) revert NothingToClaim();
        accounted -= amount;
    }

    /// @notice How much stock `amount` of WETH buys now: the real swap, run and
    /// undone. Call it off-chain.
    function quoteStock(uint256 amount) external returns (uint256 out) {
        if (Currency.unwrap(stockKey.currency1) == address(0)) revert NoStock();
        try stockPoolManager.unlock(abi.encode(amount, address(0))) {}
        catch (bytes memory reason) {
            if (reason.length != 36 || bytes4(reason) != Quote.selector) {
                assembly ("memory-safe") {
                    revert(add(reason, 32), mload(reason))
                }
            }
            assembly ("memory-safe") {
                out := mload(add(reason, 36))
            }
        }
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(stockPoolManager)) revert NotPoolManager();
        (uint256 amount, address to) = abi.decode(data, (uint256, address));
        PoolKey memory key = stockKey;
        BalanceDelta delta = stockPoolManager.swap(
            key,
            SwapParams({zeroForOne: true, amountSpecified: -int256(amount), sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1}),
            ""
        );
        if (delta.amount0() != -int256(amount) || delta.amount1() <= 0) revert PartialFill();
        uint256 out = uint256(uint128(delta.amount1()));
        if (to == address(0)) revert Quote(out);
        stockPoolManager.sync(key.currency0);
        stockPoolManager.settle{value: amount}();
        stockPoolManager.take(key.currency1, to, out);
        return abi.encode(out);
    }

    // ── reward accounting ───────────────────────────────────────────

    /// @dev New WETH is noticed by balance, so trades never depend on this
    /// contract. It then streams out over 24 hours: locking in just before a
    /// big trade, or for one block, earns next to nothing.
    function _preview()
        internal
        view
        returns (uint256 newAccounted, uint256 left, uint256 end, uint256 acc, bool opening)
    {
        left = streamLeft;
        end = streamEnd;
        acc = accPerWeight;
        uint256 elapsed = block.timestamp - lastSync;
        opening = !opened && totalWeight != 0 && (lockedCount >= MIN_LOCKED || block.timestamp >= openAt);

        if (left != 0 && elapsed != 0) {
            if (opened && totalWeight != 0) {
                uint256 released = block.timestamp >= end ? left : left * elapsed / (end - lastSync);
                left -= released;
                acc += released * PRECISION / totalWeight;
            } else {
                end += elapsed; // nobody to pay: the clock stands still
            }
        }

        newAccounted = accounted;
        uint256 balance = IWETH(weth).balanceOf(address(this));
        if (balance > newAccounted) {
            uint256 inflow = balance - newAccounted;
            newAccounted = balance;
            // Average time left, by amount, so dust cannot push the end back.
            uint256 remaining = end > block.timestamp ? end - block.timestamp : 0;
            end = block.timestamp + (left * remaining + inflow * STREAM) / (left + inflow);
            left += inflow;
        }
    }

    function _sync() internal {
        bool opening;
        (accounted, streamLeft, streamEnd, accPerWeight, opening) = _preview();
        lastSync = block.timestamp;
        if (opening) {
            opened = true;
            emit Opened();
        }
    }

    function _tryOpen() internal {
        if (!opened && lockedCount >= MIN_LOCKED) {
            opened = true;
            emit Opened();
        }
    }

    function _accrue(Stake storage s) internal {
        uint256 acc = accPerWeight;
        s.accrued += s.weight * (acc - s.paid) / PRECISION;
        s.paid = acc;
    }

    receive() external payable {
        if (msg.sender != weth) revert DirectEthRejected();
    }
}
