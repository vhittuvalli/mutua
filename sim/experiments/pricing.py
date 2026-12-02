"""Experiment 5: flat premiums vs risk-based pricing.

Stage 7 replaced a flat $100/month premium with risk-based pricing: (base + car value x rate) x a
multiplier from last year's safety score. This compares four pricing schemes:
  flat           - everyone pays the same
  value only     - premium grows with the car's value, no history multiplier
  history only   - flat premium x last year's safety multiplier
  value + history - the contract

Each scheme is scaled so the pool collects the same total premiums as the contract, so only *who*
pays changes, not how much. The question is fairness: does each group of drivers get back in
claims roughly what it pays in (net of refunds), or does one group subsidize another?

  subsidy index = (group's claims received / group's net premiums) / (same ratio, whole pool)

1.0 means the group pays its own way. Above 1, others subsidize it; below 1, it subsidizes others.
30 random 10-year pools of 1,000 drivers per scheme.

Part B widens the history multiplier's range (the contract uses 0.9x-1.5x), to see how much of
the safe-to-risky subsidy it can remove.
"""

import matplotlib.pyplot as plt
import numpy as np

from experiments.common import run_seeds, save, write_table
from mutua_sim.model import TYPES, World
from mutua_sim.rules import Params

SEEDS = 30
WORLD = World()
CONTRACT = Params()
NO_HISTORY = dict(history_min=1.0, history_max=1.0)
SCHEMES = {
    "flat": CONTRACT.with_(value_rate=0.0, **NO_HISTORY),
    "value only": CONTRACT.with_(**NO_HISTORY),
    "history only": CONTRACT.with_(value_rate=0.0),
    "value + history (contract)": CONTRACT,
}
CHEAP, EXPENSIVE = 15_000, 30_000  # car value groups


def total_premiums(runs):
    return sum(r.premiums_paid.sum() for r in runs)


def calibrate(p: Params, target: float) -> Params:
    """Scale base premium and value rate so the scheme collects `target` in total."""
    collected = total_premiums(run_seeds(p, WORLD, 4))
    if p.value_rate == 0:  # flat schemes: the base premium is all there is
        p = p.with_(base_premium=p.base_premium + CONTRACT.value_rate * 20_000)
        collected = total_premiums(run_seeds(p, WORLD, 4))
    k = target / collected
    return p.with_(base_premium=p.base_premium * k, value_rate=p.value_rate * k)


def groups(r):
    """Boolean masks for each driver group in one run."""
    g = {t: r.driver_type == i for i, t in enumerate(TYPES)}
    g["cheap car (<$15k)"] = r.car_value < CHEAP
    g["expensive car (>$30k)"] = r.car_value > EXPENSIVE
    return g


def subsidy_index(runs):
    """Per group: claims received per $ of net premium, relative to the whole pool."""
    claims, net = {}, {}
    for r in runs:
        paid_in = r.premiums_paid - r.refunds_received
        for name, mask in groups(r).items():
            claims[name] = claims.get(name, 0.0) + r.payouts_received[mask].sum()
            net[name] = net.get(name, 0.0) + paid_in[mask].sum()
    pool = sum(r.payouts_received.sum() for r in runs) / sum((r.premiums_paid - r.refunds_received).sum() for r in runs)
    return {name: claims[name] / net[name] / pool for name in claims}


def yearly_net_cost(runs, type_name):
    i = TYPES.index(type_name)
    per_driver = [((r.premiums_paid - r.refunds_received)[r.driver_type == i]).mean() / r.years for r in runs]
    return float(np.mean(per_driver))


