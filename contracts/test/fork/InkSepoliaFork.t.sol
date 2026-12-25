// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {PoolManager} from "v4-core/PoolManager.sol";

import {SepoliaDeployer, InkSepoliaAddresses, SmokeSailor} from "../../script/DeploySepolia.s.sol";
import {MockTerminalPot} from "../mocks/MockTerminalPot.sol";

/// @notice Runs exactly what `DeploySepolia` broadcasts, on a fork of Ink
/// Sepolia, including the one-transaction smoke loop. Skipped without
/// INK_SEPOLIA_RPC_URL.
contract InkSepoliaForkTest is Test, SepoliaDeployer {
    SepoliaRun internal r;

    function setUp() public {
        string memory url = vm.envOr("INK_SEPOLIA_RPC_URL", string(""));
        if (bytes(url).length == 0) {
            vm.skip(true, "INK_SEPOLIA_RPC_URL not set");
            return;
        }
        vm.createSelectFork(url);
        assertEq(block.chainid, InkSepoliaAddresses.CHAIN_ID, "not Ink Sepolia");

        address pm = address(new PoolManager(address(this)));
        address pot = address(new MockTerminalPot(InkSepoliaAddresses.WETH));
        r = deploySepolia(address(this), sepoliaConfig(address(this), pm, pot), placeholderAttributes());
    }

    function test_SepoliaFork_FullLoopInOneTransaction() public {
        vm.deal(address(this), 1 ether);
        (uint256 out, uint256 id, uint256 tided, uint256 carried, uint256 donated) =
            r.sailor.sail{value: 0.01 ether}(r.d.router, r.d.captain, r.d.plunder, r.d.tide, InkSepoliaAddresses.WETH);
        assertGe(out / 1e18, 5, "0.01 ETH buys several captains at the testnet seed price");
        assertTrue(r.d.captain.isAnchored(id));
        assertGt(tided, 0);
        assertEq(carried, tided, "no stock pool on Sepolia: the tide waits in the Tide");
        assertGt(donated, 0);
        assertEq(MockTerminalPot(r.terminalPot).donatedBy(address(r.d.tide)), donated);
        assertEq(r.d.captain.economicUnits(), 888e18);
    }

    function test_SepoliaFork_SeedPriceIsWethPerCaptain() public view {
        // ~0.001 WETH/CAPTAIN: a tiny buy gets ~0.96 CAPTAIN per 0.001 WETH after the 3% fee.
        (uint256 out,,,) = r.d.quoter.quoteBuyExactEth(0.001 ether, address(0xBEEF));
        assertApproxEqRel(out, uint256(0.97e18) * 1000 / 1006, 0.01e18);
    }
}
