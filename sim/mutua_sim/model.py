"""Agent-based Monte Carlo simulation of a Mutua pool.

Drivers pay premiums monthly, have accidents, file claims (or decide a small claim isn't worth
it), juries decide claims, and refunds are paid at each year end, all using the contract rules
in rules.py. One call to `simulate` runs one pool for `world.years` years.
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace

import numpy as np

from .rules import (
    Params,
    bond_to_jurors,
    claimant_bond,
    claim_payout,
    claim_penalty,
    prorata_payouts,
    history_multiplier,
    jury_verdict,
    juror_settlement,
    monthly_premium,
    refund_pot,
    refunds,
    score_weight,
)

# Driver behaviour, per type. Monthly accident probabilities are calibrated so the pool-wide
# rate is ~6% of cars per year, close to US collision claim frequency.
DRIVER_TYPES = {
    "safe": dict(accident=0.003, at_fault=0.30, driving=(0.00, 0.05), fake=0.0),
    "average": dict(accident=0.005, at_fault=0.50, driving=(0.00, 0.15), fake=0.0),
    "risky": dict(accident=0.012, at_fault=0.75, driving=(0.10, 0.40), fake=0.0),
    "fraudster": dict(accident=0.005, at_fault=0.50, driving=(0.00, 0.15), fake=0.02),
}
TYPES = list(DRIVER_TYPES)


@dataclass(frozen=True)
class World:
    """Everything about the environment that isn't a protocol rule."""

    n_drivers: int = 1_000
    years: int = 10
    mix: tuple[float, ...] = (0.50, 0.35, 0.13, 0.02)  # safe, average, risky, fraudster
    juror_fraction: float = 0.30  # share of members registered as jurors
    juror_accuracy: float = 0.90  # chance an honest juror judges a claim correctly
    catastrophe_prob: float = 0.05  # chance per year of a hailstorm
    catastrophe_share: float = 0.10  # share of cars a hailstorm damages
    initial_reserve: float = 0.0  # money in the pool at launch
    rational_claims: bool = True  # drivers skip claims that cost them more than they pay
    ring_size: int = 0  # fraudsters who are jurors and approve each other's claims
    seed: int = 0

    def with_(self, **changes) -> "World":
        return replace(self, **changes)


@dataclass
class Results:
    """Per-year totals plus per-driver totals over the whole run."""

    years: int
    driver_type: np.ndarray  # index into TYPES
    car_value: np.ndarray
    premiums_paid: np.ndarray  # per driver, whole run
    refunds_received: np.ndarray
    payouts_received: np.ndarray
    juror_earnings: np.ndarray
    bonds_lost: np.ndarray  # claimant bonds forfeited on denied claims
    yearly: dict[str, np.ndarray] = field(default_factory=dict)  # name -> array[years]
    # One entry per genuine accident: share of the damage actually paid (0 if the victim
    # decided not to file, or the claim was wrongly denied), and whether it happened in a
    # hailstorm month. Counting non-filers matters: if the pool is nearly empty, victims stop
    # filing, and looking only at filed claims would hide them.
    claim_paid_fraction: np.ndarray = field(default_factory=lambda: np.zeros(0))
    claim_in_catastrophe: np.ndarray = field(default_factory=lambda: np.zeros(0, dtype=bool))
    claim_filed: np.ndarray = field(default_factory=lambda: np.zeros(0, dtype=bool))

    def by_type(self, values: np.ndarray) -> dict[str, float]:
        """Mean of a per-driver array for each driver type."""
        return {t: float(values[self.driver_type == i].mean()) for i, t in enumerate(TYPES)}


def _severity(rng: np.random.Generator, n: int) -> np.ndarray:
    """Damage as a share of car value: 70% minor, 25% moderate, 5% total loss."""
    kind = rng.random(n)
    minor = rng.uniform(0.02, 0.10, n)
    moderate = rng.uniform(0.10, 0.40, n)
    return np.where(kind < 0.70, minor, np.where(kind < 0.95, moderate, 1.0))


