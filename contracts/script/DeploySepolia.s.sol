// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {PoolManager} from "v4-core/PoolManager.sol";

import {SquidDeployer, DeploymentJson} from "./Deploy.s.sol";
import {Captain404} from "../src/Captain404.sol";
import {HarbourHook} from "../src/HarbourHook.sol";
import {Harbourmaster} from "../src/Harbourmaster.sol";
import {Plunder} from "../src/Plunder.sol";
import {Tide} from "../src/Tide.sol";
import {MockTerminalPot} from "../test/mocks/MockTerminalPot.sol";
import {MockStock} from "../test/mocks/MockStock.sol";

/// @notice Ink Sepolia addresses, read on-chain 2026-10-18 (chain id 0xba5ed).
/// Uniswap publishes no v4 deployment on Ink Sepolia and none of its 21
/// PoolManager addresses has code there, so the dry run deploys its own
/// PoolManager from lib/v4-core. Quotrons is not on Sepolia either, so a
/// stand-in pot with the verified `donate()` semantics is deployed.
library InkSepoliaAddresses {
    uint256 internal constant CHAIN_ID = 763373;
    address internal constant WETH = 0x4200000000000000000000000000000000000006; // 2,865 B, OP predeploy
    address internal constant CREATE2_PROXY = 0x4e59b44847b379578588920cA78FbF26c0B4956C; // 69 B, same code as mainnet
}

/// @notice One-transaction proof of the loop on a live chain: buy through
/// the Harbourmaster, anchor, open a tide, donate. It is its own (non-exempt)
/// holder, so captains materialise in it. Ink Sepolia has no stock pools, so
/// the testnet's one stand-in stock fleet has no pool: every tide's WETH
/// waits in the Tide (`carried`), which is what this checks.
contract SmokeSailor {
    event Smoke(uint256 captainOut, uint256 anchoredId, uint256 tided, uint256 carried, uint256 donated);

    error SmokeFailed(string step);

    receive() external payable {}

    function sail(Harbourmaster router, Captain404 captain, Plunder plunder, Tide tide, address weth)
        external
        payable
        returns (uint256 captainOut, uint256 id, uint256 tided, uint256 carried, uint256 donated)
    {
        captainOut = router.buyExactEth{value: msg.value}(1, address(this), block.timestamp);
        uint256[] memory adrift = captain.adriftOwned(address(this));
        if (adrift.length == 0) revert SmokeFailed("no captain materialised; buy more");
        id = adrift[0];
        captain.anchor(id);
        uint256[] memory minOuts = new uint256[](plunder.fleetCount());
        for (uint256 f = 1; f < minOuts.length; ++f) {
            minOuts[f] = 1;
        }
        tided = tide.openTide(minOuts, block.timestamp);
        carried = tide.carried();
        if (carried != tided || _wethBalance(weth, address(tide)) != carried) revert SmokeFailed("tide not carried");
        donated = tide.donate();
        emit Smoke(captainOut, id, tided, carried, donated);
    }

    function _wethBalance(address weth, address who) internal view returns (uint256) {
        (bool ok, bytes memory ret) = weth.staticcall(abi.encodeWithSignature("balanceOf(address)", who));
        require(ok, "balanceOf");
        return abi.decode(ret, (uint256));
    }
}

/// @notice Shared by the Sepolia script and its fork test.
abstract contract SepoliaDeployer is SquidDeployer {
    struct SepoliaRun {
        Deployment d;
        address poolManager;
        address terminalPot;
        SmokeSailor sailor;
    }

    /// @dev Testnet defaults: CAPTAIN at ~0.001 WETH so a few cents of
    /// Sepolia ETH buys whole captains, and tides every minute.
    function sepoliaConfig(address deployer, address poolManager, address terminalPot)
        internal
        pure
        returns (Config memory cfg)
    {
        cfg.poolManager = poolManager;
        cfg.weth = InkSepoliaAddresses.WETH;
        cfg.terminalPot = terminalPot;
        cfg.create2Proxy = InkSepoliaAddresses.CREATE2_PROXY;
        cfg.keeper = deployer;
        cfg.creator = deployer;
        cfg.guardian = deployer;
        cfg.owner = deployer;
        cfg.seedTick = -69060; // ≈ 0.001 WETH per CAPTAIN
        cfg.seedRangeTicks = 6000;
        cfg.seedCaptain = 500e18;
        cfg.minTideWeth = 0.0001 ether;
        cfg.maxTideWeth = 1 ether;
        cfg.tideInterval = 60;
        cfg.minDonationWeth = 0.00001 ether;
        cfg.firstTideDelay = 0; // testnet: tide in the same transaction as the smoke buy
        cfg.launch = true;
    }

    /// @dev Placeholder ranks (id % 4), every regular captain in the one
    /// stand-in stock fleet, legends at 885-888. Testnet only.
    function placeholderAttributes() public pure returns (uint8[] memory packed) {
        packed = new uint8[](MAX_ID);
        for (uint256 i; i < MAX_ID; ++i) {
            uint256 id = i + 1;
            if (id >= 885 && id <= 887) packed[i] = 0x80 | 10;
            else if (id == 888) packed[i] = 0x80 | 11;
            else packed[i] = uint8(0x80 | ((id % 4) << 4) | 1);
        }
    }

    /// @dev Ink Sepolia has no xStock pools: one stand-in stock with no pool,
    /// so its swaps fail and tides carry. Enough to deploy and smoke-test.
    function withTestFleet(Config memory cfg) internal {
        if (cfg.fleetStocks.length != 0) return;
        cfg.fleetStocks = new address[](1);
        cfg.fleetStocks[0] = address(new MockStock("sTEST"));
        cfg.fleetPoolManager = cfg.poolManager;
        cfg.fleetTickSpacing = 60;
    }

    function deploySepolia(address deployer, Config memory cfg, uint8[] memory packed)
        internal
        returns (SepoliaRun memory r)
    {
        r.poolManager = cfg.poolManager;
        r.terminalPot = cfg.terminalPot;
        withTestFleet(cfg);
        r.d = deployStack(cfg, deployer, packed);
        // Testnet: open the floor at once so the smoke buy is not marked.
        r.d.hook.finalizeLaunchFees();
        r.sailor = new SmokeSailor();
        // The smoke loop opens a tide, which only the keeper or owner may do.
        r.d.tide.setKeeper(address(r.sailor));
    }
}

