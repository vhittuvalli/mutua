// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {MockUSDC} from "../src/MockUSDC.sol";

contract MockUSDCTest is Test {
    MockUSDC usdc;
    address alice = makeAddr("alice");

    function setUp() public {
        usdc = new MockUSDC();
    }

    function test_HasSixDecimalsLikeRealUSDC() public view {
        assertEq(usdc.decimals(), 6);
    }

    function test_AnyoneCanMint() public {
        vm.prank(alice);
        usdc.mint(alice, 500e6);
        assertEq(usdc.balanceOf(alice), 500e6);
        assertEq(usdc.totalSupply(), 500e6);
    }

    function testFuzz_MintIncreasesBalance(address to, uint128 amount) public {
        vm.assume(to != address(0));
        usdc.mint(to, amount);
        assertEq(usdc.balanceOf(to), amount);
    }
}