def simulate(p: Params = Params(), w: World = World()) -> Results:
    rng = np.random.default_rng(w.seed)
    n = w.n_drivers

    # --- drivers -----------------------------------------------------------------------
    dtype = rng.choice(len(TYPES), size=n, p=np.array(w.mix) / sum(w.mix))
    car_value = np.clip(rng.lognormal(np.log(20_000), 0.5, n), 5_000, 80_000)
    accident_p = np.array([DRIVER_TYPES[t]["accident"] for t in TYPES])[dtype]
    at_fault_p = np.array([DRIVER_TYPES[t]["at_fault"] for t in TYPES])[dtype]
    fake_p = np.array([DRIVER_TYPES[t]["fake"] for t in TYPES])[dtype]
    driving_lo = np.array([DRIVER_TYPES[t]["driving"][0] for t in TYPES])[dtype]
    driving_hi = np.array([DRIVER_TYPES[t]["driving"][1] for t in TYPES])[dtype]

    # --- jurors (and an optional fraud ring among them) -----------------------------------
    is_juror = rng.random(n) < w.juror_fraction
    in_ring = np.zeros(n, dtype=bool)
    if w.ring_size:
        fraudsters = np.flatnonzero(dtype == TYPES.index("fraudster"))
        ring = rng.choice(fraudsters, size=min(w.ring_size, len(fraudsters)), replace=False)
        in_ring[ring] = True
        is_juror[ring] = True
    juror_ids = np.flatnonzero(is_juror)

    # --- running state -----------------------------------------------------------------
    balance = w.initial_reserve
    last_score: list[float | None] = [None] * n
    refund_rate_est = 0.0  # refund per $ of weight last year, used by rational drivers

    premiums_paid = np.zeros(n)
    refunds_received = np.zeros(n)
    payouts_received = np.zeros(n)
    juror_earnings = np.zeros(n)
    bonds_lost = np.zeros(n)

    yearly_keys = [
        "premiums", "payouts", "juror_rewards", "refund_pot", "end_balance",
        "claims_filed", "claims_suppressed", "suppressed_value", "fake_filed", "fake_approved",
        "genuine_denied", "shortfall", "catastrophe", "bonds_to_jurors", "bonds_to_pool",
        "fake_paid", "fake_bonds_lost", "genuine_bonds_lost",
        # What the denied-claim safety penalty cost claimants: refund lost this year plus the
        # premium increase next year (bond excluded), for honest vs fake claims.
        "wrongful_denial_penalty_cost", "fake_denial_penalty_cost",
    ]  # fmt: skip
    yearly = {k: np.zeros(w.years) for k in yearly_keys}
    paid_fraction: list[float] = []
    in_catastrophe: list[bool] = []
    filed: list[bool] = []

    for year in range(w.years):
        score = np.ones(n)
        claim_free = np.ones(n, dtype=bool)
        hist = np.array([history_multiplier(s, p) for s in last_score])
        premium = (p.base_premium + car_value * p.value_rate) * hist  # = monthly_premium
        year_premiums = np.zeros(n)
        catastrophe_month = rng.integers(12) if rng.random() < w.catastrophe_prob else -1
        yearly["catastrophe"][year] = catastrophe_month >= 0
        y = {k: 0.0 for k in yearly_keys}
        denials: list[tuple[int, float, bool]] = []  # (driver, score points lost, genuine)

        for month in range(12):
            # Everyone pays this month's premium.
            balance += premium.sum()
            year_premiums += premium
            y["premiums"] += premium.sum()

            # Genuine accidents (plus a hailstorm, which is nobody's fault).
            crashed = rng.random(n) < accident_p
            severity = np.zeros(n)
            severity[crashed] = _severity(rng, crashed.sum())
            fault = crashed & (rng.random(n) < at_fault_p)
            if month == catastrophe_month:
                hail = rng.random(n) < w.catastrophe_share
                severity[hail] = np.maximum(severity[hail], rng.uniform(0.15, 0.40, hail.sum()))
                fault[hail & ~crashed] = False
                crashed |= hail
            # Fake claims from fraudsters (only if they didn't really crash this month).
            fake = ~crashed & (rng.random(n) < fake_p)

            batch: list[tuple[int, float, bool, bool]] = []  # prorata: approved this month

            def _record_payout(i, amount, paid, genuine, at_fault_verdict, _y=y, _cat=month == catastrophe_month):
                payouts_received[i] += paid
                _y["fake_paid"] += 0.0 if genuine else paid
                _y["shortfall"] += amount - paid if genuine else 0.0
                _y["fake_approved"] += not genuine
                if genuine:
                    paid_fraction.append(paid / amount)
                    in_catastrophe.append(_cat)
                    filed.append(True)
                score[i] = max(0.0, score[i] - claim_penalty(True, at_fault_verdict, paid, car_value[i], p))

            claimants = np.flatnonzero(crashed | fake)
            rng.shuffle(claimants)
            for i in claimants:
                genuine = bool(crashed[i])
                amount = car_value[i] * (severity[i] if genuine else rng.uniform(0.30, 0.60))
                available = balance

                if genuine and w.rational_claims:
                    # Would filing cost more (lost refund + higher premium) than it pays?
                    payout = claim_payout(amount, available, p)
                    new_score = max(0.0, score[i] - claim_penalty(True, bool(fault[i]), payout, car_value[i], p))
                    w_now, w_after = score_weight(
                        np.array([score[i], new_score]), p, np.array([claim_free[i], False])
                    )
                    refund_loss = refund_rate_est * year_premiums[i] * 12 / (month + 1) * (w_now - w_after)
                    base = p.base_premium + car_value[i] * p.value_rate
                    premium_rise = 12 * base * (history_multiplier(new_score, p) - history_multiplier(score[i], p))
                    if payout <= refund_loss + premium_rise:
                        y["claims_suppressed"] += 1
                        y["suppressed_value"] += amount
                        paid_fraction.append(0.0)
                        in_catastrophe.append(month == catastrophe_month)
                        filed.append(False)
                        continue

                y["claims_filed"] += 1
                y["fake_filed"] += not genuine
                claim_free[i] = False

                # Jury: 5 random jurors other than the claimant.
                pool_ids = juror_ids[juror_ids != i]
                jury = rng.choice(pool_ids, size=p.jury_size, replace=False)
                votes = []
                for j in jury:
                    if in_ring[j] and in_ring[i]:
                        votes.append(True)  # ring members always approve each other
                    else:
                        correct = rng.random() < w.juror_accuracy
                        votes.append(genuine if correct else not genuine)
                approves = sum(votes)
                verdict = jury_verdict(approves, len(votes) - approves, p)
                approved = verdict == "approved"

                # Fault is voted separately; honest jurors get it right with the same accuracy.
                fault_votes = sum(
                    (rng.random() < w.juror_accuracy) == bool(fault[i]) for _ in jury
                )
                at_fault_verdict = fault_votes * 2 > len(jury)

                if approved and p.payout_mode == "prorata":
                    batch.append((i, amount, genuine, at_fault_verdict))  # paid at month end
                elif approved:
                    paid = claim_payout(amount, balance, p)
                    balance -= paid
                    y["payouts"] += paid
                    _record_payout(i, amount, paid, genuine, at_fault_verdict)
                else:
                    y["genuine_denied"] += genuine
                    if genuine:  # wrongly denied: the victim got nothing
                        paid_fraction.append(0.0)
                        in_catastrophe.append(month == catastrophe_month)
                        filed.append(True)
                    before = score[i]
                    score[i] = max(0.0, score[i] - claim_penalty(False, at_fault_verdict, 0.0, car_value[i], p))
                    denials.append((i, before - score[i], genuine))

                # Denied: the claimant's bond is split between the deny-voters and the pool.
                bonus = 0.0
                if not approved:
                    bond = claimant_bond(amount, p)
                    bonus = bond_to_jurors(amount, p)
                    bonds_lost[i] += bond
                    y["genuine_bonds_lost" if genuine else "fake_bonds_lost"] += bond
                    balance += bond - bonus
                    y["bonds_to_jurors"] += bonus
                    y["bonds_to_pool"] += bond - bonus
                gains = juror_settlement(votes, approved, p, bonus)
                rewards = sum(p.juror_reward for g in gains if g > 0)
                balance -= rewards
                y["juror_rewards"] += rewards
                juror_earnings[jury] += gains

            if batch:  # prorata: pay this month's approved claims together
                amounts = np.array([b[1] for b in batch])
                paid_all = prorata_payouts(amounts, balance, p)
                balance -= paid_all.sum()
                y["payouts"] += paid_all.sum()
                for (i, amount, genuine, at_fault_verdict), paid in zip(batch, paid_all):
                    _record_payout(i, amount, paid, genuine, at_fault_verdict)

        # Year end: driving-data penalties, then refunds.
        score = np.maximum(0.0, score - rng.uniform(driving_lo, driving_hi))
        pot = refund_pot(y["premiums"], y["payouts"] + y["juror_rewards"], balance, p)
        paid_refunds = refunds(pot, year_premiums, score, p, claim_free)
        balance -= paid_refunds.sum()
        y["refund_pot"] = pot
        y["end_balance"] = balance

        total_weight = (year_premiums * score_weight(score, p, claim_free)).sum()
        refund_rate_est = pot / total_weight if total_weight > 0 else 0.0

        # Cost of each denied-claim penalty: compare with the score the claimant would have had
        # without it (this year's refund, and next year's premium multiplier).
        for i, points, genuine in denials:
            s, s_cf = score[i], min(1.0, score[i] + points)
            w_actual, w_cf = score_weight(np.array([s, s_cf]), p, np.array([False, False]))
            refund_lost = refund_rate_est * year_premiums[i] * (w_cf - w_actual)
            base = p.base_premium + car_value[i] * p.value_rate
            premium_rise = 12 * base * (history_multiplier(s, p) - history_multiplier(s_cf, p))
            y["wrongful_denial_penalty_cost" if genuine else "fake_denial_penalty_cost"] += refund_lost + premium_rise
        premiums_paid += year_premiums
        refunds_received += paid_refunds
        last_score = list(score)
        for k in yearly_keys:
            if k != "catastrophe":
                yearly[k][year] = y[k]

    return Results(
        years=w.years,
        driver_type=dtype,
        car_value=car_value,
        premiums_paid=premiums_paid,
        refunds_received=refunds_received,
        payouts_received=payouts_received,
        juror_earnings=juror_earnings,
        bonds_lost=bonds_lost,
        yearly=yearly,
        claim_paid_fraction=np.array(paid_fraction),
        claim_in_catastrophe=np.array(in_catastrophe, dtype=bool),
        claim_filed=np.array(filed, dtype=bool),
    )


def sanity_premium(car_value: float, p: Params = Params()) -> float:
    """Convenience: a new member's monthly premium."""
    return monthly_premium(car_value, None, p)
