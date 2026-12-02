"""Experiment 3: how should jurors be paid?

A juror on a jury can be:
  diligent - reads the evidence (costs EFFORT_COST of their time), right 90% of the time
  lazy     - always votes "approve" without reading. The best lazy strategy, because most
             claims are genuine, so "approve" usually matches the majority.
  no-show  - never votes
Honest juries only work if diligent beats lazy *after* the effort cost. The bond schemes test
the fix: a claimant bond, refunded if approved; if denied, (part of) it goes to the deny-voters.
For each pay scheme we estimate a juror's expected profit per claim for each strategy (the other
4 jurors diligent), and how often fake claims slip through as more of the jury turns lazy.

Profits include each juror's share of the refund pot lost when a fake is approved (it shrinks
the year's surplus). This is the "approving fakes costs me my refund" incentive; the table
shows how small it is, because the loss is spread over the whole pool and one vote rarely
decides the outcome.
"""

import matplotlib.pyplot as plt
import numpy as np

from experiments.common import save, write_table
from mutua_sim.model import _severity
from mutua_sim.rules import Params, bond_to_jurors, jury_verdict, juror_settlement

TRIALS = 200_000
EFFORT_COST = 4.0  # $ of time to read evidence and decide
ACCURACY = 0.9
FAKE_SHARE = 0.05  # share of filed claims that are fake (roughly what the pool simulation sees)
POOL_MEMBERS = 1_000  # members sharing the refund pot

SCHEMES = {
    "flat $5 + penalties (no bond)": dict(p=Params(bond_share=0.0)),
    "penalties only": dict(p=Params(bond_share=0.0, juror_reward=0.0)),
    "0.5% of claim + penalties": dict(p=Params(bond_share=0.0), reward_share=0.005),
    "flat $5, no penalties": dict(p=Params(bond_share=0.0, slash_amount=0.0)),
    "5% bond, all to deny-voters": dict(p=Params(bond_share=0.05, bond_cap=1e12, bond_to_jurors=1.0)),
    "10% bond, all to deny-voters": dict(p=Params(bond_share=0.10, bond_cap=1e12, bond_to_jurors=1.0)),
    "10% bond <= $500, half to deny-voters": dict(p=Params(bond_cap=500, bond_to_jurors=0.5)),
    "10% bond <= $1,000, all to deny-voters (contract)": dict(p=Params()),
}


def draw_claims(rng, n):
    value = np.clip(rng.lognormal(np.log(20_000), 0.5, n), 5_000, 80_000)
    fake = rng.random(n) < FAKE_SHARE
    share = np.where(fake, rng.uniform(0.3, 0.6, n), _severity(rng, n))
    return fake, value * share


def vote(rng, strategy, genuine):
    if strategy == "diligent":
        return genuine if rng.random() < ACCURACY else not genuine
    if strategy == "lazy":
        return True
    return None  # no-show


def expected_profit(scheme, strategy, rng):
    """Our juror (seat 0) plays `strategy`; the other 4 are diligent.
    Returns (profit per claim after effort, of which: refund pot lost to approved fakes)."""
    fake, amount = draw_claims(rng, TRIALS)
    total = refund_effect = 0.0
    for k in range(TRIALS):
        genuine = not fake[k]
        votes = [vote(rng, strategy, genuine)] + [vote(rng, "diligent", genuine) for _ in range(4)]
        cast = [v for v in votes if v is not None]
        approved = jury_verdict(sum(cast), len(cast) - sum(cast), Params()) == "approved"
        p = scheme["p"]
        if "reward_share" in scheme:
            p = p.with_(juror_reward=scheme["reward_share"] * amount[k])
        bonus = 0.0 if approved else bond_to_jurors(amount[k], p)
        total += juror_settlement(votes, approved, p, bonus)[0]
        if approved and not genuine:  # a paid fake shrinks everyone's refund
            refund_effect -= amount[k] * p.refund_share / POOL_MEMBERS
    cost = EFFORT_COST if strategy == "diligent" else 0.0
    return (total + refund_effect) / TRIALS - cost, refund_effect / TRIALS


def fake_approval_rate(lazy_jurors, rng, trials=50_000):
    """How often a fake claim is approved when `lazy_jurors` of the 5 always approve."""
    approved = 0
    for _ in range(trials):
        votes = [True] * lazy_jurors + [rng.random() >= ACCURACY for _ in range(5 - lazy_jurors)]
        approved += jury_verdict(sum(votes), 5 - sum(votes), Params()) == "approved"
    return approved / trials


def main():
    rng = np.random.default_rng(0)
    rows, profits = [], {}
    for name, scheme in SCHEMES.items():
        results = {s: expected_profit(scheme, s, rng) for s in ["diligent", "lazy", "no-show"]}
        prof = {s: r[0] for s, r in results.items()}
        refund_gap = results["diligent"][1] - results["lazy"][1]
        profits[name] = prof
        best = max(prof, key=prof.get)
        rows.append([name] + [f"${prof[s]:+.2f}" for s in ["diligent", "lazy", "no-show"]]
                    + [f"${prof['diligent'] - prof['lazy']:+.2f}", f"${refund_gap:+.3f}", best])  # fmt: skip

    write_table(
        "juror_pay",
        "Experiment 3: juror pay schemes",
        ["scheme", "diligent (after $4 effort)", "lazy (always approve)", "no-show",
         "diligence pays by", "of which: refund pot effect", "best strategy"],  # fmt: skip
        rows,
        notes=f"Expected profit per claim for one juror when the other 4 are diligent. "
        f"{TRIALS:,} simulated claims, {FAKE_SHARE:.0%} fake, diligent jurors {ACCURACY:.0%} accurate. "
        f"Profits include the juror's share of the refund pot lost to approved fakes "
        f"({POOL_MEMBERS:,} members); the 'refund pot effect' column is how much of the diligent-vs-lazy "
        "gap that accounts for. Not modeled: a bond makes a correct deny pay more than a correct "
        "approve, which could tilt jurors toward deny on toss-up claims (jurors here have fixed "
        "accuracy).",
    )

    lazy_counts = range(6)
    fake_rates = [fake_approval_rate(k, rng) for k in lazy_counts]
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(12, 4))
    names = list(SCHEMES)
    x = np.arange(len(names))
    for k, s in enumerate(["diligent", "lazy", "no-show"]):
        ax1.bar(x + (k - 1) * 0.25, [profits[n][s] for n in names], 0.25, label=s)
    ax1.axhline(0, color="black", lw=0.8)
    ax1.set_xticks(x, [n.replace(" + ", "\n+ ") for n in names], fontsize=8)
    ax1.set_ylabel("expected profit per claim ($)")
    ax1.set_title("Does honest work pay?")
    ax1.legend(fontsize=8)
    ax2.plot(list(lazy_counts), fake_rates, marker="o", color="tab:red")
    ax2.set_xlabel("lazy jurors on the jury (of 5)")
    ax2.set_ylabel("fake claims approved")
    ax2.yaxis.set_major_formatter(lambda v, _: f"{v:.0%}")
    ax2.set_title("Why lazy jurors matter")
    save(fig, "juror_pay")
    write_table(
        "lazy_jurors",
        "Experiment 3b: fake claims approved vs number of lazy jurors",
        ["lazy jurors (of 5)", "fake claims approved"],
        [[k, f"{r:.1%}"] for k, r in zip(lazy_counts, fake_rates)],
    )


if __name__ == "__main__":
    main()
