"""Mutua's protocol rules, mirrored from the Solidity contracts.

Every number here matches a constant in src/Pool.sol or src/Claims.sol, and
sim/tests/test_rules.py checks these functions against values the contracts produce.
The simulation uses these functions, so it models *our* contracts, not an idealized version.

Amounts are in dollars (floats). Scores are fractions in [0, 1] (the contracts use basis
points, 10_000 = 1.0).
"""

from __future__ import annotations

from dataclasses import dataclass, replace

import numpy as np


@dataclass(frozen=True)
class Params:
    """Protocol parameters. Defaults are the values deployed in the contracts."""

    # Pricing (Pool.basePremium / valueRateBps / HISTORY_*)
    base_premium: float = 5.0  # $ per month
    value_rate: float = 0.001  # share of car value per month (10 bps)
    history_min: float = 0.9  # multiplier after a perfect year
    history_max: float = 1.5  # multiplier after a score-0 year

    # Payouts (Pool.MAX_CLAIM_SHARE_BPS, REFUND_SHARE_BPS)
    max_claim_share: float = 0.25
    refund_share: float = 0.5
    # "prorata" = the contract (Claims.settleBatch): claims approved in the same period are paid
    # together; each is capped at max_claim_share of the pool, and if they still add up to more
    # than `batch_budget_share` of the pool, everyone gets the same percentage. The contract
    # batches weekly; the simulation steps monthly, so it batches monthly.
    # "sequential" = the old contract (stages 3-7): each claim paid the moment it's resolved,
    # first come first served.
    payout_mode: str = "prorata"
    batch_budget_share: float = 1.0

    # Safety score penalties (Pool.PENALTY_*)
    penalty_not_at_fault: float = 0.10
    size_penalty_not_at_fault: float = 0.20
    penalty_at_fault: float = 0.30
    size_penalty_at_fault: float = 0.40
    penalty_denied: float = 0.25  # lowered from 0.5: the bond does most of the deterring (exp. 6)

    # Refund weighting. "squared" is what the contract does (Pool.refundWeight, stage 7b); the
    # others are alternatives the simulation compares (see experiments/refund_formulas.py).
    refund_formula: str = "squared"
    threshold: float = 0.7  # for refund_formula="threshold"

    # Jury (Claims.JURY_SIZE, QUORUM, JUROR_STAKE, SLASH_AMOUNT, JUROR_REWARD)
    jury_size: int = 5
    quorum: int = 3
    juror_stake: float = 50.0
    slash_amount: float = 10.0
    juror_reward: float = 5.0

    # Claimant bond (Claims.BOND_BPS, MAX_BOND, BOND_TO_JURORS_BPS): posted when filing,
    # returned on approval; on denial split between the deny-voters and the pool.
    bond_share: float = 0.10
    bond_cap: float = 1_000.0
    bond_to_jurors: float = 1.0

    def with_(self, **changes) -> "Params":
        return replace(self, **changes)


# ---------------------------------------------------------------------------
# Pricing
# ---------------------------------------------------------------------------


def history_multiplier(last_year_score: float | None, p: Params) -> float:
    """Pool.historyMultiplierBps: 0.9x for a perfect last year up to 1.5x for score 0.
    None means the member wasn't insured last year (1.0x)."""
    if last_year_score is None:
        return 1.0
    return p.history_min + (p.history_max - p.history_min) * (1.0 - last_year_score)


def monthly_premium(car_value: float, last_year_score: float | None, p: Params) -> float:
    """Pool.quotePremium: (base + value x rate) x history multiplier."""
    return (p.base_premium + car_value * p.value_rate) * history_multiplier(last_year_score, p)


# ---------------------------------------------------------------------------
# Safety score
# ---------------------------------------------------------------------------


def claim_penalty(approved: bool, at_fault: bool, paid: float, car_value: float, p: Params) -> float:
    """Pool.recordClaimOutcome: score points lost for one decided claim."""
    if not approved:
        return p.penalty_denied
    size = min(1.0, paid / car_value)
    if at_fault:
        return p.penalty_at_fault + p.size_penalty_at_fault * size
    return p.penalty_not_at_fault + p.size_penalty_not_at_fault * size


