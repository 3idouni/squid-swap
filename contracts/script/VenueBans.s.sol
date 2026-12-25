// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {CommonBase} from "forge-std/Base.sol";
import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {Captain404} from "../src/Captain404.sol";
import {InkAddresses} from "./Deploy.s.sol";

interface IV3FactoryLike {
    function feeAmountTickSpacing(uint24 fee) external view returns (int24);
    function getPool(address a, address b, uint24 fee) external view returns (address);
    function createPool(address a, address b, uint24 fee) external returns (address);
}

/// @notice The other AMMs on Ink whose pools must be refused CAPTAIN, as
/// contract-code hashes for `Captain404.banVenueCodehash`. New bans are sealed
/// at launch (DECISIONS 11), so this list is applied before `launch()`
/// (LAUNCH 1.12).
///
/// How the list was built (2026-12-18): every pool-creation event on Ink
/// (Uniswap v2 `PairCreated`, Uniswap v3 `PoolCreated`, Velodrome v2 and
/// Slipstream `PoolCreated`) from Ink's explorer, grouped by factory; then
/// each factory's first and last pool read over RPC.
///  - v2-style pairs, Velodrome v2 pools and Slipstream pools share one code
///    per factory, so one hash covers every pool that factory will ever make,
///    CAPTAIN's included. Those 26 hashes are fixed below.
///  - Uniswap-v3-style pools carry their own tokens and fee in their code, so
///    each pool has its own hash. `v3PoolHashes` creates each possible CAPTAIN
///    pool in a simulation (snapshot, createPool, read the code, revert) for
///    every v3 factory, every fee tier it enables and the main quote tokens.
///  - Calamari runs its own Uniswap v4 PoolManager, outside the Harbour's
///    routing lock: its code hash is banned too.
/// Not covered: CAPTAIN v3 pools against other quote tokens, AMMs deployed
/// after launch, and custom contracts. Those can only bypass the Harbour fee;
/// they cannot touch anyone's CAPTAIN.
abstract contract VenueBanList is CommonBase {
    /// @dev Factories that emitted Uniswap v3 `PoolCreated` on Ink.
    function v3Factories() internal pure returns (address[] memory f) {
        f = new address[](9);
        f[0] = 0x640887A9ba3A9C53Ed27D0F7e8246A4F933f3424; // Uniswap v3 (official)
        f[1] = 0xc31FdA0d795De6E219673856d4eaB3F064e66EfC; // UniswapV3Factory (second deployment)
        f[2] = 0x44039Df30742bADB01c858C124493ecD913A9343; // MavrkV3Factory
        f[3] = 0x43E4477813a41bf85928471de388273db8925a96; // BulbaV3Factory
        f[4] = 0xeE164cd52753d22dBE0174C103b47a4D24d2F98E; // MavrkV3Factory
        f[5] = 0xD8B0826150B7686D1F56d6F10E31E58e1BCF1193; // TsunamiV3Factory
        f[6] = 0xe012f8938d050D33A199db7EA1551A4d04db314b;
        f[7] = 0x8FAacd578f247650dB8e8d6dEa8D4Cf0EEee5277;
        f[8] = 0x7cc0C88f5482cC1CeA9f57692d977f15fd108795;
    }

    /// @dev The quote tokens a CAPTAIN pool would most likely use.
    function quoteTokens() internal pure returns (address[] memory q) {
        q = new address[](5);
        q[0] = InkAddresses.WETH;
        q[1] = 0x0200C29006150606B650577BBE7B6248F58470c1; // USDT0
        q[2] = 0x2D270e6886d130D724215A266106e6832161EAEd; // USDC
        q[3] = 0xF1815bd50389c46847f0Bda824eC8da914045D14; // USDC.e
        q[4] = 0x73E0C0d45E048D25Fc26Fa3159b0aA04BfA4Db98; // kBTC
    }

    function v3FeeCandidates() internal pure returns (uint24[] memory fees) {
        fees = new uint24[](9);
        (fees[0], fees[1], fees[2], fees[3], fees[4]) = (100, 200, 300, 500, 1000);
        (fees[5], fees[6], fees[7], fees[8]) = (2500, 3000, 5000, 10000);
    }

    function fixedPoolHashes() internal pure returns (bytes32[] memory h) {
        h = new bytes32[](26);
        // v2: 0x6c86ab200661512fdbd27da4bb87df15609a2806 (453)
        h[0] = 0xe21efb434c9e1a20cdd4d9df255bcade55c20e175c5d23b27f7fc3290ca96ef1;
        // v2: 0xeb85ead04620a95743855f6627dded4143420b02 (1)
        h[1] = 0x16cd6e54a4011a635ab081c74d5fb90079ac726069d237258328533e8b8f0507;
        // v2: 0xbd5b41358a6601924f1fd708af1535a671f530a9 (14) UniswapV2Factory fork
        h[2] = 0x89325950202e044164389430b903e63bef17e54b6636b8987b779be128d0527f;
        // v2: 0x23cc45b19f6f64f409af2a758ba84b0218f64d47 (2)
        h[3] = 0xccb05e9069af7a62382be858665866c2c11516f703fbac670ce3ed715ffb86d8;
        // v2: 0x63b54dbbd2dabf89d5c536746e534711f6094199 (142) SquidswapV2Factory
        h[4] = 0x178dde8a3712220e3b4e7a9e673c7aab0681e4abc8261994a92e9fb396086d58;
        // v2: 0xda01d36a9efcadca66622e15b2a38ee334144d1e (1)
        h[5] = 0x4887cad3afa027190fa7837fdd3cc6d8271bff788935f04105f819faef2f555e;
        // v2: 0xfe57a6ba1951f69ae2ed4abe23e0f095df500c04 (67) Uniswap V2 (official), 0xd1cf664944173140afc302c169efd55c24966b45 (1)
        h[6] = 0x5b83bdbcc56b2e630f2807bbadd2b0c21619108066b92a58de081261089e9ce5;
        // v2: 0x458c5d5b75ccba22651d2c5b61cb1ea1e0b0f95d (398) UniswapV2Factory (398 pairs)
        h[7] = 0xeb93f28a3fac0f69758e9532f47d2097499ac1d2944ff031ddac6929d06740ba;
        // v2: 0xc32444747b46875b45649f84a44579247d0af18f (12) UniswapV2Factory fork
        h[8] = 0xe7f124d16b2082202102939475df1bb69357af15c2950db27b247afd261ca620;
        // v2: 0x820bd6bc3164b65437d2de3bd28e2c485fe45b70 (6)
        h[9] = 0xd501b3d4911d25e3aa2cafe4dc357037084ac23e87046274cae196407ff2351a;
        // v2: 0xceca1f3df5221e2ca54882af7a1c1844d1d58641 (1)
        h[10] = 0x2421e8b333d78ff80f0099c6bdb7a69a2042d651aedba08208cff02b55896f40;
        // v2: 0xdc99a5567ad727a1994351ee3f3661f715e9366f (3), 0x1d1562ee59aafc1a3915d9ea374c1dc35959f60e (3)
        h[11] = 0x40b0109cea25def8105d320024a127534b622b2ed7872df901a9d0cdd065be7e;
        // v2: 0x9e04c3628466aab8ad1caf4937083dd4c6f953e7 (3)
        h[12] = 0x1388f5e21de7081aff809bb9245f7f0a6d49bb0329986c8148be0ebc8aa86a75;
        // v2: 0x3644defa41a60a8dc4dee8e317138e2446a54ccd (2)
        h[13] = 0xf3c878c28e6261114605d3a47840daada37b68f2648de9de6233ef8fd0b70d35;
        // v2: 0x2ebe0528aded9fa8d745b7c7082fb90d7c7b6ec8 (1)
        h[14] = 0x89d4f4f3b99e0a70ba97419f585073efee3c8e2c60145befa13d32a252fca088;
        // v2: 0x8e28edbfb74f5ef7de12e5091cacdce45ee0beac (1)
        h[15] = 0xd7f9fba61bddfdcbabf945647937fe31c9cd657003b512c6f449dce0bef5e767;
        // v2: 0xa86361004fcba2fdf67cd1bc249f1dae6b5583ae (1)
        h[16] = 0xfbe913b438f0a2f56d09c58ce1569e100da42ff25fb4979abe7ce3e47449c235;
        // velo2: 0x31832f2a97fd20664d76cc421207669b55ce4bc0 (130) Velodrome v2 PoolFactory
        h[17] = 0x148e29ca9c5907a9acd9317d300d1c22132ed31e465eaa4cd9c32f74fba3441d;
        // slipstream: 0x04625b046c69577efc40e6c0bb83cdbafab5a55f (81) Slipstream CLFactory
        h[18] = 0xceb29219373169a64430e2cebb96043da4024035322b917fed19fb4490458bf2;
        // slipstream: 0x718e46d0962a66942e233760a8bd6038ce54edcd (26) Slipstream CLFactory
        h[19] = 0x137a9085e9ac21e8cd0efbd5b881d2e2965dafb325543726dc5c588c6b5b6768;
        // slipstream: 0xabd524b6f8daae68314ad2fd7698cb65b4f8d398 (14) Slipstream CLFactory
        h[20] = 0x50e1b6caa07a55600c82561cbc8620f53a8ac7965be43bb268388f8ef22abfdd;
        // slipstream: 0x7660bf2adefc687c22906112ca323d60a00358cf (44) Slipstream CLFactory
        h[21] = 0x55e3735acd886d76160bfd959db31dd476e73e46e8a0d70ac36e4c53ef5a2a45;
        // v2: 0xc6192e39670bf9126cd9915862cc1663b433b4bd
        h[22] = 0x4960f9cb5c0061ca7231327d9c82c829b4e285a8a5276cb7e0162403e4417080;
        // v2: 0x464ae8147c30b9421ab14355592928fc2e1abb78
        h[23] = 0x365806ff4e7bba1348cd98ca50c17a1ddee6e5667b41f3bf5096f15721cbdf98;
        // v2: 0x2d77ef156f70d7d98c3983def9d92d9e6f113f55, 0x2ee7714c2c34b1090825ecfd4dd1ed1eedf20404
        h[24] = 0xf111b197f6eea2c9c17cbc2e3f30df28f0673ea775503bd5d774e11065fd539c;
        // v2: 0x942bd5bfdc5317c5507e326f8eb4bb6058ab5c10 LaunchFactory (launchpad pairs)
        h[25] = 0xf4822cef2b62b1e429e3e1c7089d42b7193424691ff3f0bb217084ba481fdaee;
    }

    /// @notice Simulates creating every CAPTAIN v3 pool and returns their code
    /// hashes. Leaves no trace: each creation is reverted.
    function v3PoolHashes(address captain) internal returns (bytes32[] memory out, uint256 n) {
        address[] memory fs = v3Factories();
        address[] memory qs = quoteTokens();
        uint24[] memory fees = v3FeeCandidates();
        out = new bytes32[](fs.length * qs.length * fees.length);
        for (uint256 i; i < fs.length; ++i) {
            for (uint256 j; j < fees.length; ++j) {
                (bool ok, bytes memory r) =
                    fs[i].staticcall(abi.encodeCall(IV3FactoryLike.feeAmountTickSpacing, (fees[j])));
                if (!ok || r.length < 32 || abi.decode(r, (int24)) == 0) continue;
                for (uint256 k; k < qs.length; ++k) {
                    address pool = IV3FactoryLike(fs[i]).getPool(captain, qs[k], fees[j]);
                    if (pool == address(0)) {
                        uint256 snap = vm.snapshotState();
                        pool = IV3FactoryLike(fs[i]).createPool(captain, qs[k], fees[j]);
                        out[n++] = pool.codehash;
                        vm.revertToState(snap);
                    } else {
                        out[n++] = pool.codehash;
                    }
                }
            }
        }
    }

    /// @notice Every hash to ban for `captain`, without duplicates or hashes
    /// already banned.
    function venueBans(address captain) internal returns (bytes32[] memory bans) {
        bytes32[] memory fixedH = fixedPoolHashes();
        (bytes32[] memory v3, uint256 nv3) = v3PoolHashes(captain);
        bans = new bytes32[](fixedH.length + nv3 + 1);
        uint256 n;
        for (uint256 i; i < fixedH.length + nv3 + 1; ++i) {
            bytes32 h = i < fixedH.length
                ? fixedH[i]
                : (i < fixedH.length + nv3 ? v3[i - fixedH.length] : InkAddresses.CALAMARI_POOL_MANAGER.codehash);
            if (Captain404(captain).bannedVenueCodehash(h)) continue;
            bool dup;
            for (uint256 j; j < n; ++j) {
                if (bans[j] == h) {
                    dup = true;
                    break;
                }
            }
            if (!dup) bans[n++] = h;
        }
        assembly {
            mstore(bans, n)
        }
    }
}

/// @notice Applies the venue bans before launch.
///   SQUID_CAPTAIN=<address> forge script script/VenueBans.s.sol --rpc-url <ink>
/// lists the hashes and the calls for the owner (for a Safe, one batch in
/// Transaction Builder). With SQUID_BAN_SEND=true and the owner's key
/// (--account), it also sends them.
contract VenueBansScript is Script, VenueBanList {
    function run() external {
        require(block.chainid == InkAddresses.CHAIN_ID, "Ink mainnet only");
        Captain404 captain = Captain404(vm.envAddress("SQUID_CAPTAIN"));
        require(!captain.isLaunched(), "already launched: new bans are sealed");
        bytes32[] memory bans = venueBans(address(captain));
        console2.log("bans to apply", bans.length);
        for (uint256 i; i < bans.length; ++i) {
            console2.logBytes32(bans[i]);
        }
        console2.log("each call: banVenueCodehash(<hash>, true) on", address(captain));
        if (vm.envOr("SQUID_BAN_SEND", false)) {
            vm.startBroadcast();
            for (uint256 i; i < bans.length; ++i) {
                captain.banVenueCodehash(bans[i], true);
            }
            vm.stopBroadcast();
        }
    }
}
