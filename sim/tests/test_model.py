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
    """End balance = reserve + premiums - payouts - juror rewards - refunds."""
    r = simulate(Params(), SMALL.with_(initial_reserve=5_000))
    y = r.yearly
    expected = 5_000 + y["premiums"].sum() - y["payouts"].sum() - y["juror_rewards"].sum()
    expected -= r.refunds_received.sum()
    assert y["end_balance"][-1] == pytest.approx(expected)
    assert y["end_balance"].min() >= -1e-6


def test_juror_settlements_net_to_rewards():
    """Slashes only move money between jurors; the pool pays just the $5 rewards."""
    r = simulate(Params(), SMALL)
    assert r.juror_earnings.sum() == pytest.approx(r.yearly["juror_rewards"].sum())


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
