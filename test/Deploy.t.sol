// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {Deploy} from "../script/Deploy.s.sol";
import {MutuaScript} from "../script/MutuaScript.sol";

/// The deploy script wires everything up the way the tests assume.
contract DeployTest is Test {
    function test_DeployWiresContracts() public {
        MutuaScript.Deployment memory d = new Deploy().run();
        address deployer = vm.addr(vm.deriveKey("test test test test test test test test test test test junk", 0));

        assertEq(address(d.pool.stablecoin()), address(d.usdc));
        assertEq(address(d.claims.pool()), address(d.pool));
        assertEq(d.pool.claimsContract(), address(d.claims));
        assertEq(d.pool.drivingOracle(), deployer);
        assertEq(d.pool.owner(), deployer);
        assertEq(d.pool.quotePremium(20_000e6, 10_000), 25e6); // $5 + 0.1% x $20,000
        assertEq(d.usdc.decimals(), 6);
    }
}
