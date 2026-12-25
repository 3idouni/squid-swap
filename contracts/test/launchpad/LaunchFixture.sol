// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {PoolManager} from "v4-core/PoolManager.sol";
import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {IHooks} from "v4-core/interfaces/IHooks.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {TickMath} from "v4-core/libraries/TickMath.sol";

import {LaunchFactory} from "../../src/launchpad/LaunchFactory.sol";
import {LaunchHook} from "../../src/launchpad/LaunchHook.sol";
import {LaunchNFT} from "../../src/launchpad/LaunchNFT.sol";
import {LaunchQuoter} from "../../src/launchpad/LaunchQuoter.sol";
import {LaunchRewards} from "../../src/launchpad/LaunchRewards.sol";
import {LaunchRouter} from "../../src/launchpad/LaunchRouter.sol";
import {LaunchToken} from "../../src/launchpad/LaunchToken.sol";
import {MockWETH} from "../mocks/MockWETH.sol";
import {MockStock} from "../mocks/MockStock.sol";
import {MockEntropy} from "../mocks/MockEntropy.sol";
import {FleetLiquidity} from "../utils/FleetLiquidity.sol";
import {HookMiner} from "../utils/HookMiner.sol";

/// @notice The whole launchpad on a real v4 PoolManager, plus one stock pool
/// (10 stock per ETH) and a stand-in for the random-number source.
abstract contract LaunchFixture is Test {
    address internal constant WETH = 0x4200000000000000000000000000000000000006;
    uint256 internal constant UNIT = 1e18;
    uint256 internal constant FEE = 0.01 ether;
    string internal constant ART = "ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi/";

    IPoolManager internal pm;
    PoolManager internal stockPm;
    MockWETH internal weth = MockWETH(payable(WETH));
    MockEntropy internal entropy;
    MockStock internal stock;
    FleetLiquidity internal stockLp;
    LaunchHook internal hook;
    LaunchRouter internal router;
    LaunchQuoter internal quoter;
    LaunchFactory internal factory;

    address internal admin = makeAddr("admin");
    address internal treasury = makeAddr("treasury");
    address internal creator = makeAddr("creator");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal carol = makeAddr("carol");

    function setUp() public virtual {
        vm.warp(1_800_000_000);
        vm.roll(1_000);
        pm = new PoolManager(address(this));
        vm.etch(WETH, address(new MockWETH()).code);
        entropy = new MockEntropy();
        stockPm = new PoolManager(address(this));
        stock = new MockStock("wANTx");

        bytes memory args = abi.encode(address(pm), WETH, address(this));
        (address at, bytes32 salt) = HookMiner.find(address(this), 0x20CC, type(LaunchHook).creationCode, args);
        hook = new LaunchHook{salt: salt}(address(pm), WETH, address(this));
        assertEq(address(hook), at);
        router = new LaunchRouter(address(pm), WETH, address(hook));

        PoolKey[] memory stocks = new PoolKey[](1);
        stocks[0] = PoolKey(Currency.wrap(address(0)), Currency.wrap(address(stock)), 3000, 60, IHooks(address(0)));
        string[] memory reserved = new string[](3);
        (reserved[0], reserved[1], reserved[2]) = ("ETH", "CAPTAIN", "TRIDENT");
        factory = new LaunchFactory(
            hook,
            address(new LaunchToken(address(pm), address(router), address(hook), WETH)),
            address(new LaunchNFT(address(0))),
            address(new LaunchRewards(WETH, address(entropy), address(stockPm))),
            admin,
            treasury,
            FEE,
            stocks,
            reserved
        );
        hook.wire(address(factory), address(router));
        quoter = new LaunchQuoter(hook);

        stockPm.initialize(stocks[0], TickMath.getSqrtPriceAtTick(23040));
        stockLp = new FleetLiquidity(stockPm);
        vm.deal(address(stockLp), 10_000 ether);
        stock.mint(address(stockLp), 1_000_000 ether);
        stockLp.add(stocks[0], 23040 - 6000, 23040 + 6000, 1e21);

        address[4] memory people = [creator, alice, bob, carol];
        for (uint256 i; i < people.length; ++i) {
            vm.deal(people[i], 10_000 ether);
        }
    }

    function params() internal pure returns (LaunchFactory.Params memory p) {
        p.name = "Test Sailors";
        p.symbol = "SAIL";
        p.baseURI = ART;
        p.tierCounts = new uint32[](3);
        p.tierWeights = new uint32[](3);
        (p.tierCounts[0], p.tierCounts[1], p.tierCounts[2]) = (5, 45, 150); // 200 NFTs
        (p.tierWeights[0], p.tierWeights[1], p.tierWeights[2]) = (80, 25, 10);
        p.startPrice = 0.002 ether;
        p.royaltyBps = 500;
    }

    struct Set {
        LaunchToken token;
        LaunchNFT nft;
        LaunchRewards rewards;
    }

    function approve(address who, LaunchFactory.Params memory p) internal returns (bytes32) {
        vm.prank(admin);
        return factory.approveLaunch(who, p);
    }

    function launch(LaunchFactory.Params memory p) internal returns (Set memory s) {
        approve(creator, p);
        uint256 fee = factory.launchFee();
        vm.prank(creator);
        LaunchFactory.Collection memory c = factory.launch{value: fee}(p);
        s = Set(LaunchToken(c.token), LaunchNFT(c.nft), LaunchRewards(payable(c.rewards)));
    }

    /// @dev Launch, and move past the first minutes' buy limit.
    function launchOpen(LaunchFactory.Params memory p) internal returns (Set memory s) {
        s = launch(p);
        skipBlocks(11 minutes);
    }

    function skipBlocks(uint256 time) internal {
        vm.warp(block.timestamp + time);
        vm.roll(block.number + time);
    }

    function buy(Set memory s, address who, uint256 tokens) internal returns (uint256 paid) {
        (uint256 ethIn,) = quoter.quoteBuyExactTokens(address(s.token), tokens);
        vm.prank(who);
        paid = router.buyExactTokens{value: ethIn}(address(s.token), tokens, who, block.timestamp);
    }

    function sell(Set memory s, address who, uint256 tokens) internal returns (uint256 got) {
        vm.startPrank(who);
        s.token.approve(address(router), tokens);
        got = router.sellExactTokens(address(s.token), tokens, 1, who, block.timestamp);
        vm.stopPrank();
    }

    /// @dev Lock in one loose NFT without its draw.
    function lockOnly(Set memory s, address who) internal returns (uint256 id) {
        uint256 loose = s.token.looseOwned(who)[0];
        uint256 fee = s.rewards.drawFee();
        vm.prank(who);
        id = s.token.lockIn{value: fee}(loose);
    }

    /// @dev Lock in one loose NFT and deliver its draw.
    function lock(Set memory s, address who, uint256 seed) internal returns (uint256 id) {
        id = lockOnly(s, who);
        entropy.deliver(entropy.next() - 1, bytes32(seed));
    }

    function unlock(Set memory s, address who, uint256 id) internal returns (uint256 fee) {
        fee = s.token.exitFee();
        vm.prank(who);
        s.token.unlock{value: fee}(id);
    }

    function ids(uint256 a) internal pure returns (uint256[] memory list) {
        list = new uint256[](1);
        list[0] = a;
    }

    receive() external payable {}
}
