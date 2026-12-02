"""Shared helpers for experiments: parallel Monte Carlo runs, figure style, result tables."""

from __future__ import annotations

from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

from mutua_sim.model import Results, World, simulate  # noqa: E402
from mutua_sim.rules import Params  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
FIGURES = ROOT / "figures"
RESULTS = ROOT / "results"

plt.rcParams.update(
    {
        "figure.dpi": 150,
        "axes.spines.top": False,
        "axes.spines.right": False,
        "axes.grid": True,
        "grid.alpha": 0.3,
        "font.size": 10,
    }
)


def _run(args: tuple[Params, World]) -> Results:
    return simulate(*args)


def run_seeds(p: Params, w: World, seeds: int) -> list[Results]:
    """Run the same configuration with `seeds` different random seeds, in parallel."""
    with ProcessPoolExecutor() as ex:
        return list(ex.map(_run, [(p, w.with_(seed=s)) for s in range(seeds)]))


def save(fig, name: str) -> Path:
    FIGURES.mkdir(exist_ok=True)
    path = FIGURES / f"{name}.png"
    fig.savefig(path, bbox_inches="tight")
    plt.close(fig)
    return path


def write_table(name: str, title: str, header: list[str], rows: list[list], notes: str = "") -> Path:
    RESULTS.mkdir(exist_ok=True)
    lines = [f"# {title}", ""]
    if notes:
        lines += [notes, ""]
    lines += ["| " + " | ".join(header) + " |", "|" + "---|" * len(header)]
    lines += ["| " + " | ".join(str(c) for c in row) + " |" for row in rows]
    path = RESULTS / f"{name}.md"
    path.write_text("\n".join(lines) + "\n")
    return path
