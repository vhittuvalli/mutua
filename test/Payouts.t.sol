// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {Pool} from "../src/Pool.sol";
import {Claims} from "../src/Claims.sol";

/// Stage 7b: approved claims are paid in weekly batches. When a batch asks for more than the
/// pool has (a hailstorm), every claimant gets the same percentage instead of first-come-first-served.
contract PayoutsTest is Test {
    uint256 constant PREMIUM = 100e6;
    uint256 constant CAR_VALUE = 20_000e6;

    MockUSDC usdc;
    Pool pool;
    Claims claims;
    address[] members; // 12 members, all staked as jurors

    function setUp() public {
        vm.warp(1_767_225_600);
        usdc = new MockUSDC();
        pool = new Pool(IERC20(address(usdc)), PREMIUM, 0);
        claims = new Claims(pool);
        pool.setClaimsContract(address(claims));

        for (uint256 i; i < 12; i++) {
            address m = makeAddr(string.concat("member", vm.toString(i)));
            members.push(m);
            usdc.mint(m, 10_000e6);
            vm.startPrank(m);
            usdc.approve(address(pool), type(uint256).max);
            usdc.approve(address(claims), type(uint256).max);
            pool.join(keccak256(abi.encode("car", i)), "Honda", "Civic", 2018, CAR_VALUE);
            pool.payPremium(5); // 6 months each: pool holds 12 x $600 = $7,200
            claims.registerJuror();
            vm.stopPrank();
        }
    }

    /// `claimant` files a claim and a unanimous jury approves it.
    function _approve(address claimant, uint256 amount) internal returns (uint256 id) {
        vm.prank(claimant);
        id = claims.fileClaim(vm.getBlockTimestamp(), amount, "cid");
        _jury(id, true);
    }

    function _jury(uint256 id, bool approve) internal {
        vm.roll(vm.getBlockNumber() + 1);
        vm.setBlockhash(vm.getBlockNumber(), keccak256(abi.encode("seed", id)));
        vm.roll(vm.getBlockNumber() + 1);
        claims.selectJury(id);
        (address[] memory jury,,,, uint32 round) = claims.getJury(id);
        for (uint256 i; i < jury.length; i++) {
            bytes32 c = claims.commitmentFor(id, round, jury[i], approve, false, bytes32(i));
            vm.prank(jury[i]);
            claims.commitVote(id, c);
        }
        for (uint256 i; i < jury.length; i++) {
            vm.prank(jury[i]);
            claims.revealVote(id, approve, false, bytes32(i));
        }
        claims.resolve(id);
    }

    function _endWeek(uint256 batch) internal {
        vm.warp(claims.batchEnds(batch));
    }

    // ------------------------------------------------------------------

    function test_ApprovedClaimWaitsForEndOfWeek() public {
        uint256 id = _approve(members[0], 1_000e6);
        Claims.Claim memory c = claims.getClaim(id);
        assertEq(uint8(c.status), uint8(Claims.Status.Approved));
        assertEq(c.payoutBatch, 0);
        assertEq(claims.getBatch(0).length, 1);

        vm.expectRevert(Claims.BatchStillOpen.selector);
        claims.settleBatch(0);

        _endWeek(0);
        uint256 before = usdc.balanceOf(members[0]);
        vm.expectEmit(address(claims));
        emit Claims.ClaimPaid(id, 1_000e6, 1_000e6);
        claims.settleBatch(0);

        assertEq(uint8(claims.getClaim(id).status), uint8(Claims.Status.Paid));
        assertEq(claims.getClaim(id).paidAmount, 1_000e6);
        assertEq(usdc.balanceOf(members[0]), before + 1_000e6);
    }

    /// The scenario that motivated batching. 8 members claim $1,500 each ($12,000) in a week,
    /// but the pool only has about $7,000. Paid first-come-first-served, the first claimants
    /// would get everything and the last nothing. In a batch, everyone gets the same share.
    function test_HailstormVictimsAllGetTheSamePercentage() public {
        uint256[] memory ids = new uint256[](8);
        for (uint256 i; i < 8; i++) {
            ids[i] = _approve(members[i], 1_500e6);
        }
        uint256 available = pool.availableBalance(); // $7,200 - juror rewards
        assertLt(available, 12_000e6);

        _endWeek(0);
        claims.settleBatch(0);

        uint256 expected = uint256(1_500e6) * available / 12_000e6; // same % for everyone
        uint256 total;
        for (uint256 i; i < 8; i++) {
            assertEq(claims.getClaim(ids[i]).paidAmount, expected);
            total += expected;
        }
        assertLe(total, available);
        assertLt(pool.availableBalance(), 10); // the pool paid out (up to rounding) everything
    }

    /// The 25% cap still applies to each claim before the pro-rata split.
    function test_EachClaimStillCappedAtQuarterOfPool() public {
        uint256 big = _approve(members[0], CAR_VALUE);
        uint256 small = _approve(members[1], 500e6);
        uint256 available = pool.availableBalance();

        _endWeek(0);
        claims.settleBatch(0);
        assertEq(claims.getClaim(big).paidAmount, available / 4);
        assertEq(claims.getClaim(small).paidAmount, 500e6);
    }

    function test_ClaimsInDifferentWeeksAreSeparateBatches() public {
        uint256 a = _approve(members[0], 1_000e6);
        vm.warp(vm.getBlockTimestamp() + 7 days);
        uint256 b = _approve(members[1], 1_000e6);
        assertEq(claims.getClaim(a).payoutBatch, 0);
        assertEq(claims.getClaim(b).payoutBatch, 1);

        claims.settleBatch(0); // week 0 is over
        assertEq(uint8(claims.getClaim(a).status), uint8(Claims.Status.Paid));
        assertEq(uint8(claims.getClaim(b).status), uint8(Claims.Status.Approved));

        vm.expectRevert(Claims.BatchStillOpen.selector);
        claims.settleBatch(1);
    }

    function test_SafetyPenaltyUsesTheAmountActuallyPaid() public {
        for (uint256 i; i < 8; i++) {
            _approve(members[i], 1_500e6);
        }
        assertEq(pool.safetyScore(0, members[0]), 10_000); // nothing recorded yet
        _endWeek(0);
        claims.settleBatch(0);

        uint256 paid = claims.getClaim(1).paidAmount; // less than the $1,500 asked
        uint256 expected = 1_000 + 2_000 * (paid * 10_000 / CAR_VALUE) / 10_000;
        assertEq(pool.safetyScore(0, members[0]), 10_000 - expected);
    }

    function test_DeniedClaimIsNotQueued() public {
        vm.prank(members[0]);
        uint256 id = claims.fileClaim(vm.getBlockTimestamp(), 1_000e6, "cid");
        _jury(id, false);
        assertEq(claims.getBatch(0).length, 0);

        _endWeek(0);
        vm.expectRevert(Claims.EmptyBatch.selector);
        claims.settleBatch(0);
    }

    function test_RevertWhen_SettlingTwice() public {
        _approve(members[0], 1_000e6);
        _endWeek(0);
        claims.settleBatch(0);
        vm.expectRevert(Claims.BatchAlreadySettled.selector);
        claims.settleBatch(0);
    }

    function test_AnyoneCanSettle() public {
        uint256 id = _approve(members[0], 1_000e6);
        _endWeek(0);
        vm.prank(makeAddr("stranger"));
        claims.settleBatch(0);
        assertEq(uint8(claims.getClaim(id).status), uint8(Claims.Status.Paid));
    }

    /// A member approved for a real accident is still paid if they leave before the batch settles.
    function test_ClaimantWhoLeftIsStillPaid() public {
        uint256 id = _approve(members[0], 1_000e6);
        vm.prank(members[0]);
        pool.leave();
        _endWeek(0);
        uint256 before = usdc.balanceOf(members[0]);
        claims.settleBatch(0);
        assertEq(usdc.balanceOf(members[0]), before + claims.getClaim(id).paidAmount);
    }

    /// Order inside the batch doesn't matter: the first and last claim approved get the same.
    function testFuzz_BatchIsOrderIndependent(uint256 a, uint256 b, uint256 c) public {
        a = bound(a, 1, CAR_VALUE);
        b = bound(b, 1, CAR_VALUE);
        c = bound(c, 1, CAR_VALUE);
        uint256 ia = _approve(members[0], a);
        uint256 ib = _approve(members[1], b);
        uint256 ic = _approve(members[2], c);
        uint256 available = pool.availableBalance();

        _endWeek(0);
        claims.settleBatch(0);

        uint256 pa = claims.getClaim(ia).paidAmount;
        uint256 pb = claims.getClaim(ib).paidAmount;
        uint256 pc = claims.getClaim(ic).paidAmount;
        assertLe(pa + pb + pc, available);
        // Equal requests are paid equally, whichever came first.
        if (a == c) assertEq(pa, pc);
        // Bigger request never gets less.
        if (a >= b) assertGe(pa, pb);
        if (b >= c) assertGe(pb, pc);
    }
}
