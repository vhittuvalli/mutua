// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {MockUSDC} from "../../src/MockUSDC.sol";
import {Pool} from "../../src/Pool.sol";
import {Claims} from "../../src/Claims.sol";

/// The fuzzer calls these functions in random order with random inputs. Each one performs a
/// realistic action by a random member. Calls that the contracts reject are simply skipped, so
/// the fuzzer explores every reachable state.
contract Handler is Test {
    MockUSDC public usdc;
    Pool public pool;
    Claims public claims;
    address[] public actors;

    /// epoch => total refunds actually paid out (to check against the pot).
    mapping(uint256 => uint256) public ghostRefundsPaid;
    uint256 public resolvedClaims;
    uint256 public juriesSeated;
    uint256 public refundsPaid;
    uint256 public epochsFinalized;
    uint256 public batchesSettled;

    constructor(MockUSDC _usdc, Pool _pool, Claims _claims, address[] memory _actors) {
        usdc = _usdc;
        pool = _pool;
        claims = _claims;
        actors = _actors;
    }

    function actorCount() external view returns (uint256) {
        return actors.length;
    }

    function _actor(uint256 seed) internal view returns (address) {
        return actors[seed % actors.length];
    }

    // ------------------------------- actions --------------------------------

    function payPremium(uint256 actorSeed, uint256 months) external {
        months = bound(months, 1, 3);
        vm.prank(_actor(actorSeed));
        try pool.payPremium(months) {} catch {}
    }

    function fileClaim(uint256 actorSeed, uint256 amount, uint256 daysAgo) external {
        amount = bound(amount, 1, 20_000e6);
        daysAgo = bound(daysAgo, 0, 5);
        if (vm.getBlockTimestamp() < daysAgo * 1 days) return;
        vm.prank(_actor(actorSeed));
        try claims.fileClaim(vm.getBlockTimestamp() - daysAgo * 1 days, amount, "cid") {} catch {}
    }

    function selectJury(uint256 claimSeed, bytes32 seed) external {
        uint256 count = claims.claimCount();
        if (count == 0) return;
        uint256 id = bound(claimSeed, 1, count);
        vm.roll(vm.getBlockNumber() + 1);
        vm.setBlockhash(vm.getBlockNumber(), seed);
        vm.roll(vm.getBlockNumber() + 1);
        try claims.selectJury(id) {
            if (claims.getClaim(id).status == Claims.Status.Voting) juriesSeated++;
        } catch {}
    }

    /// A seated jury commits, reveals (some may not show up), and the claim is resolved.
    function voteAndResolve(uint256 claimSeed, uint8 approveMask, uint8 faultMask, uint256 voters) external {
        uint256 count = claims.claimCount();
        if (count == 0) return;
        uint256 id = bound(claimSeed, 1, count);
        // Seat a jury first if needed. Otherwise random time jumps usually close the commit
        // window between seating and voting, and the fuzzer would almost never approve a claim.
        if (claims.getClaim(id).status == Claims.Status.Pending) this.selectJury(id, keccak256(abi.encode(id)));
        if (claims.getClaim(id).status != Claims.Status.Voting) return;
        voters = bound(voters, 0, 5);

        (address[] memory jury,, uint64 commitEnds, uint64 revealEnds, uint32 round) = claims.getJury(id);
        if (vm.getBlockTimestamp() >= commitEnds) voters = 0; // commit window missed: everyone is a no-show
        for (uint256 i; i < voters; i++) {
            bool approve = (approveMask >> i) & 1 == 1;
            bool fault = (faultMask >> i) & 1 == 1;
            bytes32 commitment = claims.commitmentFor(id, round, jury[i], approve, fault, bytes32(i));
            vm.prank(jury[i]);
            claims.commitVote(id, commitment);
        }
        // Only ever move time forward: a real chain can't go back.
        if (voters < 5 && vm.getBlockTimestamp() < commitEnds) vm.warp(commitEnds);
        for (uint256 i; i < voters; i++) {
            vm.prank(jury[i]);
            claims.revealVote(id, (approveMask >> i) & 1 == 1, (faultMask >> i) & 1 == 1, bytes32(i));
        }
        if (voters < 5 && vm.getBlockTimestamp() < revealEnds) vm.warp(revealEnds);
        claims.resolve(id);
        resolvedClaims++;
    }

    /// Settle the batch of a random approved-but-unpaid claim (waiting for its week to end).
    function settleBatch(uint256 claimSeed) external {
        uint256 count = claims.claimCount();
        if (count == 0) return;
        Claims.Claim memory c = claims.getClaim(bound(claimSeed, 1, count));
        if (c.status != Claims.Status.Approved) return;
        uint256 ends = claims.batchEnds(c.payoutBatch);
        if (vm.getBlockTimestamp() < ends) vm.warp(ends);
        claims.settleBatch(c.payoutBatch);
        batchesSettled++;
    }

    function withdrawClaim(uint256 actorSeed) external {
        address a = _actor(actorSeed);
        uint256 id = claims.openClaimOf(a);
        if (id == 0) return;
        vm.prank(a);
        try claims.withdrawClaim(id) {} catch {}
    }

    function reportDriving(uint256 actorSeed, uint256 points) external {
        points = bound(points, 1, 3_000);
        try pool.reportDriving(_actor(actorSeed), points) {} catch {}
    }

    function topUpStake(uint256 actorSeed) external {
        vm.prank(_actor(actorSeed));
        try claims.topUpStake() {} catch {}
    }

    /// Time passes. Afterwards most members renew if their coverage lapsed (each bit of
    /// `renewMask` decides one member), like real customers, so juries can still be formed.
    function warp(uint256 secs, uint16 renewMask) external {
        secs = bound(secs, 1 hours, 90 days);
        vm.warp(vm.getBlockTimestamp() + secs);
        for (uint256 i; i < actors.length; i++) {
            if (!pool.isCovered(actors[i]) && (renewMask >> i) & 1 == 1) {
                vm.prank(actors[i]);
                try pool.payPremium(3) {} catch {}
            }
        }
    }

    function finalizeEpoch(uint256 epochSeed) external {
        uint256 current = pool.currentEpoch();
        if (current == 0) return;
        try pool.finalizeEpoch(bound(epochSeed, 0, current - 1)) {
            epochsFinalized++;
        } catch {}
    }

    function releaseUnclaimedRefunds(uint256 epochSeed) external {
        uint256 epoch = bound(epochSeed, 0, pool.currentEpoch());
        try pool.releaseUnclaimedRefunds(epoch) {} catch {}
    }

    function claimRefund(uint256 actorSeed, uint256 epochSeed) external {
        uint256 epoch = bound(epochSeed, 0, pool.currentEpoch());
        vm.prank(_actor(actorSeed));
        try pool.claimRefund(epoch) returns (uint256 amount) {
            ghostRefundsPaid[epoch] += amount;
            refundsPaid++;
        } catch {}
    }
}
