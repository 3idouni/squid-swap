// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test, console2} from "forge-std/Test.sol";
import {PoolManager} from "v4-core/PoolManager.sol";

import {SepoliaDeployer} from "../script/DeploySepolia.s.sol";
import {MockWETH} from "./mocks/MockWETH.sol";
import {MockTerminalPot} from "./mocks/MockTerminalPot.sol";

/// @notice Decision aid, not a pass/fail test: deploys the real stack for each
/// seed scenario and prints what buyers pay at the 3% floor. Run with
///   ~/.foundry/bin/forge test --match-contract SeedScenarios -vv
/// Prices are WETH per CAPTAIN at the seed tick; every CAPTAIN not seeded
/// stays with the deployer.
contract SeedScenarios is Test, SepoliaDeployer {
    bytes internal constant CREATE2_PROXY_CODE =
        hex"7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";
    address internal constant PROXY = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    address internal constant WETH_AT = address(0x0000000000000000000000000000000000001111);

    struct Scenario {
        string label;
        int24 tick;
        uint256 seedCaptain;
        int24 range;
        uint256 firstCaptain;
        int24 firstRange;
    }

    function _deploy(Scenario memory s) internal returns (Deployment memory d) {
        vm.etch(PROXY, CREATE2_PROXY_CODE);
        vm.etch(WETH_AT, address(new MockWETH()).code);
        address pm = address(new PoolManager(address(this)));
        Config memory cfg = sepoliaConfig(address(this), pm, address(new MockTerminalPot(WETH_AT)));
        cfg.weth = WETH_AT;
        cfg.create2Proxy = PROXY;
        cfg.seedTick = s.tick;
        cfg.seedCaptain = s.seedCaptain;
        cfg.seedRangeTicks = s.range;
        cfg.seedFirstCaptain = s.firstCaptain;
        cfg.seedFirstRangeTicks = s.firstRange;
        d = deploySepolia(address(this), cfg, placeholderAttributes()).d;
    }

    /// @dev ETH (incl. 3% fee) to buy exactly `n` whole CAPTAIN, or 0 if the seed cannot fill it.
    function _cost(Deployment memory d, uint256 n) internal view returns (uint256) {
        try d.quoter.quoteBuyExactCaptain(n * 1e18, address(0xBEEF)) returns (uint256 ethIn, uint256, uint256, uint256) {
            return ethIn;
        } catch {
            return 0;
        }
    }

    function _eth(uint256 w) internal pure returns (string memory) {
        if (w == 0) return "n/a";
        uint256 whole = w / 1e18;
        uint256 frac = (w % 1e18) / 1e14; // 4 dp
        string memory f = vm.toString(frac);
        while (bytes(f).length < 4) f = string.concat("0", f);
        return string.concat(vm.toString(whole), ".", f);
    }

    function _print(Scenario memory s) internal {
        Deployment memory d = _deploy(s);
        console2.log(
            string.concat(
                s.label, " | ", _eth(_cost(d, 1)), " | ", _eth(_cost(d, 10)), " | ", _eth(_cost(d, 50)), " | ", _eth(_cost(d, 100)), " | ",
                string.concat(_eth(_cost(d, 250)), " | ", _eth(_cost(d, 500)), " | ", _eth(_cost(d, 800)))
            )
        );
    }

    // Columns: ETH (incl. 3% fee) to buy exactly 1 | 10 | 50 | 100 | 250 | 500 | 800 CAPTAIN.
    // Supply is 888 (887 fungible), so at most 887 can be seeded.
    function test_Print_A_LowPrice() public {
        _print(Scenario("0.01 WETH, 500 seeded, x10 range", -46080, 500e18, 23040, 0, 0));
        _print(Scenario("0.01 WETH, 800 seeded, x10 range", -46080, 800e18, 23040, 0, 0));
        _print(Scenario("0.01 WETH, 800 seeded, x100 range", -46080, 800e18, 46080, 0, 0));
    }

    function test_Print_B_MidPrice() public {
        _print(Scenario("0.05 WETH, 500 seeded, x10 range", -29940, 500e18, 23040, 0, 0));
        _print(Scenario("0.05 WETH, 800 seeded, x10 range", -29940, 800e18, 23040, 0, 0));
    }

    function test_Print_C_HigherPrice() public {
        _print(Scenario("0.1 WETH, 500 seeded, x10 range", -23040, 500e18, 23040, 0, 0));
        _print(Scenario("0.1 WETH, 800 seeded, x10 range", -23040, 800e18, 23040, 0, 0));
        _print(Scenario("0.25 WETH, 800 seeded, x10 range", -13860, 800e18, 23040, 0, 0));
    }

    /// @dev Each materialised captain costs gas (draw + storage + mirror event),
    /// so one buy can only mint so many. Ink's block gas limit is 30M.
    function test_Print_E_GasPerBuy() public {
        Deployment memory d = _deploy(Scenario("gas", -69060, 800e18, 23040, 0, 0));
        address buyer = makeAddr("gas-buyer");
        vm.deal(buyer, 100 ether);
        uint256[5] memory sizes = [uint256(10), 50, 100, 150, 200];
        console2.log("whole CAPTAIN bought in one tx | gas used");
        for (uint256 i; i < sizes.length; ++i) {
            (uint256 ethIn,,,) = d.quoter.quoteBuyExactCaptain(sizes[i] * 1e18, buyer);
            address fresh = makeAddr(string.concat("gas-recipient-", vm.toString(i)));
            uint256 g = gasleft();
            vm.prank(buyer);
            d.router.buyExactCaptain{value: ethIn}(sizes[i] * 1e18, fresh, block.timestamp + 1);
            console2.log(string.concat(vm.toString(sizes[i]), " | ", vm.toString(g - gasleft())));
        }
    }

    /// @dev The launch price: about $7 for the first captain at ETH = $1,565
    /// (owner, 2026-12-24), on the two-part curve, then the curves it replaced.
    function test_Print_F_SevenDollarStart() public {
        _print(Scenario("0.00433 WETH, 847 seeded, two parts", -54420, 847e18, 63960, 500e18, 25080));
        _print(Scenario("0.00433 WETH, 847 seeded, x100 range", -54420, 847e18, 46080, 0, 0));
        _print(Scenario("0.01 WETH, 847 seeded, x100 range", -46080, 847e18, 46080, 0, 0));
    }

    function test_Print_D_WideRange() public {
        _print(Scenario("0.05 WETH, 800 seeded, x100 range", -29940, 800e18, 46080, 0, 0));
        _print(Scenario("0.1 WETH, 800 seeded, x100 range", -23040, 800e18, 46080, 0, 0));
        _print(Scenario("0.01 WETH, 884 seeded, x100 range", -46080, 884e18, 46080, 0, 0));
    }
}
