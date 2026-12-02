"""Regenerate every figure (sim/figures) and results table (sim/results).

    cd sim && python -m experiments.run_all
"""

from experiments import fraud_ring, juror_pay, pricing, refund_formulas, solvency

if __name__ == "__main__":
    for name, module in [
        ("1 solvency + payout modes", solvency),
        ("2 refund formulas", refund_formulas),
        ("3 juror pay", juror_pay),
        ("4 fraud rings", fraud_ring),
        ("5 pricing", pricing),
    ]:
        print(f"Experiment {name}...", flush=True)
        if hasattr(module, "part_a"):
            module.part_a()
            module.part_b()
        else:
            module.main()
            if hasattr(module, "part_b"):
                module.part_b()
    print("Done: see sim/figures and sim/results.")
