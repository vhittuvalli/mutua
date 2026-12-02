// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {Pool} from "../src/Pool.sol";
import {Claims} from "../src/Claims.sol";

contract ClaimsTest is Test {
    uint256 constant PREMIUM = 100e6;
    uint256 constant CAR_VALUE = 18_000e6;
    string constant CID = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";

    MockUSDC usdc;
    Pool pool;
    Claims claims;

    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    bytes32 constant ALICE_VIN = keccak256("1HGCM82633A004352");

    uint256 t0; // Alice's join time

    function setUp() public {
        vm.warp(1_767_225_600); // Jan 1 2026, so "days ago" math never underflows
        usdc = new MockUSDC();
        pool = new Pool(IERC20(address(usdc)), PREMIUM, 0);
        claims = new Claims(pool);
        pool.setClaimsContract(address(claims));

        usdc.mint(alice, 10_000e6);
        vm.startPrank(alice);
        usdc.approve(address(pool), type(uint256).max);
        usdc.approve(address(claims), type(uint256).max); // for the claimant bond
        pool.join(ALICE_VIN, "Honda", "Accord", 2019, CAR_VALUE); // covered [t0, t0 + 30d)
        vm.stopPrank();
        t0 = vm.getBlockTimestamp();
    }

    function _file(uint256 accidentTime, uint256 amount) internal returns (uint256) {
        vm.prank(alice);
        return claims.fileClaim(accidentTime, amount, CID);
    }

    // ----------------------------- happy path ----------------------------

    function test_FileClaimStoresEverything() public {
        vm.warp(t0 + 5 days);
        uint256 id = _file(t0 + 3 days, 2_500e6);

        assertEq(id, 1);
        assertEq(claims.claimCount(), 1);
        assertEq(claims.openClaimOf(alice), 1);

        Claims.Claim memory c = claims.getClaim(id);
        assertEq(c.claimant, alice);
        assertEq(c.vinHash, ALICE_VIN);
        assertEq(c.accidentTime, t0 + 3 days);
        assertEq(c.filedAt, t0 + 5 days);
        assertEq(c.amount, 2_500e6);
        assertEq(c.evidenceCid, CID);
        assertEq(uint8(c.status), uint8(Claims.Status.Pending));
    }

    function test_FileClaimEmitsEvent() public {
        vm.warp(t0 + 5 days);
        vm.expectEmit(address(claims));
        emit Claims.ClaimFiled(1, alice, uint64(t0 + 3 days), 2_500e6, CID);
        _file(t0 + 3 days, 2_500e6);
    }

    function test_CanClaimFullCarValue() public {
        _file(t0, CAR_VALUE);
        assertEq(claims.getClaim(1).amount, CAR_VALUE);
    }

    // ------------------------ coverage loopholes -------------------------

    /// The scenario from the design discussion: Alice lets coverage lapse, crashes during
    /// the gap, then pays and tries to claim. The crash was never covered.
    function test_RevertWhen_CrashDuringLapseThenPayLate() public {
        vm.warp(t0 + 45 days); // lapsed on day 30
        vm.prank(alice);
        pool.payPremium(1); // covered again from day 45

        vm.expectRevert(Claims.NotCoveredAtAccident.selector);
        _file(t0 + 40 days, 2_500e6); // crash on day 40, inside the gap
    }

    /// Buying insurance after the crash: the accident happened before joining.
    function test_RevertWhen_AccidentBeforeJoining() public {
        vm.expectRevert(Claims.NotCoveredAtAccident.selector);
        _file(t0 - 1 days, 2_500e6);
    }

    /// Genuine claim across a lapse: crash while covered, coverage lapses, Alice renews,
    /// then files. The crash was covered, so the claim is allowed.
    function test_CrashBeforeLapseCanBeClaimedAfterRenewing() public {
        vm.warp(t0 + 45 days);
        vm.prank(alice);
        pool.payPremium(1);

        vm.warp(t0 + 50 days);
        uint256 id = _file(t0 + 25 days, 2_500e6); // 25 days ago, previous stretch
        assertEq(uint8(claims.getClaim(id).status), uint8(Claims.Status.Pending));
    }

    // ---------------------------- validation -----------------------------

    function test_RevertWhen_NotMember() public {
        vm.prank(bob);
        vm.expectRevert(Claims.NotMember.selector);
        claims.fileClaim(t0, 1_000e6, CID);
    }

    function test_RevertWhen_MemberLeftBeforeFiling() public {
        vm.prank(alice);
        pool.leave();
        vm.expectRevert(Claims.NotMember.selector);
        _file(t0, 1_000e6);
    }

    function test_RevertWhen_AccidentInFuture() public {
        vm.expectRevert(Claims.AccidentInFuture.selector);
        _file(t0 + 1, 1_000e6);
    }

    function test_RevertWhen_ReportedTooLate() public {
        // Keep Alice covered the whole time so only the delay is wrong.
        vm.prank(alice);
        pool.payPremium(2);
        vm.warp(t0 + 31 days);
        vm.expectRevert(Claims.ReportedTooLate.selector);
        _file(t0, 1_000e6);
    }

    function test_ReportOnLastAllowedDay() public {
        vm.prank(alice);
        pool.payPremium(2);
        vm.warp(t0 + 30 days);
        _file(t0, 1_000e6); // exactly 30 days later: allowed
    }

    function test_RevertWhen_AmountZero() public {
        vm.expectRevert(Claims.InvalidAmount.selector);
        _file(t0, 0);
    }

    function test_RevertWhen_AmountAboveCarValue() public {
        vm.expectRevert(Claims.InvalidAmount.selector);
        _file(t0, CAR_VALUE + 1);
    }

    function test_RevertWhen_NoEvidence() public {
        vm.prank(alice);
        vm.expectRevert(Claims.MissingEvidence.selector);
        claims.fileClaim(t0, 1_000e6, "");
    }

    function test_RevertWhen_SecondClaimWhileOneIsOpen() public {
        _file(t0, 1_000e6);
        vm.expectRevert(Claims.ClaimAlreadyOpen.selector);
        _file(t0, 500e6);
    }

    function test_RevertWhen_ZeroPool() public {
        vm.expectRevert(Claims.ZeroAddress.selector);
        new Claims(Pool(address(0)));
    }

    function test_UnknownClaimIsNone() public view {
        assertEq(uint8(claims.getClaim(42).status), uint8(Claims.Status.None));
    }

    // ----------------------------- withdraw ------------------------------

    function test_WithdrawMarksClaimWithdrawn() public {
        uint256 id = _file(t0, 2_500e6);
        vm.expectEmit(address(claims));
        emit Claims.ClaimWithdrawn(id, alice);
        vm.prank(alice);
        claims.withdrawClaim(id);

        assertEq(uint8(claims.getClaim(id).status), uint8(Claims.Status.Withdrawn));
        assertEq(claims.openClaimOf(alice), 0);
        assertEq(claims.lastWithdrawalAt(alice), vm.getBlockTimestamp());
    }

    /// Jury shopping: withdraw, then refile the same accident to get a new random jury.
    function test_RevertWhen_RefilingAWithdrawnAccident() public {
        vm.warp(t0 + 2 days);
        uint256 id = _file(t0 + 1 days, 2_500e6);
        vm.prank(alice);
        claims.withdrawClaim(id);

        vm.warp(t0 + 3 days);
        vm.expectRevert(Claims.AccidentAlreadyWithdrawn.selector);
        _file(t0 + 1 days, 2_500e6);
    }

    function test_CanClaimNewAccidentAfterWithdrawing() public {
        vm.warp(t0 + 2 days);
        uint256 first = _file(t0 + 1 days, 2_500e6);
        vm.prank(alice);
        claims.withdrawClaim(first);

        vm.warp(t0 + 10 days);
        uint256 second = _file(t0 + 9 days, 1_000e6); // a different, later accident
        assertEq(second, 2);
        assertEq(claims.openClaimOf(alice), 2);
    }

    function test_RevertWhen_WithdrawingSomeoneElsesClaim() public {
        uint256 id = _file(t0, 1_000e6);
        vm.prank(bob);
        vm.expectRevert(Claims.NotClaimant.selector);
        claims.withdrawClaim(id);
    }

    function test_RevertWhen_WithdrawingTwice() public {
        uint256 id = _file(t0, 1_000e6);
        vm.startPrank(alice);
        claims.withdrawClaim(id);
        vm.expectRevert(Claims.NotPending.selector);
        claims.withdrawClaim(id);
        vm.stopPrank();
    }

    function test_RevertWhen_WithdrawingNonexistentClaim() public {
        vm.prank(alice);
        vm.expectRevert(Claims.NotClaimant.selector);
        claims.withdrawClaim(99);
    }

    // ------------------------------- fuzz --------------------------------

    function testFuzz_AmountBounds(uint256 amount) public {
        if (amount == 0 || amount > CAR_VALUE) {
            vm.expectRevert(Claims.InvalidAmount.selector);
            _file(t0, amount);
        } else {
            uint256 id = _file(t0, amount);
            assertEq(claims.getClaim(id).amount, amount);
        }
    }
}
