"""Simulated driving-data oracle for the testnet deployment.

A blockchain can't see how anyone drives, so Mutua trusts an oracle to report risky driving
(speeding, hard braking...). In a real product that would be a backend reading a phone app's
telematics. Here each demo member is given a driver type from the simulation (safe, average,
risky...) and a year's driving penalty drawn from that type's range, exactly as in the model.

    cd sim && python -m mutua_sim.oracle --chain 84532
    forge script script/ReportDriving.s.sol --rpc-url base_sepolia --broadcast

Reads deployments/<chain>-members.json (written by script/Seed.s.sol) and writes
deployments/<chain>-driving.json for script/ReportDriving.s.sol to post on-chain.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

from .model import DRIVER_TYPES, TYPES, World

DEPLOYMENTS = Path(__file__).resolve().parents[2] / "deployments"
MAX_SCORE = 10_000  # basis points, as in Pool.sol


def driving_reports(members: list[str], seed: int, mix: tuple[float, ...] = World().mix) -> list[dict]:
    """One report per member: driver type and penalty in basis points (0 = clean year)."""
    rng = np.random.default_rng(seed)
    types = rng.choice(len(TYPES), size=len(members), p=np.array(mix) / sum(mix))
    reports = []
    for member, t in zip(members, types):
        lo, hi = DRIVER_TYPES[TYPES[t]]["driving"]
        points = int(round(rng.uniform(lo, hi) * MAX_SCORE))
        reports.append({"member": member, "type": TYPES[t], "points": points})
    return reports


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--chain", type=int, required=True, help="chain id (84532 = Base Sepolia, 31337 = anvil)")
    parser.add_argument("--seed", type=int, default=0, help="random seed (use a new one each year)")
    parser.add_argument("--out-dir", type=Path, default=DEPLOYMENTS)
    args = parser.parse_args(argv)

    members = json.loads((args.out_dir / f"{args.chain}-members.json").read_text())["members"]
    reports = driving_reports(members, args.seed)
    out = args.out_dir / f"{args.chain}-driving.json"
    out.write_text(
        json.dumps(
            {
                "members": [r["member"] for r in reports],
                "points": [r["points"] for r in reports],
                "types": [r["type"] for r in reports],
            },
            indent=2,
        )
        + "\n"
    )
    for r in reports:
        print(f"{r['member']}  {r['type']:<9}  -{r['points'] / 100:.1f}%")
    print(f"Saved to {out}")


if __name__ == "__main__":
    main()
