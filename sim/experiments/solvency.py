"""Experiment 1: how much surplus to refund, how much one claim may take, and how to pay
claims when many arrive at once.

Part A sweeps refund share x per-claim cap (with the contract's pro-rata batch payouts).
Part B compares the old sequential payouts with pro-rata batches of different budgets, in hail
months. This experiment is why the contract switched to pro-rata in stage 7b.
Each configuration: 30 random 10-year pools of 1,000 drivers.
"""

import matplotlib.pyplot as plt
import numpy as np

from experiments.common import run_seeds, save, write_table
from mutua_sim.model import World
from mutua_sim.rules import Params

REFUND_SHARES = [0.25, 0.50, 0.75, 1.00]
CLAIM_CAPS = [0.10, 0.25, 0.50, 1.00]
SEEDS = 30
NORMAL = World()
STRESS = World(catastrophe_prob=0.20)


def claim_stats(runs):
    """Paid fractions of approved genuine claims, split into hail vs normal months."""
    f = np.concatenate([r.claim_paid_fraction for r in runs])
    c = np.concatenate([r.claim_in_catastrophe for r in runs])
    return f[~c], f[c]


def refund_rate(runs):
    return np.mean([r.refunds_received.sum() / r.premiums_paid.sum() for r in runs])


# --------------------------------------------------------------------------- part A


def heatmap(ax, data, title, fmt, cmap):
    im = ax.imshow(data, cmap=cmap, aspect="auto")
    ax.set_xticks(range(len(CLAIM_CAPS)), [f"{c:.0%}" for c in CLAIM_CAPS])
    ax.set_yticks(range(len(REFUND_SHARES)), [f"{s:.0%}" for s in REFUND_SHARES])
    ax.set_xlabel("max share of pool per claim")
    ax.set_ylabel("share of surplus refunded")
    ax.set_title(title)
    ax.grid(False)
    for (i, j), v in np.ndenumerate(data):
        ax.text(j, i, fmt.format(v), ha="center", va="center", fontsize=8)
    ax.add_patch(plt.Rectangle((0.5, 0.5), 1, 1, fill=False, lw=2, ec="black"))  # deployed
    return im


def part_a():
    rows = []
    for label, world in [("normal", NORMAL), ("stress", STRESS)]:
        shape = (len(REFUND_SHARES), len(CLAIM_CAPS))
        paid, refund, nothing = np.zeros(shape), np.zeros(shape), np.zeros(shape)
        for a, share in enumerate(REFUND_SHARES):
            for b, cap in enumerate(CLAIM_CAPS):
                runs = run_seeds(Params(refund_share=share, max_claim_share=cap), world, SEEDS)
                normal, hail = claim_stats(runs)
                allc = np.concatenate([normal, hail])
                paid[a, b] = allc.mean()
                refund[a, b] = refund_rate(runs)
                nothing[a, b] = np.mean(hail < 0.01) if len(hail) else 0.0
                rows.append([label, f"{share:.0%}", f"{cap:.0%}", f"{paid[a, b]:.1%}",
                             f"{refund[a, b]:.1%}", f"{nothing[a, b]:.1%}"])  # fmt: skip
        fig, axes = plt.subplots(1, 3, figsize=(15, 3.8))
        fig.subplots_adjust(wspace=0.45)
        heatmap(axes[0], paid, "Avg share of approved damage paid", "{:.1%}", "Greens")
        heatmap(axes[1], refund, "Refunds as share of premiums", "{:.1%}", "Blues")
        heatmap(axes[2], nothing, "Hail claimants paid nothing", "{:.1%}", "Reds")
        fig.suptitle(f"Refund share vs claim cap ({label}: hailstorm chance {world.catastrophe_prob:.0%}/yr)")
        save(fig, f"solvency_{label}")
    write_table(
        "solvency",
        "Experiment 1A: refund share vs per-claim cap",
        ["conditions", "refund share", "claim cap", "avg damage paid", "refund rate", "hail claimants paid nothing"],
        rows,
        notes=f"{SEEDS} runs x 10 years x 1,000 drivers per cell, pro-rata batch payouts (the contract). "
        "Deployed: 50% refund, 25% cap.",
    )


# --------------------------------------------------------------------------- part B

MODES = [
    ("sequential (old contract)", Params(payout_mode="sequential")),
    ("pro-rata, 50% budget", Params(batch_budget_share=0.50)),
    ("pro-rata, 75% budget", Params(batch_budget_share=0.75)),
    ("pro-rata, 100% budget (contract)", Params()),
]


def part_b():
    rows, hail_dists = [], []
    for label, p in MODES:
        runs = run_seeds(p, STRESS, SEEDS)
        normal, hail = claim_stats(runs)
        hail_dists.append(hail)
        rows.append([label, f"{normal.mean():.1%}", f"{hail.mean():.1%}", f"{np.percentile(hail, 10):.1%}",
                     f"{np.mean(hail < 0.01):.1%}", f"{refund_rate(runs):.1%}"])  # fmt: skip

    fig, ax = plt.subplots(figsize=(7, 4))
    bins = np.linspace(0, 1, 21)
    for (label, _), hail in zip(MODES, hail_dists):
        ax.hist(hail, bins=bins, histtype="step", lw=2, label=label, density=True)
    ax.set_xlabel("share of damage paid (hail-month claims)")
    ax.set_ylabel("density")
    ax.set_title("Who gets paid in a hailstorm?")
    ax.xaxis.set_major_formatter(lambda x, _: f"{x:.0%}")
    ax.legend(fontsize=8)
    save(fig, "payout_modes")

    write_table(
        "payout_modes",
        "Experiment 1B: paying many claims at once",
        ["payout mode", "normal claims paid", "hail claims paid (avg)", "worst-off 10% paid",
         "hail claimants paid nothing", "refund rate"],  # fmt: skip
        rows,
        notes=f"Stress conditions (hailstorm chance 20%/yr), {SEEDS} runs x 10 years x 1,000 drivers.",
    )


if __name__ == "__main__":
    part_a()
    part_b()
