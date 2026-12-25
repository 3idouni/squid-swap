// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {IHooks} from "v4-core/interfaces/IHooks.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {LPFeeLibrary} from "v4-core/libraries/LPFeeLibrary.sol";
import {TickMath} from "v4-core/libraries/TickMath.sol";
import {FullMath} from "v4-core/libraries/FullMath.sol";
import {FixedPoint96} from "v4-core/libraries/FixedPoint96.sol";

import {Captain404} from "../src/Captain404.sol";
import {HarbourHook} from "../src/HarbourHook.sol";
import {Harbourmaster} from "../src/Harbourmaster.sol";
import {HarbourQuoter} from "../src/HarbourQuoter.sol";
import {HarbourLpVault} from "../src/HarbourLpVault.sol";
import {Plunder} from "../src/Plunder.sol";
import {Tide} from "../src/Tide.sol";
import {Seeder} from "../src/Seeder.sol";
import {TeamVesting} from "../src/TeamVesting.sol";
import {HookMiner} from "../test/utils/HookMiner.sol";

/// @notice Ink mainnet addresses. Every one of these was read on-chain on
/// 2026-10-18 (`PHASE0_REPORT.md` §2). Nothing else goes in here until it
/// has been read the same way.
library InkAddresses {
    uint256 internal constant CHAIN_ID = 57073;
    address internal constant POOL_MANAGER = 0x360E68faCcca8cA495c1B759Fd9EEe466db9FB32;
    address internal constant WETH = 0x4200000000000000000000000000000000000006;
    /// @dev ERC-1967 proxy of QuotronWethTerminalPot. `donate(uint256)`
    /// pulls WETH from msg.sender and credits `donatedBy[msg.sender]`.
    address internal constant TERMINAL_POT = 0x0Aa7abB778DC11Dcaa1dBB16B72c70dD6f2d7A07;
    /// @dev Arachnid's deterministic-deployment proxy. calldata = salt ++ initcode.
    address internal constant CREATE2_PROXY = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    /// @dev OpenSea's creator-earnings validator, StrictAuthorizedTransferSecurityRegistry
    /// (docs.opensea.io "Creator Fee Enforcement"). Same runtime bytecode as the
    /// Sourcify-verified Ethereum copy; see test/fork/OpenSeaRegistryFork.t.sol.
    address internal constant OPENSEA_TRANSFER_REGISTRY = 0xA000027A9B2802E1ddf7000061001e5c005A0000;

    /// @dev Stock fleets (FLEETS.md, decided 2026-12-09). Quotrons' ETH/xStock
    /// pools on Calamari live in Calamari's own v4 PoolManager (verified
    /// source, "PoolManager"), not the Harbour's. Every pool: currency0 =
    /// native ETH, dynamic fee, tick spacing 1, Amplifi's AegisHook. Keys read
    /// from that PoolManager's Initialize events on 2026-12-09; the hook has
    /// no caller allowlist.
    address internal constant CALAMARI_POOL_MANAGER = 0x6E4723A612831AfB9f5B2a5aE22723c37aAB9560;
    address internal constant CALAMARI_AEGIS_HOOK = 0x2F449fa3f078960313749Bc45FfCDE0987F790cC;
    int24 internal constant CALAMARI_TICK_SPACING = 1;
    address internal constant W_ANTX = 0xabec6AeAb037b77c09a2a99264F9C81a35B02649;
    address internal constant W_AAPLX = 0x943BF64D566c32A2Bcd41AC92FB63C111cC9De8f;
    address internal constant W_GMEX = 0x459D3ae62B86cC6125e06260DddFd3AFED24A877;
    address internal constant W_RDDTX = 0x9ED51B856159c7CF26c1ecE673aBD248F21Bcc9E;
}

