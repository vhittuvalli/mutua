// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {Pool} from "../src/Pool.sol";
import {Claims} from "../src/Claims.sol";

/// Tests for jurors: staking, random selection, voting and resolution.
contract JuryTest is Test {
    uint256 constant PREMIUM = 100e6;
    uint256 constant CAR_VALUE = 18_000e6;
    uint256 constant STAKE = 50e6;
    string constant CID = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";

    MockUSDC usdc;
    Pool pool;
    Claims claims;

    address alice = makeAddr("alice"); // the claimant in most tests
    address[] members; // alice + 7 others

    function setUp() public {
        vm.warp(1_767_225_600); // Jan 1 2026
        usdc = new MockUSDC();
        pool = new Pool(IERC20(address(usdc)), PREMIUM);
        claims = new Claims(pool);

        members.push(alice);
        for (uint256 i = 1; i <= 7; i++) {
            members.push(makeAddr(string.concat("member", vm.toString(i))));
        }
        for (uint256 i; i < members.length; i++) {
            address m = members[i];
            usdc.mint(m, 10_000e6);
            vm.startPrank(m);
            usdc.approve(address(pool), type(uint256).max);
            usdc.approve(address(claims), type(uint256).max);
            pool.join(keccak256(abi.encode("VIN", i)), "Honda", "Civic", 2018, CAR_VALUE);
            pool.payPremium(5); // stay covered for the whole test
            vm.stopPrank();
        }
    }

    function _register(address who) internal {
        vm.prank(who);
        claims.registerJuror();
    }

    // ----------------------------- staking -------------------------------

    function test_RegisterJurorTakesStake() public {
        address m = members[1];
        uint256 before = usdc.balanceOf(m);
        vm.expectEmit(address(claims));
        emit Claims.JurorRegistered(m);
        _register(m);

        assertTrue(claims.isJuror(m));
        assertEq(claims.jurorCount(), 1);
        assertEq(usdc.balanceOf(m), before - STAKE);
        assertEq(usdc.balanceOf(address(claims)), STAKE);
    }

    function test_RevertWhen_RegisteringTwice() public {
        _register(members[1]);
        vm.prank(members[1]);
        vm.expectRevert(Claims.AlreadyJuror.selector);
        claims.registerJuror();
    }

    function test_RevertWhen_NonMemberRegisters() public {
        address stranger = makeAddr("stranger");
        vm.prank(stranger);
        vm.expectRevert(Claims.NotCovered.selector);
        claims.registerJuror();
    }

    function test_UnregisterReturnsStake() public {
        address m = members[1];
        uint256 before = usdc.balanceOf(m);
        _register(m);
        vm.expectEmit(address(claims));
        emit Claims.JurorUnregistered(m);
        vm.prank(m);
        claims.unregisterJuror();

        assertFalse(claims.isJuror(m));
        assertEq(claims.jurorCount(), 0);
        assertEq(usdc.balanceOf(m), before);
    }

    function test_UnregisterFromMiddleKeepsOthers() public {
        _register(members[1]);
        _register(members[2]);
        _register(members[3]);

        vm.prank(members[1]); // first in the list: last one gets swapped in
        claims.unregisterJuror();

        assertEq(claims.jurorCount(), 2);
        assertFalse(claims.isJuror(members[1]));
        assertTrue(claims.isJuror(members[2]));
        assertTrue(claims.isJuror(members[3]));

        // The swapped juror can still leave cleanly.
        vm.prank(members[3]);
        claims.unregisterJuror();
        assertEq(claims.jurorCount(), 1);
        assertTrue(claims.isJuror(members[2]));
    }

    function test_RevertWhen_NonJurorUnregisters() public {
        vm.prank(members[1]);
        vm.expectRevert(Claims.NotJuror.selector);
        claims.unregisterJuror();
    }
}
