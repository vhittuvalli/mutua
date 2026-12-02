// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {Pool} from "./Pool.sol";

/// @title Mutua Claims
/// @notice Members file claims here after an accident. A claim records when the accident
///         happened, how much is requested, and an IPFS link to the evidence. A randomly drawn
///         jury of staked members votes on it, and approved claims are paid in weekly batches.
contract Claims {
    using SafeERC20 for IERC20;

    /// @notice Claims must be filed within this long after the accident.
    uint256 public constant MAX_REPORT_DELAY = 30 days;
    /// @notice Deposit a member locks up to be eligible for jury duty. It is returned when
    ///         they stop being a juror, minus any penalties.
    uint256 public constant JUROR_STAKE = 50e6; // $50
    /// @notice Taken from a juror's stake for voting against the majority or not voting.
    uint256 public constant SLASH_AMOUNT = 10e6; // $10 (20% of the stake)
    /// @notice Paid by the pool to each juror who voted with the majority.
    uint256 public constant JUROR_REWARD = 5e6; // $5
    /// @notice Jurors per claim. Odd, so a full jury can't tie.
    uint256 public constant JURY_SIZE = 5;
    /// @notice Commit phase: jurors submit a sealed (hashed) vote.
    uint256 public constant COMMIT_PERIOD = 2 days;
    /// @notice Reveal phase: jurors open their sealed votes.
    uint256 public constant REVEAL_PERIOD = 1 days;
    /// @notice Minimum votes for a decision to count (a majority of the jury).
    uint256 public constant QUORUM = 3;
    /// @notice Approved claims are paid in weekly batches. Everyone approved in the same week
    ///         shares the pool fairly (see `Pool.quoteBatch`), instead of first-come-first-served.
    uint256 public constant PAYOUT_BATCH = 7 days;
    /// @notice Claimant bond: a deposit of 10% of the claim, at most $1,000, paid when filing.
    ///         Returned if the claim is approved (or withdrawn before a jury is seated). If the
    ///         majority denies it, it is split among the jurors who voted deny.
    /// @dev Without it, voting "approve" on everything without reading the evidence pays better
    ///      than diligence (~95% of claims are genuine, so it matches the majority almost always).
    ///      The bond rewards catching fakes, which lazy approvers never do. Experiment 3: with this
    ///      bond a diligent juror earns ~$3.50 more per claim than a lazy one. A $500 cap with half
    ///      going to the pool was tested too, and lazy approving still won.
    uint256 public constant BOND_BPS = 1_000; // 10%
    uint256 public constant MAX_BOND = 1_000e6; // $1,000
    /// @notice Share of a forfeited bond paid to the deny-voters; the rest goes to the pool.
    uint256 public constant BOND_TO_JURORS_BPS = 10_000; // 100%

    enum Status {
        None, // claim id does not exist
        Pending, // filed, waiting for a jury to be selected
        Voting, // jury selected, votes being committed / revealed
        Approved, // jury approved the claim; waiting for its weekly payout batch
        Denied, // jury rejected the claim
        Withdrawn, // cancelled by the claimant before a jury was seated
        Paid // approved and paid (possibly less than requested, see `paidAmount`)
    }

    struct Claim {
        address claimant;
        bytes32 vinHash; // the car that was covered when the claim was filed
        uint64 accidentTime;
        uint64 filedAt;
        uint256 amount; // requested payout, in stablecoin units
        string evidenceCid; // IPFS content id of photos / police report
        Status status;
        bool claimantAtFault; // jury's verdict on fault; feeds the safety score
        uint256 paidAmount; // what the pool actually paid (may be capped below `amount`)
        uint256 payoutBatch; // the week whose batch pays this claim (set when approved)
        uint256 bond; // deposit held while the claim is open (see BOND_BPS)
    }

    /// @notice Jury state for one claim.
    struct Jury {
        uint64 seedBlock; // block whose hash picks the jurors (a block after filing)
        uint64 commitEnds;
        uint64 revealEnds;
        uint32 round; // increments if a jury has to be re-drawn
        uint8 commits; // sealed votes received this round
        uint8 approveVotes;
        uint8 denyVotes;
        uint8 faultVotes; // votes saying the claimant caused the accident
    }

    /// @dev Result of settling a jury round, paid out by `_payJurors`.
    struct Settlement {
        address[] winners;
        uint256 share; // slashed money (+ bond share, on a denial) each winner receives
        uint256 leftover; // rounding dust (or everything, if no winners): returned to the pool
    }

    /// @notice One juror's vote on one claim.
    struct Ballot {
        bytes32 commitment; // sealed vote: hash of (vote + secret salt), see `commitmentFor`
        bool voted; // true once the vote has been revealed (only revealed votes count)
        bool approve;
        bool claimantAtFault;
    }

    Pool public immutable pool;
    IERC20 public immutable stablecoin;
    /// @notice Batch 0 starts when the pool started; batch k covers week k after that.
    uint64 public immutable startTime;

    /// @notice Claim ids start at 1, so 0 can mean "no claim".
    uint256 public claimCount;
    mapping(uint256 => Claim) private claims;
    mapping(uint256 => Jury) private juries;
    /// @dev claimId => round => jurors. Kept per round so stage 5 can reward/slash every juror.
    mapping(uint256 => mapping(uint32 => address[])) private juryMembers;
    /// @dev claimId => round => juror => ballot.
    mapping(uint256 => mapping(uint32 => mapping(address => Ballot))) private ballots;
    /// @notice The claimant's currently open claim (0 if none). One open claim at a time.
    mapping(address => uint256) public openClaimOf;
    /// @notice When each member last withdrew a claim. New claims must be for later accidents.
    mapping(address => uint64) public lastWithdrawalAt;

    /// @dev batch => approved claims waiting to be paid in it.
    mapping(uint256 => uint256[]) private batchClaims;
    mapping(uint256 => bool) public batchSettled;

    /// @notice Everyone currently staked as a juror (unordered).
    address[] private jurors;
    /// @dev 1-based position in `jurors` (0 = not a juror), for O(1) removal.
    mapping(address => uint256) private jurorIndex;
    /// @notice Number of open juries a juror currently sits on. Must be 0 to unstake.
    mapping(address => uint256) public activeAssignments;
    /// @notice Each juror's remaining stake. Must be a full JUROR_STAKE to be picked.
    mapping(address => uint256) public stakeOf;

    event ClaimFiled(
        uint256 indexed claimId, address indexed claimant, uint64 accidentTime, uint256 amount, string evidenceCid
    );

    event ClaimWithdrawn(uint256 indexed claimId, address indexed claimant);
    event JurorRegistered(address indexed juror);
    event JurySelected(uint256 indexed claimId, uint32 round, address[] jury, uint64 commitEnds, uint64 revealEnds);
    event VoteCommitted(uint256 indexed claimId, address indexed juror);
    event JurySeedExpired(uint256 indexed claimId, uint64 newSeedBlock);
    event StakeToppedUp(address indexed juror, uint256 amount);
    event JurorSlashed(uint256 indexed claimId, address indexed juror, uint256 amount);
    event JurorsSettled(uint256 indexed claimId, uint32 round, uint256 winners, uint256 slashed);
    event JuryRedrawn(uint256 indexed claimId, uint32 newRound);
    event VoteCast(uint256 indexed claimId, address indexed juror, bool approve, bool claimantAtFault);
    event ClaimResolved(
        uint256 indexed claimId, bool approved, bool claimantAtFault, uint8 approveVotes, uint8 denyVotes
    );
    event JurorUnregistered(address indexed juror);
    event ClaimQueued(uint256 indexed claimId, uint256 indexed batch);
    event BondPosted(uint256 indexed claimId, uint256 amount);
    event BondReturned(uint256 indexed claimId, uint256 amount);
    event BondForfeited(uint256 indexed claimId, uint256 toJurors, uint256 toPool);
    event ClaimPaid(uint256 indexed claimId, uint256 requested, uint256 paid);
    event BatchSettled(uint256 indexed batch, uint256 claims, uint256 requested, uint256 paid);

    error ZeroAddress();
    error NotMember();
    error AccidentInFuture();
    error ReportedTooLate();
    error NotCoveredAtAccident();
    error InvalidAmount();
    error MissingEvidence();
    error ClaimAlreadyOpen();
    error NotClaimant();
    error AccidentAlreadyWithdrawn();
    error NotPending();
    error NotCovered();
    error AlreadyJuror();
    error NotJuror();
    error JurorBusy();
    error StakeAlreadyFull();
    error SeedNotReady();
    error NotEnoughJurors();
    error NotVoting();
    error CommitClosed();
    error RevealNotOpen();
    error RevealClosed();
    error EmptyCommitment();
    error AlreadyCommitted();
    error NotCommitted();
    error WrongReveal();
    error VotingStillOpen();
    error NotOnJury();
    error AlreadyVoted();
    error BatchStillOpen();
    error BatchAlreadySettled();
    error EmptyBatch();

    constructor(Pool _pool) {
        if (address(_pool) == address(0)) revert ZeroAddress();
        pool = _pool;
        stablecoin = _pool.stablecoin();
        startTime = _pool.startTime();
    }

    // ------------------------------------------------------------------
    // Jurors
    // ------------------------------------------------------------------

    /// @notice Stake JUROR_STAKE to become eligible for random jury selection.
    /// @dev Only covered members can be jurors: they have money in the pool, so they have a
    ///      reason to reject fraud. Caller must `approve` this contract for JUROR_STAKE.
    function registerJuror() external {
        if (!pool.isCovered(msg.sender)) revert NotCovered();
        if (jurorIndex[msg.sender] != 0) revert AlreadyJuror();

        jurors.push(msg.sender);
        jurorIndex[msg.sender] = jurors.length;
        stakeOf[msg.sender] = JUROR_STAKE;

        emit JurorRegistered(msg.sender);
        stablecoin.safeTransferFrom(msg.sender, address(this), JUROR_STAKE);
    }

    /// @notice Stop being a juror and get the remaining stake back. Not allowed while
    ///         sitting on a jury.
    function unregisterJuror() external {
        uint256 idx = jurorIndex[msg.sender];
        if (idx == 0) revert NotJuror();
        if (activeAssignments[msg.sender] != 0) revert JurorBusy();

        // Swap-and-pop: move the last juror into this slot, then shrink the array.
        address last = jurors[jurors.length - 1];
        jurors[idx - 1] = last;
        jurorIndex[last] = idx;
        jurors.pop();
        delete jurorIndex[msg.sender];
        uint256 refund = stakeOf[msg.sender];
        delete stakeOf[msg.sender];

        emit JurorUnregistered(msg.sender);
        stablecoin.safeTransfer(msg.sender, refund);
    }

    /// @notice Refill a stake that was reduced by penalties, to become eligible again.
    function topUpStake() external {
        if (!isJuror(msg.sender)) revert NotJuror();
        uint256 missing = JUROR_STAKE - stakeOf[msg.sender];
        if (missing == 0) revert StakeAlreadyFull();
        stakeOf[msg.sender] = JUROR_STAKE;
        emit StakeToppedUp(msg.sender, missing);
        stablecoin.safeTransferFrom(msg.sender, address(this), missing);
    }

    function isJuror(address account) public view returns (bool) {
        return jurorIndex[account] != 0;
    }

    function jurorCount() external view returns (uint256) {
        return jurors.length;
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
        if (lastWithdrawalAt[msg.sender] != 0 && accidentTime <= lastWithdrawalAt[msg.sender]) {
            revert AccidentAlreadyWithdrawn();
        }

        uint256 bond = bondFor(amount);
        claimId = ++claimCount;
        claims[claimId] = Claim({
            claimant: msg.sender,
            vinHash: m.car.vinHash,
            accidentTime: SafeCast.toUint64(accidentTime),
            filedAt: SafeCast.toUint64(block.timestamp),
            amount: amount,
            evidenceCid: evidenceCid,
            status: Status.Pending,
            claimantAtFault: false,
            paidAmount: 0,
            payoutBatch: 0,
            bond: bond
        });
        openClaimOf[msg.sender] = claimId;
        // Jurors are picked from the hash of a *later* block, which nobody knows yet.
        juries[claimId].seedBlock = SafeCast.toUint64(block.number);

        emit ClaimFiled(claimId, msg.sender, SafeCast.toUint64(accidentTime), amount, evidenceCid);
        emit BondPosted(claimId, bond);
        stablecoin.safeTransferFrom(msg.sender, address(this), bond);
    }

    /// @notice The bond required to file a claim for `amount`: BOND_BPS, capped at MAX_BOND.
    function bondFor(uint256 amount) public pure returns (uint256) {
        uint256 bond = amount * BOND_BPS / 10_000;
        return bond < MAX_BOND ? bond : MAX_BOND;
    }

    /// @notice Randomly pick JURY_SIZE jurors for a pending claim. Anyone can call this
    ///         (the claimant, a juror, or the frontend) once the block after filing exists.
    /// @dev Randomness comes from `blockhash(seedBlock + 1)`. It is fixed the moment that block
    ///      is mined, so neither the claimant nor the caller can re-roll the jury by choosing
    ///      when to call. A block producer could in theory bias it; Chainlink VRF would fix that
    ///      for a real deployment. Solidity can only read the last 256 block hashes, so if
    ///      nobody calls in time the seed is moved forward and selection must be called again.
    function selectJury(uint256 claimId) external {
        Claim storage c = claims[claimId];
        if (c.status != Status.Pending) revert NotPending();
        Jury storage j = juries[claimId];

        uint256 randomBlock = uint256(j.seedBlock) + 1;
        if (block.number <= randomBlock) revert SeedNotReady();
        bytes32 hash = blockhash(randomBlock);
        if (hash == bytes32(0)) {
            // Older than 256 blocks: hash no longer readable. Re-anchor to the current block.
            j.seedBlock = SafeCast.toUint64(block.number);
            emit JurySeedExpired(claimId, j.seedBlock);
            return;
        }

        uint256 seed = uint256(keccak256(abi.encode(hash, claimId, j.round)));
        address[] memory picked = _drawJurors(seed, c.claimant);

        for (uint256 i; i < picked.length; i++) {
            juryMembers[claimId][j.round].push(picked[i]);
            activeAssignments[picked[i]]++;
        }
        j.commitEnds = SafeCast.toUint64(block.timestamp + COMMIT_PERIOD);
        j.revealEnds = SafeCast.toUint64(block.timestamp + COMMIT_PERIOD + REVEAL_PERIOD);
        c.status = Status.Voting;

        emit JurySelected(claimId, j.round, picked, j.commitEnds, j.revealEnds);
    }

    /// @dev Partial Fisher-Yates shuffle over a copy of the juror list: each draw picks a
    ///      random remaining candidate and removes it, so nobody is picked twice. The claimant
    ///      anyone whose coverage has lapsed, and anyone with a reduced stake are skipped.
    ///      Cost grows with the number of jurors; fine for a testnet pool, a large pool would
    ///      want sortition (e.g. a sum tree) instead.
    function _drawJurors(uint256 seed, address claimant) internal view returns (address[] memory picked) {
        address[] memory candidates = jurors;
        uint256 remaining = candidates.length;
        picked = new address[](JURY_SIZE);
        uint256 count = 0;

        while (count < JURY_SIZE && remaining > 0) {
            uint256 i = seed % remaining;
            seed = uint256(keccak256(abi.encode(seed)));

            address candidate = candidates[i];
            candidates[i] = candidates[remaining - 1];
            remaining--;

            // External call in a loop is safe here: `pool` is our own immutable contract.
            if (candidate == claimant || stakeOf[candidate] < JUROR_STAKE || !pool.isCovered(candidate)) continue;
            picked[count++] = candidate;
        }
        if (count < JURY_SIZE) revert NotEnoughJurors();
    }

    // ------------------------------------------------------------------
    // Voting
    // ------------------------------------------------------------------

    /// @notice Step 1 of voting: submit your vote *sealed*, as a hash. Nobody (including other
    ///         jurors) can tell how you voted, so there is nothing to copy and no way for a
    ///         briber to check you kept your side of the deal.
    /// @param commitment `commitmentFor(claimId, round, you, approve, claimantAtFault, salt)`,
    ///        computed off-chain. Keep `salt` (a random secret) safe: you need it to reveal.
    function commitVote(uint256 claimId, bytes32 commitment) external {
        if (claims[claimId].status != Status.Voting) revert NotVoting();
        Jury storage j = juries[claimId];
        if (block.timestamp >= j.commitEnds) revert CommitClosed();
        if (!_isOnJury(claimId, j.round, msg.sender)) revert NotOnJury();
        if (commitment == bytes32(0)) revert EmptyCommitment();
        Ballot storage b = ballots[claimId][j.round][msg.sender];
        if (b.commitment != bytes32(0)) revert AlreadyCommitted();

        b.commitment = commitment;
        j.commits++;
        emit VoteCommitted(claimId, msg.sender);
    }

    /// @notice Step 2 of voting: open your sealed vote. Allowed once the commit phase is over,
    ///         or as soon as every juror has committed (nothing left to hide from).
    /// @param approve True if the claim is genuine and should be paid.
    /// @param claimantAtFault True if the claimant caused the accident. Asked separately from
    ///        `approve`: an at-fault driver can still have a genuine claim, but fault lowers
    ///        their safety score.
    /// @param salt The secret used when committing.
    function revealVote(uint256 claimId, bool approve, bool claimantAtFault, bytes32 salt) external {
        if (claims[claimId].status != Status.Voting) revert NotVoting();
        Jury storage j = juries[claimId];
        if (block.timestamp < j.commitEnds && j.commits < JURY_SIZE) revert RevealNotOpen();
        if (block.timestamp >= j.revealEnds) revert RevealClosed();
        Ballot storage b = ballots[claimId][j.round][msg.sender];
        if (b.commitment == bytes32(0)) revert NotCommitted();
        if (b.voted) revert AlreadyVoted();
        if (commitmentFor(claimId, j.round, msg.sender, approve, claimantAtFault, salt) != b.commitment) {
            revert WrongReveal();
        }

        b.voted = true;
        b.approve = approve;
        b.claimantAtFault = claimantAtFault;
        if (approve) j.approveVotes++;
        else j.denyVotes++;
        if (claimantAtFault) j.faultVotes++;

        emit VoteCast(claimId, msg.sender, approve, claimantAtFault);
    }

    /// @notice The sealed-vote hash. It includes the claim, round and juror, so a commitment
    ///         can't be copied from another juror or reused on another claim.
    function commitmentFor(
        uint256 claimId,
        uint32 round,
        address juror,
        bool approve,
        bool claimantAtFault,
        bytes32 salt
    ) public pure returns (bytes32) {
        return keccak256(abi.encode(claimId, round, juror, approve, claimantAtFault, salt));
    }

    /// @notice Close voting and record the verdict. Anyone can call it once every juror has
    ///         revealed, or once the reveal phase is over. Committed-but-unrevealed votes don't
    ///         count (and are slashed like no-shows).
    /// @dev If fewer than QUORUM jurors voted, the claim goes back to Pending for a new jury.
    ///      Majority of votes cast decides. A tie (possible only if a juror didn't vote) is a
    ///      denial: the claimant has to convince a majority.
    function resolve(uint256 claimId) external {
        Claim storage c = claims[claimId];
        if (c.status != Status.Voting) revert NotVoting();
        Jury storage j = juries[claimId];
        uint256 votesCast = uint256(j.approveVotes) + j.denyVotes;
        if (votesCast < JURY_SIZE && block.timestamp < j.revealEnds) revert VotingStillOpen();

        _releaseJury(claimId, j.round);

        if (votesCast < QUORUM) {
            // Too few jurors showed up to trust the result. Draw a fresh jury rather than
            // punishing the claimant for absent jurors. The no-shows are slashed.
            Settlement memory noShows = _settleJurors(claimId, j.round, false, false, 0);
            j.round++;
            j.approveVotes = 0;
            j.denyVotes = 0;
            j.faultVotes = 0;
            j.commitEnds = 0;
            j.revealEnds = 0;
            j.commits = 0;
            j.seedBlock = SafeCast.toUint64(block.number);
            c.status = Status.Pending;
            emit JuryRedrawn(claimId, j.round);
            _payJurors(noShows); // interactions last
            return;
        }

        bool approved = j.approveVotes > j.denyVotes;
        c.status = approved ? Status.Approved : Status.Denied;
        c.claimantAtFault = uint256(j.faultVotes) * 2 > votesCast;
        delete openClaimOf[c.claimant];

        emit ClaimResolved(claimId, approved, c.claimantAtFault, j.approveVotes, j.denyVotes);

        // Approved: the bond goes back to the claimant. Denied: BOND_TO_JURORS_BPS of it to the
        // deny-voters (added to their settlement), any rest to the pool (with slashing leftovers).
        uint256 bond = c.bond;
        c.bond = 0;
        uint256 bondToJurors = approved ? 0 : bond * BOND_TO_JURORS_BPS / 10_000;
        Settlement memory settlement = _settleJurors(claimId, j.round, true, approved, bondToJurors);
        if (approved) {
            emit BondReturned(claimId, bond);
        } else {
            settlement.leftover += bond - bondToJurors;
            emit BondForfeited(claimId, bondToJurors, bond - bondToJurors);
        }

        if (approved) {
            // Not paid yet: queued for this week's batch. The safety penalty depends on the
            // amount paid, so it is recorded when the batch is settled.
            uint256 batch = batchAt(block.timestamp);
            c.payoutBatch = batch;
            batchClaims[batch].push(claimId);
            emit ClaimQueued(claimId, batch);
        }

        // Interactions last: every record and log above is final before any money moves.
        if (approved) {
            if (bond > 0) stablecoin.safeTransfer(c.claimant, bond);
        } else {
            pool.recordClaimOutcome(c.claimant, false, c.claimantAtFault, 0);
        }
        _payJurors(settlement);
    }

    // ------------------------------------------------------------------
    // Payouts
    // ------------------------------------------------------------------

    /// @notice Pay every claim approved during week `batch`. Anyone can call once the week is
    ///         over. Each claim gets its share from `Pool.quoteBatch`: capped at 25% of the pool,
    ///         and if the batch asks for more than the pool has, everyone gets the same percentage.
    /// @dev Waiting for the week to end is what makes it fair: a claim resolved on Monday and one
    ///      resolved on Friday of a hailstorm week are treated the same. Gas grows with the number
    ///      of claims in the batch (~100k each); a very large pool would settle in chunks.
    function settleBatch(uint256 batch) external {
        if (block.timestamp < batchEnds(batch)) revert BatchStillOpen();
        if (batchSettled[batch]) revert BatchAlreadySettled();
        uint256[] storage ids = batchClaims[batch];
        uint256 n = ids.length;
        if (n == 0) revert EmptyBatch();
        batchSettled[batch] = true;

        uint256[] memory requested = new uint256[](n);
        uint256 totalRequested = 0;
        for (uint256 i; i < n; i++) {
            requested[i] = claims[ids[i]].amount;
            totalRequested += requested[i];
        }
        uint256[] memory paid = pool.quoteBatch(requested);

        uint256 totalPaid = 0;
        for (uint256 i; i < n; i++) {
            Claim storage c = claims[ids[i]];
            c.status = Status.Paid;
            c.paidAmount = paid[i];
            totalPaid += paid[i];
            emit ClaimPaid(ids[i], requested[i], paid[i]);
        }
        emit BatchSettled(batch, n, totalRequested, totalPaid);

        // Interactions last. `pool` is our own immutable contract.
        for (uint256 i; i < n; i++) {
            Claim storage c = claims[ids[i]];
            if (paid[i] > 0) pool.payClaim(c.claimant, paid[i]);
            pool.recordClaimOutcome(c.claimant, true, c.claimantAtFault, paid[i]);
        }
    }

    /// @notice Which weekly payout batch timestamp `t` falls in.
    function batchAt(uint256 t) public view returns (uint256) {
        return (t - startTime) / PAYOUT_BATCH;
    }

    /// @notice When batch `batch` closes and can be settled.
    function batchEnds(uint256 batch) public view returns (uint256) {
        return startTime + (batch + 1) * PAYOUT_BATCH;
    }

    /// @notice The claims waiting in (or paid by) a batch.
    function getBatch(uint256 batch) external view returns (uint256[] memory) {
        return batchClaims[batch];
    }

    /// @dev Rewards and penalties for one jury round.
    ///      - Voted with the majority: gets JUROR_REWARD from the pool plus an equal share of
    ///        everything slashed from the others.
    ///      - Voted against the majority, or didn't vote: loses SLASH_AMOUNT of stake.
    ///      This makes honest voting the best strategy *if you expect others to be honest*: jurors
    ///      are betting on the answer the rest of the jury will reach (a "Schelling point").
    /// @param decided False when quorum failed: there is no majority, so only no-shows are
    ///        slashed, nobody is rewarded, and slashed money goes to the pool.
    /// @param bonus Extra money split among the winners (the deny-voters' half of a forfeited bond).
    ///      Only updates records; `_payJurors` moves the money afterwards.
    function _settleJurors(uint256 claimId, uint32 round, bool decided, bool approved, uint256 bonus)
        internal
        returns (Settlement memory st)
    {
        address[] storage members = juryMembers[claimId][round];
        address[] memory winners = new address[](members.length);
        uint256 winnerCount = 0;
        uint256 slashed = 0;

        for (uint256 i; i < members.length; i++) {
            address juror = members[i];
            Ballot storage b = ballots[claimId][round][juror];
            if (!b.voted) {
                slashed += _slash(claimId, juror);
            } else if (!decided) {
                continue; // voted, but no verdict to agree or disagree with
            } else if (b.approve == approved) {
                winners[winnerCount++] = juror;
            } else {
                slashed += _slash(claimId, juror);
            }
        }

        uint256 toSplit = slashed + bonus;
        uint256 share = winnerCount > 0 ? toSplit / winnerCount : 0;
        uint256 leftover = toSplit - share * winnerCount; // rounding dust, or all of it if no winners
        emit JurorsSettled(claimId, round, winnerCount, slashed);

        address[] memory majority = new address[](winnerCount);
        for (uint256 i; i < winnerCount; i++) {
            majority[i] = winners[i];
        }
        st = Settlement({winners: majority, share: share, leftover: leftover});
    }

    /// @dev Moves the money decided by `_settleJurors`.
    function _payJurors(Settlement memory st) internal {
        for (uint256 i; i < st.winners.length; i++) {
            if (st.share > 0) stablecoin.safeTransfer(st.winners[i], st.share);
            pool.payReward(st.winners[i], JUROR_REWARD);
        }
        if (st.leftover > 0) stablecoin.safeTransfer(address(pool), st.leftover);
    }

    function _slash(uint256 claimId, address juror) internal returns (uint256 amount) {
        uint256 stake = stakeOf[juror];
        amount = stake < SLASH_AMOUNT ? stake : SLASH_AMOUNT;
        stakeOf[juror] = stake - amount;
        emit JurorSlashed(claimId, juror, amount);
    }

    /// @dev Lets every juror of this round take new juries again (and unstake).
    function _releaseJury(uint256 claimId, uint32 round) internal {
        address[] storage members = juryMembers[claimId][round];
        for (uint256 i; i < members.length; i++) {
            activeAssignments[members[i]]--;
        }
    }

    function _isOnJury(uint256 claimId, uint32 round, address account) internal view returns (bool) {
        address[] storage members = juryMembers[claimId][round];
        for (uint256 i; i < members.length; i++) {
            if (members[i] == account) return true;
        }
        return false;
    }

    /// @notice Abandon your own claim before a jury is seated.
    /// @dev Two rules stop withdrawals being used to game the jury:
    ///      1. Only while Pending. Once jurors start revealing, a claimant could see the votes
    ///         going against them and withdraw to dodge the denied-claim safety penalty.
    ///      2. Final for that accident: afterwards you can only claim for later accidents.
    ///         Otherwise a claimant could see the (public) jury draw, withdraw, refile the same
    ///         accident and re-roll the jury until it's friendly.
    function withdrawClaim(uint256 claimId) external {
        Claim storage c = claims[claimId];
        if (c.claimant != msg.sender) revert NotClaimant();
        if (c.status != Status.Pending) revert NotPending();

        c.status = Status.Withdrawn;
        delete openClaimOf[msg.sender];
        lastWithdrawalAt[msg.sender] = SafeCast.toUint64(block.timestamp);
        uint256 bond = c.bond;
        c.bond = 0;

        emit ClaimWithdrawn(claimId, msg.sender);
        emit BondReturned(claimId, bond);
        if (bond > 0) stablecoin.safeTransfer(msg.sender, bond);
    }

    function getJury(uint256 claimId)
        external
        view
        returns (address[] memory members, uint64 seedBlock, uint64 commitEnds, uint64 revealEnds, uint32 round)
    {
        Jury storage j = juries[claimId];
        return (juryMembers[claimId][j.round], j.seedBlock, j.commitEnds, j.revealEnds, j.round);
    }

    function getTally(uint256 claimId) external view returns (uint8 approveVotes, uint8 denyVotes, uint8 faultVotes) {
        Jury storage j = juries[claimId];
        return (j.approveVotes, j.denyVotes, j.faultVotes);
    }

    function getBallot(uint256 claimId, uint32 round, address juror) external view returns (Ballot memory) {
        return ballots[claimId][round][juror];
    }

    function getClaim(uint256 claimId) external view returns (Claim memory) {
        return claims[claimId];
    }
}