/// @notice The executable form of `README.md` "Wiring order". Shared by the
/// broadcast script below and by `test/fork/InkFork.t.sol`, so the fork test
/// deploys exactly what the script would.
/// @dev Every `onlyOwner` call runs as the deploying account (the broadcaster
/// in a script, the test contract in a test). Ownership is handed to
/// `cfg.owner` at the very end, two-step, so the final owner must still call
/// `acceptOwnership()` on each contract.
abstract contract SquidDeployer {
    uint160 internal constant HOOK_FLAGS = 0x30CC;
    uint256 internal constant MAX_ID = 888;
    /// @dev Fungible CAPTAIN the deployer holds; the Gold Legend is an anchored NFT.
    uint256 internal constant DRAW_IDS = 887;

    struct Config {
        address poolManager;
        address weth;
        address terminalPot;
        address create2Proxy;
        address keeper;
        address creator;
        address guardian;
        address owner;
        /// @dev log_1.0001(WETH per CAPTAIN) at launch, a multiple of 60.
        /// 0 = 1:1; -69060 ≈ 0.001 WETH per CAPTAIN. Direction-independent:
        /// deployStack flips it when CAPTAIN sorts above WETH.
        int24 seedTick;
        int24 seedRangeTicks;
        /// @dev CAPTAIN (18 dp) placed in the seed range; L is derived from it.
        uint256 seedCaptain;
        /// @dev Two-part curve (DECISIONS 5): the first seedFirstCaptain of
        /// seedCaptain are sold over the first seedFirstRangeTicks, the rest
        /// over what is left of seedRangeTicks. Both 0 = one position.
        uint256 seedFirstCaptain;
        int24 seedFirstRangeTicks;
        uint256 minTideWeth;
        uint256 maxTideWeth;
        uint256 tideInterval;
        uint256 minDonationWeth;
        /// @dev Seconds after launch before the first tide may open (insider
        /// first-anchor protection). Mainnet default: launch-fee deadline + buyer
        /// cooldown + 1 h margin (8 h), so every public buyer can anchor before
        /// plunder is paid.
        uint256 firstTideDelay;
        /// @dev Royalty transfer validator set on the mirror before launch
        /// (frozen by launch). address(0) = none, royalties advisory only.
        address transferValidator;
        /// @dev Launch in the same run. Off by default on mainnet: `launch()`
        /// freezes the mirror's transfer validator and the hook's floorAllowed
        /// list forever and starts the 90% fee window, so the owner should
        /// set base URIs / validator / floorAllowed first and launch as its
        /// own transaction.
        /// @dev Receives the CAPTAIN left after seeding, through a TeamVesting
        /// contract (linear from launch over teamVestingDuration). 0 = no
        /// vesting: the deployer keeps the rest (testnet and test fixtures).
        address teamBeneficiary;
        uint256 teamVestingDuration;
        bool launch;
        /// @dev Opens converting tides (Tide.setKeeper can change it). 0 = owner only.
        address tideKeeper;
        /// @dev Stock fleets: fleet i+1 holds fleetStocks[i], bought through
        /// (native ETH, stock, DYNAMIC_FEE_FLAG, fleetTickSpacing, fleetHooks)
        /// in fleetPoolManager. Empty = ETH only.
        address fleetPoolManager;
        address fleetHooks;
        int24 fleetTickSpacing;
        address[] fleetStocks;
    }

    struct Deployment {
        Captain404 captain;
        Plunder plunder;
        HarbourHook hook;
        Harbourmaster router;
        HarbourQuoter quoter;
        HarbourLpVault lpVault;
        Tide tide;
        Seeder seeder;
        TeamVesting teamVesting;
        PoolKey key;
        bytes32 hookSalt;
        bytes32 assignmentHash;
        bool captainIsCurrency0;
    }

    error NoCode(string what, address at);
    error BadAttributes(string why);
    error HookAddressMismatch(address expected, address got);
    error Create2ProxyFailed();
    error BadSeed(string why);

    /// @notice The pool tick for a WETH-per-CAPTAIN tick. A v4 tick prices
    /// currency1 in currency0, so it must be negated when CAPTAIN is currency1.
    function poolTickFor(int24 wethPerCaptainTick, bool captainIsCurrency0) public pure returns (int24) {
        return captainIsCurrency0 ? wethPerCaptainTick : -wethPerCaptainTick;
    }

    /// @notice Liquidity for a CAPTAIN-only range holding at most `amount`.
    /// Rounded down, minus 1, so settlement never needs more than `amount`.
    function liquidityForCaptain(uint256 amount, int24 lo, int24 hi, bool captainIsCurrency0)
        public
        pure
        returns (uint128)
    {
        uint256 sa = TickMath.getSqrtPriceAtTick(lo);
        uint256 sb = TickMath.getSqrtPriceAtTick(hi);
        uint256 l = captainIsCurrency0
            ? FullMath.mulDiv(amount, FullMath.mulDiv(sa, sb, FixedPoint96.Q96), sb - sa)
            : FullMath.mulDiv(amount, FixedPoint96.Q96, sb - sa);
        if (l <= 1 || l > type(uint128).max) revert BadSeed("seed liquidity out of range");
        return uint128(l - 1);
    }

    function _checkSeed(Config memory cfg) internal pure {
        if (cfg.seedTick % 60 != 0) revert BadSeed("seedTick must be a multiple of 60");
        if (cfg.seedRangeTicks <= 60 || cfg.seedRangeTicks % 60 != 0) {
            revert BadSeed("seedRangeTicks must be a multiple of 60 and > 60");
        }
        if (cfg.seedCaptain == 0 || cfg.seedCaptain > DRAW_IDS * 1e18) {
            revert BadSeed("seedCaptain must be in (0, 887e18]");
        }
        if (cfg.seedFirstCaptain == 0 && cfg.seedFirstRangeTicks == 0) return;
        if (cfg.seedFirstCaptain == 0 || cfg.seedFirstCaptain >= cfg.seedCaptain) {
            revert BadSeed("seedFirstCaptain must be in (0, seedCaptain)");
        }
        if (
            cfg.seedFirstRangeTicks <= 60 || cfg.seedFirstRangeTicks % 60 != 0
                || cfg.seedFirstRangeTicks >= cfg.seedRangeTicks
        ) {
            revert BadSeed("seedFirstRangeTicks must be a multiple of 60 in (60, seedRangeTicks)");
        }
    }

    /// @notice The hash committed in `Captain404(assignmentHash)`:
    /// keccak256 of the 888 packed attribute bytes in id order (id 1 first).
    function assignmentHashOf(uint8[] memory packed) public pure returns (bytes32) {
        if (packed.length != MAX_ID) revert BadAttributes("need exactly 888 packed attributes");
        bytes memory raw = new bytes(MAX_ID);
        for (uint256 i; i < MAX_ID; ++i) {
            raw[i] = bytes1(packed[i]);
        }
        return keccak256(raw);
    }

    function _requireCode(string memory what, address at) internal view {
        if (at.code.length == 0) revert NoCode(what, at);
    }

    /// @param deployer the account whose transactions these are: the
    /// broadcaster in a script (msg.sender of every call, owner of every
    /// contract that takes msg.sender as owner), the test contract in a test.
    /// @param packed packedAttr for ids 1..888 in order (README "Attributes").
    function deployStack(Config memory cfg, address deployer, uint8[] memory packed)
        internal
        returns (Deployment memory d)
    {
        _requireCode("PoolManager", cfg.poolManager);
        _requireCode("WETH", cfg.weth);
        _requireCode("Terminal pot", cfg.terminalPot);
        _requireCode("CREATE2 proxy", cfg.create2Proxy);
        _checkSeed(cfg);

        // 1. Captain404 mints 887 CAPTAIN to the deployer, creates the anchored
        // Gold Legend (888), and deploys its mirror.
        d.assignmentHash = assignmentHashOf(packed);
        d.captain = new Captain404(d.assignmentHash);

        // 2. Plunder.
        d.plunder = new Plunder(address(d.captain));

        // 3. Hook: mine the salt against the CREATE2 proxy and deploy through it,
        //    so the address is the same whoever broadcasts.
        bytes memory ctorArgs = abi.encode(cfg.poolManager, address(d.captain), cfg.weth, cfg.keeper, deployer);
        address predicted;
        (predicted, d.hookSalt) =
            HookMiner.find(cfg.create2Proxy, HOOK_FLAGS, type(HarbourHook).creationCode, ctorArgs);
        d.hook = HarbourHook(_create2ViaProxy(cfg.create2Proxy, d.hookSalt, type(HarbourHook).creationCode, ctorArgs));
        if (address(d.hook) != predicted) revert HookAddressMismatch(predicted, address(d.hook));

        // 4. PoolKey, Harbourmaster, Quoter.
        d.captainIsCurrency0 = address(d.captain) < cfg.weth;
        (Currency c0, Currency c1) = d.captainIsCurrency0
            ? (Currency.wrap(address(d.captain)), Currency.wrap(cfg.weth))
            : (Currency.wrap(cfg.weth), Currency.wrap(address(d.captain)));
        d.key = PoolKey({
            currency0: c0,
            currency1: c1,
            fee: LPFeeLibrary.DYNAMIC_FEE_FLAG,
            tickSpacing: 60,
            hooks: IHooks(address(d.hook))
        });
        d.router = new Harbourmaster(cfg.poolManager, address(d.captain), cfg.weth, d.key);
        d.quoter = new HarbourQuoter(address(d.router));

        // 5. Hook knows its router, then its pool (order enforced).
        d.hook.configureHarbourmaster(address(d.router));
        d.hook.registerPool(d.key);

        // 6. Locked-LP vault.
        d.lpVault =
            new HarbourLpVault(cfg.poolManager, address(d.hook), address(d.captain), cfg.weth, d.key, deployer);

        // 7. Plunder wiring + Tide + attributes.
        address[] memory fleetTokens = new address[](cfg.fleetStocks.length + 1);
        fleetTokens[0] = cfg.weth;
        for (uint256 i; i < cfg.fleetStocks.length; ++i) {
            fleetTokens[i + 1] = cfg.fleetStocks[i];
        }
        d.plunder.setFleetTokens(fleetTokens);
        d.tide = _newTide(d, cfg);
        d.plunder.setTide(address(d.tide));
        d.plunder.sealWiring();
        _setAttributes(d.plunder, packed);
        d.plunder.sealAttributes();

        // 8. Hook sinks.
        d.hook.configureAndSealSinks(address(d.tide), address(d.lpVault), address(d.tide), cfg.creator);

        // 9. Captain404 wiring.
        d.captain.setPlunder(address(d.plunder));
        d.captain.configurePoolRouting(cfg.poolManager, address(d.hook), address(d.router));
        d.captain.configureBlacklistGuardian(cfg.guardian);
        d.captain.setRoyaltyReceiver(cfg.creator);
        d.captain.setExempt(cfg.poolManager, true);
        d.captain.setExempt(address(d.router), true);
        if (cfg.transferValidator != address(0)) d.captain.mirror().setTransferValidator(cfg.transferValidator);
        if (cfg.teamBeneficiary != address(0)) {
            // Exempt, so the locked CAPTAIN draws no captain until it is released.
            d.teamVesting = new TeamVesting(address(d.captain), cfg.teamBeneficiary, cfg.teamVestingDuration);
            d.captain.setExempt(address(d.teamVesting), true);
        }

        // 10. Seed CAPTAIN-only liquidity, then close the door.
        d.seeder = new Seeder(cfg.poolManager);
        _seed(d, cfg);
        if (address(d.teamVesting) != address(0)) {
            // Everything not seeded vests: the deployer keeps no fungible CAPTAIN.
            d.captain.transfer(address(d.teamVesting), d.captain.balanceOf(deployer));
        }

        // 11. Launch (opt-in). Public pays 90% until finalizeLaunchFees() or 6 h.
        if (cfg.launch) d.captain.launch();

        // Hand over (two-step: the owner must accept on each contract).
        if (cfg.owner != deployer) {
            d.captain.transferOwnership(cfg.owner);
            d.hook.transferOwnership(cfg.owner);
            d.plunder.transferOwnership(cfg.owner);
            d.tide.transferOwnership(cfg.owner);
            d.lpVault.transferOwnership(cfg.owner);
            d.seeder.transferOwnership(cfg.owner);
        }
    }

    function _newTide(Deployment memory d, Config memory cfg) internal returns (Tide) {
        PoolKey[] memory keys = new PoolKey[](cfg.fleetStocks.length);
        for (uint256 i; i < keys.length; ++i) {
            keys[i] = PoolKey({
                currency0: Currency.wrap(address(0)),
                currency1: Currency.wrap(cfg.fleetStocks[i]),
                fee: LPFeeLibrary.DYNAMIC_FEE_FLAG,
                tickSpacing: cfg.fleetTickSpacing,
                hooks: IHooks(cfg.fleetHooks)
            });
        }
        return new Tide(
            Tide.Config({
                hook: address(d.hook),
                plunder: address(d.plunder),
                donationTarget: cfg.terminalPot,
                weth: cfg.weth,
                minTideWeth: cfg.minTideWeth,
                maxTideWeth: cfg.maxTideWeth,
                minTideInterval: cfg.tideInterval,
                minDonationWeth: cfg.minDonationWeth,
                firstTideDelay: cfg.firstTideDelay,
                fleetPoolManager: cfg.fleetPoolManager,
                keeper: cfg.tideKeeper,
                fleetKeys: keys
            })
        );
    }

    /// @notice The Ink fleets: ANT, AAPL, GME, RDDT (FLEETS.md §2).
    function inkFleets(Config memory cfg) internal pure {
        cfg.fleetPoolManager = InkAddresses.CALAMARI_POOL_MANAGER;
        cfg.fleetHooks = InkAddresses.CALAMARI_AEGIS_HOOK;
        cfg.fleetTickSpacing = InkAddresses.CALAMARI_TICK_SPACING;
        cfg.fleetStocks = new address[](4);
        cfg.fleetStocks[0] = InkAddresses.W_ANTX;
        cfg.fleetStocks[1] = InkAddresses.W_AAPLX;
        cfg.fleetStocks[2] = InkAddresses.W_GMEX;
        cfg.fleetStocks[3] = InkAddresses.W_RDDTX;
    }

    function _seed(Deployment memory d, Config memory cfg) internal {
        d.captain.setSetupAllowed(address(d.seeder), true);
        int24 poolTick = poolTickFor(cfg.seedTick, d.captainIsCurrency0);
        IPoolManager(cfg.poolManager).initialize(d.key, TickMath.getSqrtPriceAtTick(poolTick));
        d.captain.approve(address(d.seeder), type(uint256).max);
        if (cfg.seedFirstCaptain == 0) {
            _addSeed(d, poolTick, 60, cfg.seedRangeTicks, cfg.seedCaptain);
        } else {
            _addSeed(d, poolTick, 60, cfg.seedFirstRangeTicks, cfg.seedFirstCaptain);
            _addSeed(d, poolTick, cfg.seedFirstRangeTicks, cfg.seedRangeTicks, cfg.seedCaptain - cfg.seedFirstCaptain);
        }
        d.captain.approve(address(d.seeder), 0);
        d.captain.setSetupAllowed(address(d.seeder), false);
    }

    /// @dev One locked CAPTAIN-only position, `from`..`to` ticks of
    /// WETH-per-CAPTAIN price above the start: above the pool tick when
    /// CAPTAIN is currency0, below it otherwise.
    function _addSeed(Deployment memory d, int24 poolTick, int24 from, int24 to, uint256 amount) internal {
        (int24 lo, int24 hi) =
            d.captainIsCurrency0 ? (poolTick + from, poolTick + to) : (poolTick - to, poolTick - from);
        uint128 liquidity = liquidityForCaptain(amount, lo, hi, d.captainIsCurrency0);
        d.seeder.addLiquidity(d.key, lo, hi, int256(uint256(liquidity)));
    }

    /// @dev Plunder.setAttributes in chunks that fit an Ink block: each fresh
    /// id costs ~27k gas (one storage slot), Ink's block gas limit is 30M
    /// (read 2026-10-18), so 444 ids per tx (~12M, forge estimates ~15.5M)
    /// leaves room. 1,111 per tx (~38M estimated) does not fit.
    function _setAttributes(Plunder plunder, uint8[] memory packed) internal {
        uint256 chunk = 444; // 2 txs for 888 ids
        for (uint256 start; start < MAX_ID; start += chunk) {
            uint256 n = MAX_ID - start < chunk ? MAX_ID - start : chunk;
            uint16[] memory ids = new uint16[](n);
            uint8[] memory vals = new uint8[](n);
            for (uint256 i; i < n; ++i) {
                ids[i] = uint16(start + i + 1);
                vals[i] = packed[start + i];
            }
            plunder.setAttributes(ids, vals);
        }
    }

    /// @dev Arachnid's proxy: calldata is `salt ++ initcode`, returns the
    /// 20-byte address. The CREATE2 deployer is therefore the proxy itself,
    /// which is what `HookMiner.find(cfg.create2Proxy, ...)` assumed.
    function _create2ViaProxy(address proxy, bytes32 salt, bytes memory creationCode, bytes memory ctorArgs)
        internal
        returns (address deployed)
    {
        (bool ok, bytes memory ret) = proxy.call(abi.encodePacked(salt, creationCode, ctorArgs));
        if (!ok || ret.length < 20) revert Create2ProxyFailed();
        deployed = address(bytes20(ret));
        if (deployed.code.length == 0) revert Create2ProxyFailed();
    }
}

