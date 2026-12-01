// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {Pool} from "./Pool.sol";

/// @title Mutua Claims
/// @notice Members file claims here after an accident. A claim records when the accident
///         happened, how much is requested, and an IPFS link to the evidence. Claims start
///         as Pending; stage 4 adds the member vote that approves or denies them.
contract Claims {
    /// @notice Claims must be filed within this long after the accident.
    uint256 public constant MAX_REPORT_DELAY = 30 days;

    enum Status {
        None, // claim id does not exist
        Pending, // filed, waiting for a decision
        Withdrawn // cancelled by the claimant before a decision
    }

    struct Claim {
        address claimant;
        bytes32 vinHash; // the car that was covered when the claim was filed
        uint64 accidentTime;
        uint64 filedAt;
        uint256 amount; // requested payout, in stablecoin units
        string evidenceCid; // IPFS content id of photos / police report
        Status status;
    }

    Pool public immutable pool;

    /// @notice Claim ids start at 1, so 0 can mean "no claim".
    uint256 public claimCount;
    mapping(uint256 => Claim) private claims;
    /// @notice The claimant's currently open claim (0 if none). One open claim at a time.
    mapping(address => uint256) public openClaimOf;

    event ClaimFiled(
        uint256 indexed claimId, address indexed claimant, uint64 accidentTime, uint256 amount, string evidenceCid
    );

    event ClaimWithdrawn(uint256 indexed claimId, address indexed claimant);

    error ZeroAddress();
    error NotMember();
    error AccidentInFuture();
    error ReportedTooLate();
    error NotCoveredAtAccident();
    error InvalidAmount();
    error MissingEvidence();
    error ClaimAlreadyOpen();
    error NotClaimant();
    error NotPending();

    constructor(Pool _pool) {
        if (address(_pool) == address(0)) revert ZeroAddress();
        pool = _pool;
    }

    /// @notice File a claim for an accident that happened while you were covered.
    /// @param accidentTime Unix timestamp of the accident (checked against coverage dates).
    /// @param amount Requested payout; must be > 0 and no more than the car's registered value.
    /// @param evidenceCid IPFS content id of the evidence bundle.
    /// @return claimId The new claim's id.
    function fileClaim(uint256 accidentTime, uint256 amount, string calldata evidenceCid)
        external
        returns (uint256 claimId)
    {
        Pool.Member memory m = pool.getMember(msg.sender);
        if (!m.active) revert NotMember();
        if (accidentTime > block.timestamp) revert AccidentInFuture();
        if (block.timestamp - accidentTime > MAX_REPORT_DELAY) revert ReportedTooLate();
        if (!pool.wasCoveredAt(msg.sender, accidentTime)) revert NotCoveredAtAccident();
        if (amount == 0 || amount > m.car.value) revert InvalidAmount();
        if (bytes(evidenceCid).length == 0) revert MissingEvidence();
        if (openClaimOf[msg.sender] != 0) revert ClaimAlreadyOpen();

        claimId = ++claimCount;
        claims[claimId] = Claim({
            claimant: msg.sender,
            vinHash: m.car.vinHash,
            accidentTime: SafeCast.toUint64(accidentTime),
            filedAt: SafeCast.toUint64(block.timestamp),
            amount: amount,
            evidenceCid: evidenceCid,
            status: Status.Pending
        });
        openClaimOf[msg.sender] = claimId;

        emit ClaimFiled(claimId, msg.sender, SafeCast.toUint64(accidentTime), amount, evidenceCid);
    }

    /// @notice Cancel your own pending claim (e.g. you entered the wrong amount).
    ///         Frees you to file a corrected claim, still within the 30-day window.
    function withdrawClaim(uint256 claimId) external {
        Claim storage c = claims[claimId];
        if (c.claimant != msg.sender) revert NotClaimant();
        if (c.status != Status.Pending) revert NotPending();

        c.status = Status.Withdrawn;
        delete openClaimOf[msg.sender];

        emit ClaimWithdrawn(claimId, msg.sender);
    }

    function getClaim(uint256 claimId) external view returns (Claim memory) {
        return claims[claimId];
    }
}
