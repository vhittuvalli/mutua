// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test, console} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockUSDC} from "../../src/MockUSDC.sol";
import {Pool} from "../../src/Pool.sol";
import {Claims} from "../../src/Claims.sol";
import {Handler} from "./Handler.sol";

/// Rules that must hold after ANY sequence of actions. Foundry runs thousands of random
/// sequences through the Handler and checks every rule after each step.
contract InvariantsTest is Test {
    MockUSDC usdc;
    Pool pool;
    Claims claims;
    Handler handler;
    address[] actors;

    function setUp() public {
        vm.warp(1_767_225_600);
        usdc = new MockUSDC();
        pool = new Pool(IERC20(address(usdc)), 100e6, 0);
        claims = new Claims(pool);
        pool.setClaimsContract(address(claims));

        for (uint256 i; i < 8; i++) {
            address a = makeAddr(string.concat("actor", vm.toString(i)));
            actors.push(a);
            usdc.mint(a, 1_000_000e6);
            vm.startPrank(a);
            usdc.approve(address(pool), type(uint256).max);
            usdc.approve(address(claims), type(uint256).max);
            pool.join(keccak256(abi.encode("car", i)), "Honda", "Civic", 2018, 20_000e6);
            pool.payPremium(3);
            claims.registerJuror();
            vm.stopPrank();
        }

        handler = new Handler(usdc, pool, claims, actors);
        pool.setDrivingOracle(address(handler));
        targetContract(address(handler));
    }

    /// Money is never created or destroyed: every mUSDC is held by a member, the pool, or the
    /// Claims contract (juror stakes).
    function invariant_MoneyIsConserved() public view {
        uint256 sum = usdc.balanceOf(address(pool)) + usdc.balanceOf(address(claims));
        for (uint256 i; i < actors.length; i++) {
            sum += usdc.balanceOf(actors[i]);
        }
        assertEq(sum, usdc.totalSupply());
    }

    /// Money promised as refunds is always actually in the pool.
    function invariant_PoolCoversReservedRefunds() public view {
        assertGe(usdc.balanceOf(address(pool)), pool.reservedForRefunds());
    }

    /// The Claims contract holds exactly the jurors' stakes plus the bonds of open claims:
    /// nothing more (no stuck money), nothing less (every stake and bond can be paid back).
    function invariant_ClaimsHoldsExactlyStakesAndBonds() public view {
        uint256 held;
        for (uint256 i; i < actors.length; i++) {
            uint256 stake = claims.stakeOf(actors[i]);
            assertLe(stake, claims.JUROR_STAKE());
            held += stake;
        }
        for (uint256 id = 1; id <= claims.claimCount(); id++) {
            Claims.Claim memory c = claims.getClaim(id);
            bool open = c.status == Claims.Status.Pending || c.status == Claims.Status.Voting;
            if (open) assertEq(c.bond, claims.bondFor(c.amount));
            else assertEq(c.bond, 0); // returned or forfeited exactly once
            held += c.bond;
        }
        assertEq(usdc.balanceOf(address(claims)), held);
    }

    /// The running refund-weight total always matches the sum of members' weights, for this
    /// year and next (prepaid months land in next year).
    function invariant_TotalWeightMatchesMembers() public view {
        uint256 current = pool.currentEpoch();
        for (uint256 e = current; e <= current + 1; e++) {
            uint256 sum;
            for (uint256 i; i < actors.length; i++) {
                sum += pool.refundWeight(e, actors[i]);
            }
            assertEq(pool.totalWeight(e), sum);
        }
    }

    /// Money reserved for refunds is exactly what's still collectable: each finalized year's pot
    /// minus what was collected, for years whose leftovers haven't been released.
    function invariant_ReservedMatchesUncollectedRefunds() public view {
        uint256 sum;
        for (uint256 e; e <= pool.currentEpoch(); e++) {
            if (pool.refundsReleased(e)) continue;
            sum += pool.refundPot(e) - pool.refundsPaid(e);
        }
        assertEq(pool.reservedForRefunds(), sum);
    }

    /// Refunds paid for a year never exceed that year's pot.
    function invariant_RefundsNeverExceedPot() public view {
        uint256 current = pool.currentEpoch();
        for (uint256 e; e <= current; e++) {
            assertLe(handler.ghostRefundsPaid(e), pool.refundPot(e));
        }
    }

    /// Safety scores stay between 0% and 100%.
    function invariant_ScoresInRange() public view {
        uint256 current = pool.currentEpoch();
        for (uint256 i; i < actors.length; i++) {
            assertLe(pool.safetyScore(current, actors[i]), pool.MAX_SCORE());
        }
    }

    /// A claim is never paid more than it asked for, and only a settled batch pays anything.
    function invariant_ClaimsPaidAtMostTheirRequest() public view {
        for (uint256 id = 1; id <= claims.claimCount(); id++) {
            Claims.Claim memory c = claims.getClaim(id);
            assertLe(c.paidAmount, c.amount);
            if (c.status == Claims.Status.Paid) assertTrue(claims.batchSettled(c.payoutBatch));
            else assertEq(c.paidAmount, 0);
        }
    }

    /// Runs after each random sequence: shows how far the sequence got, so we can tell the
    /// fuzzer reached the interesting states (claims decided, refunds paid) rather than
    /// bouncing off reverts.
    function afterInvariant() external view {
        console.log(
            "claims filed %s, juries seated %s, resolved %s",
            claims.claimCount(),
            handler.juriesSeated(),
            handler.resolvedClaims()
        );
        console.log("payout batches settled %s", handler.batchesSettled());
        console.log("epochs finalized %s, refunds paid %s", handler.epochsFinalized(), handler.refundsPaid());
    }
}
