// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";

import {SquidDeployer} from "../script/Deploy.s.sol";
import {Plunder} from "../src/Plunder.sol";

/// @notice The generator's output (`tools/gen-attributes.mjs`) is exactly what
/// the deploy script commits and what Plunder accepts. Runs on the draft file;
/// point SQUID_ATTRIBUTES_JSON at the real file to check it the same way.
contract AttributesFileTest is Test, SquidDeployer {
    string internal path;
    uint8[] internal packed;

    function setUp() public {
        path = vm.envOr("SQUID_ATTRIBUTES_JSON", string("attributes/draft.json"));
        uint256[] memory raw = vm.parseJsonUintArray(vm.readFile(path), ".packed");
        assertEq(raw.length, MAX_ID, "888 entries");
        for (uint256 i; i < raw.length; ++i) {
            assertLe(raw[i], 0xff);
            packed.push(uint8(raw[i]));
        }
    }

    function test_HashInFileMatchesWhatTheScriptCommits() public view {
        bytes32 inFile = vm.parseJsonBytes32(vm.readFile(path), ".assignmentHash");
        assertEq(assignmentHashOf(packed), inFile);
    }

    function test_CountsMatchFileAndLegendsAreFixed() public view {
        string memory json = vm.readFile(path);
        uint256[4] memory want = [
            vm.parseJsonUint(json, ".counts.Deckhand"),
            vm.parseJsonUint(json, ".counts.Mate"),
            vm.parseJsonUint(json, ".counts.Quartermaster"),
            vm.parseJsonUint(json, ".counts.Captain")
        ];
        uint256[4] memory got;
        uint256[5] memory perFleet;
        for (uint256 i; i < 884; ++i) {
            uint8 fleet = packed[i] & 0x0f;
            assertTrue(fleet >= 1 && fleet <= 4, "ids 1..884 carry a stock fleet trait");
            perFleet[fleet]++;
            got[(packed[i] >> 4) & 0x07]++;
        }
        for (uint256 r; r < 4; ++r) {
            assertEq(got[r], want[r]);
        }
        for (uint256 f = 1; f <= 4; ++f) {
            assertEq(perFleet[f], 221, "equal shares");
        }
        assertEq(packed[884], 0x80 | 10, "885 basket");
        assertEq(packed[885], 0x80 | 10, "886 basket");
        assertEq(packed[886], 0x80 | 10, "887 basket");
        assertEq(packed[887], 0x80 | 11, "888 gold");
    }

    function test_PlunderAcceptsAndSealsTheFile() public {
        Plunder plunder = new Plunder(address(0xCA97));
        address[] memory tokens = new address[](5);
        for (uint256 i; i < 5; ++i) {
            tokens[i] = address(uint160(0x5700 + i));
        }
        plunder.setFleetTokens(tokens);
        uint16[] memory ids = new uint16[](MAX_ID);
        uint8[] memory vals = new uint8[](MAX_ID);
        for (uint256 i; i < MAX_ID; ++i) {
            ids[i] = uint16(i + 1);
            vals[i] = packed[i];
        }
        plunder.setAttributes(ids, vals);
        plunder.sealAttributes();
        assertTrue(plunder.attributesSealed());
    }
}
