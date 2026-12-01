// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {Pool} from "../src/Pool.sol";

/// Safety scores and year-end refunds, tested on the Pool directly. A plain address stands in
/// for the Claims contract so outcomes can be fed in without running a whole jury.
contract SafetyTest is Test {
    uint256 constant PREMIUM = 100e6;
    uint256 constant CAR_VALUE = 20_000e6;

    MockUSDC usdc;
    Pool pool;

    address claimsAddr = makeAddr("claims");
    address oracle = makeAddr("oracle");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address carol = makeAddr("carol");

    function setUp() public {
        vm.warp(1_767_225_600);
        usdc = new MockUSDC();
        pool = new Pool(IERC20(address(usdc)), PREMIUM);
        pool.setClaimsContract(claimsAddr);
        pool.setDrivingOracle(oracle);

        address[3] memory people = [alice, bob, carol];
        for (uint256 i; i < people.length; i++) {
            usdc.mint(people[i], 100_000e6);
            vm.startPrank(people[i]);
            usdc.approve(address(pool), type(uint256).max);
            pool.join(keccak256(abi.encode(i)), "Toyota", "Corolla", 2020, CAR_VALUE);
            vm.stopPrank();
        }
    }

    function _outcome(address who, bool approved, bool atFault, uint256 paid) internal {
        vm.prank(claimsAddr);
        pool.recordClaimOutcome(who, approved, atFault, paid);
    }

    function _sumWeights(uint256 epoch) internal view returns (uint256) {
        return pool.refundWeight(epoch, alice) + pool.refundWeight(epoch, bob) + pool.refundWeight(epoch, carol);
    }

    // ------------------------------ tracking -----------------------------

    function test_PremiumsAreTrackedPerEpoch() public {
        assertEq(pool.currentEpoch(), 0);
        assertEq(pool.premiumsIn(0, alice), PREMIUM);
        assertEq(pool.epochPremiums(0), 3 * PREMIUM);
        assertEq(pool.totalWeight(0), 3 * PREMIUM * 10_000);

        vm.warp(vm.getBlockTimestamp() + 360 days);
        assertEq(pool.currentEpoch(), 1);
        vm.prank(alice);
        pool.payPremium(1);
        assertEq(pool.premiumsIn(1, alice), PREMIUM);
        assertEq(pool.premiumsIn(0, alice), PREMIUM); // last year unchanged
    }

    function test_EveryoneStartsWithPerfectScore() public {
        assertEq(pool.safetyScore(0, alice), 10_000);
        assertEq(pool.safetyScore(0, makeAddr("nobody")), 10_000);
    }

    // ------------------------------ penalties ----------------------------

    function test_SmallNotAtFaultClaim() public {
        _outcome(alice, true, false, 0); // fixed part only
        assertEq(pool.safetyScore(0, alice), 9_000);
    }

    function test_NotAtFaultPenaltyGrowsWithSize() public {
        _outcome(alice, true, false, CAR_VALUE / 2); // 10% + 20% x 0.5
        assertEq(pool.safetyScore(0, alice), 8_000);
    }

    function test_AtFaultWriteOff() public {
        _outcome(alice, true, true, CAR_VALUE); // 30% + 40% x 1.0
        assertEq(pool.safetyScore(0, alice), 3_000);
    }

    function test_AtFaultCostsMoreThanNotAtFault() public {
        _outcome(alice, true, false, 5_000e6);
        _outcome(bob, true, true, 5_000e6);
        assertGt(pool.safetyScore(0, alice), pool.safetyScore(0, bob));
    }

    function test_DeniedClaimPenalty() public {
        _outcome(alice, false, false, 0);
        assertEq(pool.safetyScore(0, alice), 5_000);
    }

    function test_PenaltiesStackAndFloorAtZero() public {
        _outcome(alice, true, true, CAR_VALUE); // -70%
        _outcome(alice, false, false, 0); // -50%, but only 30% left
        assertEq(pool.safetyScore(0, alice), 0);
        assertEq(pool.refundWeight(0, alice), 0);
    }

    function test_ScoreResetsEachEpoch() public {
        _outcome(alice, true, true, CAR_VALUE);
        vm.warp(vm.getBlockTimestamp() + 360 days);
        assertEq(pool.safetyScore(1, alice), 10_000);
        assertEq(pool.safetyScore(0, alice), 3_000); // last year's record is kept
    }

    function test_RevertWhen_NonClaimsRecordsOutcome() public {
        vm.prank(alice);
        vm.expectRevert(Pool.OnlyClaims.selector);
        pool.recordClaimOutcome(bob, false, false, 0);
    }

    // ---------------------------- driving data ---------------------------

    function test_OracleReportsDriving() public {
        vm.expectEmit(address(pool));
        emit Pool.SafetyPenalty(0, alice, 1_500, 8_500);
        vm.prank(oracle);
        pool.reportDriving(alice, 1_500);
        assertEq(pool.safetyScore(0, alice), 8_500);
    }

    function test_RevertWhen_NonOracleReportsDriving() public {
        vm.prank(alice);
        vm.expectRevert(Pool.OnlyOracle.selector);
        pool.reportDriving(bob, 5_000);
    }

    function test_RevertWhen_DrivingPenaltyOutOfRange() public {
        vm.startPrank(oracle);
        vm.expectRevert(Pool.InvalidPenalty.selector);
        pool.reportDriving(alice, 0);
        vm.expectRevert(Pool.InvalidPenalty.selector);
        pool.reportDriving(alice, 10_001);
        vm.stopPrank();
    }

    // ------------------------- weight bookkeeping ------------------------

    /// totalWeight must always equal the sum of every member's weight, or refunds won't add up.
    function testFuzz_TotalWeightMatchesSum(uint8 aliceMonths, uint16 bobPenalty, uint256 carolPaid, bool fault)
        public
    {
        aliceMonths = uint8(bound(aliceMonths, 1, 11));
        bobPenalty = uint16(bound(bobPenalty, 1, 10_000));
        carolPaid = bound(carolPaid, 0, CAR_VALUE);

        vm.prank(alice);
        pool.payPremium(aliceMonths);
        vm.prank(oracle);
        pool.reportDriving(bob, bobPenalty);
        _outcome(carol, true, fault, carolPaid);
        vm.prank(bob);
        pool.payPremium(2); // paid after the penalty: counts at the reduced score

        assertEq(pool.totalWeight(0), _sumWeights(0));
    }

    function test_PayoutsAreTrackedPerEpoch() public {
        vm.prank(claimsAddr);
        pool.payClaim(alice, 50e6);
        vm.prank(claimsAddr);
        pool.payReward(bob, 5e6);
        assertEq(pool.epochPayouts(0), 55e6);
    }
}
