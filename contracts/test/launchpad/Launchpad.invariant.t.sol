// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {LaunchFixture} from "./LaunchFixture.sol";
import {LaunchToken} from "../../src/launchpad/LaunchToken.sol";
import {LaunchRewards} from "../../src/launchpad/LaunchRewards.sol";
import {LaunchFactory} from "../../src/launchpad/LaunchFactory.sol";

/// @notice Random sequences of everything a user can do, on two collections
/// at once (one pays WETH, one pays a stock). After every step the books
/// must balance.
contract LaunchpadInvariantTest is LaunchFixture {
    Set[2] internal sets;
    address[3] internal actors;
    mapping(uint256 => uint256[]) internal pendingSeq;
    mapping(string => uint256) public calls;

    function setUp() public override {
        super.setUp();
        actors = [alice, bob, carol];
        LaunchFactory.Params memory p = params();
        p.tierCounts[2] = 50; // 100 NFTs each
        sets[0] = launch(p);
        p.symbol = "STOCKY";
        p.reward = 1;
        sets[1] = launchOpen(p);

        bytes4[] memory sel = new bytes4[](10);
        sel[0] = this.doBuy.selector;
        sel[1] = this.doSell.selector;
        sel[2] = this.doTransfer.selector;
        sel[3] = this.doNftTransfer.selector;
        sel[4] = this.doLock.selector;
        sel[5] = this.doDeliver.selector;
        sel[6] = this.doUnlock.selector;
        sel[7] = this.doClaim.selector;
        sel[8] = this.doWait.selector;
        sel[9] = this.doLock.selector;
        targetSelector(FuzzSelector({addr: address(this), selectors: sel}));
        targetContract(address(this));
    }

    function _pick(uint256 c, uint256 a) internal view returns (Set memory s, address who) {
        s = sets[c % 2];
        who = actors[a % 3];
    }

    function doBuy(uint256 c, uint256 a, uint256 amount) external {
        (Set memory s, address who) = _pick(c, a);
        uint256 left = s.token.balanceOf(address(pm));
        if (left < 2 ether) return;
        amount = bound(amount, 0.001 ether, left - 1 ether > 8 ether ? 8 ether : left - 1 ether);
        buy(s, who, amount);
        ++calls["buy"];
    }

    function doSell(uint256 c, uint256 a, uint256 amount) external {
        (Set memory s, address who) = _pick(c, a);
        uint256 have = s.token.balanceOf(who);
        if (have < 0.001 ether) return;
        sell(s, who, bound(amount, 0.001 ether, have));
        ++calls["sell"];
    }

    function doTransfer(uint256 c, uint256 a, uint256 b, uint256 amount) external {
        (Set memory s, address who) = _pick(c, a);
        amount = bound(amount, 0, s.token.balanceOf(who));
        vm.prank(who);
        s.token.transfer(actors[b % 3], amount);
        ++calls["transfer"];
    }

    function doNftTransfer(uint256 c, uint256 a, uint256 b, uint256 pick, bool locked) external {
        (Set memory s, address who) = _pick(c, a);
        uint256[] memory list = locked ? s.token.lockedOwned(who) : s.token.looseOwned(who);
        if (list.length == 0) return;
        vm.prank(who);
        s.nft.transferFrom(who, actors[b % 3], list[pick % list.length]);
        ++calls["nftTransfer"];
    }

    function doLock(uint256 c, uint256 a) external {
        (Set memory s, address who) = _pick(c, a);
        if (s.token.looseOwned(who).length == 0) return;
        lockOnly(s, who);
        pendingSeq[0].push(entropy.next() - 1);
        ++calls["lock"];
    }

    /// Random numbers arrive in any order.
    function doDeliver(uint256 pick, bytes32 number) external {
        uint256[] storage list = pendingSeq[0];
        if (list.length == 0) return;
        uint256 i = pick % list.length;
        uint256 seq = list[i];
        list[i] = list[list.length - 1];
        list.pop();
        entropy.deliver(uint64(seq), number);
        ++calls["deliver"];
    }

    function doUnlock(uint256 c, uint256 a, uint256 pick) external {
        (Set memory s, address who) = _pick(c, a);
        uint256[] memory list = s.token.lockedOwned(who);
        if (list.length == 0) return;
        uint256 id = list[pick % list.length];
        uint256 fee = s.token.exitFee();
        (,, uint40 lockedAt,,,) = s.rewards.stakes(id);
        s.rewards.processDraws(20);
        bool drawn = s.rewards.artworkOf(id) != 0;
        vm.prank(who);
        try s.token.unlock{value: fee}(id) {
            assertTrue(drawn || block.timestamp >= lockedAt + 1 days, "left without a draw");
            ++calls["unlock"];
        } catch {
            assertTrue(!drawn && block.timestamp < lockedAt + 1 days, "a holder was trapped");
        }
    }

    function doClaim(uint256 c, uint256 a, bool inStock) external {
        (Set memory s, address who) = _pick(c, a);
        uint256[] memory list = s.token.lockedOwned(who);
        uint256 amount = s.rewards.claimable(who, list);
        if (amount < 1e6) return;
        vm.prank(who);
        if (inStock && c % 2 == 1) s.rewards.claimStock(list, 1);
        else assertEq(s.rewards.claimWeth(list), amount, "claimable was wrong");
        ++calls["claim"];
    }

    function doWait(uint256 time) external {
        skipBlocks(bound(time, 1, 2 days));
    }

    function invariant_booksBalance() public view {
        for (uint256 c; c < 2; ++c) {
            Set memory s = sets[c];
            uint256 supply = s.token.balanceOf(address(pm)) + s.token.balanceOf(address(factory.locker()));
            uint256 owed;
            uint256 weight;
            uint256 locked;
            uint256 drawn;
            bool[101] memory seen;
            for (uint256 a; a < 3; ++a) {
                address who = actors[a];
                uint256 balance = s.token.balanceOf(who);
                supply += balance;
                uint256[] memory loose = s.token.looseOwned(who);
                assertEq(loose.length, balance / UNIT, "1 token = 1 NFT");
                for (uint256 i; i < loose.length; ++i) {
                    assertEq(s.token.ownerOfId(loose[i]), who);
                    assertTrue(loose[i] >= 1 && loose[i] <= 100, "loose number");
                }
                uint256[] memory list = s.token.lockedOwned(who);
                locked += list.length;
                owed += s.rewards.claimable(who, list);
                for (uint256 i; i < list.length; ++i) {
                    assertEq(s.token.ownerOfId(list[i]), who);
                    (uint32 w, uint32 art,,,,) = s.rewards.stakes(list[i]);
                    weight += w;
                    if (art != 0) {
                        ++drawn;
                        assertTrue(!seen[art], "artwork twice");
                        seen[art] = true;
                    }
                }
            }
            assertEq(supply, s.token.totalSupply(), "supply");
            assertEq(s.token.totalSupply() + locked * UNIT, 100 * UNIT, "never more than the original supply");
            assertEq(s.token.totalLocked(), locked);
            assertEq(s.rewards.lockedCount(), locked);
            assertEq(s.rewards.totalWeight(), weight, "weights");
            assertGe(weth.balanceOf(address(s.rewards)), owed, "rewards covered");
            assertLe(s.rewards.accounted(), weth.balanceOf(address(s.rewards)), "WETH counted twice");
            assertLe(drawn + s.rewards.artworksLeft(), 100, "artworks");
            if (s.rewards.opHead() == s.rewards.opTail()) assertEq(drawn + s.rewards.artworksLeft(), 100);
            assertEq(address(s.rewards).balance, 0);
        }
        assertEq(weth.balanceOf(address(hook)), 0);
        assertEq(weth.balanceOf(address(router)), 0);
        assertEq(address(router).balance, 0);
    }

    function afterInvariant() public view {
        // Everyone can always leave: nothing is stuck at the end of a run.
        assertEq(address(hook).balance, 0);
    }
}
