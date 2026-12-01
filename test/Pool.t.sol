// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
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
        pool = new Pool(IERC20(address(usdc)), PREMIUM);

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
        new Pool(IERC20(address(0)), PREMIUM);
    }

    function test_RevertWhen_ZeroPremium() public {
        vm.expectRevert(Pool.ZeroPremium.selector);
        new Pool(IERC20(address(usdc)), 0);
    }

    // ------------------------------ join -------------------------------

    function test_JoinRegistersCarAndPaysFirstMonth() public {
        _joinAlice();

        Pool.Member memory m = pool.getMember(alice);
        assertTrue(m.active);
        assertEq(m.joinedAt, block.timestamp);
        assertEq(m.paidUntil, block.timestamp + pool.PERIOD());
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
        emit Pool.PremiumPaid(alice, 1, PREMIUM, uint64(block.timestamp + pool.PERIOD()));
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
        vm.warp(block.timestamp + pool.PERIOD() - 1);
        assertTrue(pool.isCovered(alice));
        vm.warp(block.timestamp + 1);
        assertFalse(pool.isCovered(alice));
    }

    function test_NonMemberIsNotCovered() public view {
        assertFalse(pool.isCovered(bob));
    }
}
