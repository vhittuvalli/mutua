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
        pool = new Pool(IERC20(address(usdc)), PREMIUM, 0);
        claims = new Claims(pool);
        pool.setClaimsContract(address(claims));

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

    // ---------------------------- selection ------------------------------

    function _registerAll() internal {
        for (uint256 i; i < members.length; i++) {
            _register(members[i]); // includes alice, to test she is never on her own jury
        }
    }

    function _fileAliceClaim() internal returns (uint256 id) {
        vm.prank(alice);
        id = claims.fileClaim(vm.getBlockTimestamp(), 2_500e6, CID);
    }

    /// Mine one block and give it a known hash, so selection is reproducible.
    function _nextBlock(bytes32 hash) internal {
        vm.roll(vm.getBlockNumber() + 1);
        vm.setBlockhash(vm.getBlockNumber(), hash);
        vm.roll(vm.getBlockNumber() + 1);
    }

    function test_SelectJuryPicksFiveDistinctJurorsExcludingClaimant() public {
        _registerAll();
        uint256 id = _fileAliceClaim();
        _nextBlock(keccak256("seed"));
        claims.selectJury(id);

        (address[] memory jury,, uint64 commitEnds, uint64 revealEnds,) = claims.getJury(id);
        assertEq(jury.length, 5);
        assertEq(commitEnds, vm.getBlockTimestamp() + 2 days);
        assertEq(revealEnds, vm.getBlockTimestamp() + 3 days);
        assertEq(uint8(claims.getClaim(id).status), uint8(Claims.Status.Voting));

        for (uint256 i; i < jury.length; i++) {
            assertTrue(jury[i] != alice, "claimant on own jury");
            assertTrue(claims.isJuror(jury[i]));
            assertEq(claims.activeAssignments(jury[i]), 1);
            for (uint256 k = i + 1; k < jury.length; k++) {
                assertTrue(jury[i] != jury[k], "juror picked twice");
            }
        }
    }

    function test_DifferentSeedsGiveDifferentJuries() public {
        _registerAll();
        uint256 snap = vm.snapshotState();

        uint256 id = _fileAliceClaim();
        _nextBlock(keccak256("seed A"));
        claims.selectJury(id);
        (address[] memory juryA,,,,) = claims.getJury(id);

        vm.revertToState(snap);
        id = _fileAliceClaim();
        _nextBlock(keccak256("seed B"));
        claims.selectJury(id);
        (address[] memory juryB,,,,) = claims.getJury(id);

        assertTrue(keccak256(abi.encode(juryA)) != keccak256(abi.encode(juryB)));
    }

    function test_RevertWhen_SelectingInFilingBlock() public {
        _registerAll();
        uint256 id = _fileAliceClaim();
        vm.expectRevert(Claims.SeedNotReady.selector);
        claims.selectJury(id); // the random block hasn't been mined yet
    }

    function test_RevertWhen_SelectingTwice() public {
        _registerAll();
        uint256 id = _fileAliceClaim();
        _nextBlock(keccak256("seed"));
        claims.selectJury(id);
        vm.expectRevert(Claims.NotPending.selector);
        claims.selectJury(id);
    }

    function test_RevertWhen_NotEnoughJurors() public {
        for (uint256 i = 1; i <= 4; i++) {
            _register(members[i]); // only 4 eligible jurors
        }
        uint256 id = _fileAliceClaim();
        _nextBlock(keccak256("seed"));
        vm.expectRevert(Claims.NotEnoughJurors.selector);
        claims.selectJury(id);
    }

    function test_ClaimantIsNotCountedAsEligible() public {
        _register(alice);
        for (uint256 i = 1; i <= 4; i++) {
            _register(members[i]); // 5 jurors, but one is the claimant
        }
        uint256 id = _fileAliceClaim();
        _nextBlock(keccak256("seed"));
        vm.expectRevert(Claims.NotEnoughJurors.selector);
        claims.selectJury(id);
    }

    function test_LapsedJurorsAreSkipped() public {
        _registerAll();
        // members 1-3 leave the pool but forget to unregister as jurors
        for (uint256 i = 1; i <= 3; i++) {
            vm.prank(members[i]);
            pool.leave();
        }
        uint256 id = _fileAliceClaim();
        _nextBlock(keccak256("seed"));
        vm.expectRevert(Claims.NotEnoughJurors.selector); // only members 4-7 remain
        claims.selectJury(id);
    }

    function test_ExpiredSeedIsReanchored() public {
        _registerAll();
        uint256 id = _fileAliceClaim();
        vm.roll(vm.getBlockNumber() + 300); // >256 blocks later: hash unreadable

        claims.selectJury(id);
        (address[] memory jury, uint64 seedBlock,,,) = claims.getJury(id);
        assertEq(jury.length, 0);
        assertEq(seedBlock, vm.getBlockNumber());
        assertEq(uint8(claims.getClaim(id).status), uint8(Claims.Status.Pending));

        _nextBlock(keccak256("fresh seed"));
        claims.selectJury(id);
        (jury,,,,) = claims.getJury(id);
        assertEq(jury.length, 5);
    }

    function test_RevertWhen_UnregisteringWhileOnJury() public {
        _registerAll();
        uint256 id = _fileAliceClaim();
        _nextBlock(keccak256("seed"));
        claims.selectJury(id);
        (address[] memory jury,,,,) = claims.getJury(id);

        vm.prank(jury[0]);
        vm.expectRevert(Claims.JurorBusy.selector);
        claims.unregisterJuror();
    }

    // ------------------------------ voting -------------------------------

    /// Registers everyone, files Alice's claim and seats a jury.
    function _claimInVoting() internal returns (uint256 id, address[] memory jury) {
        _registerAll();
        id = _fileAliceClaim();
        _nextBlock(keccak256("seed"));
        claims.selectJury(id);
        (jury,,,,) = claims.getJury(id);
    }

    function _salt(address juror) internal pure returns (bytes32) {
        return keccak256(abi.encode("salt", juror));
    }

    function _commit(uint256 id, address juror, bool approve, bool fault) internal {
        (,,,, uint32 round) = claims.getJury(id);
        bytes32 c = claims.commitmentFor(id, round, juror, approve, fault, _salt(juror));
        vm.prank(juror);
        claims.commitVote(id, c);
    }

    function _reveal(uint256 id, address juror, bool approve, bool fault) internal {
        vm.prank(juror);
        claims.revealVote(id, approve, fault, _salt(juror));
    }

    /// Skip to the end of the commit phase, when reveals open.
    function _toRevealPhase(uint256 id) internal {
        (,, uint64 commitEnds,,) = claims.getJury(id);
        vm.warp(commitEnds);
    }

    /// Jurors 0..n-1 commit, then reveal, the given votes. If not everyone committed, reveals
    /// only open after the commit phase, so the clock is moved forward.
    function _votes(uint256 id, address[] memory jury, bool[5] memory approve, bool[5] memory fault, uint256 n)
        internal
    {
        for (uint256 i; i < n; i++) {
            _commit(id, jury[i], approve[i], fault[i]);
        }
        if (n < 5) _toRevealPhase(id);
        for (uint256 i; i < n; i++) {
            _reveal(id, jury[i], approve[i], fault[i]);
        }
    }

    function test_CommitHidesTheVote() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        vm.expectEmit(address(claims));
        emit Claims.VoteCommitted(id, jury[0]);
        _commit(id, jury[0], true, false);

        Claims.Ballot memory b = claims.getBallot(id, 0, jury[0]);
        assertTrue(b.commitment != bytes32(0));
        assertFalse(b.voted); // nothing counted or visible yet
        (uint8 yes, uint8 no,) = claims.getTally(id);
        assertEq(yes + no, 0);
    }

    function test_RevealCountsTheVote() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        _commit(id, jury[0], true, false);
        _toRevealPhase(id);

        vm.expectEmit(address(claims));
        emit Claims.VoteCast(id, jury[0], true, false);
        _reveal(id, jury[0], true, false);

        Claims.Ballot memory b = claims.getBallot(id, 0, jury[0]);
        assertTrue(b.voted);
        assertTrue(b.approve);
        assertFalse(b.claimantAtFault);
        (uint8 yes, uint8 no, uint8 fault) = claims.getTally(id);
        assertEq(yes, 1);
        assertEq(no, 0);
        assertEq(fault, 0);
    }

    function test_RevealOpensEarlyOnceEveryoneCommitted() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        for (uint256 i; i < 5; i++) {
            _commit(id, jury[i], true, false);
        }
        _reveal(id, jury[0], true, false); // still inside the commit window
        assertTrue(claims.getBallot(id, 0, jury[0]).voted);
    }

    function test_RevertWhen_RevealingBeforeEveryoneCommitted() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        _commit(id, jury[0], true, false);
        vm.prank(jury[0]);
        vm.expectRevert(Claims.RevealNotOpen.selector);
        claims.revealVote(id, true, false, _salt(jury[0]));
    }

    function test_RevertWhen_RevealDoesNotMatchCommit() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        _commit(id, jury[0], true, false);
        _toRevealPhase(id);
        vm.startPrank(jury[0]);
        vm.expectRevert(Claims.WrongReveal.selector); // changed their mind
        claims.revealVote(id, false, false, _salt(jury[0]));
        vm.expectRevert(Claims.WrongReveal.selector); // wrong secret
        claims.revealVote(id, true, false, bytes32("guess"));
        vm.stopPrank();
    }

    function test_RevertWhen_NonJurorCommits() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        // Find a registered juror who wasn't picked (8 registered, 5 picked, alice excluded).
        address outsider;
        for (uint256 i = 1; i < members.length; i++) {
            bool picked;
            for (uint256 k; k < jury.length; k++) {
                if (jury[k] == members[i]) picked = true;
            }
            if (!picked) outsider = members[i];
        }
        vm.prank(outsider);
        vm.expectRevert(Claims.NotOnJury.selector);
        claims.commitVote(id, bytes32("x"));
    }

    function test_RevertWhen_ClaimantCommitsOnOwnClaim() public {
        (uint256 id,) = _claimInVoting();
        vm.prank(alice);
        vm.expectRevert(Claims.NotOnJury.selector);
        claims.commitVote(id, bytes32("x"));
    }

    function test_RevertWhen_CommittingTwice() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        _commit(id, jury[0], true, false);
        vm.prank(jury[0]);
        vm.expectRevert(Claims.AlreadyCommitted.selector);
        claims.commitVote(id, bytes32("x"));
    }

    function test_RevertWhen_RevealingTwice() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        _commit(id, jury[0], true, false);
        _toRevealPhase(id);
        _reveal(id, jury[0], true, false);
        vm.prank(jury[0]);
        vm.expectRevert(Claims.AlreadyVoted.selector);
        claims.revealVote(id, true, false, _salt(jury[0]));
    }

    function test_RevertWhen_RevealingWithoutCommit() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        _toRevealPhase(id);
        vm.prank(jury[0]);
        vm.expectRevert(Claims.NotCommitted.selector);
        claims.revealVote(id, true, false, _salt(jury[0]));
    }

    function test_RevertWhen_EmptyCommitment() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        vm.prank(jury[0]);
        vm.expectRevert(Claims.EmptyCommitment.selector);
        claims.commitVote(id, bytes32(0));
    }

    function test_RevertWhen_CommittingAfterCommitPhase() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        _toRevealPhase(id);
        vm.prank(jury[0]);
        vm.expectRevert(Claims.CommitClosed.selector);
        claims.commitVote(id, bytes32("x"));
    }

    function test_RevertWhen_RevealingAfterRevealPhase() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        _commit(id, jury[0], true, false);
        vm.warp(vm.getBlockTimestamp() + 3 days);
        vm.prank(jury[0]);
        vm.expectRevert(Claims.RevealClosed.selector);
        claims.revealVote(id, true, false, _salt(jury[0]));
    }

    function test_CommittedButNotRevealedIsSlashedAsNoShow() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        for (uint256 i; i < 5; i++) {
            _commit(id, jury[i], true, false);
        }
        for (uint256 i; i < 4; i++) {
            _reveal(id, jury[i], true, false); // jury[4] never reveals
        }
        vm.warp(vm.getBlockTimestamp() + 3 days);
        claims.resolve(id);
        assertEq(claims.stakeOf(jury[4]), STAKE - 10e6);
    }

    function test_RevertWhen_CommittingBeforeJurySelected() public {
        _registerAll();
        uint256 id = _fileAliceClaim();
        vm.prank(members[1]);
        vm.expectRevert(Claims.NotVoting.selector);
        claims.commitVote(id, bytes32("x"));
    }

    // ---------------------------- resolution -----------------------------

    function test_MajorityApproves() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        _votes(id, jury, [true, true, true, false, false], [false, false, false, false, false], 5);

        vm.expectEmit(address(claims));
        emit Claims.ClaimResolved(id, true, false, 3, 2);
        claims.resolve(id); // all 5 voted: no need to wait for the deadline

        Claims.Claim memory c = claims.getClaim(id);
        assertEq(uint8(c.status), uint8(Claims.Status.Approved));
        assertFalse(c.claimantAtFault);
        assertEq(claims.openClaimOf(alice), 0);
    }

    /// Approved claims wait for the end of the week, then the batch is paid.
    function _settle(uint256 id) internal {
        uint256 batch = claims.getClaim(id).payoutBatch;
        vm.warp(claims.batchEnds(batch));
        claims.settleBatch(batch);
    }

    function test_ApprovedClaimIsPaidFromPool() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        uint256 aliceBefore = usdc.balanceOf(alice);
        _votes(id, jury, [true, true, true, true, true], [false, false, false, false, false], 5);
        claims.resolve(id);
        // Only the $250 bond comes back now; the payout waits for the week's batch.
        assertEq(usdc.balanceOf(alice), aliceBefore + 250e6);
        uint256 poolBefore = pool.poolBalance(); // $4,800 of premiums - 5 x $5 juror rewards

        _settle(id);
        // Asked for $2,500, but one claim can take at most 25% of the pool.
        uint256 expected = poolBefore / 4;
        assertEq(uint8(claims.getClaim(id).status), uint8(Claims.Status.Paid));
        assertEq(claims.getClaim(id).paidAmount, expected);
        assertEq(usdc.balanceOf(alice), aliceBefore + 250e6 + expected);
    }

    function test_VerdictLowersClaimantSafetyScore() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        _votes(id, jury, [true, true, true, true, true], [true, true, true, false, false], 5);
        claims.resolve(id);
        assertEq(pool.safetyScore(0, alice), 10_000); // recorded when paid, as it depends on the amount
        _settle(id);

        // Approved, at fault: 30% + 40% x (paid / car value).
        uint256 paid = claims.getClaim(id).paidAmount;
        uint256 expectedPenalty = 3_000 + 4_000 * (paid * 10_000 / CAR_VALUE) / 10_000;
        assertEq(pool.safetyScore(0, alice), 10_000 - expectedPenalty);
        assertEq(pool.safetyScore(0, jury[0]), 10_000); // jurors unaffected
    }

    function test_DeniedClaimIsNotPaid() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        uint256 aliceBefore = usdc.balanceOf(alice);
        _votes(id, jury, [false, false, false, false, false], [false, false, false, false, false], 5);
        claims.resolve(id);
        assertEq(claims.getClaim(id).paidAmount, 0);
        assertEq(usdc.balanceOf(alice), aliceBefore);
    }

    function test_MajorityDenies() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        _votes(id, jury, [true, false, false, false, true], [false, false, false, false, false], 5);
        claims.resolve(id);
        assertEq(uint8(claims.getClaim(id).status), uint8(Claims.Status.Denied));
    }

    function test_FaultIsDecidedSeparatelyFromApproval() public {
        // Genuine claim, but the claimant caused the crash.
        (uint256 id, address[] memory jury) = _claimInVoting();
        _votes(id, jury, [true, true, true, true, false], [true, true, true, false, false], 5);
        claims.resolve(id);

        Claims.Claim memory c = claims.getClaim(id);
        assertEq(uint8(c.status), uint8(Claims.Status.Approved));
        assertTrue(c.claimantAtFault);
    }

    function test_ResolveAfterDeadlineWithQuorum() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        _votes(id, jury, [true, true, false, false, false], [false, false, false, false, false], 3);

        vm.expectRevert(Claims.VotingStillOpen.selector);
        claims.resolve(id); // 2 jurors still have time

        vm.warp(vm.getBlockTimestamp() + 3 days);
        claims.resolve(id); // 2 yes vs 1 no
        assertEq(uint8(claims.getClaim(id).status), uint8(Claims.Status.Approved));
    }

    function test_TieIsDenied() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        _votes(id, jury, [true, true, false, false, false], [false, false, false, false, false], 4);
        vm.warp(vm.getBlockTimestamp() + 3 days);
        claims.resolve(id); // 2-2
        assertEq(uint8(claims.getClaim(id).status), uint8(Claims.Status.Denied));
    }

    function test_ResolvingFreesJurorsAndClaimant() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        _votes(id, jury, [true, true, true, true, true], [false, false, false, false, false], 5);
        claims.resolve(id);

        for (uint256 i; i < jury.length; i++) {
            assertEq(claims.activeAssignments(jury[i]), 0);
        }
        vm.prank(jury[0]);
        claims.unregisterJuror(); // no longer busy

        // Alice can file her next claim.
        vm.warp(vm.getBlockTimestamp() + 1 days);
        _fileAliceClaim();
    }

    function test_RevertWhen_ResolvingTwice() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        _votes(id, jury, [true, true, true, true, true], [false, false, false, false, false], 5);
        claims.resolve(id);
        vm.expectRevert(Claims.NotVoting.selector);
        claims.resolve(id);
    }

    // ------------------------- no-shows & withdraw ------------------------

    function test_TooFewVotesRedrawsJury() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        _votes(id, jury, [true, true, false, false, false], [false, false, false, false, false], 2);
        vm.warp(vm.getBlockTimestamp() + 3 days);

        vm.expectEmit(address(claims));
        emit Claims.JuryRedrawn(id, 1);
        claims.resolve(id); // only 2 of 5 voted: below quorum

        assertEq(uint8(claims.getClaim(id).status), uint8(Claims.Status.Pending));
        assertEq(claims.openClaimOf(alice), id); // still open
        (uint8 yes, uint8 no,) = claims.getTally(id);
        assertEq(yes + no, 0); // tallies reset
        for (uint256 i; i < jury.length; i++) {
            assertEq(claims.activeAssignments(jury[i]), 0);
        }

        // The 3 no-shows were slashed $10 each, which made them ineligible. They top up.
        for (uint256 i = 2; i < 5; i++) {
            assertEq(claims.stakeOf(jury[i]), STAKE - 10e6);
            vm.prank(jury[i]);
            claims.topUpStake();
        }

        // A new jury is drawn for round 1 and can decide the claim.
        _nextBlock(keccak256("round 1 seed"));
        claims.selectJury(id);
        (address[] memory jury2,,,, uint32 round) = claims.getJury(id);
        assertEq(round, 1);
        _votes(id, jury2, [true, true, true, true, true], [false, false, false, false, false], 5);
        claims.resolve(id);
        assertEq(uint8(claims.getClaim(id).status), uint8(Claims.Status.Approved));

        // Round-0 ballots are kept for stage 5 rewards/penalties.
        assertTrue(claims.getBallot(id, 0, jury[0]).voted);
        assertFalse(claims.getBallot(id, 0, jury[4]).voted);
    }

    /// Penalty dodge: votes are going against the claimant during the reveal phase, so they
    /// try to withdraw before the denial (and its 50% safety penalty) lands.
    function test_RevertWhen_WithdrawingToDodgeDenial() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        for (uint256 i; i < 5; i++) {
            _commit(id, jury[i], false, false);
        }
        _reveal(id, jury[0], false, false);
        _reveal(id, jury[1], false, false);

        vm.prank(alice);
        vm.expectRevert(Claims.NotPending.selector);
        claims.withdrawClaim(id);
    }

    function test_RevertWhen_WithdrawingDecidedClaim() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        _votes(id, jury, [false, false, false, false, false], [false, false, false, false, false], 5);
        claims.resolve(id);
        vm.prank(alice);
        vm.expectRevert(Claims.NotPending.selector);
        claims.withdrawClaim(id);
    }

    // ------------------------ rewards & penalties ------------------------

    function _balances(address[] memory who) internal view returns (uint256[] memory b) {
        b = new uint256[](who.length);
        for (uint256 i; i < who.length; i++) {
            b[i] = usdc.balanceOf(who[i]);
        }
    }

    function test_UnanimousJuryEachGetsReward() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        _votes(id, jury, [true, true, true, true, true], [false, false, false, false, false], 5);
        uint256[] memory before = _balances(jury);
        claims.resolve(id);

        for (uint256 i; i < 5; i++) {
            assertEq(usdc.balanceOf(jury[i]), before[i] + 5e6); // $5 reward, nobody slashed
            assertEq(claims.stakeOf(jury[i]), STAKE);
        }
    }

    function test_MinorityIsSlashedAndMajoritySplitsIt() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        _votes(id, jury, [true, true, true, false, false], [false, false, false, false, false], 5);
        uint256[] memory before = _balances(jury);
        uint256 poolBefore = pool.poolBalance();
        claims.resolve(id);

        // 2 minority jurors lose $10 each = $20, split 3 ways = $6.666666 each (+ $5 reward).
        uint256 share = uint256(20e6) / 3;
        for (uint256 i; i < 3; i++) {
            assertEq(usdc.balanceOf(jury[i]), before[i] + 5e6 + share);
        }
        for (uint256 i = 3; i < 5; i++) {
            assertEq(usdc.balanceOf(jury[i]), before[i]); // stake reduced, wallet unchanged
            assertEq(claims.stakeOf(jury[i]), STAKE - 10e6);
        }
        // Pool paid 3 rewards and received the rounding dust. The claim itself is paid later,
        // with its weekly batch.
        uint256 dust = 20e6 - share * 3;
        assertEq(pool.poolBalance(), poolBefore - 3 * 5e6 + dust);
    }

    function test_NoShowIsSlashed() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        _votes(id, jury, [true, true, true, true, false], [false, false, false, false, false], 4);
        vm.warp(vm.getBlockTimestamp() + 3 days);
        uint256[] memory before = _balances(jury);
        claims.resolve(id);

        assertEq(claims.stakeOf(jury[4]), STAKE - 10e6);
        for (uint256 i; i < 4; i++) {
            assertEq(usdc.balanceOf(jury[i]), before[i] + 5e6 + 2.5e6); // $10 split 4 ways
        }
    }

    function test_FailedQuorumSlashesNoShowsIntoPoolAndRewardsNobody() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        _votes(id, jury, [true, false, false, false, false], [false, false, false, false, false], 2);
        vm.warp(vm.getBlockTimestamp() + 3 days);
        uint256[] memory before = _balances(jury);
        uint256 poolBefore = pool.poolBalance();
        claims.resolve(id);

        assertEq(claims.stakeOf(jury[0]), STAKE);
        assertEq(claims.stakeOf(jury[1]), STAKE);
        for (uint256 i; i < 5; i++) {
            assertEq(usdc.balanceOf(jury[i]), before[i]); // no rewards
        }
        assertEq(pool.poolBalance(), poolBefore + 30e6); // 3 no-shows x $10
    }

    function test_SlashedJurorIsSkippedUntilToppedUp() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        _votes(id, jury, [true, true, true, true, false], [false, false, false, false, false], 5);
        claims.resolve(id);
        address loser = jury[4];
        assertEq(claims.stakeOf(loser), STAKE - 10e6);

        vm.prank(loser);
        claims.topUpStake();
        assertEq(claims.stakeOf(loser), STAKE);

        vm.prank(loser);
        vm.expectRevert(Claims.StakeAlreadyFull.selector);
        claims.topUpStake();
    }

    function test_UnregisterReturnsReducedStake() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        _votes(id, jury, [true, true, true, true, false], [false, false, false, false, false], 5);
        claims.resolve(id);

        address loser = jury[4];
        uint256 before = usdc.balanceOf(loser);
        vm.prank(loser);
        claims.unregisterJuror();
        assertEq(usdc.balanceOf(loser), before + 40e6);
    }

    function test_RevertWhen_NonJurorTopsUp() public {
        vm.prank(members[1]);
        vm.expectRevert(Claims.NotJuror.selector);
        claims.topUpStake();
    }

    // --------------------------- claimant bond ---------------------------

    function test_BondIsTenPercentCappedAt500() public view {
        assertEq(claims.bondFor(2_500e6), 250e6);
        assertEq(claims.bondFor(5_000e6), 500e6);
        assertEq(claims.bondFor(18_000e6), 500e6); // capped
        assertEq(claims.bondFor(9), 0); // dust-size claims round to no bond
    }

    function testFuzz_BondNeverExceedsTenPercentOrCap(uint256 amount) public view {
        amount = bound(amount, 0, 1e18);
        uint256 bond = claims.bondFor(amount);
        assertLe(bond, amount / 10);
        assertLe(bond, 500e6);
    }

    function test_FilingTakesTheBond() public {
        uint256 before = usdc.balanceOf(alice);
        vm.expectEmit(address(claims));
        emit Claims.BondPosted(1, 250e6);
        uint256 id = _fileAliceClaim();
        assertEq(claims.getClaim(id).bond, 250e6);
        assertEq(usdc.balanceOf(alice), before - 250e6);
        assertEq(usdc.balanceOf(address(claims)), 250e6);
    }

    function test_RevertWhen_ClaimantCantPayBond() public {
        vm.prank(alice);
        usdc.approve(address(claims), 0);
        vm.prank(alice);
        vm.expectRevert(); // ERC20InsufficientAllowance
        claims.fileClaim(vm.getBlockTimestamp(), 2_500e6, CID);
    }

    function test_ApprovedClaimGetsBondBack() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        uint256 before = usdc.balanceOf(alice);
        _votes(id, jury, [true, true, true, true, true], [false, false, false, false, false], 5);
        vm.expectEmit(address(claims));
        emit Claims.BondReturned(id, 250e6);
        claims.resolve(id);
        assertEq(usdc.balanceOf(alice), before + 250e6);
        assertEq(claims.getClaim(id).bond, 0);
    }

    /// Fake caught: half the $250 bond is split among the deny-voters, half goes to the pool.
    function test_DeniedClaimBondGoesToDenyVotersAndPool() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        uint256 aliceBefore = usdc.balanceOf(alice);
        _votes(id, jury, [false, false, false, false, true], [false, false, false, false, false], 5);
        uint256[] memory before = _balances(jury);
        uint256 poolBefore = pool.poolBalance();

        vm.expectEmit(address(claims));
        emit Claims.BondForfeited(id, 125e6, 125e6);
        claims.resolve(id);

        // 4 deny-voters split $125 of bond + the lazy approver's $10 slash = $33.75 each, + $5.
        for (uint256 i; i < 4; i++) {
            assertEq(usdc.balanceOf(jury[i]), before[i] + 5e6 + 33.75e6);
        }
        assertEq(usdc.balanceOf(jury[4]), before[4]); // the approver gets nothing (and is slashed)
        assertEq(claims.stakeOf(jury[4]), STAKE - 10e6);
        assertEq(pool.poolBalance(), poolBefore - 4 * 5e6 + 125e6);
        assertEq(usdc.balanceOf(alice), aliceBefore); // bond not returned
    }

    /// Lazy approving pays less than catching a fake: the core reason for the bond.
    function test_CatchingAFakePaysMoreThanApprovingIt() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        _votes(id, jury, [false, false, false, true, true], [false, false, false, false, false], 5);
        uint256[] memory before = _balances(jury);
        claims.resolve(id);
        uint256 diligent = usdc.balanceOf(jury[0]) - before[0];
        uint256 lazy = usdc.balanceOf(jury[3]) - before[3];
        assertEq(lazy, 0);
        assertEq(diligent, 5e6 + uint256(125e6 + 20e6) / 3); // reward + share of bond and slashes
    }

    function test_RedrawKeepsTheBond() public {
        (uint256 id, address[] memory jury) = _claimInVoting();
        _votes(id, jury, [true, true, false, false, false], [false, false, false, false, false], 2);
        vm.warp(vm.getBlockTimestamp() + 3 days);
        claims.resolve(id); // below quorum: new jury
        assertEq(claims.getClaim(id).bond, 250e6);
    }

    function test_WithdrawingReturnsTheBond() public {
        _registerAll();
        uint256 before = usdc.balanceOf(alice);
        uint256 id = _fileAliceClaim();
        vm.prank(alice);
        claims.withdrawClaim(id);
        assertEq(usdc.balanceOf(alice), before);
        assertEq(claims.getClaim(id).bond, 0);
    }
}
