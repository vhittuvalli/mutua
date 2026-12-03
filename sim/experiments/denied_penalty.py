"""Experiment 6: how big should the safety penalty for a denied claim be?

When a jury denies a claim, the claimant loses PENALTY_DENIED of their safety score (50% in the
contract). It was added (stage 6) to make fake claims costly. Since stage 7b a denied claimant
also forfeits their bond, so the penalty may now mostly punish the ~1% of honest claimants who
are wrongly denied. This sweeps the penalty and measures both sides:

  deterrence - is a fake claim still a losing bet? Expected value per fake claim filed:
               (payouts on approved fakes - bonds lost - penalty costs) / fakes filed.
               Also: does a fraudster end the run better off than an identical honest driver?
  harm       - what the penalty costs an honest claimant who is wrongly denied (lost refund
               this year + higher premium next year), on top of the claim and bond they lose.

Penalty cost is measured against the score the claimant would have had without the penalty.
Two worlds: honest juries, and a fraud ring holding 20% of the jurors (where fakes get through
more often). Both use a fraud-heavy mix (15% fraudsters) so fraudster results are stable.
"""

import matplotlib.pyplot as plt
import numpy as np

from experiments.common import run_seeds, save, write_table
from mutua_sim.model import TYPES, World
from mutua_sim.rules import Params

SEEDS = 30
PENALTIES = [0.0, 0.10, 0.25, 0.50]
MIX = (0.45, 0.30, 0.10, 0.15)
WORLDS = {
    "honest juries": World(mix=MIX),
    "fraud ring (20% of jurors)": World(mix=MIX, ring_size=60),
}


def total(runs, key):
    return sum(r.yearly[key].sum() for r in runs)


def net_per_year(r, type_name):
    """Money a driver of this type ends up with per year: claims + refunds - premiums - bonds."""
    m = r.driver_type == TYPES.index(type_name)
    net = r.payouts_received + r.refunds_received - r.premiums_paid - r.bonds_lost
    return net[m].mean() / r.years


def summarize(runs):
    fake_filed = total(runs, "fake_filed")
    fake_ev = (total(runs, "fake_paid") - total(runs, "fake_bonds_lost") - total(runs, "fake_denial_penalty_cost")) / fake_filed
    wrongful = total(runs, "genuine_denied")
    harm = total(runs, "wrongful_denial_penalty_cost") / max(wrongful, 1)
    bond = total(runs, "genuine_bonds_lost") / max(wrongful, 1)
    fraud_edge = np.mean([net_per_year(r, "fraudster") - net_per_year(r, "average") for r in runs])
    wrongful_per_1000 = wrongful / sum(r.years * len(r.driver_type) for r in runs) * 1000
    return dict(fake_ev=fake_ev, fraud_edge=fraud_edge, harm=harm, bond=bond, wrongful=wrongful_per_1000)


def main():
    rows, curves = [], {}
    for world_name, world in WORLDS.items():
        curves[world_name] = []
        for pen in PENALTIES:
            s = summarize(run_seeds(Params(penalty_denied=pen), world, SEEDS))
            curves[world_name].append(s)
            label = f"{pen:.0%}" + (" (contract)" if pen == Params().penalty_denied else "")
            rows.append([world_name, label, f"${s['fake_ev']:+,.0f}", f"${s['fraud_edge']:+,.0f}",
                         f"{s['wrongful']:.1f}", f"${s['harm']:,.0f}", f"${s['bond']:,.0f}"])  # fmt: skip

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(12, 4))
    xs = [p * 100 for p in PENALTIES]
    for world_name, ss in curves.items():
        ax1.plot(xs, [s["fake_ev"] for s in ss], marker="o", label=world_name)
    ax1.axhline(0, color="black", lw=0.8, ls="--")
    ax1.set_xlabel("denied-claim penalty (score points)")
    ax1.set_ylabel("expected value of one fake claim ($)")
    ax1.set_title("Deterrence: does faking pay?")
    ax1.legend(fontsize=8)
    ss = curves["honest juries"]
    ax2.bar(xs, [s["harm"] for s in ss], width=6, color="tab:red", label="penalty cost")
    ax2.bar(xs, [s["bond"] for s in ss], width=6, bottom=[s["harm"] for s in ss], color="tab:gray", label="bond lost")
    ax2.set_xlabel("denied-claim penalty (score points)")
    ax2.set_ylabel("$ lost per wrongful denial (excl. the claim)")
    ax2.set_title("Harm: cost to an honest claimant wrongly denied")
    ax2.legend(fontsize=8)
    save(fig, "denied_penalty")

    write_table(
        "denied_penalty",
        "Experiment 6: safety penalty for a denied claim",
        ["world", "penalty", "value of one fake claim", "fraudster vs honest driver / yr",
         "wrongful denials / 1,000 members / yr", "penalty cost per wrongful denial",
         "bond lost per wrongful denial"],  # fmt: skip
        rows,
        notes=f"{SEEDS} runs x 10 years x 1,000 drivers (15% fraudsters) per cell. 'Value of one fake "
        "claim' = (payouts on approved fakes - bonds lost - penalty costs) / fakes filed; negative = "
        "faking loses money. 'Fraudster vs honest driver' compares a fraudster's yearly net (claims + "
        "refunds - premiums - bonds) with an average driver's, who has the same accident risk but "
        "files no fakes. Penalty cost = refund lost that year + premium increase the next year. The "
        "wrongly denied claimant also loses the claim itself (not included).",
    )


if __name__ == "__main__":
    main()
