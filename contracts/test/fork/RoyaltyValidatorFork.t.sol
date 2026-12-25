// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";

import {SquidDeployer, InkAddresses} from "../../script/Deploy.s.sol";
import {CaptainMirror} from "../../src/CaptainMirror.sol";

/// @dev A marketplace-style operator: a contract that moves an approved NFT.
contract Operator {
    function move(CaptainMirror mirror, address from, address to, uint256 id) external {
        mirror.transferFrom(from, to, id);
    }
}

/// @notice Compatibility of CaptainMirror with Limit Break's default Creator
/// Token Transfer Validator on Ink, 0x721C008f…42e3 (24,012 B, read
/// 2026-10-18; default ruleset RulesetWhitelist at 0x00721CE7…10E3, Sourcify
/// exact match on chain 57073). Findings, all with the collection left on the
/// validator's default policy:
///  - the mirror's view `validateTransfer` call is compatible (it is `view`);
///  - a plain wallet (no code) can transfer its own captain;
///  - an EOA with an EIP-7702 delegation attached cannot (OTC blocked for
///    7702 delegates unless the collection enables that flag) — Foundry's
///    well-known `alice` already has one on Ink mainnet;
///  - an operator contract that is not on Limit Break's whitelist is blocked,
///    which is the royalty-enforcement behaviour;
///  - ERC-20 transfers of CAPTAIN never touch the validator.
contract RoyaltyValidatorForkTest is Test, SquidDeployer {
    address internal constant LB_VALIDATOR = 0x721C008fdff27BF06E7E123956E2Fe03B63342e3;
    /// @dev Has an EIP-7702 delegation on Ink mainnet (code 0xef0100…, read 2026-10-18).
    address internal constant DELEGATED_EOA = 0x328809Bc894f92807417D2dAD6b7C998c1aFdac6;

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
        // Fresh keys: never used on any chain, so no code and no delegation.
        wallet = vm.addr(uint256(keccak256("squid-swap/fresh-wallet/2026-10-18")));
        bob = vm.addr(uint256(keccak256("squid-swap/fresh-bob/2026-10-18")));
        assertEq(wallet.code.length, 0);
        assertGt(DELEGATED_EOA.code.length, 0, "delegated EOA still delegated on the fork");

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
            transferValidator: address(0),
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
        assertGt(LB_VALIDATOR.code.length, 0, "validator deployed on Ink");

        // Pre-launch only: set the validator, then launch (which freezes it).
        mirror.setTransferValidator(LB_VALIDATOR);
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

    function test_Fork_PlainWalletCanTransferItsCaptain() public {
        uint256 id = d.captain.adriftOwned(wallet)[0];
        vm.prank(wallet, wallet);
        mirror.transferFrom(wallet, bob, id);
        assertEq(mirror.ownerOf(id), bob);
    }

    function test_Fork_AnchoredCaptainMovesOnlyThroughTheValidator() public {
        vm.warp(block.timestamp + 1);
        uint256 id = d.captain.adriftOwned(wallet)[0];
        vm.prank(wallet, wallet);
        d.captain.anchor(id);
        vm.prank(wallet, wallet);
        mirror.transferFrom(wallet, bob, id);
        assertEq(mirror.ownerOf(id), bob);
        assertTrue(d.captain.isAnchored(id));
    }

    function test_Fork_DelegatedEoaIsBlockedByDefaultPolicy() public {
        uint256 id = d.captain.adriftOwned(DELEGATED_EOA)[0];
        vm.prank(DELEGATED_EOA, DELEGATED_EOA);
        vm.expectRevert(bytes4(keccak256("CreatorTokenTransferValidator__OTCNotAllowedFor7702Delegates()")));
        mirror.transferFrom(DELEGATED_EOA, bob, id);
    }

    function test_Fork_UnlistedOperatorIsBlocked() public {
        uint256 id = d.captain.adriftOwned(wallet)[0];
        Operator op = new Operator();
        vm.prank(wallet, wallet);
        mirror.setApprovalForAll(address(op), true);
        vm.prank(wallet, wallet);
        vm.expectRevert(bytes4(keccak256("CreatorTokenTransferValidator__CallerOrFromMustBeWhitelisted()")));
        op.move(mirror, wallet, bob, id);
    }

    function test_Fork_Erc20PathIgnoresTheValidator() public {
        uint256 before = d.captain.balanceOf(DELEGATED_EOA);
        vm.prank(DELEGATED_EOA, DELEGATED_EOA);
        d.captain.transfer(bob, 1e18);
        assertEq(d.captain.balanceOf(DELEGATED_EOA), before - 1e18);
        assertEq(d.captain.adriftOwned(bob).length, 1, "a whole token still materialises a (random) captain");
    }
}