def main():
    target = total_premiums(run_seeds(CONTRACT, WORLD, 4))
    results = {}
    rows = []
    for name, p in SCHEMES.items():
        p = p if name.endswith("(contract)") else calibrate(p, target)
        runs = run_seeds(p, WORLD, SEEDS)
        idx = subsidy_index(runs)
        results[name] = idx
        spread = max(idx.values()) / min(idx.values())
        refund_rate = np.mean([r.refunds_received.sum() / r.premiums_paid.sum() for r in runs])
        rows.append([name, f"${p.base_premium:.2f} + {p.value_rate * 100:.3f}% of value"]
                    + [f"{idx[g]:.2f}" for g in idx]
                    + [f"{spread:.1f}x", f"${yearly_net_cost(runs, 'safe'):,.0f}",
                       f"${yearly_net_cost(runs, 'risky'):,.0f}", f"{refund_rate:.1%}"])  # fmt: skip

    group_names = list(next(iter(results.values())))
    fig, ax = plt.subplots(figsize=(11, 4))
    x = np.arange(len(group_names))
    width = 0.2
    for k, (name, idx) in enumerate(results.items()):
        ax.bar(x + (k - 1.5) * width, [idx[g] for g in group_names], width, label=name)
    ax.axhline(1.0, color="black", lw=0.8, ls="--")
    ax.set_xticks(x, group_names, fontsize=9)
    ax.set_ylabel("subsidy index (1.0 = pays its own way)")
    ax.set_title("Who subsidizes whom? Claims received per $ paid, relative to the pool")
    ax.legend(fontsize=8)
    save(fig, "pricing")

    write_table(
        "pricing",
        "Experiment 5: flat vs risk-based pricing",
        ["scheme", "monthly premium (before history)"] + group_names
        + ["max/min spread", "safe net cost / yr", "risky net cost / yr", "refund rate"],  # fmt: skip
        rows,
        notes=f"{SEEDS} runs x 10 years x 1,000 drivers per scheme, each scaled to collect the same "
        "total premiums as the contract. Group columns are the subsidy index: claims received per $ "
        "of net premium (premiums - refunds), relative to the whole pool. 1.0 = pays its own way, "
        ">1 = subsidized by others, <1 = subsidizing others. Spread = most-subsidized / "
        "least-subsidized group. Fraudsters' claims include approved fakes. Not modeled: under "
        "unfair pricing, overcharged safe drivers would leave (adverse selection), making it worse.",
    )


HISTORY_MAX = [1.5, 2.0, 3.0, 4.0]


def part_b():
    target = total_premiums(run_seeds(CONTRACT, WORLD, 4))
    rows, curves = [], {g: [] for g in ["safe", "average", "risky"]}
    for hmax in HISTORY_MAX:
        p = CONTRACT.with_(history_max=hmax)
        p = p if hmax == CONTRACT.history_max else calibrate(p, target)
        runs = run_seeds(p, WORLD, SEEDS)
        idx = subsidy_index(runs)
        for g in curves:
            curves[g].append(idx[g])
        label = f"0.9x - {hmax:.1f}x" + (" (contract)" if hmax == CONTRACT.history_max else "")
        rows.append([label, f"{idx['safe']:.2f}", f"{idx['average']:.2f}", f"{idx['risky']:.2f}",
                     f"{idx['risky'] / idx['safe']:.1f}x", f"${yearly_net_cost(runs, 'safe'):,.0f}",
                     f"${yearly_net_cost(runs, 'risky'):,.0f}"])  # fmt: skip

    fig, ax = plt.subplots(figsize=(6, 4))
    for g, ys in curves.items():
        ax.plot(HISTORY_MAX, ys, marker="o", label=g)
    ax.axhline(1.0, color="black", lw=0.8, ls="--")
    ax.set_xlabel("premium multiplier after a score-0 year")
    ax.set_ylabel("subsidy index")
    ax.set_title("A wider history multiplier vs driver cross-subsidy")
    ax.legend()
    save(fig, "pricing_history_range")

    write_table(
        "pricing_history_range",
        "Experiment 5B: how wide should the history multiplier be?",
        ["history multiplier range", "safe", "average", "risky", "risky vs safe",
         "safe net cost / yr", "risky net cost / yr"],  # fmt: skip
        rows,
        notes=f"Contract pricing with a wider multiplier, rescaled to the same total premiums. "
        f"{SEEDS} runs x 10 years x 1,000 drivers. Subsidy index as in 5A (1.0 = pays its own way).",
    )


if __name__ == "__main__":
    main()
    part_b()
