"""Local tests for episode3 — no network, no sandbox, no account.

Covers the pure logic that ends up on camera, plus the full
analyze→chart pipeline when pandas is installed on the host (those
tests skip cleanly when it is not; the live sandbox flow — install
once, no reinstall, pause/resume — is verified separately, see
EPISODE_3.md).

Run with:  pytest episode3/test_episode3.py -v
"""

from __future__ import annotations

import csv
import importlib.util
import json
import socket
import subprocess
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
ANALYSIS = HERE / "ep3_analysis.py"
CHART = HERE / "ep3_chart.py"
WORKER = HERE / "ep3_worker.py"
QUERY = HERE / "ep3_query.py"

has_pandas = importlib.util.find_spec("pandas") is not None
requires_pandas = pytest.mark.skipif(not has_pandas, reason="pandas not installed on host")

MONTHS = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
]


def load(name: str):
    """Import a sandbox script as a module (they only import stdlib at top level)."""
    spec = importlib.util.spec_from_file_location(name, HERE / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def run(script: Path, *args: str) -> subprocess.CompletedProcess:
    """Run a script the way the sandbox will: plain argv subprocess."""
    return subprocess.run(
        [sys.executable, str(script), *args],
        capture_output=True, text=True, timeout=60,
    )


def test_all_scripts_compile():
    for script in (ANALYSIS, CHART, WORKER, QUERY):
        proc = subprocess.run(
            [sys.executable, "-m", "py_compile", str(script)],
            capture_output=True, text=True, timeout=30,
        )
        assert proc.returncode == 0, proc.stderr


def test_sales_csv_is_the_episode1_dataset():
    with (HERE / "sales.csv").open(newline="", encoding="utf-8") as handle:
        rows = list(csv.DictReader(handle))
    assert [row["month"] for row in rows] == MONTHS
    best = max(rows, key=lambda row: int(row["sales"]))
    assert (best["month"], best["sales"]) == ("March", "42000")
    assert sum(int(row["sales"]) for row in rows) == 411025


@requires_pandas
def test_analysis_full_flow(tmp_path):
    out = tmp_path / "analysis.json"
    proc = run(ANALYSIS, str(HERE / "sales.csv"), str(out))
    assert proc.returncode == 0, proc.stderr
    record = json.loads(out.read_text(encoding="utf-8"))
    assert record["best_month"] == "March" and record["best_sales"] == 42000
    assert record["total_sales"] == 411025
    assert list(record["totals"]) == MONTHS  # file order preserved
    assert record["written_by"] == "ep3_analysis.py"
    assert "the only pip run" in proc.stdout


def test_analysis_missing_input(tmp_path):
    proc = run(ANALYSIS, str(tmp_path / "nope.csv"), str(tmp_path / "out.json"))
    assert proc.returncode == 1
    if has_pandas:
        assert "input not found" in proc.stderr
    else:
        assert "pandas" in proc.stderr


@requires_pandas
def test_analysis_rejects_bad_columns(tmp_path):
    bad = tmp_path / "bad.csv"
    bad.write_text("m,v\nJan,1\n", encoding="utf-8")
    proc = run(ANALYSIS, str(bad), str(tmp_path / "out.json"))
    assert proc.returncode == 1
    assert "month" in proc.stderr


def test_pandas_check_first_paths():
    missing = lambda name: None  # noqa: E731
    analysis = load("ep3_analysis")
    with pytest.raises(SystemExit) as exc:
        analysis.pandas_version_or_error(finder=missing)
    assert "pip3 install pandas" in str(exc.value)
    chart = load("ep3_chart")
    assert chart.pandas_version_or_none(finder=missing) is None
    if has_pandas:
        assert chart.pandas_version_or_none() is not None


@requires_pandas
def test_chart_full_flow_after_analysis(tmp_path):
    analysis = tmp_path / "analysis.json"
    assert run(ANALYSIS, str(HERE / "sales.csv"), str(analysis)).returncode == 0
    out = tmp_path / "chart.svg"
    proc = run(CHART, str(HERE / "sales.csv"), str(analysis), str(out))
    assert proc.returncode == 0, proc.stderr
    assert "NO install ran this turn" in proc.stdout
    assert "NO re-upload happened" in proc.stdout
    svg = out.read_text(encoding="utf-8")
    assert svg.startswith("<svg ") and svg.rstrip().endswith("</svg>")
    assert svg.count("<rect ") == 12
    assert "42,000" in svg and ">Mar<" in svg
    again = tmp_path / "chart_again.svg"
    run(CHART, str(HERE / "sales.csv"), str(analysis), str(again))
    assert out.read_bytes() == again.read_bytes()  # deterministic render


@requires_pandas
def test_chart_detects_stale_analysis(tmp_path):
    analysis = tmp_path / "analysis.json"
    assert run(ANALYSIS, str(HERE / "sales.csv"), str(analysis)).returncode == 0
    record = json.loads(analysis.read_text(encoding="utf-8"))
    record["totals"]["March"] = 0
    stale = tmp_path / "stale.json"
    stale.write_text(json.dumps(record), encoding="utf-8")
    proc = run(CHART, str(HERE / "sales.csv"), str(stale), str(tmp_path / "chart.svg"))
    assert proc.returncode == 1
    assert "re-run step 1" in proc.stderr


def test_chart_missing_analysis_hints_step_1(tmp_path):
    proc = run(CHART, str(HERE / "sales.csv"), str(tmp_path / "nope.json"))
    if has_pandas:
        assert proc.returncode == 1
        assert "step 1" in proc.stderr
    else:
        assert proc.returncode == 1


def test_build_svg_edge_cases():
    chart = load("ep3_chart")
    with pytest.raises(ValueError):
        chart.build_svg({}, "empty")
    zeroed = chart.build_svg({"March": 0}, "zero")
    assert "<svg " in zeroed and "42,000" not in zeroed


def test_identities_match():
    query = load("ep3_query")
    base = {"pid": 558, "start_ticks": 369, "boot_id": "7d4ba3d2-66dd"}
    assert query.identities_match(base, dict(base)) is True
    assert query.identities_match(base, {**base, "pid": 559}) is False
    assert query.identities_match(base, {**base, "start_ticks": 370}) is False
    assert query.identities_match(base, {**base, "boot_id": "other"}) is False
    assert query.identities_match(base, {"pid": 558, "start_ticks": 369}) is False


def test_worker_value_payload_shape():
    worker = load("ep3_worker")
    identity = {"pid": 558, "start_ticks": 369, "boot_id": "7d4ba3d2-66dd"}
    payload = worker.value_payload(3, "2026-12-03T00:00:00+00:00", identity)
    assert payload["counter"] == 3
    assert payload["started_at"].startswith("2026-12-03")
    assert payload["identity"] == identity


def test_worker_record_identity(tmp_path, monkeypatch):
    worker = load("ep3_worker")
    monkeypatch.setattr(worker, "proc_identity", lambda: {"pid": 7, "start_ticks": 9, "boot_id": "b"})
    monkeypatch.setattr(worker, "IDENTITY_PATH", tmp_path / "worker_identity.json")
    worker.STATE["started_at"] = "2026-12-03T00:00:00+00:00"
    worker.record_identity()
    record = json.loads((tmp_path / "worker_identity.json").read_text(encoding="utf-8"))
    assert record == {
        "pid": 7,
        "start_ticks": 9,
        "boot_id": "b",
        "started_at": "2026-12-03T00:00:00+00:00",
    }


def test_query_worker_unreachable(tmp_path):
    # Bind a port, then close it: nothing is listening there now.
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    proc = run(QUERY, f"http://127.0.0.1:{port}/value")
    assert proc.returncode == 2
    assert "worker not reachable" in proc.stderr


def test_run_episode3_query_parsing():
    r3 = load("run_episode3")
    out = (
        "worker pid=565 start_ticks=6465 boot_id=0b36d2f7-e54b\u2026\n"
        "in-memory counter=2  server started 2026-12-03T21:36:04+00:00\n"
        "/proc identity: SAME PROCESS (pid, start_ticks, boot_id all match)\n"
        "identity file (written at start): matches live process\n"
    )
    q = r3.parse_query(out)
    assert q["pid"] == 565 and q["start_ticks"] == 6465
    assert q["boot_id"] == "0b36d2f7-e54b" and q["counter"] == 2
    assert q["same_proc"] is True and q["file_match"] is True
    assert r3.identity_key(q) == (565, 6465, "0b36d2f7-e54b")


def test_run_episode3_get_and_gap_parsing():
    r3 = load("run_episode3")
    paused = r3.parse_get("State          paused\nPause reason   customer\n"
                          "Expires        -\nRemaining      578\n")
    assert paused["state"] == "paused"
    running = r3.parse_get("State          running\nExpires        Dec 3, 2026, 21:38\n")
    assert running["state"] == "running"
    assert running["expires"] == "Dec 3, 2026, 21:38"
    gap = r3.heartbeat_gap(["ts=10 counter=0", "ts=12 counter=1",
                            "ts=31 counter=1", "ts=33 counter=2"])
    assert gap == 19
    assert r3.heartbeat_gap(["ts=10 counter=0"]) is None


def test_run_episode3_name_validation():
    r3 = load("run_episode3")
    assert r3.valid_name("ep3-demo")
    assert r3.valid_name("ep3-demo-b.v2")
    assert not r3.valid_name("has space")
    assert not r3.valid_name("")
    assert not r3.valid_name("-leading-dash")


def test_run_episode3_redaction(monkeypatch):
    r3 = load("run_episode3")
    monkeypatch.setenv("TELNYX_API_KEY", "sk-test-secret-123")
    assert "sk-test-secret-123" not in r3.redact("key: sk-test-secret-123 end")
    assert r3.redact("nothing to hide") == "nothing to hide"
