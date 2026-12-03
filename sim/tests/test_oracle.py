"""The simulated driving oracle produces valid on-chain reports."""

import json

from mutua_sim.model import DRIVER_TYPES
from mutua_sim.oracle import driving_reports, main

MEMBERS = [f"0x{i:040x}" for i in range(1, 8)]


def test_reports_are_deterministic_and_in_range():
    a = driving_reports(MEMBERS, seed=1)
    assert a == driving_reports(MEMBERS, seed=1)
    for r in a:
        lo, hi = DRIVER_TYPES[r["type"]]["driving"]
        assert round(lo * 10_000) <= r["points"] <= round(hi * 10_000)
        assert 0 <= r["points"] <= 10_000  # Pool.reportDriving accepts 1..10_000 (0 is skipped)


def test_risky_drivers_get_bigger_penalties():
    reports = driving_reports([f"0x{i:040x}" for i in range(2_000)], seed=0)
    mean = lambda t: sum(r["points"] for r in reports if r["type"] == t) / max(1, sum(r["type"] == t for r in reports))  # noqa: E731
    assert mean("risky") > mean("average") > mean("safe")


def test_cli_writes_file_for_the_script(tmp_path):
    (tmp_path / "31337-members.json").write_text(json.dumps({"members": MEMBERS}))
    main(["--chain", "31337", "--out-dir", str(tmp_path)])
    out = json.loads((tmp_path / "31337-driving.json").read_text())
    assert out["members"] == MEMBERS
    assert len(out["points"]) == len(MEMBERS)
