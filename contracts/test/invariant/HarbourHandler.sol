// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";

import {Captain404} from "../../src/Captain404.sol";
import {CaptainMirror} from "../../src/CaptainMirror.sol";
import {HarbourHook} from "../../src/HarbourHook.sol";
import {Harbourmaster} from "../../src/Harbourmaster.sol";
import {HarbourQuoter} from "../../src/HarbourQuoter.sol";
import {Plunder} from "../../src/Plunder.sol";
import {Tide} from "../../src/Tide.sol";
import {MockWETH} from "../mocks/MockWETH.sol";

interface IBalance {
    function balanceOf(address) external view returns (uint256);
}

/// @notice Drives random user actions through the real stack: buys, sells,
/// ERC-20 transfers, ERC-721 transfers, anchors, tides, donations, claims and
/// time. Every action is something a real user or keeper could do; failures
/// are swallowed so the fuzzer keeps exploring.
contract HarbourHandler is Test {
    uint256 internal constant UNIT = 1e18;
    uint256 internal constant N_ACTORS = 4;

    Captain404 public immutable captain;
    CaptainMirror public immutable mirror;
    HarbourHook public immutable hook;
    Harbourmaster public immutable router;
    HarbourQuoter public immutable quoter;
    Plunder public immutable plunder;
    Tide public immutable tide;
    MockWETH public immutable weth;

    address[N_ACTORS] public actors;

    // ── ghosts ──────────────────────────────────────────────────────
    /// @dev Fee WETH the quoter said each successful swap would pay. The
    /// invariant checks every wei of it is now somewhere it belongs.
    uint256 public ghostFees;
    /// @dev Per fleet token: what tides brought into Plunder, and what
    /// claims paid out.
    mapping(address => uint256) public ghostIn;
    mapping(address => uint256) public ghostClaimed;
    uint256[] internal _anchoredIds;
    mapping(bytes32 => uint256) public calls;

    constructor(
        Captain404 captain_,
        HarbourHook hook_,
        Harbourmaster router_,
        HarbourQuoter quoter_,
        Plunder plunder_,
        Tide tide_,
        MockWETH weth_
    ) {
        captain = captain_;
        mirror = captain_.mirror();
        hook = hook_;
        router = router_;
        quoter = quoter_;
        plunder = plunder_;
        tide = tide_;
        weth = weth_;
        for (uint256 i; i < N_ACTORS; ++i) {
            actors[i] = makeAddr(string.concat("actor", vm.toString(i)));
            vm.deal(actors[i], 1_000 ether);
        }
    }

    function anchoredIds() external view returns (uint256[] memory) {
        return _anchoredIds;
    }

    function actorAt(uint256 i) external view returns (address) {
        return actors[i];
    }

    function _actor(uint256 seed) internal view returns (address) {
        return actors[seed % N_ACTORS];
    }

    // ── swaps ───────────────────────────────────────────────────────

    function buy(uint256 actorSeed, uint256 ethIn) external {
        address a = _actor(actorSeed);
        ethIn = bound(ethIn, 0.001 ether, 5 ether);
        try quoter.quoteBuyExactEth(ethIn, a) returns (uint256 quoted, uint256, uint256 feeWeth, uint256) {
            if (quoted == 0) return;
            vm.prank(a);
            try router.buyExactEth{value: ethIn}(1, a, block.timestamp) returns (uint256 out) {
                assertEq(out, quoted, "buy: execution == quote");
                ghostFees += feeWeth;
                ++calls["buy"];
            } catch {}
        } catch {}
    }

    function sell(uint256 actorSeed, uint256 amount) external {
        address a = _actor(actorSeed);
        uint256 bal = captain.balanceOf(a);
        if (bal == 0) return;
        amount = bound(amount, 1, bal);
        try quoter.quoteSellExactCaptain(amount, a) returns (uint256 ethOut, uint256, uint256 feeWeth, uint256) {
            vm.startPrank(a);
            captain.approve(address(router), amount);
            try router.sellExactCaptainForEth(amount, 1, a, block.timestamp) returns (uint256 got) {
                assertEq(got, ethOut, "sell: execution == quote");
                ghostFees += feeWeth;
                ++calls["sell"];
            } catch {}
            vm.stopPrank();
        } catch {}
    }

    // ── transfers ───────────────────────────────────────────────────

    function transfer(uint256 fromSeed, uint256 toSeed, uint256 amount) external {
        address from = _actor(fromSeed);
        address to = _actor(toSeed);
        uint256 bal = captain.balanceOf(from);
        if (bal == 0 || from == to) return;
        amount = bound(amount, 1, bal);
        vm.prank(from);
        try captain.transfer(to, amount) {
            ++calls["transfer"];
        } catch {}
    }

    function transferCaptain(uint256 fromSeed, uint256 toSeed, uint256 idxSeed) external {
        address from = _actor(fromSeed);
        address to = _actor(toSeed);
        if (from == to) return;
        uint256[] memory ids = captain.ownedIds(from);
        if (ids.length == 0) return;
        uint256 id = ids[idxSeed % ids.length];
        vm.prank(from);
        try mirror.transferFrom(from, to, id) {
            ++calls["transferCaptain"];
        } catch {}
    }

    // ── anchor + plunder ────────────────────────────────────────────

    function anchor(uint256 actorSeed, uint256 idxSeed) external {
        address a = _actor(actorSeed);
        uint256[] memory adrift = captain.adriftOwned(a);
        if (adrift.length == 0) return;
        uint256 id = adrift[idxSeed % adrift.length];
        vm.prank(a);
        try captain.anchor(id) {
            _anchoredIds.push(id);
            ++calls["anchor"];
        } catch {}
    }

    function _balances(address who) internal view returns (uint256[] memory b) {
        uint256 n = plunder.fleetCount();
        b = new uint256[](n);
        for (uint256 f; f < n; ++f) {
            b[f] = IBalance(plunder.fleetTokens(f)).balanceOf(who);
        }
    }

    /// @dev The keeper's tide, every bucket converting (minimum 1).
    function openTide() external {
        vm.warp(block.timestamp + tide.minTideInterval());
        uint256 n = plunder.fleetCount();
        uint256[] memory minOuts = new uint256[](n);
        for (uint256 f = 1; f < n; ++f) {
            minOuts[f] = 1;
        }
        uint256[] memory before = _balances(address(plunder));
        try tide.openTide(minOuts, block.timestamp) {
            uint256[] memory afterB = _balances(address(plunder));
            for (uint256 f; f < n; ++f) {
                ghostIn[plunder.fleetTokens(f)] += afterB[f] - before[f];
            }
            ++calls["tide"];
        } catch {}
    }

    function donate() external {
        try tide.donate() {
            ++calls["donate"];
        } catch {}
    }

    function claim(uint256 actorSeed) external {
        address a = _actor(actorSeed);
        uint256[] memory anchored = captain.anchoredOwned(a);
        if (anchored.length == 0) return;
        uint256[] memory before = _balances(a);
        vm.prank(a);
        try plunder.claim(anchored) {
            uint256[] memory afterB = _balances(a);
            for (uint256 f; f < afterB.length; ++f) {
                ghostClaimed[plunder.fleetTokens(f)] += afterB[f] - before[f];
            }
            ++calls["claim"];
        } catch {}
    }

    function poke(uint256 idxSeed) external {
        if (_anchoredIds.length == 0) return;
        try plunder.poke(_anchoredIds[idxSeed % _anchoredIds.length]) {
            ++calls["poke"];
        } catch {}
    }

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 3 days));
    }
}
