// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

/// @title Mutua Pool
/// @notice Shared insurance pool. Drivers join by registering a car and paying a
///         monthly premium in a stablecoin. All premiums sit in this contract and fund
///         claim payouts, juror rewards and year-end safety refunds.
contract Pool is Ownable {
    using SafeERC20 for IERC20;

    /// @notice Length of one coverage period ("month").
    uint256 public constant PERIOD = 30 days;
    /// @notice Max months that can be paid in one call.
    uint256 public constant MAX_MONTHS_PER_PAYMENT = 12;
    /// @notice Coverage can never be prepaid further than this ahead of now,
    ///         so premium changes take effect within a year.
    uint256 public constant MAX_PREPAID = 12 * PERIOD;
    /// @notice One claim can take at most this share of the pool when its payout batch is
    ///         settled (basis points, 10_000 = 100%), so a single huge claim can't drain
    ///         everyone's money.
    uint256 public constant MAX_CLAIM_SHARE_BPS = 2_500;

    /// @notice One policy year. Refunds are worked out per year.
    uint256 public constant EPOCH_LENGTH = 12 * PERIOD; // 360 days
    /// @notice A perfect safety score (basis points: 10_000 = 100%).
    uint256 public constant MAX_SCORE = 10_000;

    // Safety score penalties (basis points). Claim penalties have a fixed part plus a part that
    // grows with the payout as a share of the car's value: a $300 scrape costs less than a
    // write-off.
    uint256 public constant PENALTY_NOT_AT_FAULT = 1_000; // 10%
    uint256 public constant SIZE_PENALTY_NOT_AT_FAULT = 2_000; // up to +20%
    uint256 public constant PENALTY_AT_FAULT = 3_000; // 30%
    uint256 public constant SIZE_PENALTY_AT_FAULT = 4_000; // up to +40%
    /// @dev Score penalty for a denied claim. The claimant bond does most of the deterring
    ///      (experiment 6: a fake loses ~$710 even with no penalty); 25% keeps a caught fraudster's
    ///      premium going up, at half the cost to honest claimants who are wrongly denied (~$71
    ///      each, vs ~$135 at the original 50%).
    uint256 public constant PENALTY_DENIED = 2_500; // 25%
    /// @notice Share of a year's surplus (premiums - payouts) returned to members. The rest
    ///         stays in the pool as a reserve for bad years.
    uint256 public constant REFUND_SHARE_BPS = 5_000; // 50%
    /// @notice Refunds must be collected within this long after a year is finalized. Afterwards
    ///         whatever is left goes back to the pool, so money isn't locked up forever by
    ///         members who lost their wallet or forgot.
    uint256 public constant REFUND_CLAIM_WINDOW = 90 days;

    /// @notice Premium multiplier from last year's safety score. A perfect year earns a 10%
    ///         discount; a score of 0 costs 50% more. Members with no last year pay 1.0x.
    uint256 public constant HISTORY_MIN_BPS = 9_000; // 0.9x
    uint256 public constant HISTORY_MAX_BPS = 15_000; // 1.5x
    uint256 public constant NEUTRAL_BPS = 10_000; // 1.0x
    /// @notice Upper bound on the value rate, so the owner can't price members out overnight.
    uint256 public constant MAX_VALUE_RATE_BPS = 100; // 1% of car value per month

    struct Car {
        bytes32 vinHash; // keccak256 of the VIN, so the raw VIN is never public
        string make;
        string model;
        uint16 year;
        uint256 value; // estimated car value, in stablecoin units
    }

    struct Member {
        bool active;
        uint64 joinedAt;
        uint64 coveredSince; // start of the current unbroken coverage (resets after a lapse)
        uint64 paidUntil; // coverage is valid while block.timestamp < paidUntil
        uint64 prevCoveredSince; // previous coverage stretch, kept so an accident just
        uint64 prevPaidUntil; //    before a lapse can still be claimed after renewing
        uint256 totalPaid; // premiums paid since (re)joining
        Car car;
    }

    IERC20 public immutable stablecoin;
    /// @notice Flat part of every member's monthly premium.
    uint256 public basePremium;
    /// @notice Monthly premium per unit of car value, in basis points (30 = 0.3% of the car's
    ///         value per month). Pricing by value means inflating your car's value to make
    ///         claims look "small" (and lose less safety score) costs you more premium.
    uint256 public valueRateBps;
    uint256 public memberCount;
    /// @notice The Claims contract: the only address allowed to move money out of the pool.
    address public claimsContract;
    /// @notice Trusted source of (simulated) driving data, e.g. a phone app's backend.
    address public drivingOracle;
    /// @notice When epoch 0 started.
    uint64 public immutable startTime;

    /// @notice epoch => member => premiums for coverage months that fall in that epoch.
    mapping(uint256 => mapping(address => uint256)) public premiumsIn;
    /// @notice epoch => member => safety points lost (score = MAX_SCORE - penalty).
    mapping(uint256 => mapping(address => uint256)) public penaltyOf;
    mapping(uint256 => uint256) public epochPremiums;
    mapping(uint256 => uint256) public epochPayouts;
    /// @notice epoch => sum over members of (premiums paid x safety score²). Each member's share
    ///         of that year's refund is their own weight divided by this. Kept up to date on
    ///         every payment and penalty, so refunds never need to loop over all members.
    mapping(uint256 => uint256) public totalWeight;

    mapping(uint256 => bool) public epochFinalized;
    /// @notice epoch => total money set aside for that year's refunds.
    mapping(uint256 => uint256) public refundPot;
    mapping(uint256 => mapping(address => bool)) public refundClaimed;
    /// @notice epoch => when it was finalized (start of the refund claim window).
    mapping(uint256 => uint64) public finalizedAt;
    /// @notice epoch => refunds collected so far.
    mapping(uint256 => uint256) public refundsPaid;
    /// @notice epoch => true once uncollected refunds were returned to the pool.
    mapping(uint256 => bool) public refundsReleased;
    /// @notice Refund money set aside but not yet collected. Claims can't touch it.
    uint256 public reservedForRefunds;

    mapping(address => Member) private members;
    /// @notice Which member currently insures a given car (prevents double-insuring one car).
    mapping(bytes32 => address) public vinOwner;

    event Joined(
        address indexed member, bytes32 indexed vinHash, string make, string model, uint16 year, uint256 value
    );
    event PremiumPaid(address indexed member, uint256 months, uint256 amount, uint64 paidUntil);
    event Left(address indexed member, bytes32 indexed vinHash);
    event PricingUpdated(uint256 basePremium, uint256 valueRateBps);
    event ClaimsContractSet(address claimsContract);
    event PaidOut(address indexed to, uint256 requested, uint256 paid);
    event DrivingOracleSet(address oracle);
    event EpochFinalized(uint256 indexed epoch, uint256 surplus, uint256 refundPot);
    event RefundClaimed(uint256 indexed epoch, address indexed member, uint256 amount);
    event UnclaimedRefundsReleased(uint256 indexed epoch, uint256 amount);
    event SafetyPenalty(uint256 indexed epoch, address indexed member, uint256 points, uint256 newScore);

    error ZeroAddress();
    error ZeroPremium();
    error ValueRateTooHigh();
    error AlreadyMember();
    error InvalidCar();
    error CarAlreadyRegistered();
    error NotMember();
    error InvalidMonths();
    error PrepaidTooFar();
    error ClaimsAlreadySet();
    error OnlyClaims();
    error OnlyOracle();
    error InvalidPenalty();
    error EpochNotOver();
    error AlreadyFinalized();
    error NotFinalized();
    error AlreadyClaimed();
    error NothingToRefund();
    error RefundWindowClosed();
    error RefundWindowOpen();
    error AlreadyReleased();
    error InsufficientFunds();

    constructor(IERC20 _stablecoin, uint256 _basePremium, uint256 _valueRateBps) Ownable(msg.sender) {
        if (address(_stablecoin) == address(0)) revert ZeroAddress();
        stablecoin = _stablecoin;
        startTime = SafeCast.toUint64(block.timestamp);
        _setPricing(_basePremium, _valueRateBps);
    }

    // ------------------------------------------------------------------
    // Joining
    // ------------------------------------------------------------------

    /// @notice Join the pool with one car and pay the first month's premium.
    /// @dev Caller must first `approve` this contract to spend the first month's premium
    ///      (see `quotePremium`).
    function join(bytes32 vinHash, string calldata make, string calldata model, uint16 year, uint256 value) external {
        if (members[msg.sender].active) revert AlreadyMember();
        if (vinHash == bytes32(0) || year == 0 || value == 0) revert InvalidCar();
        if (vinOwner[vinHash] != address(0)) revert CarAlreadyRegistered();

        members[msg.sender] = Member({
            active: true,
            joinedAt: SafeCast.toUint64(block.timestamp),
            coveredSince: SafeCast.toUint64(block.timestamp),
            paidUntil: SafeCast.toUint64(block.timestamp),
            prevCoveredSince: 0,
            prevPaidUntil: 0,
            totalPaid: 0,
            car: Car({vinHash: vinHash, make: make, model: model, year: year, value: value})
        });
        vinOwner[vinHash] = msg.sender;
        memberCount++;

        emit Joined(msg.sender, vinHash, make, model, year, value);
        _collectPremium(members[msg.sender], 1);
    }

    // ------------------------------------------------------------------
    // Premiums
    // ------------------------------------------------------------------

    /// @notice Pay `months` of premium in advance. Extends coverage from the current
    ///         paid-until date, or from now if coverage has lapsed.
    function payPremium(uint256 months) external {
        Member storage m = members[msg.sender];
        if (!m.active) revert NotMember();
        if (months == 0 || months > MAX_MONTHS_PER_PAYMENT) revert InvalidMonths();
        _collectPremium(m, months);
        // A revert here also undoes the transfer above (the whole transaction is atomic).
        if (m.paidUntil > block.timestamp + MAX_PREPAID) revert PrepaidTooFar();
    }

    // ------------------------------------------------------------------
    // Leaving
    // ------------------------------------------------------------------

    /// @notice Leave the pool. Coverage ends immediately and the car is freed so it can be
    ///         registered again. Premiums already paid stay in the pool (no refund): that money
    ///         was backing everyone's risk during the period it covered.
    function leave() external {
        Member storage m = members[msg.sender];
        if (!m.active) revert NotMember();

        bytes32 vinHash = m.car.vinHash;
        m.active = false;
        m.paidUntil = SafeCast.toUint64(block.timestamp);
        delete vinOwner[vinHash];
        memberCount--;

        emit Left(msg.sender, vinHash);
    }

    // ------------------------------------------------------------------
    // Admin
    // ------------------------------------------------------------------

    /// @notice Connect the Claims contract. Can only be done once, so the owner can't later
    ///         swap in a contract that pays themselves.
    function setClaimsContract(address _claims) external onlyOwner {
        if (_claims == address(0)) revert ZeroAddress();
        if (claimsContract != address(0)) revert ClaimsAlreadySet();
        claimsContract = _claims;
        emit ClaimsContractSet(_claims);
    }

    /// @notice Set the driving-data oracle. Setting address(0) switches driving reports off.
    function setDrivingOracle(address oracle) external onlyOwner {
        drivingOracle = oracle;
        emit DrivingOracleSet(oracle);
    }

    /// @notice Change the pricing rates. Applies to future payments only; prepaid coverage is
    ///         capped at 12 months, so a change reaches everyone within a year.
    function setPricing(uint256 _basePremium, uint256 _valueRateBps) external onlyOwner {
        _setPricing(_basePremium, _valueRateBps);
    }

    function _setPricing(uint256 _basePremium, uint256 _valueRateBps) internal {
        if (_basePremium == 0 && _valueRateBps == 0) revert ZeroPremium();
        if (_valueRateBps > MAX_VALUE_RATE_BPS) revert ValueRateTooHigh();
        basePremium = _basePremium;
        valueRateBps = _valueRateBps;
        emit PricingUpdated(_basePremium, _valueRateBps);
    }

    // ------------------------------------------------------------------
    // Payouts (called by the Claims contract)
    // ------------------------------------------------------------------

    modifier onlyClaims() {
        if (msg.sender != claimsContract) revert OnlyClaims();
        _;
    }

    /// @notice What each claim in a payout batch should receive. Claims approved in the same
    ///         week are paid together so they share the pool fairly:
    ///         1. Each claim is capped at MAX_CLAIM_SHARE_BPS of the available money, so one huge
    ///            claim can't drain everyone's money.
    ///         2. If the capped claims add up to more than the pool has, every claim gets the
    ///            *same percentage*. In a hailstorm, 100 victims each get e.g. 60% rather than
    ///            the first 60 getting 100% and the rest nothing.
    /// @dev All shares are worked out from one snapshot of the balance, so the order of claims
    ///      in the batch doesn't matter. Rounding is down, so the total never exceeds the pool.
    function quoteBatch(uint256[] calldata requested) external view returns (uint256[] memory paid) {
        uint256 available = availableBalance();
        uint256 cap = available * MAX_CLAIM_SHARE_BPS / 10_000;
        paid = new uint256[](requested.length);
        uint256 total = 0;
        for (uint256 i; i < requested.length; i++) {
            paid[i] = requested[i] < cap ? requested[i] : cap;
            total += paid[i];
        }
        if (total > available) {
            for (uint256 i; i < paid.length; i++) {
                paid[i] = paid[i] * available / total;
            }
        }
    }

    /// @notice Pay out part of an approved claim. The amount comes from `quoteBatch`.
    function payClaim(address to, uint256 amount) external onlyClaims {
        if (amount > availableBalance()) revert InsufficientFunds();
        epochPayouts[currentEpoch()] += amount;
        emit PaidOut(to, amount, amount);
        stablecoin.safeTransfer(to, amount);
    }

    /// @notice Pay a juror their reward for voting with the majority. Pays whatever is left
    ///         if the pool is nearly empty, rather than blocking the claim's resolution.
    function payReward(address to, uint256 amount) external onlyClaims {
        uint256 available = availableBalance();
        uint256 paid = amount < available ? amount : available;
        epochPayouts[currentEpoch()] += paid;
        emit PaidOut(to, amount, paid);
        if (paid > 0) stablecoin.safeTransfer(to, paid);
    }

    /// @notice Lower a member's safety score after a claim is decided.
    /// @param paid What the pool actually paid (0 if denied).
    function recordClaimOutcome(address member, bool approved, bool atFault, uint256 paid) external onlyClaims {
        uint256 points;
        if (!approved) {
            points = PENALTY_DENIED;
        } else {
            uint256 carValue = members[member].car.value;
            uint256 sizeShare = paid >= carValue ? MAX_SCORE : paid * MAX_SCORE / carValue;
            points = atFault
                ? PENALTY_AT_FAULT + SIZE_PENALTY_AT_FAULT * sizeShare / MAX_SCORE
                : PENALTY_NOT_AT_FAULT + SIZE_PENALTY_NOT_AT_FAULT * sizeShare / MAX_SCORE;
        }
        if (points > 0) _addPenalty(member, points);
    }

    // ------------------------------------------------------------------
    // Driving data
    // ------------------------------------------------------------------

    /// @notice Report risky driving (speeding, hard braking...) for a member this year.
    /// @dev The contract has to trust the oracle: a blockchain can't see how someone drives.
    ///      In this project the oracle posts simulated data (stage 7).
    function reportDriving(address member, uint256 points) external {
        if (msg.sender != drivingOracle) revert OnlyOracle();
        if (points == 0 || points > MAX_SCORE) revert InvalidPenalty();
        if (points > 0) _addPenalty(member, points);
    }

    // ------------------------------------------------------------------
    // Year-end refunds
    // ------------------------------------------------------------------

    /// @notice Close a finished policy year and set aside its refund pot. Anyone can call.
    /// @dev pot = REFUND_SHARE_BPS x max(0, premiums - payouts) for that year, limited to money
    ///      the pool actually has free. A year that paid out more than it took in refunds nothing.
    function finalizeEpoch(uint256 epoch) external {
        if (epoch >= currentEpoch()) revert EpochNotOver();
        if (epochFinalized[epoch]) revert AlreadyFinalized();
        epochFinalized[epoch] = true;
        finalizedAt[epoch] = SafeCast.toUint64(block.timestamp);

        uint256 premiums = epochPremiums[epoch];
        uint256 payouts = epochPayouts[epoch];
        uint256 surplus = premiums > payouts ? premiums - payouts : 0;
        uint256 pot = surplus * REFUND_SHARE_BPS / 10_000;
        uint256 available = availableBalance();
        if (pot > available) pot = available;
        if (totalWeight[epoch] == 0) pot = 0; // nobody eligible (e.g. everyone scored 0)

        refundPot[epoch] = pot;
        reservedForRefunds += pot;
        emit EpochFinalized(epoch, surplus, pot);
    }

    /// @notice Collect your refund for a finalized year:
    ///         pot x (your premiums x your score²) / (everyone's premiums x score²).
    ///         Works even if you have since left the pool: you paid in that year.
    function claimRefund(uint256 epoch) external returns (uint256 amount) {
        if (!epochFinalized[epoch]) revert NotFinalized();
        if (refundClaimed[epoch][msg.sender]) revert AlreadyClaimed();
        if (block.timestamp >= refundDeadline(epoch)) revert RefundWindowClosed();
        if (refundPot[epoch] == 0) revert NothingToRefund(); // also avoids dividing by 0 weight
        amount = refundPot[epoch] * refundWeight(epoch, msg.sender) / totalWeight[epoch];
        if (amount == 0) revert NothingToRefund();

        refundClaimed[epoch][msg.sender] = true;
        refundsPaid[epoch] += amount;
        reservedForRefunds -= amount;
        emit RefundClaimed(epoch, msg.sender, amount);
        stablecoin.safeTransfer(msg.sender, amount);
    }

    /// @notice After the claim window, return a year's uncollected refunds (and rounding dust)
    ///         to the pool, where they back claims and future refunds. Anyone can call.
    function releaseUnclaimedRefunds(uint256 epoch) external returns (uint256 amount) {
        if (!epochFinalized[epoch]) revert NotFinalized();
        if (block.timestamp < refundDeadline(epoch)) revert RefundWindowOpen();
        if (refundsReleased[epoch]) revert AlreadyReleased();
        refundsReleased[epoch] = true;
        amount = refundPot[epoch] - refundsPaid[epoch];
        reservedForRefunds -= amount;
        emit UnclaimedRefundsReleased(epoch, amount);
    }

    /// @notice Last moment (exclusive) to collect a finalized year's refund.
    function refundDeadline(uint256 epoch) public view returns (uint256) {
        return finalizedAt[epoch] + REFUND_CLAIM_WINDOW;
    }

    // ------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------

    /// @notice True if `account` is a member with paid-up coverage right now.
    function isCovered(address account) public view returns (bool) {
        Member storage m = members[account];
        return m.active && block.timestamp < m.paidUntil;
    }

    /// @notice True if `account` had unbroken, paid coverage at moment `t`.
    /// @dev Used by Claims to check the accident happened while covered. Checks the current
    ///      coverage stretch and the one before it. Claims must be filed within 30 days and every
    ///      stretch lasts at least 30 days, so no valid claim can reach further back than that.
    ///      Accidents during a lapse or before joining fall outside both stretches.
    function wasCoveredAt(address account, uint256 t) external view returns (bool) {
        Member storage m = members[account];
        if (!m.active) return false;
        bool inCurrent = m.coveredSince <= t && t < m.paidUntil;
        bool inPrevious = m.prevCoveredSince <= t && t < m.prevPaidUntil;
        return inCurrent || inPrevious;
    }

    function getMember(address account) external view returns (Member memory) {
        return members[account];
    }

    function currentEpoch() public view returns (uint256) {
        return epochAt(block.timestamp);
    }

    /// @notice Which policy year timestamp `t` falls in.
    function epochAt(uint256 t) public view returns (uint256) {
        return (t - startTime) / EPOCH_LENGTH;
    }

    /// @notice Monthly premium for a car of `carValue` with a last-year multiplier of
    ///         `historyBps`: (base + value x rate) x history.
    function quotePremium(uint256 carValue, uint256 historyBps) public view returns (uint256) {
        return (basePremium + carValue * valueRateBps / 10_000) * historyBps / NEUTRAL_BPS;
    }

    /// @notice What `member` pays per month right now, based on their car and last year.
    function premiumFor(address member) public view returns (uint256) {
        return quotePremium(members[member].car.value, historyMultiplierBps(member));
    }

    /// @notice Last year's safety score turned into a price multiplier, linearly from 0.9x
    ///         (score 100%) to 1.5x (score 0%). 1.0x if the member wasn't insured last year.
    /// @dev History is tied to the wallet. Someone with a bad year could start over with a new
    ///      wallet; a real deployment would need identity (e.g. a verified driver's licence).
    function historyMultiplierBps(address member) public view returns (uint256) {
        uint256 epoch = currentEpoch();
        if (epoch == 0 || premiumsIn[epoch - 1][member] == 0) return NEUTRAL_BPS;
        uint256 lost = MAX_SCORE - safetyScore(epoch - 1, member);
        return HISTORY_MIN_BPS + (HISTORY_MAX_BPS - HISTORY_MIN_BPS) * lost / MAX_SCORE;
    }

    /// @notice A member's safety score for an epoch, from 0 to MAX_SCORE (100%).
    function safetyScore(uint256 epoch, address member) public view returns (uint256) {
        return MAX_SCORE - penaltyOf[epoch][member];
    }

    /// @notice How much of that epoch's refund pot this member is entitled to, relative to
    ///         `totalWeight`: premiums paid that year x safety score².
    /// @dev Squared, so safety counts for more: a 90% driver gets 81% of a perfect driver's
    ///      share per dollar, a 50% driver 25%. The simulation (experiment 2) found this widens
    ///      the safe-vs-risky refund gap from 1.4x (linear) to 1.8x, without the all-or-nothing
    ///      cliff of a threshold that tempts drivers near the cutoff to skip claims.
    function refundWeight(uint256 epoch, address member) public view returns (uint256) {
        uint256 score = safetyScore(epoch, member);
        return premiumsIn[epoch][member] * score * score;
    }

    /// @notice Money available for claims: the balance minus uncollected refunds.
    function availableBalance() public view returns (uint256) {
        return stablecoin.balanceOf(address(this)) - reservedForRefunds;
    }

    /// @notice Total stablecoin held by the pool.
    function poolBalance() external view returns (uint256) {
        return stablecoin.balanceOf(address(this));
    }

    // ------------------------------------------------------------------
    // Internal
    // ------------------------------------------------------------------

    /// @dev Extends coverage by `months` periods and pulls the premium from the caller.
    ///      If coverage already lapsed, the new period starts now (no back-dating).
    function _collectPremium(Member storage m, uint256 months) internal {
        uint256 perMonth = premiumFor(msg.sender);
        if (perMonth == 0) revert ZeroPremium(); // e.g. no base premium and a tiny car value
        uint256 amount = perMonth * months;
        uint256 start;
        if (m.paidUntil > block.timestamp) {
            start = m.paidUntil; // still covered: stack on top of existing coverage
        } else {
            start = block.timestamp; // lapsed: coverage restarts now, the gap stays uncovered
            if (m.paidUntil > m.coveredSince) {
                // Remember the stretch that just ended (skipped on join, where it is empty).
                m.prevCoveredSince = m.coveredSince;
                m.prevPaidUntil = m.paidUntil;
            }
            m.coveredSince = SafeCast.toUint64(block.timestamp);
        }
        m.paidUntil = SafeCast.toUint64(start + months * PERIOD);
        m.totalPaid += amount;

        // "Earned premium": each month's payment counts toward the year that month of coverage
        // falls in, not the year it was paid. Otherwise someone could prepay 12 months on the
        // last day of a year and claim a share of that year's refund for coverage they mostly
        // get next year.
        for (uint256 k; k < months; k++) {
            uint256 epoch = epochAt(start + k * PERIOD);
            premiumsIn[epoch][msg.sender] += perMonth;
            epochPremiums[epoch] += perMonth;
            uint256 score = safetyScore(epoch, msg.sender);
            totalWeight[epoch] += perMonth * score * score;
        }

        emit PremiumPaid(msg.sender, months, amount, m.paidUntil);
        // Interaction last (checks-effects-interactions).
        stablecoin.safeTransferFrom(msg.sender, address(this), amount);
    }

    /// @dev Takes `points` off the member's score for the current epoch (floored at 0) and
    ///      updates `totalWeight` to match.
    function _addPenalty(address member, uint256 points) internal {
        uint256 epoch = currentEpoch();
        uint256 oldPenalty = penaltyOf[epoch][member];
        uint256 newPenalty = oldPenalty + points > MAX_SCORE ? MAX_SCORE : oldPenalty + points;
        penaltyOf[epoch][member] = newPenalty;
        uint256 oldScore = MAX_SCORE - oldPenalty;
        uint256 newScore = MAX_SCORE - newPenalty;
        totalWeight[epoch] -= premiumsIn[epoch][member] * (oldScore * oldScore - newScore * newScore);
        emit SafetyPenalty(epoch, member, newPenalty - oldPenalty, MAX_SCORE - newPenalty);
    }
}
