// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "v4-core/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "v4-core/types/PoolId.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {SwapParams} from "v4-core/types/PoolOperation.sol";
import {BalanceDelta, BalanceDeltaLibrary} from "v4-core/types/BalanceDelta.sol";
import {TickMath} from "v4-core/libraries/TickMath.sol";
import {StateLibrary} from "v4-core/libraries/StateLibrary.sol";

import {ICreatorToken} from "../../src/CaptainMirror.sol";
import {LaunchFactory} from "../../src/launchpad/LaunchFactory.sol";
import {LaunchHook} from "../../src/launchpad/LaunchHook.sol";
import {LaunchLocker} from "../../src/launchpad/LaunchLocker.sol";
import {LaunchNFT} from "../../src/launchpad/LaunchNFT.sol";
import {LaunchRewards} from "../../src/launchpad/LaunchRewards.sol";
import {LaunchRouter} from "../../src/launchpad/LaunchRouter.sol";
import {LaunchToken} from "../../src/launchpad/LaunchToken.sol";
import {LaunchFixture} from "./LaunchFixture.sol";
import {MockWETH} from "../mocks/MockWETH.sol";

/// @dev Any other router: trades the pool directly, WETH held here.
contract OtherRouter is IUnlockCallback {
    using BalanceDeltaLibrary for BalanceDelta;

    IPoolManager internal immutable pm;

    constructor(IPoolManager pm_) {
        pm = pm_;
    }

    function swap(PoolKey calldata key, SwapParams calldata p, bytes calldata hookData)
        external
        returns (BalanceDelta d)
    {
        d = abi.decode(pm.unlock(abi.encode(key, p, hookData)), (BalanceDelta));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        (PoolKey memory key, SwapParams memory p, bytes memory hookData) = abi.decode(data, (PoolKey, SwapParams, bytes));
        BalanceDelta d = pm.swap(key, p, hookData);
        _settle(key.currency0, d.amount0());
        _settle(key.currency1, d.amount1());
        return abi.encode(d);
    }

    function _settle(Currency c, int128 amount) internal {
        if (amount < 0) {
            pm.sync(c);
            MockWETH(payable(Currency.unwrap(c))).transfer(address(pm), uint256(uint128(-amount)));
            pm.settle();
        } else if (amount > 0) {
            pm.take(c, address(this), uint256(uint128(amount)));
        }
    }
}

