"""Sanity checks on the simulation itself."""

import numpy as np
import pytest

from mutua_sim.model import TYPES, World, simulate
from mutua_sim.rules import Params

SMALL = World(n_drivers=300, years=4)


def test_deterministic_for_a_seed():
    a = simulate(Params(), SMALL.with_(seed=7))
    b = simulate(Params(), SMALL.with_(seed=7))
    assert np.array_equal(a.refunds_received, b.refunds_received)


def test_money_is_conserved():
    """End balance = reserve + premiums + forfeited bonds (pool's half) - payouts - juror
    rewards - refunds."""
    r = simulate(Params(), SMALL.with_(initial_reserve=5_000))
    y = r.yearly
    expected = 5_000 + y["premiums"].sum() - y["payouts"].sum() - y["juror_rewards"].sum()
    expected += y["bonds_to_pool"].sum()
    expected -= r.refunds_received.sum()
    assert y["end_balance"][-1] == pytest.approx(expected)
    assert y["end_balance"].min() >= -1e-6


def test_juror_settlements_net_to_rewards_and_bonds():
    """Slashes only move money between jurors; jurors gain the pool's $5 rewards plus the
    deny-voters' half of forfeited bonds."""
    r = simulate(Params(), SMALL)
    y = r.yearly
    assert r.juror_earnings.sum() == pytest.approx(y["juror_rewards"].sum() + y["bonds_to_jurors"].sum())
    assert r.bonds_lost.sum() == pytest.approx(y["bonds_to_jurors"].sum() + y["bonds_to_pool"].sum())


def test_fraudsters_lose_bonds():
    r = simulate(Params(), World(n_drivers=1_000, years=5, mix=(0.45, 0.30, 0.10, 0.15)))
    lost = r.by_type(r.bonds_lost)
    assert lost["fraudster"] > 10 * lost["safe"]


def test_no_accidents_means_half_of_premiums_refunded():
    quiet = World(n_drivers=100, years=2, mix=(1, 0, 0, 0), catastrophe_prob=0)
    import mutua_sim.model as m

    saved = m.DRIVER_TYPES["safe"].copy()
    m.DRIVER_TYPES["safe"].update(accident=0.0, driving=(0.0, 0.0))
    try:
        r = simulate(Params(), quiet)
    finally:
        m.DRIVER_TYPES["safe"].update(saved)
    assert r.refunds_received.sum() == pytest.approx(0.5 * r.premiums_paid.sum())


def test_safe_drivers_get_more_back_per_dollar():
    r = simulate(Params(), World(n_drivers=1_000, years=5))
    rate = r.by_type(r.refunds_received / r.premiums_paid)
    assert rate["safe"] > rate["average"] > rate["risky"]


def test_fraud_ring_gets_more_fakes_approved():
    base = World(n_drivers=1_000, years=5, mix=(0.45, 0.30, 0.10, 0.15), seed=3)
    honest = simulate(Params(), base)
    ring = simulate(Params(), base.with_(ring_size=60))
    rate = lambda r: r.yearly["fake_approved"].sum() / max(1, r.yearly["fake_filed"].sum())  # noqa: E731
    assert rate(ring) > rate(honest)


def test_types_exist():
    assert TYPES == ["safe", "average", "risky", "fraudster"]


def test_prorata_never_leaves_a_hail_claimant_with_nothing():
    w = World(n_drivers=1_000, years=5, catastrophe_prob=1.0, seed=2)
    seq = simulate(Params(payout_mode="sequential"), w)
    pro = simulate(Params(), w)
    seq_hail = seq.claim_paid_fraction[seq.claim_in_catastrophe]
    pro_hail = pro.claim_paid_fraction[pro.claim_in_catastrophe]
    assert np.mean(seq_hail < 0.01) > 0.2  # many victims get nothing
    # Under pro-rata only the rare wrongly-denied claim gets nothing.
    assert np.percentile(pro_hail, 5) > 0.05


def test_claims_never_paid_more_than_asked():
    for mode in ["prorata", "sequential"]:
        r = simulate(Params(payout_mode=mode), World(n_drivers=300, years=3))
        assert (r.claim_paid_fraction <= 1.0 + 1e-9).all()


def test_every_genuine_accident_is_recorded():
    """Non-filers and wrongly denied victims count as paid 0, so nobody drops out of the stats."""
    r = simulate(Params(), World(n_drivers=1_000, years=5, catastrophe_prob=1.0, seed=2))
    y = r.yearly
    genuine_filed = y["claims_filed"].sum() - y["fake_filed"].sum()
    assert len(r.claim_paid_fraction) == genuine_filed + y["claims_suppressed"].sum()
    assert (r.claim_paid_fraction[~r.claim_filed] == 0).all()


def test_flat_pricing_charges_everyone_the_same():
    """Experiment 5's flat scheme: no value rate and a 1.0x history multiplier."""
    flat = Params(base_premium=25.0, value_rate=0.0, history_min=1.0, history_max=1.0)
    r = simulate(flat, SMALL)
    assert np.allclose(r.premiums_paid, 25.0 * 12 * SMALL.years)


def test_value_pricing_charges_expensive_cars_more():
    r = simulate(Params(history_min=1.0, history_max=1.0), SMALL)
    order = np.argsort(r.car_value)
    assert (np.diff(r.premiums_paid[order]) >= -1e-9).all()


def test_denial_penalty_cost_is_tracked():
    """No penalty -> no penalty cost; a bigger penalty costs denied claimants more."""
    w = World(n_drivers=1_000, years=4, mix=(0.45, 0.30, 0.10, 0.15))
    none = simulate(Params(penalty_denied=0.0), w).yearly
    half = simulate(Params(penalty_denied=0.5), w).yearly
    assert none["fake_denial_penalty_cost"].sum() == 0
    assert half["fake_denial_penalty_cost"].sum() > 0
    assert half["fake_bonds_lost"].sum() > 0
