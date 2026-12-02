"""The simulation's rules must match the Solidity contracts. Expected values below come from
the contract tests (test/*.t.sol) and the worked examples used while designing them."""

import numpy as np
import pytest

from mutua_sim.rules import (
    Params,
    apply_penalty,
    bond_to_jurors,
    claimant_bond,
    claim_payout,
    claim_penalty,
    history_multiplier,
    juror_settlement,
    jury_verdict,
    monthly_premium,
    prorata_payouts,
    refund_pot,
    refunds,
)

P = Params()
LINEAR = P.with_(refund_formula="linear")  # the stage 3-7 formula, used in the worked examples


# --- pricing: Pool.t.sol test_PremiumGrowsWithCarValue / test_BadYearCostsMore -----------


def test_premium_matches_contract():
    p = P.with_(base_premium=40, value_rate=0.003)
    assert monthly_premium(20_000, None, p) == pytest.approx(100)
    assert monthly_premium(18_000, None, p) == pytest.approx(94)
    assert monthly_premium(60_000, None, p) == pytest.approx(220)


def test_history_multiplier_matches_contract():
    assert history_multiplier(None, P) == 1.0
    assert history_multiplier(1.0, P) == pytest.approx(0.9)
    assert history_multiplier(0.5, P) == pytest.approx(1.2)
    assert history_multiplier(0.0, P) == pytest.approx(1.5)


# --- safety score: Safety.t.sol and the 4-driver worked example --------------------------


@pytest.mark.parametrize(
    "approved,at_fault,paid,value,expected_score",
    [
        (True, False, 0, 20_000, 0.90),  # test_SmallNotAtFaultClaim
        (True, False, 10_000, 20_000, 0.80),  # test_NotAtFaultPenaltyGrowsWithSize
        (True, True, 20_000, 20_000, 0.30),  # test_AtFaultWriteOff
        (False, False, 0, 20_000, 0.50),  # test_DeniedClaimPenalty
        (True, False, 500, 20_000, 0.895),  # worked example: Bob
        (True, True, 1_000, 10_000, 0.66),  # worked example: Carol
    ],
)
def test_penalties_match_contract(approved, at_fault, paid, value, expected_score):
    score = apply_penalty(1.0, claim_penalty(approved, at_fault, paid, value, P))
    assert score == pytest.approx(expected_score)


def test_penalties_floor_at_zero():
    s = apply_penalty(1.0, claim_penalty(True, True, 20_000, 20_000, P))
    s = apply_penalty(s, claim_penalty(False, False, 0, 20_000, P))
    assert s == 0.0


# --- payouts and refunds: Safety.t.sol / Pool.t.sol --------------------------------------


def test_payout_cap():
    assert claim_payout(2_000, 10_000, P) == 2_000
    assert claim_payout(8_000, 10_000, P) == 2_500


def test_refund_pot():
    assert refund_pot(300, 0, 1e9, P) == 150  # test_EqualDriversGetEqualRefunds
    assert refund_pot(300, 60, 1e9, P) == 120  # test_PayoutsShrinkThePot
    assert refund_pot(300, 2_000, 1e9, P) == 0  # test_LossYearRefundsNothing


def test_worked_example_refunds():
    """Alice, Bob, Carol, Dan from the design discussion: pot $1,325."""
    premiums = np.array([1_200, 1_200, 1_200, 600])
    scores = np.array([1.0, 0.895, 0.66, 0.85])
    r = refunds(1_325, premiums, scores, LINEAR)
    assert r == pytest.approx([444.63, 397.94, 293.46, 188.97], abs=0.01)
    assert r.sum() == pytest.approx(1_325)


def test_safer_driver_gets_more():  # test_SaferDriverGetsMore (squared: 100 : 81 : 9)
    r = refunds(150, np.array([100, 100, 100]), np.array([1.0, 0.9, 0.3]), P)
    assert r == pytest.approx([150 * 100 / 190, 150 * 81 / 190, 150 * 9 / 190])


