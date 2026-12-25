// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {IHooks} from "v4-core/interfaces/IHooks.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {LPFeeLibrary} from "v4-core/libraries/LPFeeLibrary.sol";

import {InkAddresses} from "./Deploy.s.sol";
import {HookMiner} from "../test/utils/HookMiner.sol";
import {LaunchFactory} from "../src/launchpad/LaunchFactory.sol";
import {LaunchHook} from "../src/launchpad/LaunchHook.sol";
import {LaunchNFT} from "../src/launchpad/LaunchNFT.sol";
import {LaunchQuoter} from "../src/launchpad/LaunchQuoter.sol";
import {LaunchRewards} from "../src/launchpad/LaunchRewards.sol";
import {LaunchRouter} from "../src/launchpad/LaunchRouter.sol";
import {LaunchToken} from "../src/launchpad/LaunchToken.sol";

/// @notice Shared by the script below and the fork test, so the test deploys
/// exactly what the script would.
abstract contract LaunchpadDeployer {
    /// @dev Pyth Entropy v2 on Ink, read on-chain 2026-12-22 (version 2.0.0,
    /// 0.000015 ETH a draw). An upgradeable contract run by Pyth.
    address internal constant PYTH_ENTROPY = 0xD458261E832415CFd3BAE5E416FdF3230ce6F134;

    struct Launchpad {
        LaunchHook hook;
        LaunchRouter router;
        LaunchQuoter quoter;
        LaunchFactory factory;
    }

    error HookDeployFailed();

    /// @param deployer The account these calls come from.
    function deployLaunchpad(address deployer, address owner, address treasury, uint256 launchFee)
        internal
        returns (Launchpad memory d)
    {
        bytes memory args = abi.encode(InkAddresses.POOL_MANAGER, InkAddresses.WETH, deployer);
        (address at, bytes32 salt) =
            HookMiner.find(InkAddresses.CREATE2_PROXY, 0x20CC, type(LaunchHook).creationCode, args);
        (bool ok,) = InkAddresses.CREATE2_PROXY.call(abi.encodePacked(salt, type(LaunchHook).creationCode, args));
        if (!ok || at.code.length == 0) revert HookDeployFailed();
        d.hook = LaunchHook(at);
        d.router = new LaunchRouter(InkAddresses.POOL_MANAGER, InkAddresses.WETH, at);
        d.quoter = new LaunchQuoter(d.hook);
        d.factory = new LaunchFactory(
            d.hook,
            address(new LaunchToken(InkAddresses.POOL_MANAGER, address(d.router), at, InkAddresses.WETH)),
            address(new LaunchNFT(InkAddresses.OPENSEA_TRANSFER_REGISTRY)),
            address(new LaunchRewards(InkAddresses.WETH, PYTH_ENTROPY, InkAddresses.CALAMARI_POOL_MANAGER)),
            owner,
            treasury,
            launchFee,
            stockKeys(),
            reservedSymbols()
        );
        d.hook.wire(address(d.factory), address(d.router));
    }

    /// @dev The same four ETH/stock pools Captains uses.
    function stockKeys() internal pure returns (PoolKey[] memory keys) {
        address[4] memory list =
            [InkAddresses.W_ANTX, InkAddresses.W_AAPLX, InkAddresses.W_GMEX, InkAddresses.W_RDDTX];
        keys = new PoolKey[](4);
        for (uint256 i; i < 4; ++i) {
            keys[i] = PoolKey(
                Currency.wrap(address(0)),
                Currency.wrap(list[i]),
                LPFeeLibrary.DYNAMIC_FEE_FLAG,
                InkAddresses.CALAMARI_TICK_SPACING,
                IHooks(InkAddresses.CALAMARI_AEGIS_HOOK)
            );
        }
    }

    function reservedSymbols() internal pure returns (string[] memory r) {
        string[22] memory list = [
            "ETH", "WETH", "BTC", "WBTC", "KBTC", "SOL", "USDC", "USDT", "USDT0", "USDG", "DAI",
            "INK", "SQUID", "CAPTAIN", "TRIDENT", "ANT", "AAPL", "GME", "RDDT", "SPY", "QQQ", "NVDA"
        ];
        r = new string[](list.length);
        for (uint256 i; i < list.length; ++i) {
            r[i] = list[i];
        }
    }
}

/// @title Launchpad deploy, Ink mainnet
/// Without --broadcast it only simulates.
///   SQUID_OWNER=<safe> SQUID_TREASURY=<safe> forge script \
///     script/DeployLaunchpad.s.sol --rpc-url "$INK_RPC_URL" --sender <deployer> -vv
/// SQUID_LAUNCHPAD_JSON names a file under contracts/deployments/ to save the
/// addresses for the site.
contract DeployLaunchpad is Script, LaunchpadDeployer {
    function run() external returns (Launchpad memory d) {
        require(block.chainid == InkAddresses.CHAIN_ID, "Ink mainnet only");
        address owner = vm.envAddress("SQUID_OWNER");
        address treasury = vm.envAddress("SQUID_TREASURY");
        uint256 fee = vm.envOr("SQUID_LAUNCH_FEE", uint256(0.01 ether));
        vm.startBroadcast();
        d = deployLaunchpad(msg.sender, owner, treasury, fee);
        vm.stopBroadcast();
        console2.log("LaunchHook", address(d.hook));
        console2.log("LaunchRouter", address(d.router));
        console2.log("LaunchQuoter", address(d.quoter));
        console2.log("LaunchFactory", address(d.factory));
        console2.log("LaunchLocker", address(d.factory.locker()));
        console2.log("owner", owner);
        console2.log("treasury", treasury);
        console2.log("launch fee", fee);
        if (vm.envExists("SQUID_LAUNCHPAD_JSON")) {
            string memory k = "launchpad";
            vm.serializeUint(k, "chainId", block.chainid);
            vm.serializeAddress(k, "factory", address(d.factory));
            vm.serializeAddress(k, "hook", address(d.hook));
            vm.serializeAddress(k, "router", address(d.router));
            vm.writeJson(vm.serializeAddress(k, "quoter", address(d.quoter)), vm.envString("SQUID_LAUNCHPAD_JSON"));
        }
    }
}
