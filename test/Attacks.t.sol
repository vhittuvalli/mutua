// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test, console} from "forge-std/Test.sol";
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
        pool = new Pool(IERC20(address(usdc)), PREMIUM, 0);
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

    // ------------------------------------------------------------------
    // Jury helpers
    // ------------------------------------------------------------------

    function _registerJurors(address[] memory who) internal {
        for (uint256 i; i < who.length; i++) {
            vm.prank(who[i]);
            claims.registerJuror();
        }
    }

    function _seatJury(uint256 id, bytes32 seed) internal returns (address[] memory jury) {
        vm.roll(vm.getBlockNumber() + 1);
        vm.setBlockhash(vm.getBlockNumber(), seed);
        vm.roll(vm.getBlockNumber() + 1);
        claims.selectJury(id);
        (jury,,,,) = claims.getJury(id);
    }

    function _voteAll(uint256 id, address[] memory jury, bool approve) internal {
        for (uint256 i; i < jury.length; i++) {
            // Compute first: vm.prank applies to the very next call, which must be commitVote.
            bytes32 commitment = claims.commitmentFor(id, 0, jury[i], approve, false, bytes32(i));
            vm.prank(jury[i]);
            claims.commitVote(id, commitment);
        }
        for (uint256 i; i < jury.length; i++) {
            vm.prank(jury[i]);
            claims.revealVote(id, approve, false, bytes32(i));
        }
    }

    // ------------------------------------------------------------------
    // Vote copying / bribery
    // ------------------------------------------------------------------

    /// Mallory is on a jury and wants to copy an honest juror's sealed vote without reading the
    /// evidence. She copies their commitment hash, then tries to reveal the vote she guesses
    /// they made. It fails: the hash includes the juror's address, so it only opens for them.
    function test_Attack_CopyAnotherJurorsCommitment() public {
        vm.prank(mallory);
        pool.join(keccak256("mallory car"), "Kia", "Rio", 2021, CAR_VALUE);
        _registerJurors(honest);
        address[] memory m = new address[](1);
        m[0] = mallory;
        _registerJurors(m);

        vm.prank(honest[0]);
        uint256 id = claims.fileClaim(vm.getBlockTimestamp(), 1_000e6, "cid");

        // Try seeds until Mallory is seated (selection is deterministic per seed).
        address[] memory jury;
        bool seated;
        for (uint256 s = 0; s < 50 && !seated; s++) {
            uint256 snap = vm.snapshotState();
            jury = _seatJury(id, keccak256(abi.encode(s)));
            for (uint256 i; i < jury.length; i++) {
                if (jury[i] == mallory) seated = true;
            }
            if (!seated) vm.revertToState(snap);
        }
        assertTrue(seated, "mallory never seated");
        address victim = jury[0] == mallory ? jury[1] : jury[0];

        bytes32 salt = bytes32("victim secret");
        bytes32 victimCommit = claims.commitmentFor(id, 0, victim, true, false, salt);
        vm.prank(victim);
        claims.commitVote(id, victimCommit);

        vm.prank(mallory);
        claims.commitVote(id, victimCommit); // identical hash
        vm.warp(vm.getBlockTimestamp() + 2 days);

        vm.prank(mallory);
        vm.expectRevert(Claims.WrongReveal.selector);
        claims.revealVote(id, true, false, salt); // even with the right vote AND salt
    }

    // ------------------------------------------------------------------
    // Double dipping
    // ------------------------------------------------------------------

    /// Mallory insures her car, then tries to insure the same car from a second wallet so she
    /// can claim the same crash twice.
    function test_Attack_InsureSameCarTwice() public {
        address mallory2 = makeAddr("mallory2");
        _fund(mallory2);
        vm.prank(mallory);
        pool.join(keccak256("VIN-123"), "Kia", "Rio", 2021, CAR_VALUE);

        vm.prank(mallory2);
        vm.expectRevert(Pool.CarAlreadyRegistered.selector);
        pool.join(keccak256("VIN-123"), "Kia", "Rio", 2021, CAR_VALUE);
    }

    /// Mallory files two claims for one crash from the same wallet.
    function test_Attack_TwoClaimsForOneCrash() public {
        vm.prank(mallory);
        pool.join(keccak256("VIN-123"), "Kia", "Rio", 2021, CAR_VALUE);
        vm.startPrank(mallory);
        claims.fileClaim(vm.getBlockTimestamp(), 1_000e6, "cid");
        vm.expectRevert(Claims.ClaimAlreadyOpen.selector);
        claims.fileClaim(vm.getBlockTimestamp(), 1_000e6, "cid");
        vm.stopPrank();
    }

    // ------------------------------------------------------------------
    // Draining the pool
    // ------------------------------------------------------------------

    /// Even if a run of maximum-size claims is approved (one per week), each one can take at most
    /// 25% of what is left, so the pool shrinks geometrically instead of emptying.
    function test_Attack_RunOfMaxClaimsCantEmptyPool() public {
        usdc.mint(address(pool), 100_000e6); // a well-funded pool
        _registerJurors(honest);

        for (uint256 c; c < 4; c++) {
            uint256 before = pool.availableBalance();
            vm.prank(honest[c]);
            uint256 id = claims.fileClaim(vm.getBlockTimestamp(), CAR_VALUE, "cid");
            address[] memory jury = _seatJury(id, keccak256(abi.encode("drain", c)));
            _voteAll(id, jury, true);
            claims.resolve(id);
            uint256 batch = claims.getClaim(id).payoutBatch;
            vm.warp(claims.batchEnds(batch));
            claims.settleBatch(batch);

            uint256 paid = claims.getClaim(id).paidAmount;
            assertGt(paid, 0);
            assertLe(paid, before / 4, "one claim took more than 25%");
        }
        // 4 max claims in a row still leave at least 0.75^4 = ~31% of the pool.
        assertGt(pool.availableBalance(), (100_000e6 + 1_000e6) * 31 / 100);
    }

    // ------------------------------------------------------------------
    // Admin abuse
    // ------------------------------------------------------------------

    /// The deployer (owner) tries to take the pool's money.
    function test_Attack_OwnerCantTakeFunds() public {
        // No direct payout: only the Claims contract may move money.
        vm.expectRevert(Pool.OnlyClaims.selector);
        pool.payClaim(address(this), 1);
        vm.expectRevert(Pool.OnlyClaims.selector);
        pool.payReward(address(this), 1);

        // Can't swap in a malicious Claims contract that pays them.
        vm.expectRevert(Pool.ClaimsAlreadySet.selector);
        pool.setClaimsContract(address(this));

        // Can't fake claim outcomes to wreck someone's refund.
        vm.expectRevert(Pool.OnlyClaims.selector);
        pool.recordClaimOutcome(honest[0], false, true, 0);
    }

    // ------------------------------------------------------------------
    // Fraud ring
    // ------------------------------------------------------------------

    /// Mallory and 4 friends (a ring of 5) register as jurors alongside 10 honest jurors, then
    /// Mallory files a fake claim. The ring wins if 3+ of the 5 seats go to friends. Mallory
    /// herself is excluded from her own jury, so 4 friends compete for seats among 14 eligible.
    /// Exact chance (hypergeometric): [C(4,3)C(10,2) + C(4,4)C(10,1)] / C(14,5) = 190/2002 = 9.5%.
    function test_Attack_FraudRingCaptureRate() public {
        address[] memory ring = new address[](5);
        ring[0] = mallory;
        for (uint256 i = 1; i < 5; i++) {
            ring[i] = makeAddr(string.concat("friend", vm.toString(i)));
            _fund(ring[i]);
        }
        for (uint256 i; i < 5; i++) {
            vm.prank(ring[i]);
            pool.join(keccak256(abi.encode("ring car", i)), "Kia", "Rio", 2021, CAR_VALUE);
        }
        _registerJurors(honest);
        _registerJurors(ring);

        vm.prank(mallory);
        uint256 id = claims.fileClaim(vm.getBlockTimestamp(), 5_000e6, "fake");

        uint256 trials = 400;
        uint256 captured;
        for (uint256 t; t < trials; t++) {
            uint256 snap = vm.snapshotState();
            address[] memory jury = _seatJury(id, keccak256(abi.encode("trial", t)));
            uint256 friends;
            for (uint256 i; i < jury.length; i++) {
                for (uint256 r = 1; r < 5; r++) {
                    if (jury[i] == ring[r]) friends++;
                }
            }
            if (friends >= 3) captured++;
            vm.revertToState(snap);
        }

        uint256 ratePct = captured * 100 / trials;
        console.log("Ring of 5 among 15 jurors captured the jury in %s / %s trials", captured, trials);
        // Expected ~9.5%. Wide bounds: this checks the selection is fair, not a precise estimate.
        assertGe(ratePct, 5);
        assertLe(ratePct, 15);
    }
}