def test_half_score_gets_quarter_share():  # test_HalfScoreGetsQuarterShare
    r = refunds(150, np.array([100, 100, 100]), np.array([1.0, 1.0, 0.5]), P)
    assert r == pytest.approx([150 * 4 / 9, 150 * 4 / 9, 150 / 9])


def test_alternative_formulas():
    premiums = np.array([100, 100])
    scores = np.array([1.0, 0.5])
    assert refunds(100, premiums, scores, P.with_(refund_formula="squared")) == pytest.approx([80, 20])
    assert refunds(100, premiums, scores, P.with_(refund_formula="threshold")) == pytest.approx([100, 0])
    no_claims = P.with_(refund_formula="no_claims")
    assert refunds(100, premiums, scores, no_claims, claim_free=np.array([True, False])) == pytest.approx([100, 0])
    # Driving penalties don't matter under "no claims": both claim-free -> equal split.
    assert refunds(100, premiums, np.array([0.97, 0.9]), no_claims, np.array([True, True])) == pytest.approx([50, 50])


# --- jury: Jury.t.sol --------------------------------------------------------------------


def test_verdicts():
    assert jury_verdict(3, 2, P) == "approved"
    assert jury_verdict(1, 4, P) == "denied"
    assert jury_verdict(2, 2, P) == "denied"  # test_TieIsDenied
    assert jury_verdict(1, 1, P) == "redraw"  # test_TooFewVotesRedrawsJury


def test_settlement_minority_slashed():  # test_MinorityIsSlashedAndMajoritySplitsIt
    gains = juror_settlement([True, True, True, False, False], True, P)
    assert gains[:3] == pytest.approx([5 + 20 / 3] * 3)
    assert gains[3:] == [-10, -10]


def test_bond_matches_contract():  # test_BondIsTenPercentCappedAt500
    assert claimant_bond(2_500, P) == 250
    assert claimant_bond(5_000, P) == 500
    assert claimant_bond(18_000, P) == 500
    assert bond_to_jurors(2_500, P) == 125


def test_settlement_bond_to_deny_voters():  # test_DeniedClaimBondGoesToDenyVotersAndPool
    gains = juror_settlement([False, False, False, False, True], False, P, bonus=bond_to_jurors(2_500, P))
    assert gains[:4] == pytest.approx([5 + 33.75] * 4)
    assert gains[4] == -10


def test_settlement_no_show():  # test_NoShowIsSlashed
    gains = juror_settlement([True, True, True, True, None], True, P)
    assert gains[:4] == pytest.approx([7.5] * 4)
    assert gains[4] == -10


# --- batch payouts: Pool.t.sol test_Quote* / Payouts.t.sol ------------------------------


def test_default_is_the_contract():
    assert P.payout_mode == "prorata"
    assert P.batch_budget_share == 1.0


def test_prorata_pays_everyone_the_same_share():  # test_QuoteSplitsPoolProRataWhenOverBudget
    paid = prorata_payouts(np.array([1_000.0] * 10), 6_000, P)
    assert paid == pytest.approx([600.0] * 10)  # everyone 60%


def test_prorata_with_smaller_budget():
    p = P.with_(batch_budget_share=0.5)
    paid = prorata_payouts(np.array([5_000.0] * 100), 300_000, p)  # $500k claimed, $150k budget
    assert paid == pytest.approx([1_500.0] * 100)  # everyone 30%


def test_prorata_pays_in_full_under_budget():  # test_QuotePaysInFullUnderCap
    paid = prorata_payouts(np.array([2_000.0, 500.0, 0.0]), 10_000, P)
    assert paid == pytest.approx([2_000.0, 500.0, 0.0])


def test_prorata_caps_each_claim_first():  # test_QuoteCapsEachClaimAtQuarterOfPool
    paid = prorata_payouts(np.array([8_000.0, 1_000.0]), 10_000, P)
    assert paid == pytest.approx([2_500.0, 1_000.0])
