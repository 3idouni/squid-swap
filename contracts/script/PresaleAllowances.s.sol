// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {CommonBase} from "forge-std/Base.sol";
import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {HarbourHook} from "../src/HarbourHook.sol";
import {InkAddresses} from "./Deploy.s.sol";

/// @notice Reads and checks an Inkysquad presale snapshot written by
/// tools/presale-snapshot.mjs (DECISIONS 12).
abstract contract PresaleList is CommonBase {
    /// @dev The OG InkySquad collection (ISQD), created 2025-08-19.
    address internal constant INKYSQUAD = 0xE4e5D5170Ba5cae36D1876893D4b218E8Ed19C91;
    uint256 internal constant BATCH = 200;

    /// @dev Refuses a file that was edited after the tool wrote it: the
    /// sha256 must match the list, which must be sorted with no repeats.
    function loadPresale(string memory path)
        internal
        view
        returns (address[] memory accounts, uint256[] memory captains, uint256 snapshotBlock)
    {
        string memory json = vm.readFile(path);
        require(vm.parseJsonUint(json, ".chainId") == InkAddresses.CHAIN_ID, "snapshot is not from Ink");
        require(vm.parseJsonAddress(json, ".collection") == INKYSQUAD, "not the InkySquad snapshot");
        snapshotBlock = vm.parseJsonUint(json, ".block");
        accounts = vm.parseJsonAddressArray(json, ".accounts");
        captains = vm.parseJsonUintArray(json, ".captains");
        require(accounts.length == captains.length && accounts.length != 0, "bad lists");

        bytes memory text;
        for (uint256 i; i < accounts.length; ++i) {
            require(i == 0 || accounts[i] > accounts[i - 1], "accounts not sorted or repeated");
            require(captains[i] >= 1 && captains[i] <= 5, "allowance outside 1..5");
            text = bytes.concat(
                text, i == 0 ? bytes("") : bytes("\n"), bytes(vm.toLowercase(vm.toString(accounts[i]))), ":", bytes(vm.toString(captains[i]))
            );
        }
        require(sha256(text) == vm.parseJsonBytes32(json, ".sha256"), "sha256 does not match the list");
    }

    function presaleCalls(address[] memory accounts, uint256[] memory captains)
        internal
        pure
        returns (bytes[] memory calls)
    {
        calls = new bytes[]((accounts.length + BATCH - 1) / BATCH);
        for (uint256 b; b < calls.length; ++b) {
            uint256 from = b * BATCH;
            uint256 n = accounts.length - from < BATCH ? accounts.length - from : BATCH;
            address[] memory a = new address[](n);
            uint256[] memory c = new uint256[](n);
            for (uint256 i; i < n; ++i) {
                a[i] = accounts[from + i];
                c[i] = captains[from + i];
            }
            calls[b] = abi.encodeCall(HarbourHook.setPresaleAllowances, (a, c));
        }
    }
}

/// @notice Writes the presale allowances before launch.
///   SQUID_HOOK=<hook> SQUID_PRESALE_FILE=presale/inkysquad-<block>.json \
///     forge script script/PresaleAllowances.s.sol --rpc-url <ink>
/// checks the file and prints the calls for the hook owner (for a Safe, one
/// Transaction Builder batch). With SQUID_PRESALE_SEND=true and the owner's
/// key (--account), it also sends them and reads every allowance back.
contract PresaleAllowancesScript is Script, PresaleList {
    function run() external {
        require(block.chainid == InkAddresses.CHAIN_ID, "Ink mainnet only");
        HarbourHook hook = HarbourHook(vm.envAddress("SQUID_HOOK"));
        require(!hook.captain().isLaunched(), "already launched: the list is frozen");
        (address[] memory accounts, uint256[] memory captains, uint256 snapshotBlock) =
            loadPresale(vm.envString("SQUID_PRESALE_FILE"));
        uint256 total;
        for (uint256 i; i < captains.length; ++i) {
            total += captains[i];
        }
        console2.log("snapshot block", snapshotBlock);
        console2.log("wallets", accounts.length);
        console2.log("captains", total);
        bytes[] memory calls = presaleCalls(accounts, captains);
        console2.log("calls to the hook", calls.length, address(hook));
        for (uint256 b; b < calls.length; ++b) {
            console2.logBytes(calls[b]);
        }
        if (vm.envOr("SQUID_PRESALE_SEND", false)) {
            vm.startBroadcast();
            for (uint256 b; b < calls.length; ++b) {
                (bool ok,) = address(hook).call(calls[b]);
                require(ok, "setPresaleAllowances failed");
            }
            vm.stopBroadcast();
            for (uint256 i; i < accounts.length; ++i) {
                require(hook.presaleAllowance(accounts[i]) == captains[i] * 1e18, "allowance not written");
            }
            console2.log("written and read back");
        }
    }
}
