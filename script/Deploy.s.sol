// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {console} from "forge-std/console.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {Pool} from "../src/Pool.sol";
import {Claims} from "../src/Claims.sol";
import {MutuaScript} from "./MutuaScript.sol";

/// Deploys MockUSDC, Pool and Claims, wires them together, and saves the addresses.
///
///   forge script script/Deploy.s.sol --rpc-url base_sepolia --broadcast --verify
contract Deploy is MutuaScript {
    /// Pricing used by the simulation: $5/month + 0.1% of the car's value per month.
    uint256 internal constant BASE_PREMIUM = 5e6;
    uint256 internal constant VALUE_RATE_BPS = 10;

    function run() external returns (Deployment memory d) {
        uint256 key = _deployerKey();
        address deployer = vm.addr(key);

        vm.startBroadcast(key);
        d.usdc = new MockUSDC();
        d.pool = new Pool(IERC20(address(d.usdc)), BASE_PREMIUM, VALUE_RATE_BPS);
        d.claims = new Claims(d.pool);
        d.pool.setClaimsContract(address(d.claims));
        d.pool.setDrivingOracle(deployer); // the oracle script posts driving data from this account
        vm.stopBroadcast();

        string memory obj = "deployment";
        vm.serializeUint(obj, "chainId", block.chainid);
        vm.serializeUint(obj, "deployedAtBlock", block.number);
        vm.serializeAddress(obj, "deployer", deployer);
        vm.serializeAddress(obj, "usdc", address(d.usdc));
        vm.serializeAddress(obj, "pool", address(d.pool));
        string memory json = vm.serializeAddress(obj, "claims", address(d.claims));
        vm.writeJson(json, _path(""));

        console.log("MockUSDC", address(d.usdc));
        console.log("Pool    ", address(d.pool));
        console.log("Claims  ", address(d.claims));
        console.log("Saved to deployments/%s.json", block.chainid);
    }
}
