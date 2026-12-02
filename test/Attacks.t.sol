// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {Pool} from "../src/Pool.sol";
import {Claims} from "../src/Claims.sol";

/// Stage 6: each test is one way someone might try to cheat or steal, and checks the defense.
contract AttacksTest is Test {
    uint256 constant PREMIUM = 100e6;
    uint256 constant CAR_VALUE = 20_000e6;

    MockUSDC usdc;
    Pool pool;
    Claims claims;

    address[] honest; // 10 ordinary members
    address mallory = makeAddr("mallory"); // the attacker

    function setUp() public {
        vm.warp(1_767_225_600);
        usdc = new MockUSDC();
        pool = new Pool(IERC20(address(usdc)), PREMIUM);
        claims = new Claims(pool);
        pool.setClaimsContract(address(claims));

        for (uint256 i; i < 10; i++) {
            address m = makeAddr(string.concat("honest", vm.toString(i)));
            honest.push(m);
            _fund(m);
            vm.prank(m);
            pool.join(keccak256(abi.encode("car", i)), "Honda", "Fit", 2017, CAR_VALUE);
        }
        _fund(mallory);
    }

    function _fund(address who) internal {
        usdc.mint(who, 1_000_000e6);
        vm.startPrank(who);
        usdc.approve(address(pool), type(uint256).max);
        usdc.approve(address(claims), type(uint256).max);
        vm.stopPrank();
    }

    // ------------------------------------------------------------------
    // Refund gaming
    // ------------------------------------------------------------------

    /// Mallory joins the day before the year ends and prepays 12 months, hoping all of it counts
    /// toward this year's refund (a pot built from everyone else's safe year). Only the month of
    /// coverage that falls in this year should count; the rest belongs to next year.
    function test_Attack_LastMinutePrepayForRefund() public {
        vm.warp(pool.startTime() + 359 days);
        vm.startPrank(mallory);
        pool.join(keccak256("mallory car"), "Kia", "Rio", 2021, CAR_VALUE);
        pool.payPremium(11); // 12 months in total
        vm.stopPrank();

        assertEq(pool.premiumsIn(0, mallory), PREMIUM, "only 1 month falls in year 0");
        assertEq(pool.premiumsIn(1, mallory), 11 * PREMIUM, "the rest counts toward year 1");

        vm.warp(pool.startTime() + 360 days);
        pool.finalizeEpoch(0);
        vm.prank(mallory);
        uint256 malloryRefund = pool.claimRefund(0);
        vm.prank(honest[0]);
        uint256 honestRefund = pool.claimRefund(0);

        // She paid for one month of this year, so she gets the same as a one-month member.
        assertEq(malloryRefund, honestRefund);
    }
}
