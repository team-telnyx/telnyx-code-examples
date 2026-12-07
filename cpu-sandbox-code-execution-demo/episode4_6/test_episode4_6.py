"""Offline tests for the episode4_6 recording package.

These never touch the Telnyx API: every fixture outcome (patch A fails,
patch B fails, patch C passes; the migration's partial failure; the
absence check) is reproduced locally against copies of the fixtures. The
live behaviours (fork/snapshot/restore/egress/secret rule) are verified by
prep_episode4_6.py at prep time.
"""
import json
import shutil
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
REPO = HERE / "fixtures" / "repo"
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE / "fixtures"))

REPO_GLOB = (
    "sales.csv",
    "report.py",
    "requirements.txt",
    "test_stats.py",
    "saleslib/__init__.py",
    "saleslib/stats.py",
    "patches/a_stats.py",
    "patches/b_stats.py",
    "patches/c_stats.py",
    "tools/seed_db.py",
    "tools/show_dirty_state.py",
    "tools/verify_prior_state.py",
    "migrations/002_add_regions.py",
)


def copy_repo(tmp_path: Path) -> Path:
    dest = tmp_path / "repo"
    shutil.copytree(REPO, dest)
    return dest


def run_repo(dest: Path, *args: str, expect_rc=None):
    proc = subprocess.run([sys.executable, *args], cwd=dest,
                          capture_output=True, text=True)
    if expect_rc is not None and proc.returncode not in (expect_rc if isinstance(expect_rc, tuple) else (expect_rc,)):
        raise AssertionError(
            f"{args} exit {proc.returncode}\nstdout:\n{proc.stdout}\nstderr:\n{proc.stderr}"
        )
    return proc


def patch_and_test(dest: Path, letter: str) -> subprocess.CompletedProcess:
    shutil.copy(REPO / "patches" / f"{letter}_stats.py", dest / "saleslib" / "stats.py")
    return run_repo(dest, "-m", "unittest", "test_stats")


# ---------------------------------------------------------------- section 1 -
def test_the_bug_is_real():
    sys.path.insert(0, str(REPO))
    try:
        from saleslib import stats
        import importlib
        importlib.reload(stats)
        totals = stats.monthly_totals()
        # dirty keys as they come out of the CSV
        assert "March " in totals and "March" not in totals
        # a clean query misses every dirty key
        assert stats.total_for_month(totals, "March") == 0
    finally:
        sys.path.remove(str(REPO))


@pytest.mark.parametrize("letter,expected", [
    ("a", "FAILED"), ("b", "FAILED"), ("c", "OK"),
])
def test_patch_outcomes_match_the_script(tmp_path, letter, expected):
    dest = copy_repo(tmp_path)
    proc = patch_and_test(dest, letter)
    out = proc.stdout + proc.stderr
    if expected == "FAILED":
        assert proc.returncode != 0
        assert "FAILED (failures=2)" in out
    else:
        assert proc.returncode == 0
        assert "OK" in out


# ---------------------------------------------------------------- section 2 -
def test_migration_fails_and_leaves_partial_state(tmp_path):
    dest = copy_repo(tmp_path)
    run_repo(dest, "tools/seed_db.py", expect_rc=0)
    proc = run_repo(dest, "migrations/002_add_regions.py")
    assert proc.returncode != 0
    assert "KeyError: 'DE'" in (proc.stdout + proc.stderr)

    con = sqlite3.connect(dest / "data" / "sales.db")
    cols = {row[1] for row in con.execute("PRAGMA table_info(sales)")}
    filled = con.execute(
        "SELECT COUNT(*) FROM sales WHERE region IS NOT NULL").fetchone()[0]
    nulls = con.execute(
        "SELECT COUNT(*) FROM sales WHERE region IS NULL").fetchone()[0]
    con.close()
    assert "region" in cols
    assert (filled, nulls) == (10, 2)


def test_fresh_seed_has_prior_state(tmp_path):
    dest = copy_repo(tmp_path)
    run_repo(dest, "tools/seed_db.py", expect_rc=0)
    proc = run_repo(dest, "tools/verify_prior_state.py", expect_rc=0)
    assert "region column:  ABSENT" in proc.stdout
    assert "rows: 12" in proc.stdout
    assert "march total: 42000" in proc.stdout


def test_dirty_state_report_matches_reality(tmp_path):
    dest = copy_repo(tmp_path)
    run_repo(dest, "tools/seed_db.py", expect_rc=0)
    run_repo(dest, "migrations/002_add_regions.py")  # failing run is expected
    proc = run_repo(dest, "tools/show_dirty_state.py", expect_rc=0)
    assert "region column:  PRESENT" in proc.stdout
    assert "backfilled rows: 10   still NULL: 2" in proc.stdout
    assert "march total: 42000" in proc.stdout


