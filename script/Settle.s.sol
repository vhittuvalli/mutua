// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {console} from "forge-std/console.sol";
import {Claims} from "../src/Claims.sol";
import {MutuaScript} from "./MutuaScript.sol";

/// Pays an approved claim's weekly batch once the week is over.
///
///   forge script script/Settle.s.sol --rpc-url base_sepolia --broadcast
/// Optional env: CLAIM_ID (default: latest claim).
contract Settle is MutuaScript {
    function run() external {
        Deployment memory d = _load();
        uint256 id = vm.envOr("CLAIM_ID", d.claims.claimCount());
        Claims.Claim memory c = d.claims.getClaim(id);
        require(c.status == Claims.Status.Approved, "claim is not waiting for payout");

        uint256 ends = d.claims.batchEnds(c.payoutBatch);
        if (block.timestamp < ends) {
            console.log(
                "Batch %s is still open for %s more hours.", c.payoutBatch, (ends - block.timestamp) / 1 hours + 1
            );
            return;
        }

        vm.startBroadcast(_deployerKey()); // anyone may settle
        d.claims.settleBatch(c.payoutBatch);
        vm.stopBroadcast();
        console.log("Claim %s paid %s of %s mUSDC (units)", id, d.claims.getClaim(id).paidAmount, c.amount);
    }
}
