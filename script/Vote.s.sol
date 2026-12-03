// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {console} from "forge-std/console.sol";
import {Claims} from "../src/Claims.sol";
import {MutuaScript} from "./MutuaScript.sol";

/// Draws the jury for a claim, has each juror commit and then reveal a vote, and resolves it.
/// Revealing opens as soon as all 5 jurors have committed, so the whole vote fits in one run.
///
///   forge script script/Vote.s.sol --rpc-url base_sepolia --broadcast
/// Optional env: CLAIM_ID (default: latest claim), APPROVE (default true), AT_FAULT (default false).
///
/// The jury is drawn from the hash of the block after filing. Solidity can only read the last 256
/// block hashes (~8.5 minutes on Base), so run this within a few minutes of filing; if it's too
/// late the seed is moved forward and you simply run the script again.
contract Vote is MutuaScript {
    function run() external {
        Deployment memory d = _load();
        uint256 id = vm.envOr("CLAIM_ID", d.claims.claimCount());
        bool approve = vm.envOr("APPROVE", true);
        bool atFault = vm.envOr("AT_FAULT", false);

        if (d.claims.getClaim(id).status == Claims.Status.Pending) {
            vm.startBroadcast(_deployerKey()); // anyone may draw the jury
            d.claims.selectJury(id);
            vm.stopBroadcast();
            if (d.claims.getClaim(id).status != Claims.Status.Voting) {
                console.log("Jury seed expired and was moved forward: run this script again.");
                return;
            }
        }
        require(d.claims.getClaim(id).status == Claims.Status.Voting, "claim is not open for voting");

        (address[] memory jury,,,, uint32 round) = d.claims.getJury(id);
        for (uint256 i; i < jury.length; i++) {
            uint256 k = _keyOf(jury[i]);
            require(k != 0, "juror is not a demo member");
            bytes32 salt = keccak256(abi.encode("demo salt", id, round, jury[i]));
            vm.startBroadcast(k);
            d.claims.commitVote(id, d.claims.commitmentFor(id, round, jury[i], approve, atFault, salt));
            vm.stopBroadcast();
        }
        for (uint256 i; i < jury.length; i++) {
            bytes32 salt = keccak256(abi.encode("demo salt", id, round, jury[i]));
            vm.startBroadcast(_keyOf(jury[i]));
            d.claims.revealVote(id, approve, atFault, salt);
            vm.stopBroadcast();
        }

        vm.startBroadcast(_deployerKey());
        d.claims.resolve(id);
        vm.stopBroadcast();

        Claims.Claim memory c = d.claims.getClaim(id);
        console.log("Claim %s resolved: %s", id, c.status == Claims.Status.Approved ? "approved" : "denied");
        if (c.status == Claims.Status.Approved) {
            console.log(
                "Queued for payout batch %s, which can be settled at unix time %s",
                c.payoutBatch,
                d.claims.batchEnds(c.payoutBatch)
            );
        }
    }
}
