"""Local tests for episode1/analyze.py — no network, no sandbox, no account.

These run the script exactly the way the sandbox will: as a subprocess
with argv (never importing it), so the interface tested here is the
interface `telnyx-edge sandbox-cpu exec` sees.

Run with:  pytest episode1/test_analyze.py -v
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ANALYZE = HERE / "analyze.py"

FULL_CSV = "\n".join(
    ["month,sales"]
    + [f"{m},{v}" for m, v in [
        ("January", 28400), ("February", 31250), ("March", 42000),
        ("April", 29875), ("May", 33400), ("June", 36100),
        ("July", 30250), ("August", 31900), ("September", 34800),
        ("October", 35750), ("November", 38200), ("December", 39100),
    ]]
) + "\n"

EXPECTED = {"best_month": "March", "sales": 42000}


def run_analyze(csv_text: str | None, tmp_path: Path, *extra_args: str) -> subprocess.CompletedProcess:
    """Run analyze.py as the sandbox would: argv subprocess, csv at args[1]."""
    cmd = [sys.executable, str(ANALYZE)]
    if csv_text is not None:
        csv_path = tmp_path / "sales.csv"
        csv_path.write_text(csv_text, encoding="utf-8")
        cmd.append(str(csv_path))
    cmd.extend(extra_args)
    return subprocess.run(cmd, capture_output=True, text=True, timeout=30, cwd=tmp_path)


def test_bundled_csv_reports_march(tmp_path):
    """The shipped episode1/sales.csv must yield March / 42000."""
    out_path = tmp_path / "result.json"
    proc = run_analyze(None, tmp_path, str(HERE / "sales.csv"), str(out_path))
    assert proc.returncode == 0, proc.stderr
    assert json.loads(out_path.read_text(encoding="utf-8")) == EXPECTED
    # stdout is the camera-friendly JSON line
    assert json.loads(proc.stdout.strip()) == EXPECTED


def test_result_defaults_next_to_script(tmp_path):
    """With no output arg, result.json is written beside the script (so an
    upload to /workspace/analyze.py writes /workspace/result.json)."""
    sandbox_dir = tmp_path / "workspace"
    sandbox_dir.mkdir()
    shutil.copy2(ANALYZE, sandbox_dir / "analyze.py")
    shutil.copy2(HERE / "sales.csv", sandbox_dir / "sales.csv")
    proc = subprocess.run(
        [sys.executable, str(sandbox_dir / "analyze.py")],
        capture_output=True, text=True, timeout=30,
    )
    assert proc.returncode == 0, proc.stderr
    assert (sandbox_dir / "result.json").exists()
    assert json.loads((sandbox_dir / "result.json").read_text(encoding="utf-8")) == EXPECTED


def test_missing_column_fails(tmp_path):
    proc = run_analyze("month,revenue\nMarch,42000\n", tmp_path)
    assert proc.returncode == 1
    assert "missing required column" in proc.stderr
    assert "sales" in proc.stderr


def test_non_numeric_sales_fails(tmp_path):
    proc = run_analyze("month,sales\nMarch,forty-two-thousand\n", tmp_path)
    assert proc.returncode == 1
    assert "not a whole number" in proc.stderr


def test_empty_csv_fails(tmp_path):
    proc = run_analyze("", tmp_path)
    assert proc.returncode == 1
    assert "empty" in proc.stderr.lower()


def test_no_data_rows_fails(tmp_path):
    proc = run_analyze("month,sales\n", tmp_path)
    assert proc.returncode == 1
    assert "no data rows" in proc.stderr


def test_tie_is_rejected(tmp_path):
    proc = run_analyze("month,sales\nMarch,42000\nJune,42000\n", tmp_path)
    assert proc.returncode == 1
    assert "tie for best month" in proc.stderr
    assert "June" in proc.stderr and "March" in proc.stderr


def test_negative_sales_rejected(tmp_path):
    proc = run_analyze("month,sales\nMarch,-42000\n", tmp_path)
    assert proc.returncode == 1
    assert "negative" in proc.stderr


def test_missing_csv_file_fails(tmp_path):
    proc = run_analyze(None, tmp_path, str(tmp_path / "does-not-exist.csv"))
    assert proc.returncode == 1


def test_tolerates_blank_lines_and_casing(tmp_path):
    csv_text = "Month, Sales\n\nJanuary,28400\n\nMarch,42000\nDecember,39100\n"
    proc = run_analyze(csv_text, tmp_path)
    assert proc.returncode == 0, proc.stderr
    assert json.loads(proc.stdout.strip()) == EXPECTED
