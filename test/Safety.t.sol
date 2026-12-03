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
        pool = new Pool(IERC20(address(usdc)), PREMIUM, 0);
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
        assertEq(pool.totalWeight(0), 3 * PREMIUM * 10_000 * 10_000);

        vm.warp(vm.getBlockTimestamp() + 360 days);
        assertEq(pool.currentEpoch(), 1);
        vm.prank(alice);
        pool.payPremium(1);
        assertEq(pool.premiumsIn(1, alice), PREMIUM * 9 / 10); // perfect year 0: 10% discount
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
        assertEq(pool.safetyScore(0, alice), 7_500);
        assertEq(pool.totalWeight(0), _sumWeights(0));
    }

    function test_PenaltiesStackAndFloorAtZero() public {
        _outcome(alice, true, true, CAR_VALUE); // -70%
        vm.prank(oracle);
        pool.reportDriving(alice, 5_000); // -50%, but only 30% left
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

    // ------------------------------ refunds ------------------------------

    function _endYear() internal {
        vm.warp(vm.getBlockTimestamp() + 360 days);
        pool.finalizeEpoch(0);
    }

    function _claim(address who) internal returns (uint256) {
        vm.prank(who);
        return pool.claimRefund(0);
    }

    function test_EqualDriversGetEqualRefunds() public {
        // 3 members x $100, no payouts: surplus $300, pot = 50% = $150.
        _endYear();
        assertEq(pool.refundPot(0), 150e6);
        assertEq(_claim(alice), 50e6);
        assertEq(_claim(bob), 50e6);
        assertEq(_claim(carol), 50e6);
        assertEq(pool.reservedForRefunds(), 0);
    }

    function test_SaferDriverGetsMore() public {
        _outcome(bob, true, false, 0); // 90%
        _outcome(carol, true, true, CAR_VALUE); // 30%
        _endYear();

        // Scores 100% : 90% : 30% -> squared weights 100 : 81 : 9 (same premiums), pot $150.
        uint256 a = _claim(alice);
        uint256 b = _claim(bob);
        uint256 c = _claim(carol);
        assertEq(a, uint256(150e6) * 100 / 190);
        assertEq(b, uint256(150e6) * 81 / 190);
        assertEq(c, uint256(150e6) * 9 / 190);
        assertGt(a, b);
        assertGt(b, c);
        assertLe(a + b + c, 150e6); // rounding never pays out more than the pot
    }

    /// Squared weighting: a 50% driver gets a quarter of a perfect driver's share, not half.
    function test_HalfScoreGetsQuarterShare() public {
        vm.prank(oracle);
        pool.reportDriving(carol, 5_000); // 50%
        _endYear();
        uint256 a = _claim(alice);
        uint256 c = _claim(carol);
        assertEq(a, uint256(150e6) * 4 / 9); // weights 1 : 1 : 0.25
        assertEq(c, uint256(150e6) * 1 / 9);
        assertApproxEqAbs(a, 4 * c, 4); // up to rounding
    }

    function test_PayingMorePremiumGetsMore() public {
        vm.prank(alice);
        pool.payPremium(3); // alice paid $400 total, others $100
        _endYear();
        // surplus $600, pot $300, weights 4:1:1
        assertEq(_claim(alice), 200e6);
        assertEq(_claim(bob), 50e6);
    }

    function test_ZeroScoreGetsNothing() public {
        vm.prank(oracle);
        pool.reportDriving(carol, 10_000); // 0%
        _endYear();
        vm.prank(carol);
        vm.expectRevert(Pool.NothingToRefund.selector);
        pool.claimRefund(0);
        assertEq(_claim(alice), 75e6); // split between alice and bob
    }

    function test_PayoutsShrinkThePot() public {
        vm.prank(claimsAddr);
        pool.payClaim(bob, 60e6);
        _endYear();
        // surplus $300 - $60 = $240, pot $120
        assertEq(pool.refundPot(0), 120e6);
    }

    function test_LossYearRefundsNothing() public {
        usdc.mint(address(pool), 10_000e6); // reserve from earlier years
        vm.prank(claimsAddr);
        pool.payClaim(bob, 2_000e6); // more than the year's $300 of premiums
        _endYear();
        assertEq(pool.refundPot(0), 0);
        vm.prank(alice);
        vm.expectRevert(Pool.NothingToRefund.selector);
        pool.claimRefund(0);
    }

    function test_ReservedRefundsAreProtectedFromClaims() public {
        _endYear(); // $150 reserved out of $300
        assertEq(pool.availableBalance(), 150e6);
        uint256[] memory req = new uint256[](1);
        req[0] = 1_000e6;
        assertEq(pool.quoteBatch(req)[0], 150e6 / 4); // cap is 25% of the *available* $150
        vm.prank(claimsAddr);
        vm.expectRevert(Pool.InsufficientFunds.selector);
        pool.payClaim(bob, 150e6 + 1); // can't touch the reserved refunds
        // Everyone can still collect in full.
        assertEq(_claim(alice), 50e6);
        assertEq(_claim(bob), 50e6);
        assertEq(_claim(carol), 50e6);
    }

    function test_MemberWhoLeftCanStillClaim() public {
        vm.prank(alice);
        pool.leave();
        _endYear();
        assertEq(_claim(alice), 50e6);
    }

    // ------------------------ refund claim window ------------------------

    function test_CanClaimUntilDeadline() public {
        _endYear();
        assertEq(pool.refundDeadline(0), vm.getBlockTimestamp() + 90 days);
        vm.warp(pool.refundDeadline(0) - 1);
        assertEq(_claim(alice), 50e6);
    }

    function test_RevertWhen_ClaimingAfterDeadline() public {
        _endYear();
        vm.warp(pool.refundDeadline(0));
        vm.prank(alice);
        vm.expectRevert(Pool.RefundWindowClosed.selector);
        pool.claimRefund(0);
    }

    function test_UnclaimedRefundsReturnToPool() public {
        _endYear(); // pot $150, $50 each
        _claim(alice);
        uint256 availableBefore = pool.availableBalance();

        vm.expectRevert(Pool.RefundWindowOpen.selector);
        pool.releaseUnclaimedRefunds(0);

        vm.warp(pool.refundDeadline(0));
        vm.expectEmit(address(pool));
        emit Pool.UnclaimedRefundsReleased(0, 100e6);
        vm.prank(makeAddr("anyone"));
        assertEq(pool.releaseUnclaimedRefunds(0), 100e6); // bob's and carol's shares

        assertEq(pool.reservedForRefunds(), 0);
        assertEq(pool.availableBalance(), availableBefore + 100e6);

        vm.expectRevert(Pool.AlreadyReleased.selector);
        pool.releaseUnclaimedRefunds(0);
    }

    function test_ReleaseReturnsOnlyRoundingDustWhenAllClaimed() public {
        _outcome(bob, true, false, 0); // 90%: uneven shares, so there's rounding dust
        _endYear();
        uint256 paid = _claim(alice) + _claim(bob) + _claim(carol);
        vm.warp(pool.refundDeadline(0));
        assertEq(pool.releaseUnclaimedRefunds(0), pool.refundPot(0) - paid);
        assertEq(pool.reservedForRefunds(), 0);
    }

    function test_RevertWhen_ReleasingUnfinalizedYear() public {
        vm.expectRevert(Pool.NotFinalized.selector);
        pool.releaseUnclaimedRefunds(0);
    }

    function test_RevertWhen_FinalizingCurrentEpoch() public {
        vm.expectRevert(Pool.EpochNotOver.selector);
        pool.finalizeEpoch(0);
    }

    function test_RevertWhen_FinalizingTwice() public {
        _endYear();
        vm.expectRevert(Pool.AlreadyFinalized.selector);
        pool.finalizeEpoch(0);
    }

    function test_RevertWhen_ClaimingBeforeFinalized() public {
        vm.warp(vm.getBlockTimestamp() + 360 days);
        vm.prank(alice);
        vm.expectRevert(Pool.NotFinalized.selector);
        pool.claimRefund(0);
    }

    function test_RevertWhen_ClaimingTwice() public {
        _endYear();
        _claim(alice);
        vm.prank(alice);
        vm.expectRevert(Pool.AlreadyClaimed.selector);
        pool.claimRefund(0);
    }

    function test_NonMemberGetsNothing() public {
        _endYear();
        vm.prank(makeAddr("stranger"));
        vm.expectRevert(Pool.NothingToRefund.selector);
        pool.claimRefund(0);
    }

    /// Whatever happens during the year, total refunds never exceed the pot.
    function _claimIfOwed(address who) internal returns (uint256) {
        if (pool.refundPot(0) * pool.refundWeight(0, who) / pool.totalWeight(0) == 0) return 0;
        return _claim(who);
    }

    function testFuzz_RefundsNeverExceedPot(uint16 bobPenalty, uint256 carolPaid, uint8 aliceMonths) public {
        bobPenalty = uint16(bound(bobPenalty, 1, 9_999));
        carolPaid = bound(carolPaid, 0, CAR_VALUE);
        aliceMonths = uint8(bound(aliceMonths, 1, 11));

        vm.prank(alice);
        pool.payPremium(aliceMonths);
        vm.prank(oracle);
        pool.reportDriving(bob, bobPenalty);
        _outcome(carol, true, true, carolPaid);
        _endYear();

        // A nearly-zero score can be owed less than 1 unit (squared weights shrink fast); such a
        // member has nothing to claim, and their dust stays in the pot.
        uint256 total = _claimIfOwed(alice) + _claimIfOwed(bob) + _claimIfOwed(carol);
        assertLe(total, pool.refundPot(0));
        assertLe(pool.refundPot(0) - total, 3); // at most 1 unit of rounding dust per member
    }
}
