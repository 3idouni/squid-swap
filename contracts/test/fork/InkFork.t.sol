// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {PoolId, PoolIdLibrary} from "v4-core/types/PoolId.sol";
import {StateLibrary} from "v4-core/libraries/StateLibrary.sol";

import {SquidDeployer, InkAddresses} from "../../script/Deploy.s.sol";
import {HarbourFeeLib} from "../../src/HarbourFeeLib.sol";
import {HarbourHook} from "../../src/HarbourHook.sol";

/// @dev The verified QuotronWethTerminalPot behind the Ink proxy
/// (impl 0x3229e13f…, `reference/quotrons-ink-pots/`).
interface ITerminalPotView {
    function donatedBy(address) external view returns (uint256);
    function pot() external view returns (uint256);
    function totalDonated() external view returns (uint256);
    function weth() external view returns (address);
    function paused() external view returns (bool);
}

interface IWethView {
    function balanceOf(address) external view returns (uint256);
}

/// @notice Ink mainnet fork: the deploy script's wiring against the real
/// PoolManager, real WETH, real CREATE2 proxy and real Terminal pot.
/// Skipped (not failed) when INK_RPC_URL is unset.
///
///   INK_RPC_URL=https://... ~/.foundry/bin/forge test --match-path test/fork/InkFork.t.sol -vv
contract InkForkTest is Test, SquidDeployer {
    using StateLibrary for IPoolManager;

    event Donated(address indexed from, uint256 amount, uint256 potAfter);

    Deployment internal d;
    Config internal cfg;
    IPoolManager internal pm;
    ITerminalPotView internal pot;

    address internal keeper = makeAddr("keeper");
    address internal creator = makeAddr("creator");
    address internal guardian = makeAddr("guardian");
    address internal alice = makeAddr("alice");

    function setUp() public {
        string memory url = vm.envOr("INK_RPC_URL", string(""));
        if (bytes(url).length == 0) {
            vm.skip(true, "INK_RPC_URL not set");
            return;
        }
        vm.createSelectFork(url);
        assertEq(block.chainid, InkAddresses.CHAIN_ID, "not Ink mainnet");

        pm = IPoolManager(InkAddresses.POOL_MANAGER);
        pot = ITerminalPotView(InkAddresses.TERMINAL_POT);
        assertEq(pot.weth(), InkAddresses.WETH, "Terminal pot WETH");

        // Script defaults except the seed, which stays at 1:1 so a 30 ETH buy
        // fills a 10 WETH tide with only a few captains; test-owned roles; the
        // test contract is the deployer and stays owner.
        cfg = Config({
            poolManager: InkAddresses.POOL_MANAGER,
            weth: InkAddresses.WETH,
            terminalPot: InkAddresses.TERMINAL_POT,
            create2Proxy: InkAddresses.CREATE2_PROXY,
            keeper: keeper,
            creator: creator,
            guardian: guardian,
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
            launch: true,
            tideKeeper: address(this),
            fleetPoolManager: InkAddresses.CALAMARI_POOL_MANAGER,
            fleetHooks: InkAddresses.CALAMARI_AEGIS_HOOK,
            fleetTickSpacing: InkAddresses.CALAMARI_TICK_SPACING,
            fleetStocks: _inkStocks()
        });
        d = deployStack(cfg, address(this), _testAttributes());

        vm.deal(alice, 100 ether);
    }

    /// @dev The production fleets: ANT, AAPL, GME, RDDT.
    function _inkStocks() internal pure returns (address[] memory s) {
        s = new address[](4);
        s[0] = InkAddresses.W_ANTX;
        s[1] = InkAddresses.W_AAPLX;
        s[2] = InkAddresses.W_GMEX;
        s[3] = InkAddresses.W_RDDTX;
    }

    /// @dev Same placeholder assignment as test/Harbour.t.sol (rank = id % 4).
    function _testAttributes() internal pure returns (uint8[] memory packed) {
        packed = new uint8[](MAX_ID);
        for (uint256 i; i < MAX_ID; ++i) {
            uint256 id = i + 1;
            if (id >= 885 && id <= 887) packed[i] = 0x80 | 10;
            else if (id == 888) packed[i] = 0x80 | 11;
            else packed[i] = uint8(0x80 | ((id % 4) << 4) | (1 + (id / 4) % 4));
        }
    }

    function _poolId() internal view returns (PoolId) {
        return PoolIdLibrary.toId(d.key);
    }

    // ── deployment ──────────────────────────────────────────────────

    function test_Fork_HookDeployedThroughProxyWithExactFlags() public view {
        assertEq(uint160(address(d.hook)) & 0x3FFF, 0x30CC, "hook flags");
        assertGt(address(d.hook).code.length, 0, "hook has code");
        assertEq(d.hook.owner(), address(this));
        assertEq(d.hook.keeper(), keeper);
        assertEq(d.hook.poolManager(), InkAddresses.POOL_MANAGER);
        assertEq(d.hook.weth(), InkAddresses.WETH);
        assertEq(
            address(d.hook),
            vm.computeCreate2Address(
                d.hookSalt,
                keccak256(
                    abi.encodePacked(
                        type(HarbourHook).creationCode,
                        abi.encode(
                            InkAddresses.POOL_MANAGER, address(d.captain), InkAddresses.WETH, keeper, address(this)
                        )
                    )
                ),
                InkAddresses.CREATE2_PROXY
            ),
            "address predicted for the proxy"
        );
    }

    function test_Fork_LaunchStateAgainstRealPoolManager() public view {
        assertTrue(d.captain.isLaunched());
        assertEq(d.captain.economicUnits(), MAX_ID * 1e18);
        assertEq(d.captain.setupAllowedCount(), 0);
        assertTrue(d.hook.poolRegistered());
        assertTrue(d.hook.sinksSealed());
        assertTrue(d.plunder.wiringSealed());
        assertTrue(d.plunder.attributesSealed());
        assertEq(d.captain.assignmentHash(), assignmentHashOf(_testAttributes()));
        assertGt(d.captain.balanceOf(InkAddresses.POOL_MANAGER), 499e18, "seed sits in the real PoolManager");
        assertEq(d.captain.nftBalanceOf(InkAddresses.POOL_MANAGER), 0);
        assertEq(address(d.tide.donationTarget()), InkAddresses.TERMINAL_POT);
        assertEq(d.tide.minTideWeth(), 0.01 ether);
        assertEq(d.tide.minTideInterval(), 6 hours);

        (uint160 sqrtPrice,, uint24 protocolFee, uint24 lpFee) = pm.getSlot0(_poolId());
        assertGt(sqrtPrice, 0, "pool initialised");
        assertEq(protocolFee, 0);
        assertEq(lpFee, 0, "dynamic fee starts at 0");
    }

    // ── the full loop: buy → anchor → tide → donate ─────────────────

    function test_Fork_BuyAnchorTideDonateAgainstRealTerminalPot() public {
        // Buy through the Harbourmaster during the 90% launch window.
        uint256 creatorBefore = IWethView(InkAddresses.WETH).balanceOf(creator);
        vm.prank(alice);
        uint256 out = d.router.buyExactEth{value: 30 ether}(1, alice, block.timestamp + 1);
        assertGt(out, 0);
        assertEq(d.captain.nftBalanceOf(alice), out / 1e18, "captains materialised");

        uint256 fee = 27 ether;
        (uint256 toPlunder, uint256 toLp, uint256 toDonation, uint256 toCreator) = HarbourFeeLib.carve(fee);
        assertEq(d.hook.plunderPot(), toPlunder);
        assertEq(d.hook.lpPot(), toLp);
        assertEq(d.hook.donationPot(), toDonation);
        assertEq(IWethView(InkAddresses.WETH).balanceOf(creator) - creatorBefore, toCreator);

        // LP fee is 0 on swap: the hook overrides it, so no fee growth accrues to LPs.
        (,,, uint24 lpFee) = pm.getSlot0(_poolId());
        assertEq(lpFee, 0, "lp fee after swap");
        (uint256 growth0, uint256 growth1) = pm.getFeeGrowthGlobals(_poolId());
        assertEq(growth0, 0, "no LP fee growth on currency0");
        assertEq(growth1, 0, "no LP fee growth on currency1");

        // Anchor once the recipient mark expires and the first-tide delay has passed.
        vm.warp(d.captain.launchedAt() + cfg.firstTideDelay + 1);
        uint256 id = d.captain.adriftOwned(alice)[0];
        vm.prank(alice);
        d.captain.anchor(id);
        assertTrue(d.captain.isAnchored(id));

        // Open a tide: capped at maxTideWeth, paid to the single anchored captain.
        uint256[] memory minOuts = new uint256[](d.plunder.fleetCount());
        for (uint256 f = 1; f < minOuts.length; ++f) {
            minOuts[f] = 1;
        }
        uint256 tided = d.tide.openTide(minOuts, block.timestamp);
        assertEq(tided, cfg.maxTideWeth, "capped by maxTideWeth");
        (uint256 pendingAmt, address token) = d.plunder.pending(id);
        assertEq(token, d.plunder.fleetTokens(d.plunder.fleetOf(id)), "paid in its trait's stock");
        assertGt(pendingAmt, 0);

        // Donate to the real Terminal pot: credited to the Tide address.
        uint256 donation = d.hook.donationPot();
        assertGe(donation, cfg.minDonationWeth);
        uint256 donatedBefore = pot.donatedBy(address(d.tide));
        uint256 potBefore = pot.pot();
        uint256 totalBefore = pot.totalDonated();
        uint256 potWethBefore = IWethView(InkAddresses.WETH).balanceOf(InkAddresses.TERMINAL_POT);

        vm.expectEmit(true, true, true, true, InkAddresses.TERMINAL_POT);
        emit Donated(address(d.tide), donation, potBefore + donation);
        uint256 sent = d.tide.donate();

        assertEq(sent, donation);
        assertEq(d.hook.donationPot(), 0);
        assertEq(pot.donatedBy(address(d.tide)), donatedBefore + donation, "donatedBy(tide) increased");
        assertEq(pot.pot(), potBefore + donation);
        assertEq(pot.totalDonated(), totalBefore + donation);
        assertEq(IWethView(InkAddresses.WETH).balanceOf(InkAddresses.TERMINAL_POT), potWethBefore + donation);
        assertEq(d.tide.totalDonated(), donation);
    }

    // ── stock fleets against Quotrons' real pools on Calamari ───────

    /// @dev One anchored captain per stock fleet: ids[f] has trait f.
    function _fleetSetup() internal returns (uint256[] memory ids) {
        d.hook.finalizeLaunchFees();
        // Captains are drawn at random: keep buying one at a time until every
        // fleet has one (a handful of buys, whatever the fork block).
        ids = new uint256[](5);
        uint256 found;
        for (uint256 tries; found < 4; ++tries) {
            require(tries < 40, "no captain drawn for a fleet");
            vm.deal(alice, 100 ether);
            vm.prank(alice);
            d.router.buyExactCaptain{value: 10 ether}(1e18, alice, block.timestamp + 1);
            uint256[] memory adrift = d.captain.adriftOwned(alice);
            for (uint256 i; i < adrift.length; ++i) {
                if (adrift[i] >= 885) continue;
                uint8 f = d.plunder.fleetOf(adrift[i]);
                if (ids[f] != 0) continue;
                ids[f] = adrift[i];
                ++found;
                vm.prank(alice);
                d.captain.anchor(adrift[i]);
            }
        }
        vm.warp(d.captain.launchedAt() + cfg.firstTideDelay + 1);
    }

    function _claimIds(uint256[] memory ids) internal pure returns (uint256[] memory out) {
        out = new uint256[](4);
        for (uint256 f = 1; f < 5; ++f) {
            out[f - 1] = ids[f];
        }
    }

    function test_Fork_FleetsBuyRealStocksThroughCalamari() public {
        uint256[] memory ids = _fleetSetup();
        assertEq(d.plunder.fleetCount(), 5);
        assertEq(address(d.tide.fleetPoolManager()), InkAddresses.CALAMARI_POOL_MANAGER);

        uint256[] memory minOuts = new uint256[](5);
        for (uint256 f = 1; f < 5; ++f) {
            minOuts[f] = 1;
        }
        uint256 tided = d.tide.openTide(minOuts, block.timestamp);
        assertGt(tided, 0);
        emit log_named_decimal_uint("tide (WETH)", tided, 18);

        address[] memory stocks = _inkStocks();
        for (uint256 f = 1; f < 5; ++f) {
            uint256[] memory p = d.plunder.pendingAll(ids[f]);
            assertGt(p[f], 0, "stock bought through the real pool");
            assertEq(p[0], 0, "never WETH");
            assertGt(d.plunder.goldPending(stocks[f - 1]), 0, "the Legends' basket holds it too");
            assertGe(IWethView(stocks[f - 1]).balanceOf(address(d.plunder)), p[f], "Plunder holds it");
            emit log_named_decimal_uint("stock received", p[f], 18);
        }
        assertEq(IWethView(InkAddresses.WETH).balanceOf(address(d.plunder)), 0, "Plunder holds no WETH");
        assertEq(address(d.tide).balance, 0, "no ETH left in the Tide");
        assertEq(IWethView(InkAddresses.WETH).balanceOf(address(d.tide)), 0, "no WETH left in the Tide");

        // Claim: the holder receives the real wrapped xStocks, and no WETH.
        vm.prank(alice);
        d.plunder.claim(_claimIds(ids));
        for (uint256 f = 1; f < 5; ++f) {
            assertGt(IWethView(stocks[f - 1]).balanceOf(alice), 0, "claimed as stock");
        }
    }

    function test_Fork_FleetQuotesMatchCalamariFills() public {
        _fleetSetup();
        (uint256 amount, uint256[] memory outs) = d.tide.quoteTide();
        uint256 tided = d.tide.openTide(outs, block.timestamp);
        assertEq(tided, amount);
        address[] memory stocks = _inkStocks();
        for (uint256 f = 1; f < 5; ++f) {
            assertGt(outs[f], 0, "quoted");
            assertEq(IWethView(stocks[f - 1]).balanceOf(address(d.plunder)), outs[f], "bought exactly what was quoted");
            emit log_named_decimal_uint("quoted and filled", outs[f], 18);
        }
        assertEq(d.tide.carried(), 0);
    }

    function test_Fork_MissedMinimumsWaitInTheTide() public {
        uint256[] memory ids = _fleetSetup();
        uint256[] memory minOuts = new uint256[](5);
        for (uint256 f = 1; f < 5; ++f) {
            minOuts[f] = type(uint256).max;
        }
        uint256 tided = d.tide.openTide(minOuts, block.timestamp);
        for (uint256 f = 1; f < 5; ++f) {
            uint256[] memory p = d.plunder.pendingAll(ids[f]);
            assertEq(p[f] + p[0], 0, "nothing paid, and not WETH");
        }
        assertEq(d.tide.carried(), tided, "the whole tide waits");
        assertEq(IWethView(InkAddresses.WETH).balanceOf(address(d.tide)), tided);

        // The next tide buys it all.
        vm.warp(block.timestamp + d.tide.minTideInterval());
        vm.deal(alice, 10 ether);
        vm.prank(alice);
        d.router.buyExactEth{value: 3 ether}(1, alice, block.timestamp + 1);
        for (uint256 f = 1; f < 5; ++f) {
            minOuts[f] = 1;
        }
        d.tide.openTide(minOuts, block.timestamp);
        assertEq(d.tide.carried(), 0);
        for (uint256 f = 1; f < 5; ++f) {
            assertGt(d.plunder.pendingAll(ids[f])[f], 0);
        }
    }
}
