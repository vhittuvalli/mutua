// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {console} from "forge-std/console.sol";
import {Pool} from "../src/Pool.sol";
import {MutuaScript} from "./MutuaScript.sol";

/// Demo member 1 files a claim for an accident a few minutes ago (posting the 10% bond).
///
///   forge script script/FileClaim.s.sol --rpc-url base_sepolia --broadcast
/// Optional env: CLAIM_AMOUNT (in mUSDC units, default $1,500), EVIDENCE_CID (IPFS CID).
contract FileClaim is MutuaScript {
    /// Placeholder evidence. The frontend (stage 9) will upload real photos to IPFS.
    string internal constant DEMO_CID = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";

    function run() external returns (uint256 claimId) {
        Deployment memory d = _load();
        uint256 key = _memberKey(1);
        Pool.Member memory m = d.pool.getMember(vm.addr(key));

        // A few minutes ago, but not before coverage started.
        uint256 accident = block.timestamp - 5 minutes;
        if (accident < m.coveredSince) accident = m.coveredSince;
        uint256 amount = vm.envOr("CLAIM_AMOUNT", uint256(1_500e6));

        vm.startBroadcast(key);
        claimId = d.claims.fileClaim(accident, amount, vm.envOr("EVIDENCE_CID", DEMO_CID));
        vm.stopBroadcast();

        console.log("Filed claim %s for %s mUSDC (units), bond %s", claimId, amount, d.claims.bondFor(amount));
        console.log("Next: wait a few seconds for a new block, then run script/Vote.s.sol");
    }
}
