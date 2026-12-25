// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";

import {SquidDeployer, InkAddresses} from "../../script/Deploy.s.sol";
import {VenueBanList, IV3FactoryLike} from "../../script/VenueBans.s.sol";
import {Captain404} from "../../src/Captain404.sol";

interface IV2FactoryLike {
    function createPair(address a, address b) external returns (address);
    function getPair(address a, address b) external view returns (address);
}

interface IVeloFactoryLike {
    function createPool(address a, address b, bool stable) external returns (address);
}

interface IClFactoryLike {
    function createPool(address a, address b, int24 tickSpacing, uint160 sqrtPriceX96) external returns (address);
}

/// @notice LAUNCH 1.12 against real Ink: the venue-ban list is applied before
/// launch, then CAPTAIN is refused by a pool of every kind of AMM on Ink,
/// while wallets and the Harbour keep working.
///   INK_RPC_URL=https://... forge test --match-path test/fork/VenueBansFork.t.sol -vv
/// Skipped (not failed) when INK_RPC_URL is unset.
contract VenueBansForkTest is Test, SquidDeployer, VenueBanList {
    Deployment internal d;
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    uint256 internal banned;

    function setUp() public {
        string memory url = vm.envOr("INK_RPC_URL", string(""));
        if (bytes(url).length == 0) {
            vm.skip(true, "INK_RPC_URL not set");
            return;
        }
        vm.createSelectFork(url);
        assertEq(block.chainid, InkAddresses.CHAIN_ID, "not Ink mainnet");

        Config memory cfg = Config({
            poolManager: InkAddresses.POOL_MANAGER,
            weth: InkAddresses.WETH,
            terminalPot: InkAddresses.TERMINAL_POT,
            create2Proxy: InkAddresses.CREATE2_PROXY,
            keeper: makeAddr("keeper"),
            creator: makeAddr("creator"),
            guardian: makeAddr("guardian"),
            owner: address(this),
            seedTick: 0,
            seedRangeTicks: 6000,
            seedCaptain: 500e18,
            seedFirstCaptain: 0,
            seedFirstRangeTicks: 0,
            minTideWeth: 0.01 ether,
            maxTideWeth: 10 ether,
            tideInterval: 6 hours,
            minDonationWeth: 0.01 ether,
            firstTideDelay: 8 hours,
            transferValidator: InkAddresses.OPENSEA_TRANSFER_REGISTRY,
            teamBeneficiary: address(0),
            teamVestingDuration: 0,
            launch: false,
            tideKeeper: address(this),
            fleetPoolManager: InkAddresses.CALAMARI_POOL_MANAGER,
            fleetHooks: InkAddresses.CALAMARI_AEGIS_HOOK,
            fleetTickSpacing: InkAddresses.CALAMARI_TICK_SPACING,
            fleetStocks: _inkStocks()
        });
        d = deployStack(cfg, address(this), _testAttributes());

        // LAUNCH 1.12, then launch.
        bytes32[] memory bans = venueBans(address(d.captain));
        banned = bans.length;
        for (uint256 i; i < bans.length; ++i) {
            d.captain.banVenueCodehash(bans[i], true);
        }
        d.captain.launch();

        // Past the launch-fee window and every recipient mark.
        vm.warp(block.timestamp + 2 days);
        vm.deal(alice, 10 ether);
        vm.prank(alice);
        d.router.buyExactEth{value: 2 ether}(1, alice, block.timestamp + 1);
        assertGt(d.captain.balanceOf(alice), 1e18, "alice holds CAPTAIN");
    }

    function _inkStocks() internal pure returns (address[] memory s) {
        s = new address[](4);
        s[0] = InkAddresses.W_ANTX;
        s[1] = InkAddresses.W_AAPLX;
        s[2] = InkAddresses.W_GMEX;
        s[3] = InkAddresses.W_RDDTX;
    }

    function _testAttributes() internal pure returns (uint8[] memory packed) {
        packed = new uint8[](MAX_ID);
        for (uint256 i; i < MAX_ID; ++i) {
            uint256 id = i + 1;
            if (id >= 885 && id <= 887) packed[i] = 0x80 | 10;
            else if (id == 888) packed[i] = 0x80 | 11;
            else packed[i] = uint8(0x80 | ((id % 4) << 4) | (1 + (id / 4) % 4));
        }
    }

    function _assertRefused(address pool, string memory what) internal {
        assertTrue(pool.code.length > 0, what);
        assertTrue(d.captain.bannedVenueCodehash(pool.codehash), what);
        vm.prank(alice);
        vm.expectRevert(Captain404.BannedVenue.selector);
        d.captain.transfer(pool, 1e18);
    }

    function test_Fork_ListSizeAndSealed() public {
        emit log_named_uint("hashes banned before launch", banned);
        assertGt(banned, 26 + 100, "fixed list + simulated v3 pools + Calamari");
        vm.expectRevert(Captain404.SealedAtLaunch.selector);
        d.captain.banVenueCodehash(keccak256("late"), true);
    }

    function test_Fork_V2PairsRefused() public {
        address[4] memory factories = [
            0xfe57A6BA1951F69aE2Ed4abe23e0f095DF500C04, // Uniswap v2 (official)
            0x458C5d5B75ccBA22651D2C5b61cB1EA1e0b0f95D, // UniswapV2Factory, 398 pairs
            0x63b54dBBD2DAbf89D5c536746e534711f6094199, // SquidswapV2Factory
            0x6c86ab200661512fDBd27Da4Bb87dF15609A2806 // 453 pairs, unverified
        ];
        for (uint256 i; i < factories.length; ++i) {
            address pair = IV2FactoryLike(factories[i]).createPair(address(d.captain), InkAddresses.WETH);
            _assertRefused(pair, "v2 pair");
        }
    }

    function test_Fork_VelodromeAndSlipstreamRefused() public {
        address pool = IVeloFactoryLike(0x31832f2a97Fd20664D76Cc421207669b55CE4BC0).createPool(
            address(d.captain), InkAddresses.WETH, false
        );
        _assertRefused(pool, "velodrome v2 pool");

        address[4] memory cl = [
            0x04625B046C69577EfC40e6c0Bb83CDBAfab5a55F,
            0x718E46d0962A66942E233760a8bd6038Ce54EdCD,
            0x7660BF2aDefC687C22906112ca323d60A00358cF,
            0xAbD524b6f8dAae68314Ad2fD7698cb65b4f8D398
        ];
        int24[4] memory spacings = [int24(200), 100, 50, 1];
        for (uint256 i; i < cl.length; ++i) {
            address p;
            for (uint256 s; s < spacings.length && p == address(0); ++s) {
                try IClFactoryLike(cl[i]).createPool(address(d.captain), InkAddresses.WETH, spacings[s], 2 ** 96)
                returns (address got) {
                    p = got;
                } catch {}
            }
            if (p == address(0)) {
                // 0xAbD5…D398 no longer creates pools for anyone (checked
                // 2026-12-18); the code of its existing pools is still banned.
                assertEq(cl[i], 0xAbD524b6f8dAae68314Ad2fD7698cb65b4f8D398, "only the retired factory refuses");
                assertTrue(d.captain.bannedVenueCodehash(address(0x7c0c9C9d498a61cC1A51717CCc890971f9543ef7).codehash));
                continue;
            }
            _assertRefused(p, "slipstream pool");
        }
    }

    function test_Fork_V3PoolsRefused() public {
        address[] memory fs = v3Factories();
        for (uint256 i; i < fs.length; ++i) {
            uint24 fee = IV3FactoryLike(fs[i]).feeAmountTickSpacing(3000) != 0 ? 3000 : 500;
            address pool = IV3FactoryLike(fs[i]).createPool(address(d.captain), InkAddresses.WETH, fee);
            _assertRefused(pool, "v3 pool vs WETH");
        }
        address usdcPool = IV3FactoryLike(fs[0]).createPool(
            address(d.captain), 0x2D270e6886d130D724215A266106e6832161EAEd, 500
        );
        _assertRefused(usdcPool, "uniswap v3 pool vs USDC");
    }

    function test_Fork_CalamariPoolManagerRefused() public {
        _assertRefused(InkAddresses.CALAMARI_POOL_MANAGER, "calamari v4 pool manager");
    }

    function test_Fork_WalletsAndHarbourStillWork() public {
        vm.prank(alice);
        d.captain.transfer(bob, 1e18);
        assertEq(d.captain.balanceOf(bob), 1e18);

        uint256 bal = d.captain.balanceOf(alice);
        vm.startPrank(alice);
        d.captain.approve(address(d.router), bal);
        uint256 ethOut = d.router.sellExactCaptainForEth(bal, 1, alice, block.timestamp + 1);
        vm.stopPrank();
        assertGt(ethOut, 0, "harbour sell");
    }
}
