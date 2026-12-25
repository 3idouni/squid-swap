// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";

import {SquidDeployer, InkAddresses} from "../../script/Deploy.s.sol";
import {PresaleList} from "../../script/PresaleAllowances.s.sol";
import {HarbourHook} from "../../src/HarbourHook.sol";
import {HarbourFeeLib} from "../../src/HarbourFeeLib.sol";
import {Harbourmaster} from "../../src/Harbourmaster.sol";

interface IERC721Balance {
    function balanceOf(address owner) external view returns (uint256);
}

/// @notice The Inkysquad presale (DECISIONS 12) against real Ink: a snapshot
/// from tools/presale-snapshot.mjs is checked against the chain at its block,
/// written through script/PresaleAllowances.s.sol's calls before launch, and
/// real holders then buy their allowance at the 3% floor while everyone
/// else pays the 90% launch fee.
///   INK_RPC_URL=https://rpc-gel.inkonchain.com forge test --match-path test/fork/PresaleFork.t.sol -vv
/// Skipped (not failed) when INK_RPC_URL is unset.
contract PresaleForkTest is Test, SquidDeployer, PresaleList {
    string internal constant FILE = "presale/trial-inkysquad-64234918.json";

    Deployment internal d;
    address[] internal accounts;
    uint256[] internal captains;
    address internal alice = makeAddr("alice");

    function setUp() public {
        string memory url = vm.envOr("INK_RPC_URL", string(""));
        if (bytes(url).length == 0) {
            vm.skip(true, "INK_RPC_URL not set");
            return;
        }
        uint256 snapshotBlock;
        (accounts, captains, snapshotBlock) = loadPresale(FILE);
        vm.createSelectFork(url, snapshotBlock);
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
            seedTick: -54420, // 0.00433 WETH per captain, the mainnet price
            seedRangeTicks: 63960,
            seedCaptain: 847e18,
            seedFirstCaptain: 500e18,
            seedFirstRangeTicks: 25080,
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

        // The script's calls, as the owner would send them, then launch.
        bytes[] memory calls = presaleCalls(accounts, captains);
        for (uint256 b; b < calls.length; ++b) {
            (bool ok,) = address(d.hook).call(calls[b]);
            assertTrue(ok, "setPresaleAllowances");
        }
        d.captain.launch();
        vm.deal(alice, 10 ether);
    }

    function test_SnapshotMatchesTheChain() public view {
        // Every 20th wallet, plus the first and last: its InkySquad balance at
        // the snapshot block gives its allowance (1 per NFT, at most 5).
        for (uint256 i; i < accounts.length; i += 20) {
            _checkHolder(i);
        }
        _checkHolder(accounts.length - 1);
        assertEq(accounts.length, 595);
    }

    function _checkHolder(uint256 i) internal view {
        uint256 nfts = IERC721Balance(INKYSQUAD).balanceOf(accounts[i]);
        assertEq(captains[i], nfts > 5 ? 5 : nfts, "allowance = min(NFTs, 5)");
        assertEq(d.hook.presaleAllowance(accounts[i]), captains[i] * 1e18, "written on-chain");
    }

    function test_RealHolderBuysAllowanceAtFloor() public {
        address holder = _holderWith(5);
        vm.deal(holder, 10 ether);
        assertEq(d.hook.buyFeeBps(holder), HarbourFeeLib.FLOOR_FEE_BPS);
        (uint256 quoted,,,) = d.quoter.quoteBuyExactCaptain(5e18, holder);

        vm.prank(holder);
        uint256 spent = d.router.buyExactCaptain{value: 1 ether}(5e18, holder, block.timestamp + 1);
        assertEq(spent, quoted);
        assertLt(spent, 0.025 ether, "five captains near 0.0045 ETH each");
        assertEq(d.captain.nftBalanceOf(holder), 5, "five captains drawn");
        assertEq(d.hook.presaleRemaining(holder), 0);
        assertFalse(d.hook.isTransferRestricted(holder));

        // Allowance used: the next buy is at the public launch fee.
        assertEq(d.hook.buyFeeBps(holder), HarbourFeeLib.LAUNCH_FEE_BPS);
        vm.prank(holder);
        vm.expectRevert(Harbourmaster.ExactOutputUnavailable.selector);
        d.router.buyExactCaptain{value: 1 ether}(1e18, holder, block.timestamp + 1);
    }

    function test_OneNftHolderCannotBuyTwo() public {
        address holder = _holderWith(1);
        vm.deal(holder, 1 ether);
        vm.prank(holder);
        vm.expectRevert();
        d.router.buyExactCaptain{value: 1 ether}(2e18, holder, block.timestamp + 1);
        vm.prank(holder);
        d.router.buyExactCaptain{value: 1 ether}(1e18, holder, block.timestamp + 1);
        assertEq(d.captain.nftBalanceOf(holder), 1);
    }

    function test_PublicPaysLaunchFee() public {
        assertEq(d.hook.presaleAllowance(alice), 0);
        assertEq(d.hook.buyFeeBps(alice), HarbourFeeLib.LAUNCH_FEE_BPS);
        vm.prank(alice);
        d.router.buyExactEth{value: 1 ether}(1, alice, block.timestamp + 1);
        assertTrue(d.hook.isTransferRestricted(alice), "90% buyers are marked");
    }

    function test_ListFrozenAtLaunch() public {
        address[] memory a = new address[](1);
        uint256[] memory n = new uint256[](1);
        (a[0], n[0]) = (alice, 5);
        vm.expectRevert(HarbourHook.AlreadyLaunched.selector);
        d.hook.setPresaleAllowances(a, n);
    }

    function _holderWith(uint256 n) internal view returns (address) {
        for (uint256 i; i < accounts.length; ++i) {
            // An EOA, so the test can sign for it with vm.prank.
            if (captains[i] == n && accounts[i].code.length == 0) return accounts[i];
        }
        revert("no such holder");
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
}
