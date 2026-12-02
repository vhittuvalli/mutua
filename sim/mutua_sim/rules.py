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
    # "sequential" = the contract today: each approved claim is paid the moment it's resolved.
    # "prorata" = proposed alternative: claims approved in the same month are paid together,
    # and if they exceed `monthly_budget_share` of the pool, everyone gets the same percentage.
    payout_mode: str = "sequential"
    monthly_budget_share: float = 0.5

    # Safety score penalties (Pool.PENALTY_*)
    penalty_not_at_fault: float = 0.10
    size_penalty_not_at_fault: float = 0.20
    penalty_at_fault: float = 0.30
    size_penalty_at_fault: float = 0.40
    penalty_denied: float = 0.50

    # Refund weighting. "linear" is what the contract does; the others are alternatives the
    # simulation compares (see experiments/refund_formulas.py).
    refund_formula: str = "linear"
    threshold: float = 0.7  # for refund_formula="threshold"

    # Jury (Claims.JURY_SIZE, QUORUM, JUROR_STAKE, SLASH_AMOUNT, JUROR_REWARD)
    jury_size: int = 5
    quorum: int = 3
    juror_stake: float = 50.0
    slash_amount: float = 10.0
    juror_reward: float = 5.0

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
    """Pool.payClaim: capped at max_claim_share of the pool's available money."""
    return min(requested, available * p.max_claim_share)


def prorata_payouts(amounts: np.ndarray, available: float, p: Params) -> np.ndarray:
    """Proposed batch payout: everyone approved this period gets the same share of their
    claim, limited to `monthly_budget_share` of the pool."""
    amounts = np.asarray(amounts, dtype=float)
    total = amounts.sum()
    if total <= 0:
        return np.zeros_like(amounts)
    factor = min(1.0, available * p.monthly_budget_share / total)
    return amounts * factor


def refund_pot(premiums: float, payouts: float, available: float, p: Params) -> float:
    """Pool.finalizeEpoch."""
    pot = max(0.0, premiums - payouts) * p.refund_share
    return min(pot, available)


def score_weight(scores: np.ndarray, p: Params, claim_free: np.ndarray | None = None) -> np.ndarray:
    """How a safety score turns into refund weight (per dollar of premium). `claim_free` (who
    filed no claim this year) is only used by the "no_claims" formula."""
    scores = np.asarray(scores, dtype=float)
    if p.refund_formula == "linear":  # what the contract does
        return scores
    if p.refund_formula == "squared":  # rewards safety more strongly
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


def juror_settlement(votes: list[bool | None], approved: bool, p: Params) -> list[float]:
    """Claims._settleJurors for a decided claim: each juror's net gain in dollars.
    votes[i] is True (approve), False (deny) or None (didn't vote/reveal)."""
    losers = [v is None or v != approved for v in votes]
    slashed = p.slash_amount * sum(losers)
    winners = len(votes) - sum(losers)
    share = slashed / winners if winners else 0.0
    return [-p.slash_amount if lost else p.juror_reward + share for lost in losers]