/// @title Phase 1 deploy — Ink mainnet (chain 57073)
/// @notice Usage (never run against a live network without the README's
/// pre-flight; this script does not deploy by itself, `--broadcast` does):
///
///   SQUID_ATTRIBUTES_JSON=./attributes.json \
///   ~/.foundry/bin/forge script script/Deploy.s.sol:Deploy \
///       --rpc-url $INK_RPC_URL --account <keystore> --sender <addr> -vvvv
///
/// Environment (defaults are the proposals in SQUID_SWAP_PLAN.md §9 and the
/// values test/Harbour.t.sol uses for the seed):
///   SQUID_ATTRIBUTES_JSON   required. {"packed":[888 uints]} in id order; the
///                           script commits keccak256 of those bytes as the
///                           assignment hash.
///   SQUID_KEEPER            address that always pays the floor fee     (default: deployer)
///   SQUID_CREATOR           receives the 24/240 creator carve + royalties (default: deployer)
///   SQUID_GUARDIAN          blacklist guardian, add-only               (default: deployer)
///   SQUID_OWNER             final owner of every ownable contract      (default: deployer)
///   SQUID_SEED_TICK         log1.0001(WETH per CAPTAIN), multiple of 60 (default: -54420 ≈ 0.00433 WETH)
///   SQUID_SEED_RANGE_TICKS  width of the CAPTAIN-only seed range        (default: 63960 = x600 price)
///   SQUID_SEED_FIRST_CAPTAIN     CAPTAIN (wei) sold in the first part of the range (default: 500e18; 0 = one part)
///   SQUID_SEED_FIRST_RANGE_TICKS width of that first part, 0 with one part          (default: 25080 = x12.3 price)
///   SQUID_SEED_CAPTAIN      CAPTAIN (wei) placed in the seed range       (default and minimum: 847e18)
///   SQUID_TEAM_BENEFICIARY  receives the vested team CAPTAIN            (default: owner)
///   SQUID_TEAM_VESTING      seconds of linear vesting from launch       (default: 2592000 = 30 days)
///   SQUID_MIN_TIDE_WETH     Tide batch size                            (default: 0.01 ether)
///   SQUID_MAX_TIDE_WETH     Tide cap per call, multiple of min         (default: 10 ether)
///   SQUID_TIDE_INTERVAL     seconds between tides                       (default: 21600 = 6 h)
///   SQUID_MIN_DONATION_WETH minimum donation batch                      (default: 0.01 ether)
///   SQUID_FIRST_TIDE_DELAY  seconds after launch before the first tide  (default: 28800 = 8 h)
///   SQUID_TRANSFER_VALIDATOR royalty validator on the mirror; 0 = none (default: OpenSea registry)
///   SQUID_LAUNCH            call captain.launch() at the end            (default: false)
///   SQUID_TIDE_KEEPER       opens converting tides; 0 = owner only      (default: owner)
/// @notice Writes the deployed addresses as JSON for the website, when
/// SQUID_DEPLOYMENT_JSON names a file under contracts/deployments/.
abstract contract DeploymentJson is Script {
    function _writeDeployment(SquidDeployer.Deployment memory d, address poolManager, address weth) internal {
        if (!vm.envExists("SQUID_DEPLOYMENT_JSON")) return;
        string memory k = "deployment";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeUint(k, "deployBlock", block.number);
        vm.serializeAddress(k, "poolManager", poolManager);
        vm.serializeAddress(k, "weth", weth);
        vm.serializeAddress(k, "captain", address(d.captain));
        vm.serializeAddress(k, "mirror", address(d.captain.mirror()));
        vm.serializeAddress(k, "plunder", address(d.plunder));
        vm.serializeAddress(k, "hook", address(d.hook));
        vm.serializeAddress(k, "router", address(d.router));
        vm.serializeAddress(k, "quoter", address(d.quoter));
        vm.serializeAddress(k, "lpVault", address(d.lpVault));
        vm.serializeAddress(k, "tide", address(d.tide));
        vm.serializeAddress(k, "seeder", address(d.seeder));
        string memory json = vm.serializeAddress(k, "teamVesting", address(d.teamVesting));
        vm.writeJson(json, vm.envString("SQUID_DEPLOYMENT_JSON"));
    }
}