# ---------------------------------------------------------------- section 3 -
def test_netjob_webhook_failure_is_reported(monkeypatch, capsys):
    import netjob
    monkeypatch.setattr(netjob, "WEBHOOK_URL", "http://127.0.0.1:9/post")
    assert netjob.post_result() is False
    assert "webhook: FAILED" in capsys.readouterr().out


def test_netjob_install_failure_is_reported(monkeypatch, capsys):
    import netjob
    monkeypatch.setattr(
        netjob, "INSTALL_ARGS",
        ["-m", "pip", "install", "--quiet", "--force-reinstall", "--no-cache-dir",
         "--index-url", "http://127.0.0.1:9/simple", netjob.PACKAGE],
    )
    assert netjob.install() is False
    assert "install: FAILED" in capsys.readouterr().out


def test_netjob_under_allowlist_blocks_only_webhook():
    """The demo allowlist must cover the package hosts and nothing else."""
    import netjob
    import record_demo
    assert netjob.PACKAGE == "six"
    assert record_demo.ALLOWLIST_HOSTS == ["pypi.org", "files.pythonhosted.org"]
    assert all("httpbin" not in host for host in record_demo.ALLOWLIST_HOSTS)


# ---------------------------------------------------------------- section 4 -
def test_absence_check_reports_not_found(tmp_path):
    proc = subprocess.run(
        [sys.executable, str(HERE / "fixtures" / "absence_check.py")],
        env={"EP456CHECK": "ep456-fake-value-should-not-be-anywhere",
             "AUTH_HINT": "PLACEHOLDER-not-the-real-key",
             "PATH": "/usr/bin:/bin", "HOME": str(tmp_path)},
        capture_output=True, text=True,
    )
    assert proc.returncode == 0
    assert "real key delivered inside sandbox: NO" in proc.stdout
    assert "placeholder" in proc.stdout
    assert "ep456-fake-value-should-not-be-anywhere" not in proc.stdout


def test_absence_check_finds_a_planted_value(tmp_path):
    marker = "ep456-fake-planted-value-7c1f"
    planted = tmp_path / "planted.txt"
    # plant it where the checker actually scans (its SCAN_DIRS, not tmp_path)
    scan_root = Path("/tmp") / f"ep456-scan-test-{id(planted)}"
    scan_root.mkdir()
    (scan_root / "planted.txt").write_text(f"contains {marker}\n")
    try:
        proc = subprocess.run(
            [sys.executable, str(HERE / "fixtures" / "absence_check.py")],
            env={"EP456CHECK": marker,
                 "PATH": "/usr/bin:/bin", "HOME": str(tmp_path)},
            capture_output=True, text=True,
        )
        assert proc.returncode == 1
        assert "YES" in proc.stdout
        assert marker not in proc.stdout  # verdict only, never the value
    finally:
        shutil.rmtree(scan_root)


# ------------------------------------------------------------- driver/prep --
def test_rule_json_matches_the_devdocs_shape():
    import record_demo
    rule = json.loads(record_demo.EGRESS_RULES_JSON)
    assert rule == {
        "api.telnyx.com": {
            "headers": {"Authorization": "Bearer {{secrets.EP456_TEST_KEY}}"}
        }
    }


def test_redaction_hides_the_api_key(monkeypatch):
    import record_demo
    monkeypatch.setenv("TELNYX_API_KEY", "KEYX-test-abc123")
    text = record_demo.redact("curl -H 'Authorization: Bearer KEYX-test-abc123'")
    assert "KEYX-test-abc123" not in text
    assert "***TELNYX_API_KEY***" in text
    assert record_demo.redact("nothing to hide") == "nothing to hide"


def test_version_and_snapshot_parsers():
    import record_demo
    assert record_demo._VERSION_RE.search("Telnyx Edge CLI v0.7.3").groups() == ("0", "7", "3")
    assert record_demo._SNAP_ID_RE.search("snap-01a251df-56b4-73e2-bf39-92acce71003a").group(0) == \
        "snap-01a251df-56b4-73e2-bf39-92acce71003a"
    assert record_demo._SB_ID_RE.search("sb-us-east-1-01m98xz5vcf6gb55zft6hh56ap").group(0)


def test_fixture_files_complete():
    for rel in REPO_GLOB:
        assert (REPO / rel).is_file(), f"missing fixture: {rel}"


def test_recording_md_has_anchor_lines_and_columns():
    md = (HERE / "RECORDING.md").read_text(encoding="utf-8")
    anchors = [
        "Here are the three attempts.",
        "So before the agent tries a migration, I take a snapshot.",
        "Watch the same script under two policies.",
        "Now watch the request.",
    ]
    for a in anchors:
        assert a in md, f"anchor missing from RECORDING.md: {a}"
    for col in ("Exact line I say", "What I do in terminal",
                "Exact command to paste or key to press",
                "What output I wait for", "Next line I say"):
        assert col in md, f"run-sheet column missing: {col}"
    assert "python3 episode4_6/record_demo.py" in md
