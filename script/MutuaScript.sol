// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script} from "forge-std/Script.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {Pool} from "../src/Pool.sol";
import {Claims} from "../src/Claims.sol";

/// Shared helpers for the deploy and demo scripts.
///
/// Every account comes from one mnemonic (MNEMONIC in .env):
///   account 0     - deployer, pool owner, and the driving-data oracle
///   accounts 1..7 - demo members (they join, serve as jurors, and file a claim)
/// Deployed addresses are saved to deployments/<chain id>.json so later scripts (and the
/// frontend) can find them.
abstract contract MutuaScript is Script {
    uint32 internal constant MEMBERS = 7;
    string internal constant ANVIL_MNEMONIC = "test test test test test test test test test test test junk";

    struct Deployment {
        MockUSDC usdc;
        Pool pool;
        Claims claims;
    }

    /// The mnemonic from .env. On a local anvil chain it defaults to anvil's well-known test
    /// mnemonic; anywhere else it must be set, so a public test key is never used on a real network.
    function _mnemonic() internal view returns (string memory) {
        if (block.chainid == 31337) return vm.envOr("MNEMONIC", ANVIL_MNEMONIC);
        return vm.envString("MNEMONIC");
    }

    function _key(uint32 index) internal view returns (uint256) {
        return vm.deriveKey(_mnemonic(), index);
    }

    function _deployerKey() internal view returns (uint256) {
        return _key(0);
    }

    function _memberKey(uint32 i) internal view returns (uint256) {
        return _key(i); // members are accounts 1..MEMBERS
    }

    function _path(string memory suffix) internal view returns (string memory) {
        return string.concat(vm.projectRoot(), "/deployments/", vm.toString(block.chainid), suffix, ".json");
    }

    function _load() internal view returns (Deployment memory d) {
        string memory json = vm.readFile(_path(""));
        d.usdc = MockUSDC(vm.parseJsonAddress(json, ".usdc"));
        d.pool = Pool(vm.parseJsonAddress(json, ".pool"));
        d.claims = Claims(vm.parseJsonAddress(json, ".claims"));
    }

    /// Private key of the demo member at `account`, or 0 if it isn't one of ours.
    function _keyOf(address account) internal view returns (uint256) {
        for (uint32 i = 1; i <= MEMBERS; i++) {
            uint256 k = _memberKey(i);
            if (vm.addr(k) == account) return k;
        }
        return 0;
    }
}