contract Deploy is DeploymentJson, SquidDeployer {
    /// @dev Decision 6 (2026-11-16): the team keeps at most 5% of the 888
    /// captains; since 2026-12-03 that is the Gold Legend plus 40 vesting
    /// CAPTAIN (41 of 888).
    uint256 public constant TEAM_MAX_CAPTAIN = 40e18;

    function inkConfig(address deployer) public view returns (Config memory cfg) {
        cfg.poolManager = InkAddresses.POOL_MANAGER;
        cfg.weth = InkAddresses.WETH;
        cfg.terminalPot = InkAddresses.TERMINAL_POT;
        cfg.create2Proxy = InkAddresses.CREATE2_PROXY;
        cfg.keeper = vm.envOr("SQUID_KEEPER", deployer);
        cfg.creator = vm.envOr("SQUID_CREATOR", deployer);
        cfg.guardian = vm.envOr("SQUID_GUARDIAN", deployer);
        cfg.owner = vm.envOr("SQUID_OWNER", deployer);
        cfg.seedTick = int24(vm.envOr("SQUID_SEED_TICK", int256(-54420)));
        cfg.seedRangeTicks = int24(vm.envOr("SQUID_SEED_RANGE_TICKS", int256(63960)));
        cfg.seedFirstCaptain = vm.envOr("SQUID_SEED_FIRST_CAPTAIN", uint256(500e18));
        cfg.seedFirstRangeTicks = int24(vm.envOr("SQUID_SEED_FIRST_RANGE_TICKS", int256(25080)));
        cfg.seedCaptain = vm.envOr("SQUID_SEED_CAPTAIN", DRAW_IDS * 1e18 - TEAM_MAX_CAPTAIN);
        cfg.minTideWeth = vm.envOr("SQUID_MIN_TIDE_WETH", uint256(0.01 ether));
        cfg.maxTideWeth = vm.envOr("SQUID_MAX_TIDE_WETH", uint256(10 ether));
        cfg.tideInterval = vm.envOr("SQUID_TIDE_INTERVAL", uint256(6 hours));
        cfg.minDonationWeth = vm.envOr("SQUID_MIN_DONATION_WETH", uint256(0.01 ether));
        cfg.firstTideDelay = vm.envOr("SQUID_FIRST_TIDE_DELAY", uint256(8 hours));
        cfg.transferValidator = vm.envOr("SQUID_TRANSFER_VALIDATOR", InkAddresses.OPENSEA_TRANSFER_REGISTRY);
        cfg.teamBeneficiary = vm.envOr("SQUID_TEAM_BENEFICIARY", cfg.owner);
        cfg.teamVestingDuration = vm.envOr("SQUID_TEAM_VESTING", uint256(30 days));
        cfg.launch = vm.envOr("SQUID_LAUNCH", false);
        cfg.tideKeeper = vm.envOr("SQUID_TIDE_KEEPER", cfg.owner);
        // Always the four Ink stock fleets: the attributes file's fleet
        // traits (1..4) name them in this order.
        inkFleets(cfg);
    }

    /// @notice Reads `{"packed": [...]}` from SQUID_ATTRIBUTES_JSON. Reverts
    /// if the variable or the file is missing or the array is the wrong size.
    function loadAttributes() public view returns (uint8[] memory packed) {
        if (!vm.envExists("SQUID_ATTRIBUTES_JSON")) {
            revert BadAttributes("SQUID_ATTRIBUTES_JSON is not set; refusing to deploy without the real assignment");
        }
        string memory path = vm.envString("SQUID_ATTRIBUTES_JSON");
        if (!vm.isFile(path)) revert BadAttributes(string.concat("attribute file not found: ", path));
        uint256[] memory raw = vm.parseJsonUintArray(vm.readFile(path), ".packed");
        if (raw.length != MAX_ID) revert BadAttributes("packed must have exactly 888 entries (ids 1..888)");
        packed = new uint8[](MAX_ID);
        for (uint256 i; i < MAX_ID; ++i) {
            if (raw[i] > 0xff) revert BadAttributes("packed entry > 0xff");
            packed[i] = uint8(raw[i]);
        }
    }

    function run() external returns (Deployment memory d) {
        if (block.chainid != InkAddresses.CHAIN_ID) {
            revert NoCode("Ink mainnet only: wrong chain id", address(uint160(block.chainid)));
        }
        uint8[] memory packed = loadAttributes();
        address deployer = msg.sender;
        Config memory cfg = inkConfig(deployer);
        if (cfg.seedCaptain < DRAW_IDS * 1e18 - TEAM_MAX_CAPTAIN) revert BadSeed("team share above 5%: seed at least 847e18");
        if (cfg.teamBeneficiary == address(0)) revert BadSeed("SQUID_TEAM_BENEFICIARY must be set");

        console2.log("deployer", deployer);
        console2.log("keeper", cfg.keeper);
        console2.log("creator", cfg.creator);
        console2.log("guardian", cfg.guardian);
        console2.log("owner", cfg.owner);
        console2.log("seedTick", int256(cfg.seedTick));
        console2.log("seedRangeTicks", int256(cfg.seedRangeTicks));
        console2.log("seedCaptain", cfg.seedCaptain);
        console2.log("seedFirstCaptain", cfg.seedFirstCaptain);
        console2.log("seedFirstRangeTicks", int256(cfg.seedFirstRangeTicks));
        console2.log("minTideWeth", cfg.minTideWeth);
        console2.log("maxTideWeth", cfg.maxTideWeth);
        console2.log("tideInterval", cfg.tideInterval);
        console2.log("minDonationWeth", cfg.minDonationWeth);
        console2.log("firstTideDelay", cfg.firstTideDelay);
        console2.log("transferValidator", cfg.transferValidator);
        console2.log("teamBeneficiary", cfg.teamBeneficiary);
        console2.log("teamVestingDuration", cfg.teamVestingDuration);
        console2.log("launch in this run", cfg.launch);

        vm.startBroadcast();
        d = deployStack(cfg, deployer, packed);
        vm.stopBroadcast();

        console2.log("Captain404", address(d.captain));
        console2.log("CaptainMirror", address(d.captain.mirror()));
        console2.log("Plunder", address(d.plunder));
        console2.log("HarbourHook", address(d.hook));
        console2.log("  salt", uint256(d.hookSalt));
        console2.log("Harbourmaster", address(d.router));
        console2.log("HarbourQuoter", address(d.quoter));
        console2.log("HarbourLpVault", address(d.lpVault));
        console2.log("Tide (register this address with Quotrons)", address(d.tide));
        console2.log("Seeder", address(d.seeder));
        console2.log("TeamVesting", address(d.teamVesting));
        console2.log("assignmentHash", uint256(d.assignmentHash));
        _writeDeployment(d, cfg.poolManager, cfg.weth);
    }
}
