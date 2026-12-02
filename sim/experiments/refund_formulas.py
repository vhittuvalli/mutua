"""Experiment 2: how should safety scores turn into refunds?

Compares the contract's linear formula with alternatives, on two goals that pull against each
other:
  - incentive: safe drivers should get clearly more back per dollar than risky ones
  - insurance: drivers shouldn't skip genuine claims just to protect their refund
30 random 10-year pools of 1,000 rational drivers per formula.
"""

import matplotlib.pyplot as plt
import numpy as np

from experiments.common import run_seeds, save, write_table
from mutua_sim.model import TYPES, World
from mutua_sim.rules import Params

SEEDS = 30
FORMULAS = [
    ("no claims only", Params(refund_formula="no_claims")),
    ("linear (old contract)", Params(refund_formula="linear")),
    ("squared (contract)", Params(refund_formula="squared")),
    ("threshold 70%", Params(refund_formula="threshold", threshold=0.7)),
]


def summarize(runs):
    rate = {t: np.mean([r.by_type(r.refunds_received / r.premiums_paid)[t] for r in runs]) for t in TYPES}
    filed = sum(r.claim_filed.sum() for r in runs)
    victims = sum(len(r.claim_filed) for r in runs)
    suppressed_value = sum(r.yearly["suppressed_value"].sum() for r in runs)
    damage_paid = np.mean(np.concatenate([r.claim_paid_fraction for r in runs]))
    return rate, 1 - filed / victims, suppressed_value / len(runs), damage_paid


def main():
    rows, rates, suppression = [], {}, {}
    for label, p in FORMULAS:
        rate, supp, supp_value, paid = summarize(run_seeds(p, World(), SEEDS))
        rates[label], suppression[label] = rate, supp
        rows.append([label] + [f"{rate[t]:.1%}" for t in TYPES]
                    + [f"{rate['safe'] / max(rate['risky'], 1e-9):.1f}x", f"{supp:.1%}",
                       f"${supp_value / 10:,.0f}", f"{paid:.1%}"])  # fmt: skip

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(12, 4), gridspec_kw={"width_ratios": [2, 1]})
    x = np.arange(len(TYPES))
    width = 0.2
    for k, (label, _) in enumerate(FORMULAS):
        ax1.bar(x + (k - 1.5) * width, [rates[label][t] for t in TYPES], width, label=label)
    ax1.set_xticks(x, TYPES)
    ax1.set_ylabel("refund per $ of premium")
    ax1.yaxis.set_major_formatter(lambda v, _: f"{v:.0%}")
    ax1.set_title("Who gets money back?")
    ax1.legend(fontsize=8)
    ax2.bar(range(len(FORMULAS)), [suppression[l] for l, _ in FORMULAS], color="tab:red")
    ax2.set_xticks(range(len(FORMULAS)), [l for l, _ in FORMULAS], rotation=20, ha="right", fontsize=8)
    ax2.yaxis.set_major_formatter(lambda v, _: f"{v:.0%}")
    ax2.set_title("Genuine accidents not claimed")
    save(fig, "refund_formulas")

    write_table(
        "refund_formulas",
        "Experiment 2: refund formulas",
        ["formula"] + [f"{t} refund/$" for t in TYPES]
        + ["safe vs risky", "accidents not claimed", "unclaimed damage / yr", "avg damage paid"],  # fmt: skip
        rows,
        notes=f"{SEEDS} runs x 10 years x 1,000 drivers each. Drivers skip a genuine claim when the "
        "lost refund plus next year's premium increase exceeds the payout. Caveat: the smallest "
        "accident in the model is 2% of the car's value (~$400), which always beats the ~$25 a claim "
        "costs in refund and premium. Under the old first-come-first-served payouts drivers skipped "
        "claims (2.5%) only because a hailstorm had drained the pool; with pro-rata batches nobody "
        "does. So this column does not yet test whether a formula discourages small claims.",
    )


if __name__ == "__main__":
    main()