contract LaunchpadTest is LaunchFixture {
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;

    // ── creating ────────────────────────────────────────────────────

    function test_launchPutsEverythingInThePool() public {
        Set memory s = launch(params());
        assertGt(uint160(address(s.token)), uint160(WETH));
        assertEq(s.token.totalSupply(), 200 * UNIT);
        assertEq(s.token.balanceOf(creator), 0, "no free tokens");
        assertApproxEqAbs(s.token.balanceOf(address(pm)), 200 * UNIT, 1e6);
        assertEq(weth.balanceOf(treasury), FEE);
        assertEq(address(factory).balance, 0);
        assertEq(s.nft.owner(), address(0));
        assertEq(s.token.contractURI(), string.concat(ART, "collection.json"));
        // The first NFT costs the start price plus 3%, plus a little for moving the price.
        (uint256 ethIn,) = quoter.quoteBuyExactTokens(address(s.token), UNIT);
        assertGe(ethIn, 0.002 ether);
        assertLe(ethIn, 0.0021 ether);
    }

    function test_everyLimitIsEnforced() public {
        LaunchFactory.Params memory p;
        p = params(); p.name = ""; _refused(p, LaunchFactory.InvalidName.selector);
        p = params(); p.name = "Bad\"Name"; _refused(p, LaunchFactory.InvalidName.selector);
        p = params(); p.name = unicode"Ꮪquid"; _refused(p, LaunchFactory.InvalidName.selector);
        p = params(); p.name = "123456789012345678901234567890123"; _refused(p, LaunchFactory.InvalidName.selector);
        p = params(); p.symbol = "sail"; _refused(p, LaunchFactory.InvalidSymbol.selector);
        p = params(); p.symbol = "A"; _refused(p, LaunchFactory.InvalidSymbol.selector);
        p = params(); p.symbol = "TRIDENT"; _refused(p, LaunchFactory.ReservedSymbol.selector);
        p = params(); p.baseURI = "https://example.com/a-long-enough-address-here/art/"; _refused(p, LaunchFactory.InvalidBaseURI.selector);
        p = params(); p.baseURI = "ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi"; _refused(p, LaunchFactory.InvalidBaseURI.selector);
        p = params(); p.tierCounts[2] = 49; _refused(p, LaunchFactory.InvalidTiers.selector); // 99
        p = params(); p.tierCounts[2] = 951; _refused(p, LaunchFactory.InvalidTiers.selector); // 1001
        p = params(); p.tierCounts[1] = 0; _refused(p, LaunchFactory.InvalidTiers.selector);
        p = params(); p.tierWeights[0] = 101; _refused(p, LaunchFactory.InvalidTiers.selector);
        p = params(); p.tierWeights[2] = 9; _refused(p, LaunchFactory.InvalidTiers.selector);
        p = params(); p.tierWeights = new uint32[](2); _refused(p, LaunchFactory.InvalidTiers.selector);
        p = params(); p.startPrice = 0.00049 ether; _refused(p, LaunchFactory.InvalidStartPrice.selector);
        p = params(); p.startPrice = 0.051 ether; _refused(p, LaunchFactory.InvalidStartPrice.selector);
        p = params(); p.reward = 2; _refused(p, LaunchFactory.InvalidReward.selector);
        p = params(); p.royaltyBps = 501; _refused(p, LaunchFactory.InvalidRoyalty.selector);
        approve(address(this), params());
        vm.expectRevert(LaunchFactory.WrongLaunchFee.selector);
        factory.launch{value: FEE - 1}(params());
        vm.expectRevert(LaunchFactory.WrongLaunchFee.selector);
        factory.launch{value: FEE + 1}(params());
    }

    /// @dev Refused when the owner approves it, so it can never be launched.
    function _refused(LaunchFactory.Params memory p, bytes4 why) internal {
        vm.prank(admin);
        vm.expectRevert(why);
        factory.approveLaunch(creator, p);
        vm.prank(creator);
        vm.expectRevert(LaunchFactory.NotApproved.selector);
        factory.launch{value: FEE}(p);
    }

    // ── approvals ───────────────────────────────────────────────────

    function _notApproved(address who, LaunchFactory.Params memory p) internal {
        uint256 before = factory.collectionCount();
        vm.deal(who, 1 ether);
        vm.prank(who);
        vm.expectRevert(LaunchFactory.NotApproved.selector);
        factory.launch{value: FEE}(p);
        assertEq(factory.collectionCount(), before);
    }

    function test_nobodyLaunchesWithoutApproval() public {
        _notApproved(creator, params());
        _notApproved(admin, params()); // the owner included
        address[2] memory strangers = [creator, treasury];
        for (uint256 i; i < 2; ++i) {
            vm.startPrank(strangers[i]);
            vm.expectRevert(LaunchFactory.NotOwner.selector);
            factory.approveLaunch(strangers[i], params());
            vm.expectRevert(LaunchFactory.NotOwner.selector);
            factory.cancelApproval(bytes32(0));
            vm.stopPrank();
        }
        vm.prank(admin);
        vm.expectRevert(LaunchFactory.ZeroAddress.selector);
        factory.approveLaunch(address(0), params());
    }

    function test_approvalIsForOneWalletAndOneExactCollection() public {
        bytes32 id = approve(creator, params());
        assertEq(id, factory.launchId(creator, params()));
        assertEq(factory.approvedUntil(id), block.timestamp + 30 days);
        _notApproved(alice, params());
        // Any setting changed after the approval.
        LaunchFactory.Params memory p;
        p = params(); p.name = "Test Sailor"; _notApproved(creator, p);
        p = params(); p.symbol = "SAIL2"; _notApproved(creator, p);
        p = params(); p.baseURI = "ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdj/"; _notApproved(creator, p);
        p = params(); p.tierCounts[0] = 6; _notApproved(creator, p);
        p = params(); (p.tierCounts[0], p.tierCounts[1]) = (45, 5); _notApproved(creator, p);
        p = params(); p.tierWeights[0] = 81; _notApproved(creator, p);
        p = params(); p.startPrice += 1; _notApproved(creator, p);
        p = params(); p.reward = 1; _notApproved(creator, p);
        p = params(); p.royaltyBps = 499; _notApproved(creator, p);
        // The refused tries did not use it up.
        vm.prank(creator);
        LaunchFactory.Collection memory c = factory.launch{value: FEE}(params());
        assertEq(c.creator, creator);
    }

    function test_oneApprovalOneLaunch() public {
        launch(params());
        assertEq(factory.approvedUntil(factory.launchId(creator, params())), 0);
        _notApproved(creator, params());
        // Approving twice before the launch does not give two.
        approve(creator, params());
        launch(params());
        _notApproved(creator, params());
    }

    function test_approvalEndsAfter30DaysAndCanBeCancelled() public {
        bytes32 id = approve(creator, params());
        skipBlocks(30 days + 1);
        _notApproved(creator, params());
        // Renewed, it works up to the last second.
        approve(creator, params());
        skipBlocks(30 days);
        uint256 snap = vm.snapshotState();
        vm.prank(creator);
        factory.launch{value: FEE}(params());
        vm.revertToState(snap);

        vm.startPrank(admin);
        factory.cancelApproval(id);
        vm.expectRevert(LaunchFactory.NotApproved.selector);
        factory.cancelApproval(id);
        vm.stopPrank();
        _notApproved(creator, params());
    }

    function test_aFailedLaunchKeepsTheApproval() public {
        bytes32 id = approve(creator, params());
        vm.prank(creator);
        vm.expectRevert(LaunchFactory.WrongLaunchFee.selector);
        factory.launch{value: 0}(params());
        assertGt(factory.approvedUntil(id), 0);
    }

    function test_approvalsFollowTheOwner() public {
        vm.prank(admin);
        factory.transferOwnership(bob);
        vm.prank(bob);
        factory.acceptOwnership();
        vm.prank(admin);
        vm.expectRevert(LaunchFactory.NotOwner.selector);
        factory.approveLaunch(creator, params());
        vm.prank(bob);
        factory.approveLaunch(creator, params());
        vm.prank(creator);
        factory.launch{value: FEE}(params());
    }

    /// @dev Whatever was approved, only that wallet with those settings.
    function testFuzz_onlyTheApprovedLaunchPasses(address who, uint256 price, uint16 royalty, string calldata name)
        public
    {
        approve(creator, params());
        LaunchFactory.Params memory p = params();
        (p.startPrice, p.royaltyBps, p.name) = (price, royalty, name);
        bool same = who == creator && price == params().startPrice && royalty == params().royaltyBps
            && keccak256(bytes(name)) == keccak256(bytes(params().name));
        vm.assume(!same);
        vm.deal(who, 1 ether);
        vm.prank(who);
        vm.expectRevert(LaunchFactory.NotApproved.selector);
        factory.launch{value: FEE}(p);
    }

    function test_ownerPowersAreBounded() public {
        vm.expectRevert(LaunchFactory.NotOwner.selector);
        factory.pauseLaunches();
        vm.startPrank(admin);
        vm.expectRevert(LaunchFactory.LaunchFeeTooHigh.selector);
        factory.setLaunchFee(0.05 ether + 1);

        Set memory s;
        vm.stopPrank();
        s = launch(params());
        vm.prank(admin);
        factory.pauseLaunches();
        approve(creator, params());
        vm.prank(creator);
        vm.expectRevert(LaunchFactory.Paused.selector); // approved or not
        factory.launch{value: FEE}(params());
        buy(s, alice, UNIT); // existing collections keep trading
        sell(s, alice, UNIT);

        skipBlocks(24 hours);
        launch(params()); // ends on its own
        vm.prank(admin);
        vm.expectRevert(LaunchFactory.PauseCooldown.selector);
        factory.pauseLaunches();
        skipBlocks(7 days);
        vm.prank(admin);
        factory.pauseLaunches();
    }

    function test_nothingCanBeSetUpTwice() public {
        Set memory s = launch(params());
        vm.expectRevert(LaunchNFT.AlreadyInitialized.selector);
        s.nft.initialize(address(this), false);
        LaunchToken.Init memory init;
        vm.expectRevert(LaunchToken.AlreadyInitialized.selector);
        s.token.initialize(init);
        PoolKey memory k;
        vm.expectRevert(LaunchRewards.AlreadyInitialized.selector);
        s.rewards.initialize(address(this), address(this), 1, new uint32[](0), new uint32[](0), k);
        // Nor can the shared code itself.
        LaunchNFT nftCode = LaunchNFT(factory.nftCode());
        vm.expectRevert(LaunchNFT.AlreadyInitialized.selector);
        nftCode.initialize(address(this), false);
        LaunchToken tokenCode = LaunchToken(factory.tokenCode());
        vm.expectRevert(LaunchToken.AlreadyInitialized.selector);
        tokenCode.initialize(init);
        LaunchRewards rewardsCode = LaunchRewards(payable(factory.rewardsCode()));
        vm.expectRevert(LaunchRewards.AlreadyInitialized.selector);
        rewardsCode.initialize(address(this), address(this), 1, new uint32[](0), new uint32[](0), k);
        vm.expectRevert(LaunchHook.AlreadyWired.selector);
        hook.wire(address(this), address(this));
    }

    function test_onlyTheFactoryOpensPoolsAndUsesTheLocker() public {
        Set memory s = launch(params());
        PoolKey memory key = hook.poolKey(address(s.token));
        key.tickSpacing = 10; // a second pool for the same token on our hook
        vm.expectRevert();
        pm.initialize(key, 1 << 96);
        vm.expectRevert(LaunchHook.NotFactory.selector);
        hook.register(address(this), address(this), 1);
        LaunchLocker locker = factory.locker();
        vm.expectRevert(LaunchLocker.NotFactory.selector);
        locker.lock(key, 0);
    }

    // ── trading ─────────────────────────────────────────────────────

    function test_buyAndSellMoveNftsAndSplitTheFee() public {
        Set memory s = launchOpen(params());
        uint256 treasuryBefore = weth.balanceOf(treasury);
        (uint256 quoted, uint256 fee) = quoter.quoteBuyExactTokens(address(s.token), 3 * UNIT);
        uint256 paid = buy(s, alice, 3 * UNIT);
        assertEq(paid, quoted);
        assertEq(s.nft.balanceOf(alice), 3);
        assertEq(s.nft.ownerOf(1), alice);
        assertEq(s.nft.tokenURI(1), string.concat(ART, "sealed.json"));
        assertEq(weth.balanceOf(address(s.rewards)), fee - 2 * (fee / 6), "2%");
        assertEq(weth.balanceOf(creator), fee / 6, "0.5% creator");
        assertEq(weth.balanceOf(treasury) - treasuryBefore, fee / 6, "0.5% Squid");
        assertApproxEqAbs(paid * 300 / 10_000, fee, 1, "3% of what the buyer paid");

        (uint256 quotedOut,) = quoter.quoteSellExactTokens(address(s.token), 1.5 ether);
        assertEq(sell(s, alice, 1.5 ether), quotedOut);
        assertEq(s.nft.balanceOf(alice), 1);
        assertEq(weth.balanceOf(address(hook)), 0);
        assertEq(weth.balanceOf(address(router)), 0);
        assertEq(address(router).balance, 0);
        assertEq(s.token.balanceOf(address(router)), 0);
    }

    function test_unusedEthComesBack() public {
        Set memory s = launchOpen(params());
        uint256 before = alice.balance;
        vm.prank(alice);
        uint256 paid = router.buyExactTokens{value: 5 ether}(address(s.token), UNIT, alice, block.timestamp);
        assertEq(before - alice.balance, paid);
    }

    function test_routerRefusals() public {
        Set memory s = launchOpen(params());
        vm.startPrank(alice);
        vm.expectRevert(LaunchRouter.NotALaunch.selector);
        router.buyExactEth{value: 1 ether}(address(stock), 1, alice, block.timestamp);
        vm.expectRevert(LaunchRouter.DeadlineExpired.selector);
        router.buyExactEth{value: 1 ether}(address(s.token), 1, alice, block.timestamp - 1);
        vm.expectRevert(LaunchRouter.InvalidRecipient.selector);
        router.buyExactEth{value: 1 ether}(address(s.token), 1, address(pm), block.timestamp);
        (uint256 out,) = quoter.quoteBuyExactEth(address(s.token), 0.01 ether);
        vm.expectRevert(LaunchRouter.SlippageExceeded.selector);
        router.buyExactEth{value: 0.01 ether}(address(s.token), out + 1, alice, block.timestamp);
        assertEq(router.buyExactEth{value: 0.01 ether}(address(s.token), out, alice, block.timestamp), out);
        vm.expectRevert(LaunchRouter.NotPoolManager.selector);
        router.unlockCallback("");
        vm.stopPrank();
    }

    function test_earlyBuyLimitPerWallet() public {
        Set memory s = launch(params()); // 200 NFTs: 2 per wallet
        buy(s, alice, 2 * UNIT);
        assertEq(hook.earlyBuyRemaining(address(s.token), alice), 0);
        (uint256 ethIn,) = quoter.quoteBuyExactTokens(address(s.token), 0.01 ether);
        vm.prank(alice);
        vm.expectRevert();
        router.buyExactTokens{value: ethIn}(address(s.token), 0.01 ether, alice, block.timestamp);
        // Selling does not give the allowance back.
        sell(s, alice, UNIT);
        vm.prank(alice);
        vm.expectRevert();
        router.buyExactTokens{value: 1 ether}(address(s.token), UNIT, alice, block.timestamp);
        // The creator has the same limit.
        vm.prank(creator);
        vm.expectRevert();
        router.buyExactTokens{value: 1 ether}(address(s.token), 3 * UNIT, creator, block.timestamp);
        skipBlocks(10 minutes);
        buy(s, alice, 5 * UNIT);
    }

    function test_otherRoutersOnlyAfterTheFirstMinutesAndStillPay() public {
        Set memory s = launch(params());
        OtherRouter other = new OtherRouter(pm);
        weth.deposit{value: 10 ether}();
        weth.transfer(address(other), 10 ether);
        weth.deposit{value: 10 ether}();
        weth.transfer(address(pm), 10 ether); // the PoolManager holds other pools' WETH, as on Ink
        PoolKey memory key = hook.poolKey(address(s.token));
        SwapParams memory p = SwapParams(true, -0.1 ether, TickMath.MIN_SQRT_PRICE + 1);
        // Pretending to be our router through hookData does not help.
        vm.expectRevert();
        other.swap(key, p, abi.encode(alice, alice));
        // Not even for an amount within the limit.
        vm.expectRevert();
        other.swap(key, SwapParams(true, -0.001 ether, TickMath.MIN_SQRT_PRICE + 1), abi.encode(alice, alice));
        assertEq(hook.earlyBought(address(s.token), alice), 0);

        skipBlocks(10 minutes);
        uint256 before = weth.balanceOf(address(s.rewards));
        other.swap(key, p, "");
        assertEq(weth.balanceOf(address(s.rewards)) - before, 0.002 ether, "2% of 0.1");

        // All four kinds of trade pay the same 3%.
        uint256 r = weth.balanceOf(address(s.rewards));
        uint256 w = weth.balanceOf(address(other));
        other.swap(key, SwapParams(true, 1 ether, TickMath.MIN_SQRT_PRICE + 1), "");
        assertApproxEqAbs((w - weth.balanceOf(address(other))) * 2 / 100, weth.balanceOf(address(s.rewards)) - r, 5);
        r = weth.balanceOf(address(s.rewards));
        w = weth.balanceOf(address(other));
        other.swap(key, SwapParams(false, -1 ether, TickMath.MAX_SQRT_PRICE - 1), "");
        assertApproxEqAbs((weth.balanceOf(address(other)) - w) * 200 / 9_700, weth.balanceOf(address(s.rewards)) - r, 5);
        r = weth.balanceOf(address(s.rewards));
        w = weth.balanceOf(address(other));
        other.swap(key, SwapParams(false, 0.01 ether, TickMath.MAX_SQRT_PRICE - 1), "");
        assertEq(weth.balanceOf(address(other)) - w, 0.01 ether);
        assertApproxEqAbs(uint256(0.01 ether) * 200 / 9_700, weth.balanceOf(address(s.rewards)) - r, 5);
    }

    function test_partialFillIsRefusedNotOvercharged() public {
        Set memory s = launchOpen(params());
        OtherRouter other = new OtherRouter(pm);
        weth.deposit{value: 20 ether}();
        weth.transfer(address(other), 10 ether);
        weth.transfer(address(pm), 10 ether);
        PoolKey memory key = hook.poolKey(address(s.token));
        (uint160 price,,,) = pm.getSlot0(key.toId());
        vm.expectRevert();
        other.swap(key, SwapParams(true, -1 ether, price - price / 100), "");
    }

    // ── locking in ──────────────────────────────────────────────────

    function test_lockInDrawsArtworkAndWeight() public {
        Set memory s = launchOpen(params());
        buy(s, alice, 2 * UNIT);
        uint256 id = lockOnly(s, alice);
        assertEq(id, 1_000_001);
        assertEq(s.token.totalSupply(), 199 * UNIT);
        assertEq(s.nft.balanceOf(alice), 2);
        assertEq(s.nft.tokenURI(id), string.concat(ART, "sealed.json"));
        assertEq(s.rewards.totalWeight(), 10);
        vm.expectEmit(address(s.nft));
        emit LaunchNFT.MetadataUpdate(id);
        entropy.deliver(1, bytes32(uint256(2))); // position 2 of 200 → artwork 3, top tier
        assertEq(s.rewards.artworkOf(id), 3);
        assertEq(s.rewards.totalWeight(), 80);
        assertEq(s.nft.tokenURI(id), string.concat(ART, "3.json"));
    }

    function test_lockInRefusals() public {
        Set memory s = launchOpen(params());
        buy(s, alice, 2 * UNIT);
        uint256 loose = s.token.looseOwned(alice)[0];
        uint256 fee = s.rewards.drawFee();
        vm.prank(bob);
        vm.expectRevert(LaunchToken.NotNftOwner.selector);
        s.token.lockIn{value: fee}(loose);
        vm.prank(alice);
        vm.expectRevert(LaunchToken.InsufficientFee.selector);
        s.token.lockIn{value: fee - 1}(loose);
        uint256 id = lock(s, alice, 7);
        vm.startPrank(alice);
        vm.expectRevert(LaunchToken.NotLoose.selector);
        s.token.lockIn{value: fee}(id);
        loose = s.token.looseOwned(alice)[0];
        vm.expectRevert(LaunchToken.NotLocked.selector);
        s.token.unlock{value: 1 ether}(loose);
        uint256 before = alice.balance;
        s.token.lockIn{value: 1 ether}(loose);
        assertEq(before - alice.balance, fee, "rest returned");
        vm.stopPrank();
    }

    function test_onlyTheRandomSourceDeliversDraws() public {
        Set memory s = launchOpen(params());
        buy(s, alice, UNIT);
        lockOnly(s, alice);
        address provider = entropy.provider();
        vm.expectRevert(LaunchRewards.NotEntropy.selector);
        s.rewards._entropyCallback(1, provider, bytes32(0));
        vm.expectRevert(LaunchRewards.NotToken.selector);
        s.rewards.onLock(1);
        vm.expectRevert(LaunchRewards.NotToken.selector);
        s.rewards.onUnlock(1, alice);
        vm.expectRevert(LaunchRewards.NotToken.selector);
        s.rewards.onLockedTransfer(1, alice);
        vm.expectRevert(LaunchNFT.NotBase.selector);
        s.nft.emitTransfer(alice, bob, 1);
        vm.expectRevert(LaunchNFT.NotBase.selector);
        s.nft.emitMetadataUpdate(1);
        vm.expectRevert(LaunchToken.NotNft.selector);
        s.token.mirrorTransfer(alice, bob, 1);
    }

    function test_drawsResolveInRequestOrder() public {
        Set memory s = launchOpen(params());
        buy(s, alice, 3 * UNIT);
        uint256 a = lockOnly(s, alice);
        uint256 b = lockOnly(s, alice);
        uint256 c = lockOnly(s, alice);
        entropy.deliver(3, bytes32(uint256(0)));
        entropy.deliver(2, bytes32(uint256(0)));
        assertEq(s.rewards.artworkOf(b), 0, "waits for the first");
        entropy.deliver(1, bytes32(uint256(0)));
        s.rewards.processDraws(10);
        assertEq(s.rewards.artworkOf(a), 1);
        assertEq(s.rewards.artworkOf(b), 200); // position 0 now holds the last one
        assertEq(s.rewards.artworkOf(c), 199);
    }

    /// Someone who sees a random number coming cannot change its result by
    /// leaving first: their artwork returns after that draw.
    function test_leavingCannotChangeAPendingDraw() public {
        Set memory s = launchOpen(params());
        buy(s, alice, UNIT);
        buy(s, bob, UNIT);
        uint256 a = lock(s, alice, 0);
        uint256 b = lockOnly(s, bob);
        uint256 snap = vm.snapshotState();
        entropy.deliver(2, bytes32(uint256(12345)));
        uint256 expected = s.rewards.artworkOf(b);
        vm.revertToState(snap);
        unlock(s, alice, a);
        entropy.deliver(2, bytes32(uint256(12345)));
        assertEq(s.rewards.artworkOf(b), expected);
        assertEq(s.rewards.artworksLeft(), 199); // alice's artwork is back
    }

    function test_deadRandomSourceTrapsNobody() public {
        Set memory s = launchOpen(params());
        buy(s, alice, 2 * UNIT);
        uint256 a = lockOnly(s, alice);
        uint256 b = lockOnly(s, alice);
        uint256 fee = s.token.exitFee();
        vm.prank(alice);
        vm.expectRevert(LaunchRewards.DrawPending.selector);
        s.token.unlock{value: fee}(a);
        vm.expectRevert(LaunchRewards.TooEarly.selector);
        s.rewards.retryDraw{value: 1 ether}(0);
        buy(s, bob, UNIT); // trading goes on
        sell(s, bob, UNIT);

        skipBlocks(1 days);
        unlock(s, alice, a);
        assertEq(s.token.balanceOf(alice), UNIT);
        entropy.deliver(1, bytes32(uint256(1))); // too late: ignored
        s.rewards.retryDraw{value: 1 ether}(1);
        entropy.deliver(2, bytes32(uint256(1))); // the replaced request: ignored
        assertEq(s.rewards.artworkOf(b), 0);
        entropy.deliver(3, bytes32(uint256(9)));
        assertEq(s.rewards.artworkOf(b), 10);
        vm.expectRevert(LaunchRewards.NothingToRetry.selector);
        s.rewards.retryDraw{value: 1 ether}(1);
        assertEq(address(s.rewards).balance, 0);
    }

    function test_sameSequenceFromAnotherProviderIsKeptApart() public {
        Set memory s = launchOpen(params());
        buy(s, alice, 2 * UNIT);
        uint256 a = lockOnly(s, alice);
        address first = entropy.provider();
        entropy.setProvider(address(0xCAFE), 1);
        uint256 b = lockOnly(s, alice);
        entropy.deliver(address(0xCAFE), 1, bytes32(uint256(5)));
        assertEq(s.rewards.artworkOf(a), 0);
        entropy.deliver(first, 1, bytes32(uint256(7)));
        assertEq(s.rewards.artworkOf(a), 8);
        s.rewards.processDraws(5);
        assertEq(s.rewards.artworkOf(b), 6);
    }

    // ── leaving ─────────────────────────────────────────────────────

    function test_unlockGivesAFullTokenAndSplitsTheFee() public {
        Set memory s = launchOpen(params());
        buy(s, alice, UNIT);
        uint256 id = lock(s, alice, 3);
        assertEq(s.token.balanceOf(alice), 0);
        uint256 r = weth.balanceOf(address(s.rewards));
        uint256 c = weth.balanceOf(creator);
        uint256 t = weth.balanceOf(treasury);
        uint256 before = alice.balance;
        assertEq(s.token.exitFee(), 0.0007 ether, "cheap NFT: the minimum");
        vm.prank(alice);
        s.token.unlock{value: 1 ether}(id);
        assertEq(before - alice.balance, 0.0007 ether, "rest returned");
        assertEq(s.token.balanceOf(alice), UNIT);
        assertEq(s.token.totalSupply(), 200 * UNIT);
        assertEq(s.nft.balanceOf(alice), 1);
        uint256 sixth = uint256(0.0007 ether) / 6;
        assertEq(weth.balanceOf(creator) - c, sixth);
        assertEq(weth.balanceOf(treasury) - t, sixth);
        assertEq(weth.balanceOf(address(s.rewards)) - r, 0.0007 ether - 2 * sixth);
        vm.expectRevert(LaunchNFT.NotMinted.selector);
        s.nft.ownerOf(id);
        sell(s, alice, UNIT); // and it can be sold to the pool
    }

    /// The trap described in LaunchToken: numbers must never come back.
    function test_lockedNumbersAreNeverReused() public {
        Set memory s = launchOpen(params());
        buy(s, alice, UNIT);
        uint256 rare = lock(s, alice, 0);
        assertEq(s.rewards.artworkOf(rare), 1);
        vm.prank(alice);
        s.nft.approve(bob, rare);
        unlock(s, alice, rare);
        uint256 next = lock(s, alice, 150);
        assertEq(next, rare + 1);
        vm.prank(bob);
        vm.expectRevert(LaunchNFT.NotMinted.selector);
        s.nft.transferFrom(alice, bob, rare);
    }

    function test_exitFeeFollowsThePriceButNotWithinABlock() public {
        LaunchFactory.Params memory p = params();
        p.startPrice = 0.05 ether;
        Set memory s = launchOpen(p);
        buy(s, alice, 100 * UNIT); // half the supply: 4x the start price
        skipBlocks(1);
        uint256 fee = s.token.exitFee();
        assertApproxEqRel(fee, 0.2 ether * 3 / 100, 0.02e18);
        // Crash the price in this block: the fee does not move.
        sell(s, alice, 90 * UNIT);
        assertEq(s.token.exitFee(), fee);
        buy(s, bob, 5 * UNIT);
        assertEq(s.token.exitFee(), fee);
        skipBlocks(1);
        assertLt(s.token.exitFee(), fee / 2);
    }

    function test_retryingForARareOneAlwaysCosts() public {
        Set memory s = launchOpen(params());
        buy(s, alice, UNIT);
        uint256 before = alice.balance;
        for (uint256 i; i < 5; ++i) {
            uint256 id = lock(s, alice, 100 + i);
            unlock(s, alice, id);
        }
        assertGe(before - alice.balance, 5 * 0.0007 ether);
    }

    // ── rewards ─────────────────────────────────────────────────────

    function _lockMany(Set memory s, address who, uint256 n) internal returns (uint256[] memory list) {
        buy(s, who, n * UNIT);
        list = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            list[i] = lock(s, who, 100 + i); // common tier
        }
    }

    function test_rewardsWaitForFiveThenStreamOverADay() public {
        Set memory s = launchOpen(params());
        uint256[] memory a = _lockMany(s, alice, 4);
        skipBlocks(2 days);
        assertEq(s.rewards.claimable(alice, a), 0, "waits for 5");
        uint256[] memory b = _lockMany(s, bob, 1);
        uint256 pot = weth.balanceOf(address(s.rewards));
        assertEq(s.rewards.claimable(bob, b), 0, "nothing at once");
        skipBlocks(12 hours);
        uint256 half = s.rewards.claimable(alice, a) + s.rewards.claimable(bob, b);
        assertApproxEqRel(half, pot / 2, 0.02e18);
        skipBlocks(12 hours);
        assertApproxEqRel(s.rewards.claimable(alice, a), pot * 4 / 5, 0.0001e18);
        assertApproxEqRel(s.rewards.claimable(bob, b), pot / 5, 0.0001e18);
        vm.prank(alice);
        uint256 got = s.rewards.claimWeth(a);
        assertEq(weth.balanceOf(alice), got);
        vm.prank(alice);
        vm.expectRevert(LaunchRewards.NothingToClaim.selector);
        s.rewards.claimWeth(a);
    }

    /// Rewards that arrive after a claim are paid in full too.
    function test_laterRewardsArePaidAfterAClaim() public {
        Set memory s = launchOpen(params());
        uint256[] memory a = _lockMany(s, alice, 5);
        for (uint256 round; round < 3; ++round) {
            buy(s, bob, 3 * UNIT);
            s.rewards.processDraws(0);
            skipBlocks(1 days);
            uint256 pot = weth.balanceOf(address(s.rewards));
            vm.prank(alice);
            assertApproxEqAbs(s.rewards.claimWeth(a), pot, 100, "everything that came in");
            assertEq(s.rewards.accounted(), weth.balanceOf(address(s.rewards)));
        }
    }

    function test_smallCollectionsStillPayAfterAWeek() public {
        Set memory s = launchOpen(params());
        uint256[] memory a = _lockMany(s, alice, 1);
        skipBlocks(7 days);
        s.rewards.processDraws(0);
        skipBlocks(1 days);
        assertApproxEqRel(s.rewards.claimable(alice, a), weth.balanceOf(address(s.rewards)), 0.0001e18);
    }

    function test_rarityWeighsTheShare() public {
        Set memory s = launchOpen(params());
        uint256[] memory a = _lockMany(s, alice, 4);
        buy(s, bob, UNIT);
        uint256[] memory b = ids(lock(s, bob, 0)); // artwork 1, 8x
        assertEq(s.rewards.totalWeight(), 4 * 10 + 80);
        skipBlocks(2 days);
        assertApproxEqRel(s.rewards.claimable(bob, b), 2 * s.rewards.claimable(alice, a), 0.001e18);
    }

    /// Locking in right before a big trade and leaving right after earns
    /// less than it costs.
    function test_jumpingInForOneTradeDoesNotPay() public {
        Set memory s = launchOpen(params());
        _lockMany(s, alice, 5);
        skipBlocks(3 days);
        buy(s, bob, UNIT);
        uint256 id = lock(s, bob, 0); // even with the rarest
        buy(s, carol, 50 * UNIT);
        uint256 fee = unlock(s, bob, id);
        assertEq(s.rewards.owed(bob), 0, "same block: nothing");
        skipBlocks(60);
        buy(s, bob, UNIT);
        id = lock(s, bob, 1);
        buy(s, carol, 50 * UNIT);
        skipBlocks(60);
        unlock(s, bob, id);
        assertLt(s.rewards.owed(bob), fee);
    }

    function test_dustCannotDelayRewards() public {
        Set memory s = launchOpen(params());
        uint256[] memory a = _lockMany(s, alice, 5);
        uint256 pot = weth.balanceOf(address(s.rewards));
        weth.deposit{value: 1 ether}();
        for (uint256 i; i < 24; ++i) {
            skipBlocks(1 hours);
            weth.transfer(address(s.rewards), 1);
            s.rewards.processDraws(0);
        }
        assertApproxEqRel(s.rewards.claimable(alice, a), pot, 0.001e18);
    }

    function test_sellerKeepsWhatWasEarnedBeforeTheSale() public {
        Set memory s = launchOpen(params());
        uint256[] memory a = _lockMany(s, alice, 5);
        skipBlocks(1 days);
        uint256[] memory one = ids(a[0]);
        uint256 all = s.rewards.claimable(alice, a);
        vm.prank(alice);
        s.nft.transferFrom(alice, bob, a[0]);
        assertEq(s.rewards.claimable(bob, one), 0);
        vm.prank(alice);
        vm.expectRevert(LaunchRewards.NotNftOwner.selector);
        s.rewards.claimWeth(one);
        uint256[] memory rest = new uint256[](4);
        for (uint256 i; i < 4; ++i) rest[i] = a[i + 1];
        vm.prank(alice);
        assertEq(s.rewards.claimWeth(rest), all);
    }

    function test_leaverKeepsEarnedRewards() public {
        Set memory s = launchOpen(params());
        uint256[] memory a = _lockMany(s, alice, 5);
        skipBlocks(1 days);
        uint256 earned = s.rewards.claimable(alice, ids(a[0]));
        unlock(s, alice, a[0]);
        assertEq(s.rewards.owed(alice), earned);
        vm.prank(alice);
        assertEq(s.rewards.claimWeth(new uint256[](0)), earned);
    }

    function test_claimInStock() public {
        LaunchFactory.Params memory p = params();
        p.reward = 1;
        Set memory s = launchOpen(p);
        uint256[] memory a = _lockMany(s, alice, 5);
        skipBlocks(1 days);
        uint256 amount = s.rewards.claimable(alice, a);
        uint256 quoted = s.rewards.quoteStock(amount);
        assertApproxEqRel(quoted, amount * 10, 0.02e18);
        vm.startPrank(alice);
        vm.expectRevert(LaunchRewards.MinOutRequired.selector);
        s.rewards.claimStock(a, 0);
        vm.expectRevert(LaunchRewards.SlippageExceeded.selector);
        s.rewards.claimStock(a, quoted + 1);
        assertEq(s.rewards.claimStock(a, quoted), quoted);
        vm.stopPrank();
        assertEq(stock.balanceOf(alice), quoted);
        assertEq(address(s.rewards).balance, 0);
    }

    function test_blockedStockStillPaysWeth() public {
        LaunchFactory.Params memory p = params();
        p.reward = 1;
        Set memory s = launchOpen(p);
        uint256[] memory a = _lockMany(s, alice, 5);
        skipBlocks(1 days);
        uint256 amount = s.rewards.claimable(alice, a);
        stock.setPaused(true);
        vm.startPrank(alice);
        vm.expectRevert();
        s.rewards.claimStock(a, 1);
        assertEq(s.rewards.claimWeth(a), amount);
        vm.stopPrank();
    }

    function test_wethCollectionHasNoStockClaim() public {
        Set memory s = launchOpen(params());
        vm.expectRevert(LaunchRewards.NoStock.selector);
        s.rewards.claimStock(new uint256[](0), 1);
        vm.expectRevert(LaunchRewards.NoStock.selector);
        s.rewards.quoteStock(1);
    }

    function test_collectionsAreKeptApart() public {
        Set memory one = launchOpen(params());
        LaunchFactory.Params memory p = params();
        p.symbol = "OTHER";
        Set memory two = launchOpen(p);
        assertTrue(address(one.token) != address(two.token));
        uint256[] memory a = _lockMany(one, alice, 5);
        uint256 potOne = weth.balanceOf(address(one.rewards));
        (uint256 quoteOne,) = quoter.quoteBuyExactTokens(address(one.token), UNIT);
        _lockMany(two, bob, 5);
        assertEq(weth.balanceOf(address(one.rewards)), potOne);
        (uint256 quoteAfter,) = quoter.quoteBuyExactTokens(address(one.token), UNIT);
        assertEq(quoteAfter, quoteOne);
        // Same NFT numbers, but the other collection's rewards don't know alice.
        vm.prank(alice);
        vm.expectRevert(LaunchRewards.NotNftOwner.selector);
        two.rewards.claimWeth(a);
    }

    // ── NFT side ────────────────────────────────────────────────────

    function test_looseNftMovesWithItsToken() public {
        Set memory s = launchOpen(params());
        buy(s, alice, 2.5 ether);
        uint256 id = s.token.looseOwned(alice)[0];
        vm.prank(alice);
        s.nft.approve(bob, id);
        vm.prank(bob);
        s.nft.transferFrom(alice, bob, id);
        assertEq(s.token.balanceOf(alice), 1.5 ether);
        assertEq(s.token.balanceOf(bob), UNIT);
        assertEq(s.nft.ownerOf(id), bob);
        assertEq(s.nft.getApproved(id), address(0));
        // An approval dies when the NFT dissolves.
        vm.prank(bob);
        s.nft.approve(carol, id);
        vm.prank(bob);
        s.token.transfer(alice, UNIT);
        assertEq(s.nft.ownerOf(id), alice);
        vm.prank(carol);
        vm.expectRevert(LaunchNFT.NotAuthorized.selector);
        s.nft.transferFrom(alice, carol, id);
        vm.prank(alice);
        vm.expectRevert(LaunchToken.InvalidRecipient.selector);
        s.nft.transferFrom(alice, address(pm), id);
    }

    function test_royaltyAndMarketplaceInterface() public {
        Set memory s = launch(params());
        (address to, uint256 amount) = s.nft.royaltyInfo(1, 1 ether);
        assertEq(to, creator);
        assertEq(amount, 0.05 ether);
        assertTrue(s.nft.supportsInterface(type(ICreatorToken).interfaceId));
        assertTrue(s.nft.supportsInterface(0x80ac58cd));
    }

    function test_creatorCanHandOverTheFeeRight() public {
        Set memory s = launchOpen(params());
        vm.expectRevert(LaunchToken.NotCreator.selector);
        s.token.transferCreator(bob);
        vm.prank(creator);
        s.token.transferCreator(bob);
        vm.prank(bob);
        s.token.acceptCreator();
        uint256 before = weth.balanceOf(creator);
        buy(s, alice, UNIT);
        assertEq(weth.balanceOf(creator), before);
        assertGt(weth.balanceOf(bob), 0);
    }

    // ── fuzz ────────────────────────────────────────────────────────

    function testFuzz_anyAllowedLaunchTrades(uint256 count, uint256 price, uint256 weight, uint256 amount) public {
        LaunchFactory.Params memory p = params();
        count = bound(count, 100, 1000);
        p.tierCounts[2] = uint32(count - 50);
        p.startPrice = bound(price, 0.0005 ether, 0.05 ether);
        p.tierWeights[0] = uint32(bound(weight, 10, 100));
        Set memory s = launchOpen(p);
        amount = bound(amount, 0.001 ether, 60 ether);
        (uint256 first,) = quoter.quoteBuyExactTokens(address(s.token), 0.001 ether);
        assertGe(first * 1000, p.startPrice);
        assertLe(first * 1000, p.startPrice * 104 / 100);
        uint256 paid = buy(s, alice, amount);
        (uint256 quotedOut,) = quoter.quoteSellExactTokens(address(s.token), amount);
        uint256 got = sell(s, alice, amount);
        assertEq(got, quotedOut);
        assertLt(got, paid);
        assertApproxEqRel(got, paid * 97 * 97 / 10_000, 0.0001e18);
        assertEq(s.nft.balanceOf(alice), 0);
    }

    function testFuzz_exactEthQuoteMatches(uint256 ethIn) public {
        Set memory s = launchOpen(params());
        ethIn = bound(ethIn, 1e9, 5 ether);
        (uint256 quoted,) = quoter.quoteBuyExactEth(address(s.token), ethIn);
        vm.prank(alice);
        assertEq(router.buyExactEth{value: ethIn}(address(s.token), quoted, alice, block.timestamp), quoted);
    }

    /// Buying, locking in, leaving and selling, in any amounts, never profits.
    function testFuzz_noProfitableLoop(uint256 n, uint256 seed, uint256 wait) public {
        Set memory s = launchOpen(params());
        n = bound(n, 1, 12);
        uint256 before = alice.balance + weth.balanceOf(alice);
        buy(s, alice, n * UNIT);
        uint256[] memory list = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            list[i] = lock(s, alice, uint256(keccak256(abi.encode(seed, i))));
        }
        skipBlocks(bound(wait, 0, 10 days));
        for (uint256 i; i < n; ++i) unlock(s, alice, list[i]);
        sell(s, alice, n * UNIT);
        if (s.rewards.owed(alice) != 0) {
            vm.prank(alice);
            s.rewards.claimWeth(new uint256[](0));
        }
        assertLt(alice.balance + weth.balanceOf(alice), before);
        assertEq(s.token.totalSupply(), 200 * UNIT);
    }

    function test_everyNftCanBeLockedInAndEachArtworkIsUnique() public {
        LaunchFactory.Params memory p = params();
        p.tierCounts[2] = 50; // 100 NFTs
        Set memory s = launchOpen(p);
        // Lock in as we go, so all 100 leave the pool.
        bool[101] memory seen;
        uint256 total;
        for (uint256 i; i < 99; ++i) {
            buy(s, alice, UNIT);
            uint256 id = lock(s, alice, uint256(keccak256(abi.encode(i))));
            uint256 art = s.rewards.artworkOf(id);
            assertTrue(art >= 1 && art <= 100 && !seen[art]);
            seen[art] = true;
            total += s.rewards.weightOf(art);
        }
        assertEq(s.rewards.totalWeight(), total);
        assertEq(s.rewards.artworksLeft(), 1);
    }
}
