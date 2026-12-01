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
        pool = new Pool(IERC20(address(usdc)), PREMIUM);
        claims = new Claims(pool);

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

        (address[] memory jury,, uint64 votingEnds,) = claims.getJury(id);
        assertEq(jury.length, 5);
        assertEq(votingEnds, vm.getBlockTimestamp() + 3 days);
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
        (address[] memory juryA,,,) = claims.getJury(id);

        vm.revertToState(snap);
        id = _fileAliceClaim();
        _nextBlock(keccak256("seed B"));
        claims.selectJury(id);
        (address[] memory juryB,,,) = claims.getJury(id);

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
        (address[] memory jury, uint64 seedBlock,,) = claims.getJury(id);
        assertEq(jury.length, 0);
        assertEq(seedBlock, vm.getBlockNumber());
        assertEq(uint8(claims.getClaim(id).status), uint8(Claims.Status.Pending));

        _nextBlock(keccak256("fresh seed"));
        claims.selectJury(id);
        (jury,,,) = claims.getJury(id);
        assertEq(jury.length, 5);
    }

    function test_RevertWhen_UnregisteringWhileOnJury() public {
        _registerAll();
        uint256 id = _fileAliceClaim();
        _nextBlock(keccak256("seed"));
        claims.selectJury(id);
        (address[] memory jury,,,) = claims.getJury(id);

        vm.prank(jury[0]);
        vm.expectRevert(Claims.JurorBusy.selector);
        claims.unregisterJuror();
    }
}
