// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {console} from "forge-std/console.sol";
import {MutuaScript} from "./MutuaScript.sol";

/// Creates the demo members: each gets a little ETH for gas and test mUSDC, joins with a car,
/// prepays coverage, and registers as a juror. Safe to re-run: existing members are skipped.
///
///   forge script script/Seed.s.sol --rpc-url base_sepolia --broadcast
contract Seed is MutuaScript {
    /// Each member uses ~1M gas over the whole demo (~0.00001 ETH at Base Sepolia's ~0.01 gwei),
    /// so this leaves a comfortable margin while fitting in a small faucet drip.
    uint256 internal constant GAS_MONEY = 0.000015 ether;
    uint256 internal constant TEST_DOLLARS = 5_000e6;
    uint256 internal constant EXTRA_MONTHS = 2; // 3 months of coverage in total

    function _car(uint32 i)
        internal
        pure
        returns (string memory make, string memory model, uint16 year, uint256 value)
    {
        if (i == 1) {
            return ("Honda", "Civic", 2019, 18_000e6);
        }
        if (i == 2) return ("Toyota", "Camry", 2021, 24_000e6);
        if (i == 3) return ("Ford", "F-150", 2020, 32_000e6);
        if (i == 4) return ("Tesla", "Model 3", 2022, 38_000e6);
        if (i == 5) return ("Hyundai", "Elantra", 2017, 11_000e6);
        if (i == 6) return ("Subaru", "Outback", 2018, 16_000e6);
        return ("Kia", "Soul", 2016, 9_000e6);
    }

    function run() external {
        Deployment memory d = _load();
        address[] memory members = new address[](MEMBERS);

        // 1. The deployer gives each member gas money and test dollars.
        vm.startBroadcast(_deployerKey());
        for (uint32 i = 1; i <= MEMBERS; i++) {
            address m = vm.addr(_memberKey(i));
            members[i - 1] = m;
            if (m.balance < GAS_MONEY / 2) payable(m).transfer(GAS_MONEY);
            if (d.usdc.balanceOf(m) < TEST_DOLLARS / 2) d.usdc.mint(m, TEST_DOLLARS);
        }
        vm.stopBroadcast();

        // 2. Each member joins, prepays, and stakes as a juror.
        for (uint32 i = 1; i <= MEMBERS; i++) {
            address m = members[i - 1];
            if (d.pool.getMember(m).active) {
                console.log("member %s already joined: %s", i, m);
                continue;
            }
            (string memory make, string memory model, uint16 year, uint256 value) = _car(i);
            vm.startBroadcast(_memberKey(i));
            d.usdc.approve(address(d.pool), type(uint256).max);
            d.usdc.approve(address(d.claims), type(uint256).max); // juror stake + claimant bond
            d.pool.join(keccak256(abi.encode("demo VIN", block.chainid, i)), make, model, year, value);
            d.pool.payPremium(EXTRA_MONTHS);
            d.claims.registerJuror();
            vm.stopBroadcast();
            console.log("member %s joined: %s", i, m);
        }

        vm.writeJson(vm.serializeAddress("members", "members", members), _path("-members"));
        console.log("Members saved to deployments/%s-members.json", block.chainid);
    }
}
