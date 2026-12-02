"""Experiment 4: how big must a fraud ring be to capture juries, and does it pay?

A ring of colluding members registers as jurors and always approves its own fake claims. A
ring member's claim is approved if 3+ of the 5 seats go to other ring members. With J eligible
jurors of whom R are in the ring (claimant excluded), the chance follows the hypergeometric
distribution; we check it by simulation and compare the ring's yearly cost with its expected
fraud income.
"""

from math import comb

import matplotlib.pyplot as plt
import numpy as np

from experiments.common import save, write_table
from mutua_sim.rules import Params, claimant_bond, monthly_premium

JURORS = 300  # registered jurors in a 1,000-member pool (30%)
FAKE_CLAIM = 9_000.0  # typical fake claim (30-60% of a $20k car)
CLAIMS_PER_MEMBER_YEAR = 1  # each ring member files one fake claim a year
RING_SIZES = [1, 5, 10, 20, 30, 45, 60, 90, 120, 150]
BOND = claimant_bond(FAKE_CLAIM, Params())  # contract bond ($1,000 cap), lost when a fake is caught


def capture_prob(ring: int, jurors: int, seats: int = 5, need: int = 3) -> float:
    """P(at least `need` of `seats` go to the ring's other members). The claimant is a ring
    member but excluded from their own jury, so ring-1 friends among jurors-1 candidates."""
    friends, pool = ring - 1, jurors - 1
    if friends < need:
        return 0.0
    return sum(comb(friends, k) * comb(pool - friends, seats - k) for k in range(need, seats + 1)) / comb(pool, seats)


def simulated_capture(ring: int, jurors: int, trials: int, rng) -> float:
    friends = ring - 1
    hits = 0
    for _ in range(trials):
        seats = rng.choice(jurors - 1, size=5, replace=False)
        hits += (seats < friends).sum() >= 3
    return hits / trials


def main():
    rng = np.random.default_rng(0)
    yearly_cost = 12 * monthly_premium(20_000, None, Params()) + 0  # stake is returned
    rows, exact, sim = [], [], []
    for ring in RING_SIZES:
        p = capture_prob(ring, JURORS)
        s = simulated_capture(ring, JURORS, 20_000, rng)
        exact.append(p)
        sim.append(s)
        # Uncaptured fakes still face honest jurors, who catch ~99% of them; ignore that income.
        income = ring * CLAIMS_PER_MEMBER_YEAR * p * FAKE_CLAIM
        cost = ring * yearly_cost
        bond_lost = ring * CLAIMS_PER_MEMBER_YEAR * (1 - p) * BOND
        rows.append([ring, f"{ring / JURORS:.0%}", f"{p:.2%}", f"{s:.2%}",
                     f"${income:,.0f}", f"${cost:,.0f}", f"${income - cost:+,.0f}",
                     f"${income - cost - bond_lost:+,.0f}"])  # fmt: skip

    fig, ax = plt.subplots(figsize=(7, 4))
    shares = np.array(RING_SIZES) / JURORS
    ax.plot(shares, exact, label="exact (hypergeometric)", lw=2)
    ax.scatter(shares, sim, color="tab:red", zorder=3, s=18, label="simulated")
    ax.set_xlabel("ring's share of registered jurors")
    ax.set_ylabel("chance a ring member's fake claim is approved")
    ax.xaxis.set_major_formatter(lambda v, _: f"{v:.0%}")
    ax.yaxis.set_major_formatter(lambda v, _: f"{v:.0%}")
    ax.set_title(f"Fraud ring capture rate ({JURORS} jurors, 5 per jury, 3 to win)")
    ax.legend()
    save(fig, "fraud_ring")

    write_table(
        "fraud_ring",
        "Experiment 4: fraud ring size vs jury capture and profit",
        ["ring members", "share of jurors", "capture chance (exact)", "capture (simulated)",
         "fraud income / yr", "ring's premiums / yr", "net / yr (no bond)", "net / yr with bond"],  # fmt: skip
        rows,
        notes=f"{JURORS} registered jurors. Each ring member pays a $20k-car premium "
        f"(${yearly_cost:,.0f}/yr) and files one ${FAKE_CLAIM:,.0f} fake claim a year. "
        "Ignores the 25% per-claim cap and safety penalties, so it overstates the ring's profit. "
        f"The last column adds the contract's claimant bond (10%, max $1,000: ${BOND:,.0f} here), "
        "lost on every fake that's caught.",
    )


if __name__ == "__main__":
    main()
