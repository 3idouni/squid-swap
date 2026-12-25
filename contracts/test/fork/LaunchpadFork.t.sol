// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";

import {InkAddresses} from "../../script/Deploy.s.sol";
import {LaunchpadDeployer} from "../../script/DeployLaunchpad.s.sol";
import {LaunchFactory} from "../../src/launchpad/LaunchFactory.sol";
import {LaunchNFT} from "../../src/launchpad/LaunchNFT.sol";
import {LaunchRewards} from "../../src/launchpad/LaunchRewards.sol";
import {LaunchToken} from "../../src/launchpad/LaunchToken.sol";

interface IERC20View {
    function balanceOf(address) external view returns (uint256);
}

interface IRegistry {
    function setTransferSecurityLevelOfCollection(address collection, uint8 level) external;
}

interface IEntropyView {
    function getRequestV2(address provider, uint64 sequence) external view returns (bytes memory);
}

contract Marketplace {
    function move(LaunchNFT nft, address from, address to, uint256 id) external {
        nft.transferFrom(from, to, id);
    }
}

/// @notice The launchpad against the real contracts on Ink: PoolManager, WETH,
/// Pyth Entropy, OpenSea's registry and the four stock pools. The random
/// number itself is delivered by the test in Pyth's name: its operators do not
/// see a local copy of the chain.
///
///   INK_RPC_URL=https://... forge test --match-path test/fork/LaunchpadFork.t.sol -vv
contract LaunchpadForkTest is Test, LaunchpadDeployer {
    Launchpad internal d;
    IERC20View internal weth = IERC20View(InkAddresses.WETH);
    address internal treasury = makeAddr("launch-treasury");
    address internal creator = makeAddr("launch-creator");
    address internal alice = makeAddr("launch-alice");
    address internal bob = makeAddr("launch-bob");

    function setUp() public {
        string memory url = vm.envOr("INK_RPC_URL", string(""));
        if (bytes(url).length == 0) {
            vm.skip(true, "INK_RPC_URL not set");
            return;
        }
        vm.createSelectFork(url);
        d = deployLaunchpad(address(this), address(this), treasury, 0.01 ether);
        vm.deal(creator, 10 ether);
        vm.deal(alice, 100 ether);
        vm.deal(bob, 100 ether);
    }

    function _launch(uint256 reward) internal returns (LaunchToken token, LaunchNFT nft, LaunchRewards rewards) {
        LaunchFactory.Params memory p;
        p.name = "Fork Sailors";
        p.symbol = "FSAIL";
        p.baseURI = "ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi/";
        p.tierCounts = new uint32[](2);
        p.tierWeights = new uint32[](2);
        (p.tierCounts[0], p.tierCounts[1], p.tierWeights[0], p.tierWeights[1]) = (10, 190, 50, 10);
        p.startPrice = 0.005 ether;
        p.reward = reward;
        p.royaltyBps = 500;
        d.factory.approveLaunch(creator, p); // this test contract owns the factory
        vm.prank(creator);
        LaunchFactory.Collection memory c = d.factory.launch{value: 0.01 ether}(p);
        (token, nft, rewards) = (LaunchToken(c.token), LaunchNFT(c.nft), LaunchRewards(payable(c.rewards)));
    }

    function _buy(LaunchToken token, address who, uint256 n) internal {
        (uint256 cost,) = d.quoter.quoteBuyExactTokens(address(token), n * 1e18);
        vm.prank(who);
        assertEq(d.router.buyExactTokens{value: cost}(address(token), n * 1e18, who, block.timestamp), cost);
    }

    /// @dev Real request to Pyth, answer delivered in its name with its gas limit.
    function _lock(LaunchToken token, LaunchRewards rewards, address who, uint256 seed) internal returns (uint256 id) {
        uint256 loose = token.looseOwned(who)[0];
        uint256 fee = rewards.drawFee();
        uint256 pyth = PYTH_ENTROPY.balance;
        uint256 op = rewards.opTail();
        vm.prank(who);
        id = token.lockIn{value: fee}(loose);
        assertEq(PYTH_ENTROPY.balance - pyth, fee, "Pyth was paid");
        (,,,, uint64 sequence, address provider,) = rewards.ops(op);
        assertGt(sequence, 0);
        vm.prank(PYTH_ENTROPY);
        rewards._entropyCallback{gas: 500_000}(sequence, provider, keccak256(abi.encode(seed)));
        assertGt(rewards.artworkOf(id), 0);
    }

    function test_fork_fullLifeOfAStockCollection() public {
        for (uint256 reward = 1; reward <= 4; ++reward) {
            (LaunchToken token,, LaunchRewards rewards) = _launch(reward);
            _buy(token, alice, 2);
            vm.warp(block.timestamp + 11 minutes);
            vm.roll(block.number + 660);
            _buy(token, alice, 58);
            uint256[] memory list = new uint256[](5);
            for (uint256 i; i < 5; ++i) {
                list[i] = _lock(token, rewards, alice, i);
            }
            vm.warp(block.timestamp + 1 days);
            vm.roll(block.number + 86_400);

            uint256 amount = rewards.claimable(alice, list);
            assertGt(amount, 0.001 ether);
            uint256 quoted = rewards.quoteStock(amount);
            address stock = d.factory.stocks()[reward - 1];
            uint256 before = IERC20View(stock).balanceOf(alice);
            vm.prank(alice);
            uint256 out = rewards.claimStock(list, quoted * 99 / 100);
            assertEq(IERC20View(stock).balanceOf(alice) - before, out);
            emit log_named_decimal_uint("claimed, ETH", amount, 18);
            emit log_named_decimal_uint("  stock received", out, 18);

            uint256 fee = token.exitFee();
            vm.startPrank(alice);
            token.unlock{value: fee}(list[0]);
            assertEq(token.balanceOf(alice), 56e18);
            token.approve(address(d.router), 56e18);
            (uint256 ethOut,) = d.quoter.quoteSellExactTokens(address(token), 56e18);
            assertEq(d.router.sellExactTokens(address(token), 56e18, ethOut, alice, block.timestamp), ethOut);
            vm.stopPrank();
            assertEq(token.nftBalanceOf(alice), 4);
        }
        assertEq(weth.balanceOf(address(d.hook)), 0);
        assertEq(weth.balanceOf(address(d.router)), 0);
    }

    function test_fork_royaltyEnforcedButHoldersCanAlwaysMoveTheirNft() public {
        (LaunchToken token, LaunchNFT nft, LaunchRewards rewards) = _launch(0);
        vm.warp(block.timestamp + 11 minutes);
        _buy(token, alice, 2);
        uint256 id = _lock(token, rewards, alice, 1);
        Marketplace market = new Marketplace();
        vm.prank(alice);
        nft.setApprovalForAll(address(market), true);
        vm.expectRevert(); // a marketplace that skips royalties
        market.move(nft, alice, bob, id);
        vm.prank(alice);
        nft.transferFrom(alice, bob, id);
        assertEq(nft.ownerOf(id), bob);
    }

    /// The registry lets a collection's owner() change its transfer rules.
    /// Nobody may be able to use that to freeze holders.
    function test_fork_creatorCannotFreezeHolders() public {
        (LaunchToken token, LaunchNFT nft, LaunchRewards rewards) = _launch(0);
        vm.warp(block.timestamp + 11 minutes);
        _buy(token, alice, 2);
        uint256 id = _lock(token, rewards, alice, 1);
        uint256 changed;
        uint256 frozen;
        for (uint8 level; level < 12; ++level) {
            vm.prank(creator);
            try IRegistry(InkAddresses.OPENSEA_TRANSFER_REGISTRY).setTransferSecurityLevelOfCollection(address(nft), level) {
                ++changed;
            } catch {
                continue;
            }
            vm.prank(alice);
            try nft.transferFrom(alice, bob, id) {
                vm.prank(bob);
                nft.transferFrom(bob, alice, id);
            } catch {
                ++frozen;
                emit log_named_uint("frozen at level", level);
            }
        }
        emit log_named_uint("levels the creator could set", changed);
        assertEq(frozen, 0, "creator could freeze holders");
        assertEq(changed, 0, "creator could change the rules");
    }
}