def apply_penalty(score: float, points: float) -> float:
    """Pool._addPenalty: scores floor at 0."""
    return max(0.0, score - points)


# ---------------------------------------------------------------------------
# Payouts and refunds
# ---------------------------------------------------------------------------


def claim_payout(requested: float, available: float, p: Params) -> float:
    """One claim on its own: capped at max_claim_share of the pool's available money (the old
    sequential payClaim, and a batch of one under pro-rata)."""
    return min(requested, available * p.max_claim_share)


def prorata_payouts(amounts: np.ndarray, available: float, p: Params) -> np.ndarray:
    """Pool.quoteBatch: cap each claim at max_claim_share of the pool, then if the batch still
    exceeds `batch_budget_share` of the pool, scale everyone by the same factor."""
    capped = np.minimum(np.asarray(amounts, dtype=float), available * p.max_claim_share)
    total = capped.sum()
    if total <= 0:
        return np.zeros_like(capped)
    factor = min(1.0, available * p.batch_budget_share / total)
    return capped * factor


def refund_pot(premiums: float, payouts: float, available: float, p: Params) -> float:
    """Pool.finalizeEpoch."""
    pot = max(0.0, premiums - payouts) * p.refund_share
    return min(pot, available)


def score_weight(scores: np.ndarray, p: Params, claim_free: np.ndarray | None = None) -> np.ndarray:
    """How a safety score turns into refund weight (per dollar of premium). `claim_free` (who
    filed no claim this year) is only used by the "no_claims" formula."""
    scores = np.asarray(scores, dtype=float)
    if p.refund_formula == "linear":  # the contract before stage 7b
        return scores
    if p.refund_formula == "squared":  # what the contract does: rewards safety more strongly
        return scores**2
    if p.refund_formula == "threshold":  # all-or-nothing above a cutoff
        return (scores >= p.threshold).astype(float)
    if p.refund_formula == "no_claims":  # the original idea: only claim-free drivers
        if claim_free is None:
            raise ValueError("no_claims formula needs claim_free")
        return np.asarray(claim_free, dtype=float)
    raise ValueError(f"unknown refund formula {p.refund_formula!r}")


def refunds(
    pot: float, premiums: np.ndarray, scores: np.ndarray, p: Params, claim_free: np.ndarray | None = None
) -> np.ndarray:
    """Pool.claimRefund for every member: pot x (premium x weight) / total."""
    weights = np.asarray(premiums, dtype=float) * score_weight(scores, p, claim_free)
    total = weights.sum()
    if pot <= 0 or total <= 0:
        return np.zeros_like(weights)
    return pot * weights / total


# ---------------------------------------------------------------------------
# Jury
# ---------------------------------------------------------------------------


def jury_verdict(approve_votes: int, deny_votes: int, p: Params) -> str:
    """Claims.resolve: 'redraw' below quorum, otherwise majority (ties deny)."""
    if approve_votes + deny_votes < p.quorum:
        return "redraw"
    return "approved" if approve_votes > deny_votes else "denied"


def claimant_bond(amount: float, p: Params) -> float:
    """Claims.bondFor: share of the claim, capped."""
    return min(amount * p.bond_share, p.bond_cap)


def bond_to_jurors(amount: float, p: Params) -> float:
    """On a denial, the part of the claimant's bond split among the deny-voters (rest: pool)."""
    return claimant_bond(amount, p) * p.bond_to_jurors


def juror_settlement(votes: list[bool | None], approved: bool, p: Params, bonus: float = 0.0) -> list[float]:
    """Claims._settleJurors for a decided claim: each juror's net gain in dollars.
    votes[i] is True (approve), False (deny) or None (didn't vote/reveal). `bonus` is extra
    money split among the winners (the deny-voters' half of a forfeited bond)."""
    losers = [v is None or v != approved for v in votes]
    slashed = p.slash_amount * sum(losers)
    winners = len(votes) - sum(losers)
    share = (slashed + bonus) / winners if winners else 0.0
    return [-p.slash_amount if lost else p.juror_reward + share for lost in losers]
