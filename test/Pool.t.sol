// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {Pool} from "../src/Pool.sol";

contract PoolTest is Test {
    uint256 constant PREMIUM = 100e6; // $100 / month

    MockUSDC usdc;
    Pool pool;

    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    bytes32 constant ALICE_VIN = keccak256("1HGCM82633A004352");
    bytes32 constant BOB_VIN = keccak256("JH4KA8260MC000000");

    function setUp() public {
        usdc = new MockUSDC();
        pool = new Pool(IERC20(address(usdc)), PREMIUM, 0);

        // Give each driver $10k of test money and approve the pool to pull premiums.
        address[2] memory drivers = [alice, bob];
        for (uint256 i; i < drivers.length; i++) {
            usdc.mint(drivers[i], 10_000e6);
            vm.prank(drivers[i]);
            usdc.approve(address(pool), type(uint256).max);
        }
    }

    function _joinAlice() internal {
        vm.prank(alice);
        pool.join(ALICE_VIN, "Honda", "Accord", 2019, 18_000e6);
    }

    // --------------------------- constructor ---------------------------

    function test_RevertWhen_ZeroStablecoin() public {
        vm.expectRevert(Pool.ZeroAddress.selector);
        new Pool(IERC20(address(0)), PREMIUM, 0);
    }

    function test_RevertWhen_ZeroPremium() public {
        vm.expectRevert(Pool.ZeroPremium.selector);
        new Pool(IERC20(address(usdc)), 0, 0);
    }

    // ------------------------------ join -------------------------------

    function test_JoinRegistersCarAndPaysFirstMonth() public {
        _joinAlice();

        Pool.Member memory m = pool.getMember(alice);
        assertTrue(m.active);
        assertEq(m.joinedAt, vm.getBlockTimestamp());
        assertEq(m.paidUntil, vm.getBlockTimestamp() + pool.PERIOD());
        assertEq(m.totalPaid, PREMIUM);
        assertEq(m.car.vinHash, ALICE_VIN);
        assertEq(m.car.make, "Honda");
        assertEq(m.car.model, "Accord");
        assertEq(m.car.year, 2019);
        assertEq(m.car.value, 18_000e6);

        assertEq(pool.vinOwner(ALICE_VIN), alice);
        assertEq(pool.memberCount(), 1);
        assertEq(pool.poolBalance(), PREMIUM);
        assertEq(usdc.balanceOf(alice), 10_000e6 - PREMIUM);
        assertTrue(pool.isCovered(alice));
    }

    function test_JoinEmitsEvents() public {
        vm.expectEmit(address(pool));
        emit Pool.Joined(alice, ALICE_VIN, "Honda", "Accord", 2019, 18_000e6);
        vm.expectEmit(address(pool));
        emit Pool.PremiumPaid(alice, 1, PREMIUM, uint64(vm.getBlockTimestamp() + pool.PERIOD()));
        _joinAlice();
    }

    function test_RevertWhen_JoiningTwice() public {
        _joinAlice();
        vm.prank(alice);
        vm.expectRevert(Pool.AlreadyMember.selector);
        pool.join(BOB_VIN, "Toyota", "Camry", 2020, 20_000e6);
    }

    function test_RevertWhen_CarAlreadyInsuredBySomeoneElse() public {
        _joinAlice();
        vm.prank(bob);
        vm.expectRevert(Pool.CarAlreadyRegistered.selector);
        pool.join(ALICE_VIN, "Honda", "Accord", 2019, 18_000e6);
    }

    function test_RevertWhen_CarDetailsInvalid() public {
        vm.startPrank(alice);
        vm.expectRevert(Pool.InvalidCar.selector);
        pool.join(bytes32(0), "Honda", "Accord", 2019, 18_000e6);
        vm.expectRevert(Pool.InvalidCar.selector);
        pool.join(ALICE_VIN, "Honda", "Accord", 0, 18_000e6);
        vm.expectRevert(Pool.InvalidCar.selector);
        pool.join(ALICE_VIN, "Honda", "Accord", 2019, 0);
        vm.stopPrank();
    }

    function test_RevertWhen_JoinWithoutApproval() public {
        address carol = makeAddr("carol");
        usdc.mint(carol, 1_000e6);
        vm.prank(carol);
        vm.expectRevert(); // ERC20 insufficient allowance
        pool.join(keccak256("CAROLVIN"), "Ford", "Focus", 2015, 8_000e6);
    }

    function test_CoverageLapsesAfterOnePeriod() public {
        _joinAlice();
        vm.warp(vm.getBlockTimestamp() + pool.PERIOD() - 1);
        assertTrue(pool.isCovered(alice));
        vm.warp(vm.getBlockTimestamp() + 1);
        assertFalse(pool.isCovered(alice));
    }

    function test_NonMemberIsNotCovered() public view {
        assertFalse(pool.isCovered(bob));
    }

    // ---------------------------- premiums -----------------------------

    function test_PayPremiumExtendsFromPaidUntil() public {
        _joinAlice();
        uint64 before = pool.getMember(alice).paidUntil;

        // Pay early: new months stack on top of the existing coverage.
        vm.warp(vm.getBlockTimestamp() + 10 days);
        vm.prank(alice);
        pool.payPremium(3);

        Pool.Member memory m = pool.getMember(alice);
        assertEq(m.paidUntil, before + 3 * pool.PERIOD());
        assertEq(m.totalPaid, 4 * PREMIUM);
        assertEq(pool.poolBalance(), 4 * PREMIUM);
    }

    function test_PayAfterLapseRestartsFromNow() public {
        _joinAlice();
        vm.warp(vm.getBlockTimestamp() + 45 days); // 15 days uncovered
        assertFalse(pool.isCovered(alice));

        vm.prank(alice);
        pool.payPremium(1);

        // No back-dating: the uncovered gap is not paid for and not covered.
        assertEq(pool.getMember(alice).paidUntil, vm.getBlockTimestamp() + pool.PERIOD());
        assertTrue(pool.isCovered(alice));
    }

    function test_RevertWhen_NonMemberPays() public {
        vm.prank(bob);
        vm.expectRevert(Pool.NotMember.selector);
        pool.payPremium(1);
    }

    function test_RevertWhen_MonthsOutOfRange() public {
        _joinAlice();
        vm.startPrank(alice);
        vm.expectRevert(Pool.InvalidMonths.selector);
        pool.payPremium(0);
        vm.expectRevert(Pool.InvalidMonths.selector);
        pool.payPremium(13);
        vm.stopPrank();
    }

    function test_RevertWhen_PrepayingMoreThanAYearAhead() public {
        _joinAlice(); // 1 month paid
        vm.startPrank(alice);
        pool.payPremium(11); // exactly 12 months ahead: allowed
        vm.expectRevert(Pool.PrepaidTooFar.selector);
        pool.payPremium(1);
        vm.stopPrank();
        assertEq(pool.poolBalance(), 12 * PREMIUM); // failed payment took no money
    }

    function testFuzz_PremiumMath(uint8 rawMonths) public {
        uint256 months = bound(rawMonths, 1, 11);
        _joinAlice();
        vm.prank(alice);
        pool.payPremium(months);
        assertEq(pool.poolBalance(), (months + 1) * PREMIUM);
        assertEq(usdc.balanceOf(alice), 10_000e6 - (months + 1) * PREMIUM);
        assertEq(pool.getMember(alice).paidUntil, vm.getBlockTimestamp() + (months + 1) * pool.PERIOD());
    }

    // ------------------------------ leave ------------------------------

    function test_LeaveEndsCoverageAndFreesCar() public {
        _joinAlice();
        vm.prank(alice);
        pool.leave();

        assertFalse(pool.getMember(alice).active);
        assertFalse(pool.isCovered(alice));
        assertEq(pool.vinOwner(ALICE_VIN), address(0));
        assertEq(pool.memberCount(), 0);
        assertEq(pool.poolBalance(), PREMIUM); // premium stays in the pool
    }

    function test_LeftCarCanBeRegisteredByNewOwner() public {
        _joinAlice();
        vm.prank(alice);
        pool.leave();

        // Alice sold the car to Bob.
        vm.prank(bob);
        pool.join(ALICE_VIN, "Honda", "Accord", 2019, 17_000e6);
        assertEq(pool.vinOwner(ALICE_VIN), bob);
    }

    function test_MemberCanRejoinAfterLeaving() public {
        _joinAlice();
        vm.prank(alice);
        pool.leave();
        _joinAlice();

        Pool.Member memory m = pool.getMember(alice);
        assertTrue(m.active);
        assertEq(m.totalPaid, PREMIUM); // reset on rejoin
        assertEq(pool.memberCount(), 1);
    }

    function test_RevertWhen_NonMemberLeaves() public {
        vm.prank(bob);
        vm.expectRevert(Pool.NotMember.selector);
        pool.leave();
    }

    function test_RevertWhen_PayingAfterLeaving() public {
        _joinAlice();
        vm.startPrank(alice);
        pool.leave();
        vm.expectRevert(Pool.NotMember.selector);
        pool.payPremium(1);
        vm.stopPrank();
    }

    // ------------------------------ admin ------------------------------

    function test_OwnerCanChangePricingForFuturePayments() public {
        _joinAlice();
        pool.setPricing(150e6, 0);

        vm.prank(alice);
        pool.payPremium(1);
        assertEq(pool.getMember(alice).totalPaid, PREMIUM + 150e6);
    }

    function test_RevertWhen_NonOwnerChangesPricing() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        pool.setPricing(1, 0);
    }

    function test_RevertWhen_PricingAllZero() public {
        vm.expectRevert(Pool.ZeroPremium.selector);
        pool.setPricing(0, 0);
    }

    function test_RevertWhen_ValueRateTooHigh() public {
        vm.expectRevert(Pool.ValueRateTooHigh.selector);
        pool.setPricing(0, 101);
    }

    // ------------------------------ pricing ------------------------------

    function test_PremiumGrowsWithCarValue() public {
        pool.setPricing(40e6, 30); // $40 + 0.3% of value per month
        assertEq(pool.quotePremium(20_000e6, 10_000), 100e6); // $40 + $60
        assertEq(pool.quotePremium(60_000e6, 10_000), 220e6); // $40 + $180

        _joinAlice(); // $18,000 Accord: $40 + $54
        assertEq(pool.getMember(alice).totalPaid, 94e6);
    }

    /// The stage 6 loophole: inflating your car's value made claims look small, so you lost less
    /// safety score. Now a higher declared value means a higher premium every month.
    function test_InflatingCarValueCostsMore() public {
        pool.setPricing(40e6, 30);
        vm.prank(alice);
        pool.join(ALICE_VIN, "Honda", "Accord", 2019, 18_000e6);
        vm.prank(bob);
        pool.join(BOB_VIN, "Honda", "Accord", 2019, 180_000e6); // same car, value claimed 10x
        assertEq(pool.premiumFor(alice), 94e6);
        assertEq(pool.premiumFor(bob), 580e6);
    }

    function test_RevertWhen_PremiumRoundsToZero() public {
        pool.setPricing(0, 1); // 0.01% of value, no base
        vm.prank(alice);
        vm.expectRevert(Pool.ZeroPremium.selector);
        pool.join(ALICE_VIN, "Honda", "Accord", 2019, 1); // worth 1 unit -> premium 0
    }

    function test_NewMemberPaysNeutralRate() public {
        _joinAlice();
        assertEq(pool.historyMultiplierBps(alice), 10_000);
    }

    function test_PerfectYearEarnsDiscount() public {
        _joinAlice();
        vm.warp(vm.getBlockTimestamp() + 360 days); // year 0 over, no claims
        assertEq(pool.historyMultiplierBps(alice), 9_000);
        assertEq(pool.premiumFor(alice), 90e6);
    }

    function test_BadYearCostsMore() public {
        address claimsAddr = makeAddr("claims");
        pool.setClaimsContract(claimsAddr);
        _joinAlice();
        vm.prank(claimsAddr);
        pool.recordClaimOutcome(alice, false, false, 0); // denied: score 50%
        vm.warp(vm.getBlockTimestamp() + 360 days);

        // 0.9 + 0.6 x 0.5 = 1.2x
        assertEq(pool.historyMultiplierBps(alice), 12_000);
        assertEq(pool.premiumFor(alice), 120e6);
    }

    function test_HistoryOnlyLooksBackOneYear() public {
        _joinAlice();
        vm.warp(vm.getBlockTimestamp() + 720 days); // skipped year 1 entirely
        assertEq(pool.historyMultiplierBps(alice), 10_000);
    }

    // ------------------------- coverage history ------------------------

    function test_CoveredSinceSetOnJoin() public {
        _joinAlice();
        assertEq(pool.getMember(alice).coveredSince, vm.getBlockTimestamp());
    }

    function test_EarlyPaymentKeepsCoveredSince() public {
        _joinAlice();
        uint64 since = pool.getMember(alice).coveredSince;
        vm.warp(vm.getBlockTimestamp() + 10 days);
        vm.prank(alice);
        pool.payPremium(1);
        assertEq(pool.getMember(alice).coveredSince, since);
    }

    function test_LatePaymentResetsCoveredSince() public {
        _joinAlice();
        vm.warp(vm.getBlockTimestamp() + 45 days);
        vm.prank(alice);
        pool.payPremium(1);
        assertEq(pool.getMember(alice).coveredSince, vm.getBlockTimestamp());
    }

    function test_WasCoveredAt() public {
        uint256 joinTime = vm.getBlockTimestamp();
        _joinAlice(); // covered [join, join + 30d)

        assertFalse(pool.wasCoveredAt(alice, joinTime - 1)); // before joining
        assertTrue(pool.wasCoveredAt(alice, joinTime));
        assertTrue(pool.wasCoveredAt(alice, joinTime + 29 days));
        assertFalse(pool.wasCoveredAt(alice, joinTime + 30 days)); // paidUntil is exclusive
    }

    function test_GapDuringLapseIsNotCovered() public {
        uint256 joinTime = vm.getBlockTimestamp();
        _joinAlice(); // covered until join + 30d
        vm.warp(joinTime + 45 days); // lapsed for 15 days
        vm.prank(alice);
        pool.payPremium(1);

        assertFalse(pool.wasCoveredAt(alice, joinTime + 40 days)); // inside the gap
        assertTrue(pool.wasCoveredAt(alice, joinTime + 50 days)); // new coverage
        assertTrue(pool.wasCoveredAt(alice, joinTime + 25 days)); // previous stretch still counts
    }

    function test_OnlyOnePreviousStretchIsRemembered() public {
        uint256 joinTime = vm.getBlockTimestamp();
        _joinAlice(); // stretch A: [0, 30d)
        vm.warp(joinTime + 40 days);
        vm.prank(alice);
        pool.payPremium(1); // stretch B: [40d, 70d)
        vm.warp(joinTime + 80 days);
        vm.prank(alice);
        pool.payPremium(1); // stretch C: [80d, 110d)

        assertFalse(pool.wasCoveredAt(alice, joinTime + 10 days)); // A forgotten (too old to claim anyway)
        assertTrue(pool.wasCoveredAt(alice, joinTime + 50 days)); // B
        assertTrue(pool.wasCoveredAt(alice, joinTime + 90 days)); // C
        assertFalse(pool.wasCoveredAt(alice, joinTime + 75 days)); // gap between B and C
    }

    function test_JoinDoesNotCreateAPreviousStretch() public {
        _joinAlice();
        Pool.Member memory m = pool.getMember(alice);
        assertEq(m.prevCoveredSince, 0);
        assertEq(m.prevPaidUntil, 0);
    }

    function test_NotCoveredAfterLeaving() public {
        uint256 joinTime = vm.getBlockTimestamp();
        _joinAlice();
        vm.prank(alice);
        pool.leave();
        assertFalse(pool.wasCoveredAt(alice, joinTime));
    }

    // ----------------------------- payouts -----------------------------

    function test_SetClaimsContractOnce() public {
        address claimsAddr = makeAddr("claims");
        vm.expectEmit(address(pool));
        emit Pool.ClaimsContractSet(claimsAddr);
        pool.setClaimsContract(claimsAddr);
        assertEq(pool.claimsContract(), claimsAddr);

        vm.expectRevert(Pool.ClaimsAlreadySet.selector);
        pool.setClaimsContract(makeAddr("evil"));
    }

    function test_RevertWhen_NonOwnerSetsClaims() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        pool.setClaimsContract(alice);
    }

    function test_RevertWhen_ClaimsSetToZero() public {
        vm.expectRevert(Pool.ZeroAddress.selector);
        pool.setClaimsContract(address(0));
    }

    function test_RevertWhen_NonClaimsPaysOut() public {
        pool.setClaimsContract(makeAddr("claims"));
        _joinAlice();
        vm.prank(alice);
        vm.expectRevert(Pool.OnlyClaims.selector);
        pool.payClaim(alice, 1);
    }

    function _quote(uint256 a, uint256 b, uint256 c) internal view returns (uint256[] memory) {
        uint256[] memory req = new uint256[](3);
        (req[0], req[1], req[2]) = (a, b, c);
        return pool.quoteBatch(req);
    }

    function test_QuotePaysInFullUnderCap() public {
        usdc.mint(address(pool), 10_000e6);
        uint256[] memory paid = _quote(2_000e6, 500e6, 0); // each under 25%, total under pool
        assertEq(paid[0], 2_000e6);
        assertEq(paid[1], 500e6);
        assertEq(paid[2], 0);
    }

    function test_QuoteCapsEachClaimAtQuarterOfPool() public {
        usdc.mint(address(pool), 10_000e6);
        uint256[] memory paid = _quote(8_000e6, 1_000e6, 0);
        assertEq(paid[0], 2_500e6); // capped
        assertEq(paid[1], 1_000e6); // unaffected by the big claim
    }

    /// Hailstorm: claims in one batch add up to more than the pool. Everyone gets the same %.
    function test_QuoteSplitsPoolProRataWhenOverBudget() public {
        usdc.mint(address(pool), 6_000e6);
        uint256[] memory req = new uint256[](10);
        for (uint256 i; i < 10; i++) {
            req[i] = 1_000e6; // $10,000 asked of a $6,000 pool (each under the $1,500 cap)
        }
        uint256[] memory paid = pool.quoteBatch(req);
        for (uint256 i; i < 10; i++) {
            assertEq(paid[i], 600e6); // everyone 60%
        }
    }

    function test_QuoteProRataAppliesAfterCap() public {
        usdc.mint(address(pool), 4_000e6);
        // Caps: $1,000 each. Capped total $1,000 + $1,000 + $500 = $2,500 < $4,000: no scaling.
        uint256[] memory paid = _quote(9_000e6, 3_000e6, 500e6);
        assertEq(paid[0], 1_000e6);
        assertEq(paid[1], 1_000e6);
        assertEq(paid[2], 500e6);
    }

    function testFuzz_QuoteNeverExceedsPoolOrRequest(uint256 balance, uint256 a, uint256 b, uint256 c) public {
        balance = bound(balance, 0, 1e15);
        a = bound(a, 0, 1e15);
        b = bound(b, 0, 1e15);
        c = bound(c, 0, 1e15);
        usdc.mint(address(pool), balance);
        uint256[] memory paid = _quote(a, b, c);
        assertLe(paid[0], a);
        assertLe(paid[1], b);
        assertLe(paid[2], c);
        assertLe(paid[0] + paid[1] + paid[2], pool.availableBalance());
    }

    function test_PayClaimPaysExactAmount() public {
        address claimsAddr = makeAddr("claims");
        pool.setClaimsContract(claimsAddr);
        usdc.mint(address(pool), 10_000e6);

        vm.expectEmit(address(pool));
        emit Pool.PaidOut(bob, 2_000e6, 2_000e6);
        vm.prank(claimsAddr);
        pool.payClaim(bob, 2_000e6);
        assertEq(usdc.balanceOf(bob), 10_000e6 + 2_000e6);
    }

    function test_RevertWhen_PayingMoreThanAvailable() public {
        address claimsAddr = makeAddr("claims");
        pool.setClaimsContract(claimsAddr);
        usdc.mint(address(pool), 1_000e6);
        vm.prank(claimsAddr);
        vm.expectRevert(Pool.InsufficientFunds.selector);
        pool.payClaim(bob, 1_000e6 + 1);
    }
}