/// @title Ink Sepolia dry run
/// @notice Deploys a PoolManager, a stand-in Terminal pot and the whole Squid
/// stack, launches, and (with SQUID_SMOKE_WEI > 0) runs the full loop in one
/// transaction. Simulate first; nothing is sent without --broadcast:
///
///   ~/.foundry/bin/forge script script/DeploySepolia.s.sol:DeploySepolia \
///       --rpc-url "$INK_SEPOLIA_RPC_URL" --sender <deployer> -vv
///
/// Then add `--broadcast --account <keystore>`. About 45 transactions; the
/// deployer needs Sepolia ETH for gas plus SQUID_SMOKE_WEI.
///
/// Environment:
///   SQUID_ATTRIBUTES_JSON  optional on Sepolia; placeholder ranks if unset
///   SQUID_SMOKE_WEI        ETH for the smoke buy (default 0.01 ether; 0 = skip)
///   SQUID_DEPLOYMENT_JSON  optional; writes the addresses there (under deployments/)
contract DeploySepolia is DeploymentJson, SepoliaDeployer {
    function run() external returns (SepoliaRun memory r) {
        require(block.chainid == InkSepoliaAddresses.CHAIN_ID, "Ink Sepolia only");
        address deployer = msg.sender;
        uint8[] memory packed = vm.envExists("SQUID_ATTRIBUTES_JSON")
            ? _loadAttributes(vm.envString("SQUID_ATTRIBUTES_JSON"))
            : placeholderAttributes();
        uint256 smokeWei = vm.envOr("SQUID_SMOKE_WEI", uint256(0.01 ether));

        vm.startBroadcast();
        address pm = address(new PoolManager(deployer));
        address pot = address(new MockTerminalPot(InkSepoliaAddresses.WETH));
        Config memory cfg = sepoliaConfig(deployer, pm, pot);
        r = deploySepolia(deployer, cfg, packed);
        if (smokeWei != 0) {
            r.sailor.sail{value: smokeWei}(r.d.router, r.d.captain, r.d.plunder, r.d.tide, InkSepoliaAddresses.WETH);
        }
        vm.stopBroadcast();

        console2.log("PoolManager", pm);
        console2.log("Stand-in Terminal pot", pot);
        console2.log("Captain404", address(r.d.captain));
        console2.log("HarbourHook", address(r.d.hook));
        console2.log("Harbourmaster", address(r.d.router));
        console2.log("HarbourQuoter", address(r.d.quoter));
        console2.log("Plunder", address(r.d.plunder));
        console2.log("Tide", address(r.d.tide));
        console2.log("HarbourLpVault", address(r.d.lpVault));
        console2.log("SmokeSailor", address(r.sailor));
        _writeDeployment(r.d, pm, InkSepoliaAddresses.WETH);
    }

    function _loadAttributes(string memory path) internal view returns (uint8[] memory packed) {
        uint256[] memory raw = vm.parseJsonUintArray(vm.readFile(path), ".packed");
        require(raw.length == MAX_ID, "need 888 packed attributes");
        packed = new uint8[](MAX_ID);
        for (uint256 i; i < MAX_ID; ++i) {
            require(raw[i] <= 0xff, "packed > 0xff");
            packed[i] = uint8(raw[i]);
        }
    }
}
