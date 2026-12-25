// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";

import {SquidDeployer, InkAddresses} from "../../script/Deploy.s.sol";
import {CaptainMirror} from "../../src/CaptainMirror.sol";

interface IStrictRegistry {
    function setTransferSecurityLevelOfCollection(address collection, uint8 level) external;
    function beforeAuthorizedTransfer(address token, uint256 tokenId) external;
    function afterAuthorizedTransfer(address token, uint256 tokenId) external;
}

/// @dev A marketplace-style operator: a contract that moves an approved NFT.
contract Operator {
    function move(CaptainMirror mirror, address from, address to, uint256 id) external {
        mirror.transferFrom(from, to, id);
    }
}

/// @notice Compatibility of CaptainMirror with the validator OpenSea uses to
/// enforce creator earnings (docs.opensea.io "Creator Fee Enforcement"):
/// StrictAuthorizedTransferSecurityRegistry 0xA000027A…0000. On Ink it has the
/// same runtime bytecode as the Sourcify-verified Ethereum copy (keccak
/// 0xc7dfe8ae…366c, read 2026-11-01); its default list 0 has OpenSea's
/// SignedZone 0x000056f7…d100 as the only authorizer and three Payment
/// Processor addresses as whitelisted operators. Seaport 1.6 is deployed on Ink.
/// Findings, collection left on the registry's default (level Three, list 0):
///  - an owner moving its own captain is never checked, so EIP-7702 wallets
///    are fine (unlike Limit Break's 0x721C008f…, see RoyaltyValidatorFork);
///  - any other operator, Seaport included, is blocked unless the SignedZone
///    authorised that exact id in the same transaction: that is the OpenSea
///    royalty path;
///  - the collection owner (the mirror reports Captain404's owner) can still
///    change the level after launch; only the validator address is frozen.
contract OpenSeaRegistryForkTest is Test, SquidDeployer {
    address internal constant REGISTRY = InkAddresses.OPENSEA_TRANSFER_REGISTRY;
    address internal constant SIGNED_ZONE = 0x000056F7000000EcE9003ca63978907a00FFD100;
    address internal constant SEAPORT_1_6 = 0x0000000000000068F116a894984e2DB1123eB395;
    /// @dev Has an EIP-7702 delegation on Ink mainnet (code 0xef0100…, read 2026-10-18).
    address internal constant DELEGATED_EOA = 0x328809Bc894f92807417D2dAD6b7C998c1aFdac6;

    bytes4 internal constant UNAUTHORIZED =
        bytes4(keccak256("StrictAuthorizedTransferSecurityRegistry__UnauthorizedTransfer()"));

    Deployment internal d;
    CaptainMirror internal mirror;
    address internal wallet;
    address internal bob;

    function setUp() public {
        string memory url = vm.envOr("INK_RPC_URL", string(""));
        if (bytes(url).length == 0) {
            vm.skip(true, "INK_RPC_URL not set");
            return;
        }
        vm.createSelectFork(url);
        wallet = vm.addr(uint256(keccak256("squid-swap/fresh-wallet/2026-11-01")));
        bob = vm.addr(uint256(keccak256("squid-swap/fresh-bob/2026-11-01")));
        assertEq(wallet.code.length, 0);
        assertGt(DELEGATED_EOA.code.length, 0, "delegated EOA still delegated on the fork");
        assertGt(REGISTRY.code.length, 0, "registry deployed on Ink");
        assertGt(SEAPORT_1_6.code.length, 0, "Seaport 1.6 deployed on Ink");

        Config memory cfg = Config({
            poolManager: InkAddresses.POOL_MANAGER,
            weth: InkAddresses.WETH,
            terminalPot: InkAddresses.TERMINAL_POT,
            create2Proxy: InkAddresses.CREATE2_PROXY,
            keeper: address(this),
            creator: address(this),
            guardian: address(this),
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
        d = deployStack(cfg, address(this), _attrs());
        mirror = d.captain.mirror();
        assertEq(mirror.getTransferValidator(), REGISTRY, "deployStack sets the validator");

        d.captain.launch();
        d.hook.finalizeLaunchFees();

        _buy(wallet, 4 ether);
        _buy(DELEGATED_EOA, 4 ether);
    }

    function _buy(address who, uint256 eth) internal {
        vm.deal(who, eth);
        vm.prank(who, who);
        d.router.buyExactEth{value: eth}(1, who, block.timestamp + 1);
        assertGe(d.captain.adriftOwned(who).length, 2);
    }

    function _attrs() internal pure returns (uint8[] memory packed) {
        packed = new uint8[](MAX_ID);
        for (uint256 i; i < MAX_ID; ++i) {
            uint256 id = i + 1;
            if (id >= 885 && id <= 887) packed[i] = 0x80 | 10;
            else if (id == 888) packed[i] = 0x80 | 11;
            else packed[i] = uint8(0x80 | ((id % 4) << 4) | (1 + (id / 4) % 4));
        }
    }

    function _inkStocks() internal pure returns (address[] memory s) {
        s = new address[](4);
        s[0] = InkAddresses.W_ANTX;
        s[1] = InkAddresses.W_AAPLX;
        s[2] = InkAddresses.W_GMEX;
        s[3] = InkAddresses.W_RDDTX;
    }

    function _approve(address owner_, address operator) internal {
        vm.prank(owner_, owner_);
        mirror.setApprovalForAll(operator, true);
    }

    function test_Fork_OS_PlainWalletCanTransferItsCaptain() public {
        uint256 id = d.captain.adriftOwned(wallet)[0];
        vm.prank(wallet, wallet);
        mirror.transferFrom(wallet, bob, id);
        assertEq(mirror.ownerOf(id), bob);
    }

    function test_Fork_OS_DelegatedEoaCanTransferItsCaptain() public {
        uint256 id = d.captain.adriftOwned(DELEGATED_EOA)[0];
        vm.prank(DELEGATED_EOA, DELEGATED_EOA);
        mirror.transferFrom(DELEGATED_EOA, bob, id);
        assertEq(mirror.ownerOf(id), bob);
    }

    function test_Fork_OS_AnchoredCaptainMovesByOwner() public {
        vm.warp(block.timestamp + 1);
        uint256 id = d.captain.adriftOwned(wallet)[0];
        vm.prank(wallet, wallet);
        d.captain.anchor(id);
        vm.prank(wallet, wallet);
        mirror.transferFrom(wallet, bob, id);
        assertEq(mirror.ownerOf(id), bob);
        assertTrue(d.captain.isAnchored(id));
    }

    function test_Fork_OS_UnlistedOperatorIsBlocked() public {
        uint256 id = d.captain.adriftOwned(wallet)[0];
        Operator op = new Operator();
        _approve(wallet, address(op));
        vm.prank(wallet, wallet);
        vm.expectRevert(UNAUTHORIZED);
        op.move(mirror, wallet, bob, id);
    }

    /// @dev A Seaport order without OpenSea's zone (no creator fee) cannot settle.
    function test_Fork_OS_SeaportWithoutZoneIsBlocked() public {
        uint256 id = d.captain.adriftOwned(wallet)[0];
        _approve(wallet, SEAPORT_1_6);
        vm.prank(SEAPORT_1_6);
        vm.expectRevert(UNAUTHORIZED);
        mirror.transferFrom(wallet, bob, id);
    }

    /// @dev What the SignedZone does around an OpenSea sale: authorise the id,
    /// let Seaport move it, clear the authorisation.
    function test_Fork_OS_SeaportWithZoneAuthorisationSettles() public {
        uint256 id = d.captain.adriftOwned(wallet)[0];
        _approve(wallet, SEAPORT_1_6);
        vm.prank(SIGNED_ZONE);
        IStrictRegistry(REGISTRY).beforeAuthorizedTransfer(address(mirror), id);
        vm.prank(SEAPORT_1_6);
        mirror.transferFrom(wallet, bob, id);
        assertEq(mirror.ownerOf(id), bob);
        vm.prank(SIGNED_ZONE);
        IStrictRegistry(REGISTRY).afterAuthorizedTransfer(address(mirror), id);

        uint256 next = d.captain.adriftOwned(wallet)[0];
        vm.prank(SEAPORT_1_6);
        vm.expectRevert(UNAUTHORIZED);
        mirror.transferFrom(wallet, bob, next);
    }

    function test_Fork_OS_OwnerCanChangeLevelAfterLaunch() public {
        assertTrue(d.captain.isLaunched());
        vm.prank(bob);
        vm.expectRevert();
        IStrictRegistry(REGISTRY).setTransferSecurityLevelOfCollection(address(mirror), 1);

        // Level One bypasses the policy: an unlisted operator then succeeds.
        IStrictRegistry(REGISTRY).setTransferSecurityLevelOfCollection(address(mirror), 1);
        uint256 id = d.captain.adriftOwned(wallet)[0];
        Operator op = new Operator();
        _approve(wallet, address(op));
        op.move(mirror, wallet, bob, id);
        assertEq(mirror.ownerOf(id), bob);
    }

    /// Accepted by the owner (DECISIONS 14, 2026-12-22): the registry obeys the collection's owner, so
    /// after launch Captain404's owner can still stop holders moving their own
    /// captains by picking a stricter level. This test records it.
    function test_fork_ownerCanStillBlockHolderTransfersThroughTheRegistry() public {
        uint256 blocked;
        uint256[] memory held = d.captain.ownedIds(address(this));
        uint256 id = held[held.length - 1];
        mirror.transferFrom(address(this), wallet, id);
        for (uint8 level; level <= 8; ++level) {
            IStrictRegistry(REGISTRY).setTransferSecurityLevelOfCollection(address(mirror), level);
            vm.prank(wallet);
            try mirror.transferFrom(wallet, bob, id) {
                vm.prank(bob);
                mirror.transferFrom(bob, wallet, id);
            } catch {
                ++blocked;
                emit log_named_uint("holder blocked at level", level);
            }
        }
        emit log_named_uint("blocked levels", blocked);
        assertGt(blocked, 0);
    }
}
