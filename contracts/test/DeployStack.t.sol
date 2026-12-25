// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {PoolManager} from "v4-core/PoolManager.sol";

import {SquidDeployer, Deploy} from "../script/Deploy.s.sol";
import {SepoliaDeployer} from "../script/DeploySepolia.s.sol";
import {HarbourFeeLib} from "../src/HarbourFeeLib.sol";
import {TeamVesting} from "../src/TeamVesting.sol";
import {MockWETH} from "./mocks/MockWETH.sol";
import {MockTerminalPot} from "./mocks/MockTerminalPot.sol";

/// @notice Runs the real deploy path (`deployStack`, CREATE2 proxy and all)
/// offline, with WETH placed below and above CAPTAIN's address, to prove the
/// seed price means the same thing in both orderings.
contract DeployStackTest is Test, SepoliaDeployer {
    /// @dev Runtime code of 0x4e59b448…956C, identical on Ink and Ink Sepolia (read 2026-10-18).
    bytes internal constant CREATE2_PROXY_CODE =
        hex"7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";
    address internal constant PROXY = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    address internal _pm;

    function _deployWith(address wethAt) internal returns (Deployment memory d) {
        d = _deployWithSeed(wethAt, sepoliaConfig(address(this), address(0), address(0)));
    }

    /// @dev Deploys with `seed`'s seedTick / seedRangeTicks / seedCaptain and team vesting.
    function _deployWithSeed(address wethAt, Config memory seed) internal returns (Deployment memory d) {
        vm.etch(PROXY, CREATE2_PROXY_CODE);
        vm.etch(wethAt, address(new MockWETH()).code);
        address pm = address(new PoolManager(address(this)));
        _pm = pm;
        address pot = address(new MockTerminalPot(wethAt));
        Config memory cfg = sepoliaConfig(address(this), pm, pot);
        cfg.weth = wethAt;
        cfg.create2Proxy = PROXY;
        cfg.seedTick = seed.seedTick;
        cfg.seedRangeTicks = seed.seedRangeTicks;
        cfg.seedCaptain = seed.seedCaptain;
        cfg.seedFirstCaptain = seed.seedFirstCaptain;
        cfg.seedFirstRangeTicks = seed.seedFirstRangeTicks;
        cfg.teamBeneficiary = seed.teamBeneficiary;
        cfg.teamVestingDuration = seed.teamVestingDuration;
        d = deploySepolia(address(this), cfg, placeholderAttributes()).d;
    }

    function _quote(Deployment memory d, uint256 ethIn) internal view returns (uint256 out) {
        (out,,,) = d.quoter.quoteBuyExactEth(ethIn, address(0xBEEF));
    }

    /// @dev Regression: SQUID_SEED_TICK used to go to the pool unchanged, so
    /// the launch price inverted whenever CAPTAIN sorted above WETH.
    function test_SeedPrice_SameInBothAddressOrderings() public {
        Deployment memory low = _deployWith(address(0x0000000000000000000000000000000000001111));
        Deployment memory high = _deployWith(address(0xFFfFfFffFFfffFFfFFfFFFFFffFFFffffFfFFFfF));
        assertFalse(low.captainIsCurrency0, "WETH sorts below CAPTAIN");
        assertTrue(high.captainIsCurrency0, "WETH sorts above CAPTAIN");
        assertEq(_quote(low, 0.01 ether), _quote(high, 0.01 ether), "small buy identical");
        assertEq(_quote(low, 0.2 ether), _quote(high, 0.2 ether), "large buy identical");
    }

    function test_SeedPrice_IsWethPerCaptain() public {
        Deployment memory d = _deployWith(address(0x0000000000000000000000000000000000001111));
        // Seed tick -69060 is ~0.001 WETH/CAPTAIN; the range starts 60 ticks
        // above it, so a tiny buy fills at ~0.001006 after the 3% fee.
        uint256 small = _quote(d, 0.001 ether);
        assertApproxEqRel(small, uint256(0.97e18) * 1000 / 1006, 0.01e18, "~0.964 CAPTAIN per 0.001 WETH");
        // 0.2 WETH walks up a 500-CAPTAIN range: fewer per WETH, still well over 100.
        uint256 large = _quote(d, 0.2 ether);
        assertGt(large, 150e18);
        assertLt(large, small * 200);
    }

    function test_SeedUsesAtMostTheRequestedCaptain() public {
        Deployment memory d = _deployWith(address(0x0000000000000000000000000000000000001111));
        uint256 inPool = d.captain.balanceOf(_pm);
        assertLe(inPool, 500e18);
        assertGt(inPool, 499e18, "within 1 CAPTAIN of the request");
    }

    /// @dev Decision 5: the first captain costs about $7, fee included, at
    /// ETH ~$1,565 (2026-12-24).
    function test_MainnetSeedDefaults_FirstCaptainCostsAbout0Point0045Weth() public {
        Config memory m = new Deploy().inkConfig(address(this));
        assertEq(m.seedTick, -54420, "0.00433 WETH per CAPTAIN");
        assertEq(m.seedRangeTicks, 63960, "x600 price range");
        assertEq(m.seedFirstCaptain, 500e18, "first part of the curve");
        assertEq(m.seedFirstRangeTicks, 25080, "x12.3 over the first part");
        assertEq(m.seedCaptain, 847e18, "all but the team's 40");
        // Decision 6: a tide after ~$1.3k of trading, up to four a day.
        assertEq(m.minTideWeth, 0.01 ether, "min tide");
        assertEq(m.tideInterval, 6 hours, "tide interval");
        assertEq(m.maxTideWeth % m.minTideWeth, 0, "max is a multiple of min");
        // Decision 12: 6 h presale window; first tide after every mark has expired.
        assertEq(HarbourFeeLib.LAUNCH_FEE_DEADLINE, 6 hours, "presale window");
        assertEq(m.firstTideDelay, 8 hours, "first tide");
        assertGe(m.firstTideDelay, HarbourFeeLib.LAUNCH_FEE_DEADLINE + HarbourFeeLib.BUYER_COOLDOWN);
        Deployment memory d = _deployWithSeed(address(0x0000000000000000000000000000000000001111), m);
        (uint256 ethIn,,,) = d.quoter.quoteBuyExactCaptain(1e18, address(0xBEEF));
        assertApproxEqRel(ethIn, 0.00447 ether, 0.01e18, "1 CAPTAIN incl. the 3% fee");
        assertApproxEqAbs(d.captain.balanceOf(_pm), 847e18, 1e18, "seed in the pool");
        // Decision 6: every emergency pause ends on its own within a day.
        assertEq(d.captain.PAUSE_MAX(), 24 hours, "token pause");
        assertEq(d.hook.PAUSE_MAX(), 24 hours, "hook pause");
        assertEq(d.plunder.PAUSE_MAX(), 24 hours, "plunder pause");
    }

    /// @dev Decision 6: the team keeps 40 CAPTAIN, vesting linearly over 30
    /// days from launch, no cliff (2026-11-16), plus the Gold Legend (since
    /// 2026-12-03 the Basket Legends are in the draw).
    function test_TeamVesting_FortyCaptainLinearOverThirtyDays() public {
        Config memory m = new Deploy().inkConfig(address(this));
        assertEq(m.teamBeneficiary, m.owner, "beneficiary defaults to the owner");
        assertEq(m.teamVestingDuration, 30 days);
        address team = makeAddr("team");
        m.teamBeneficiary = team;
        Deployment memory d = _deployWithSeed(address(0x0000000000000000000000000000000000001111), m);
        TeamVesting v = d.teamVesting;

        uint256 locked = d.captain.balanceOf(address(v));
        assertEq(d.captain.balanceOf(address(this)), 0, "deployer keeps no fungible CAPTAIN");
        assertEq(locked + d.captain.balanceOf(_pm), 887e18, "pool + vesting = every drawable CAPTAIN");
        assertGe(locked, 40e18);
        assertLt(locked, 41e18, "at most 5% of the 888 with the Gold Legend");
        assertEq(d.captain.adriftOwned(address(v)).length, 0, "exempt: draws no captain while locked");
        assertEq(v.releasable(), 0, "nothing at launch");
        vm.expectRevert(TeamVesting.NothingToRelease.selector);
        v.release();

        vm.warp(d.captain.launchedAt() + 15 days);
        vm.prank(makeAddr("anyone"));
        uint256 half = v.release();
        assertEq(half, locked / 2, "half after 15 days");
        assertEq(d.captain.balanceOf(team), half, "only the beneficiary receives");
        assertEq(d.captain.adriftOwned(team).length, half / 1e18, "whole units become captains");

        vm.warp(d.captain.launchedAt() + 30 days);
        v.release();
        assertEq(d.captain.balanceOf(team), locked, "all released at 30 days");
        assertEq(d.captain.balanceOf(address(v)), 0);
        vm.expectRevert(TeamVesting.NothingToRelease.selector);
        v.release();
    }

    function test_HookIsDeployedThroughTheProxyWithSixFlags() public {
        Deployment memory d = _deployWith(address(0x0000000000000000000000000000000000001111));
        assertEq(uint160(address(d.hook)) & 0x3FFF, 0x30CC);
        assertTrue(d.captain.isLaunched());
    }

    function test_RejectsSeedTickNotMultipleOf60() public {
        vm.etch(PROXY, CREATE2_PROXY_CODE);
        MockWETH weth = new MockWETH();
        Config memory cfg = sepoliaConfig(address(this), address(new PoolManager(address(this))), address(weth));
        cfg.weth = address(weth);
        cfg.terminalPot = address(new MockTerminalPot(address(weth)));
        cfg.seedTick = -69061;
        vm.expectRevert(abi.encodeWithSelector(SquidDeployer.BadSeed.selector, "seedTick must be a multiple of 60"));
        this.externalDeploy(cfg);
    }

    /// @dev Decision 5: the two-part curve, on the real mainnet defaults and in
    /// both address orderings. Buys walk through the join at 500 CAPTAIN; every
    /// quote must equal what the trade really costs.
    function test_TwoPartCurve_PricesAndJoin_WethLow() public {
        _checkCurve(address(0x0000000000000000000000000000000000001111));
    }

    function test_TwoPartCurve_PricesAndJoin_WethHigh() public {
        _checkCurve(address(0xFFfFfFffFFfffFFfFFfFFFFFffFFFffffFfFFFfF));
    }

    /// @dev Buys in lots of 50 (the block gas limit caps one buy near 200).
    function _checkCurve(address wethAt) internal {
        Deployment memory d = _deployWithSeed(wethAt, new Deploy().inkConfig(address(this)));
        address buyer = makeAddr("curve-buyer");
        vm.deal(buyer, 1000 ether);
        uint256 spent;
        for (uint256 lot = 1; lot <= 16; ++lot) {
            // Lots end at 475 and 525, so one buy crosses the join.
            uint256 n = lot == 1 ? 25e18 : 50e18;
            (uint256 quoted,,,) = d.quoter.quoteBuyExactCaptain(n, buyer);
            vm.prank(buyer);
            uint256 paid = d.router.buyExactCaptain{value: quoted}(n, buyer, block.timestamp + 1);
            assertEq(paid, quoted, "quote = trade");
            spent += paid;
            if (lot == 10) assertApproxEqRel(spent, 6.629 ether, 0.002e18, "475 bought");
            if (lot == 11) assertApproxEqRel(spent, 9.309 ether, 0.002e18, "525 bought, across the join");
        }
        assertEq(d.captain.balanceOf(buyer), 775e18);
        assertEq(d.captain.nftBalanceOf(buyer), 775, "one captain each");
        (uint256 next,,,) = d.quoter.quoteBuyExactCaptain(1e18, buyer);
        assertGt(next, 0.4 ether, "far above the start");

        // One sale back down through the join, then everything else.
        vm.startPrank(buyer);
        d.captain.approve(address(d.router), type(uint256).max);
        uint256 back;
        uint256[3] memory sells = [uint256(300e18), 300e18, 175e18];
        for (uint256 i; i < 3; ++i) {
            (uint256 quotedOut,,,) = d.quoter.quoteSellExactCaptain(sells[i], buyer);
            uint256 got = d.router.sellExactCaptainForEth(sells[i], quotedOut, buyer, block.timestamp + 1);
            assertEq(got, quotedOut, "sell quote = trade");
            back += got;
        }
        vm.stopPrank();
        assertEq(d.captain.balanceOf(buyer), 0);
        assertEq(d.captain.nftBalanceOf(buyer), 0, "all dissolved");
        // 3% each way and nothing else is lost: the pool pays back what it took.
        assertApproxEqRel(back, spent * 97 / 100 * 97 / 100, 0.0001e18, "round trip costs only the fees");
        (uint256 first,,,) = d.quoter.quoteBuyExactCaptain(1e18, buyer);
        assertApproxEqRel(first, 0.00447 ether, 0.01e18, "back at the start price");
    }

    function test_TwoPartSeed_RejectsBadSettings() public {
        Config memory m = new Deploy().inkConfig(address(this));
        bytes memory badCaptain =
            abi.encodeWithSelector(SquidDeployer.BadSeed.selector, "seedFirstCaptain must be in (0, seedCaptain)");
        bytes memory badRange = abi.encodeWithSelector(
            SquidDeployer.BadSeed.selector, "seedFirstRangeTicks must be a multiple of 60 in (60, seedRangeTicks)"
        );
        _expectBadSeed(m, 0, 25080, badCaptain);
        _expectBadSeed(m, 847e18, 25080, badCaptain);
        _expectBadSeed(m, 500e18, 0, badRange);
        _expectBadSeed(m, 500e18, 25081, badRange);
        _expectBadSeed(m, 500e18, 63960, badRange);
    }

    function _expectBadSeed(Config memory m, uint256 firstCaptain, int24 firstRange, bytes memory err) internal {
        m.seedFirstCaptain = firstCaptain;
        m.seedFirstRangeTicks = firstRange;
        vm.expectRevert(err);
        this.externalCheckSeed(m);
    }

    function externalCheckSeed(Config memory cfg) external pure {
        _checkSeed(cfg);
    }

    function externalDeploy(Config memory cfg) external {
        withTestFleet(cfg);
        deployStack(cfg, address(this), placeholderAttributes());
    }
}
