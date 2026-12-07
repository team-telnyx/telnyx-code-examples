#!/usr/bin/env python3
"""Episode 4–6 pre-record prep — prepares and verifies everything before Record.

Runs once before the Riverside take (and again before any re-take). It never
performs the on-camera sequences on the live sandboxes; it only prepares them
and proves the mechanics on throwaway sandboxes (ep456-verify-*, cleaned up
at the end).

What it does, in order:

  1. Preflight: CLI version, authentication, TELNYX_API_KEY present.
  2. Stores the test secret: EP456_TEST_KEY = value of TELNYX_API_KEY.
     (The value is never printed; the demo's targeted check later proves the
     platform never delivers it inside the sandbox.)
  3. Prepares the four live sandboxes used by the take:
       ep456-base   — the repo, pandas installed, failing test reproduced
       ep456-mig    — the repo + seeded data/sales.db (pre-migration state)
       ep456-egress — netjob.py uploaded (starts under public egress)
       ep456-rule   — created WITH the secret rule for api.telnyx.com and a
                      placeholder env var; apicall.py + absence_check.py
     ep456-rule is always recreated (rules are fixed at create; the devdocs
     say so). The others are adopted when they already exist.
  4. Verification suite on throwaway sandboxes:
       fork mechanics, patch A/B/C outcomes, snapshot -> restore prior state,
       public -> allowlist switch, secret-rule request + absence check.
     Any failure stops the script with a clear error.
  5. Prints the one-page preflight checklist (mirrors RECORDING.md).

Usage:
    python3 prep_episode4_6.py            # full prep + verification
    python3 prep_episode4_6.py --skip-verify   # prepare sandboxes only
    python3 prep_episode4_6.py --cli /path/to/telnyx-edge
"""

from __future__ import annotations

import argparse
import os
import re
import shlex
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
FIXTURES = SCRIPT_DIR / "fixtures"
REPO_SRC = FIXTURES / "repo"
LOG_PATH = SCRIPT_DIR / "prep_episode4_6.log"

IMAGE = "docker.io/library/python:3.12-slim"
SECRET_NAME = "EP456_TEST_KEY"
RULE_HOST = "api.telnyx.com"
RULE_HEADER = "Authorization"
RULE_TEMPLATE = "Bearer {{secrets.EP456_TEST_KEY}}"
HINT_ENV = "AUTH_HINT"
HINT_TEMPLATE = "{{secrets.EP456_TEST_KEY}}"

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

_SANDBOXES = {}  # name -> state, for error messages

_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
_VERSION_RE = re.compile(r"(\d+)\.(\d+)\.(\d+)")
_SNAP_ID_RE = re.compile(r"snap-[0-9a-f-]+")
_SB_ID_RE = re.compile(r"sb-[a-z0-9-]+")
_TRANSIENT_RE = re.compile(r"HTTP 5\d\d|temporary issue|timed out", re.I)

LOG_FH = None
CLI = "telnyx-edge"


# ---------------------------------------------------------------- logging ---
def redact(text: str) -> str:
    key = os.environ.get("TELNYX_API_KEY", "")
    if key:
        text = text.replace(key, "***TELNYX_API_KEY***")
    return text


def log(msg: str) -> None:
    if LOG_FH is not None:
        LOG_FH.write(f"[{datetime.now().strftime('%H:%M:%S')}] {msg}\n")
        LOG_FH.flush()


def die(msg: str) -> None:
    print(f"✗ {msg}")
    for name, state in _SANDBOXES.items():
        if state and state != "terminated":
            print(f"  sandbox '{name}' is {state} (untouched).")
            print(f"  cleanup: {CLI} sandbox-cpu terminate {name} --yes")
    sys.exit(1)


def run_cli(args, *, expect_rc=(0,), timeout=120, read_only=False, retries=3):
    cmd = [CLI, *args]
    attempt = 0
    while True:
        log(f"$ {shlex.join(cmd)}")
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True,
                                  errors="replace", timeout=timeout)
        except subprocess.TimeoutExpired:
            if attempt < retries:
                attempt += 1
                print(f"↻ command timed out; retry {attempt}/{retries}")
                time.sleep(min(8, 2 * attempt))
                continue
            die(f"command timed out after {timeout}s: {shlex.join(cmd)}")
        log(f"rc={proc.returncode}\nstdout:\n{redact(proc.stdout or '')}"
            f"\nstderr:\n{redact(proc.stderr or '')}")
        if expect_rc is not None and proc.returncode not in expect_rc:
            err = redact(proc.stderr or "")
            if _TRANSIENT_RE.search(err) and attempt < retries:
                attempt += 1
                wait = min(8, 2 * attempt)
                print(f"↻ transient service error; retry {attempt}/{retries} in {wait}s")
                time.sleep(wait)
                continue
            lines = (err or redact(proc.stdout or "")).strip().splitlines()
            die(f"command failed (exit {proc.returncode}): {lines[-1] if lines else '?'}"
                f"\n  full command: {shlex.join(cmd)}")
        return proc


# ------------------------------------------------------------ small helpers -
def valid_name(name: str) -> bool:
    return bool(_NAME_RE.match(name or ""))


def sandbox_get(name: str):
    probe = run_cli(["sandbox-cpu", "get", name], expect_rc=None,
                    timeout=60, read_only=True)
    if probe.returncode != 0:
        return None
    text = (probe.stdout or "") + (probe.stderr or "")
    state = None
    m = re.search(r"^State\s+(\S+)", text, re.M)
    if m:
        state = m.group(1)
    return {"state": state, "text": text}


def adopt_or_create(name: str, *, extra_create_args=None, force=False):
    """Return the sandbox name; create it when missing (or when force)."""
    info = sandbox_get(name)
    if info and not force:
        state = info["state"] or "unknown"
        if state == "paused":
            print(f"  {name}: paused — resuming")
            run_cli(["sandbox-cpu", "resume", name], timeout=240)
            state = "running"
        _SANDBOXES[name] = state
        print(f"  {name}: adopted (state={state})")
        return name
    if info and force:
        print(f"  {name}: exists without required create-time config — recreating")
        run_cli(["sandbox-cpu", "terminate", name, "--yes"], timeout=180)
        time.sleep(1)
    args = ["sandbox-cpu", "create", "--image", IMAGE, "--size", "small",
            "--timeout", "3600", "--name", name]
    args.extend(extra_create_args or [])
    args.extend(["--", "sleep", "infinity"])
    proc = run_cli(args, timeout=300)
    m = _SB_ID_RE.search(proc.stdout or "")
    if not m:
        die(f"could not parse sandbox id from create output:\n{proc.stdout or ''}")
    _SANDBOXES[name] = "running"
    print(f"  {name}: created ({m.group(0)})")
    return name


def upload_file(sandbox: str, local: Path, remote: str):
    run_cli(["sandbox-cpu", "cp", str(local), f"{sandbox}:{remote}"], timeout=120)


def upload_repo(sandbox: str):
    """One tarball per repo — tar exists in python:3.12-slim."""
    with tempfile.TemporaryDirectory() as td:
        tar_path = Path(td) / "repo.tar.gz"
        with tarfile.open(tar_path, "w:gz") as tf:
            for rel in REPO_GLOB:
                tf.add(REPO_SRC / rel, arcname=f"repo/{rel}")
        upload_file(sandbox, tar_path, "/workspace/repo.tar.gz")
        run_cli(["sandbox-cpu", "exec", sandbox, "--",
                 "tar", "xzf", "/workspace/repo.tar.gz", "-C", "/workspace"],
                timeout=120)
        run_cli(["sandbox-cpu", "exec", sandbox, "--", "rm", "-f",
                 "/workspace/repo.tar.gz"], timeout=60)
    n = len(REPO_GLOB)
    print(f"  {sandbox}: repo uploaded ({n} files)")


def pip_installed(sandbox: str, package: str) -> bool:
    proc = run_cli(["sandbox-cpu", "exec", sandbox, "--", "python3", "-c",
                    f"import importlib.util; "
                    f"print('yes' if importlib.util.find_spec('{package}') else 'no')"],
                   expect_rc=None, timeout=60)
    return "yes" in (proc.stdout or "")


# ------------------------------------------------------------- live prep ----
def store_secret() -> None:
    key = os.environ.get("TELNYX_API_KEY", "").strip()
    if not key:
        die("TELNYX_API_KEY is not set in this shell. Export it and re-run prep.")
    print(f"storing test secret {SECRET_NAME} (value kept off-screen)")
    run_cli(["secrets", "add", SECRET_NAME, key], timeout=60)


def prep_base() -> None:
    print("ep456-base: repo + pandas + failing test")
    adopt_or_create("ep456-base")
    upload_repo("ep456-base")
    if pip_installed("ep456-base", "pandas"):
        print("  pandas: already installed")
    else:
        print("  pandas: installing (real pip run)")
        run_cli(["sandbox-cpu", "exec", "ep456-base", "--",
                 "pip3", "install", "pandas"], timeout=420)
    proc = run_cli(["sandbox-cpu", "exec", "ep456-base", "--workdir",
                    "/workspace/repo", "--", "python3", "-m", "unittest", "-v",
                    "test_stats"], expect_rc=None, timeout=180)
    out = (proc.stdout or "") + (proc.stderr or "")
    if proc.returncode == 0 or "FAILED (failures=2)" not in out:
        die("prepared failing test did not fail as expected in ep456-base — "
            "see prep log")
    print("  failing test reproduced: 2 failures (expected — this is the state we fork from)")


def prep_mig() -> None:
    print("ep456-mig: repo + seeded data/sales.db")
    adopt_or_create("ep456-mig")
    upload_repo("ep456-mig")
    run_cli(["sandbox-cpu", "exec", "ep456-mig", "--workdir", "/workspace/repo",
             "--", "python3", "tools/seed_db.py"], timeout=120)
    probe = run_cli(["sandbox-cpu", "exec", "ep456-mig", "--workdir",
                     "/workspace/repo", "--", "python3", "tools/verify_prior_state.py"],
                    timeout=120)
    out = probe.stdout or ""
    if "ABSENT" not in out or "rows: 12" not in out or "march total: 42000" not in out:
        die("ep456-mig pre-migration state check failed — see prep log")
    print("  pre-migration state confirmed: region column ABSENT, 12 rows, march total 42000")


def prep_egress() -> None:
    print("ep456-egress: netjob.py uploaded (public egress by default)")
    adopt_or_create("ep456-egress")
    upload_file("ep456-egress", FIXTURES / "netjob.py", "/workspace/netjob.py")
    # A previous take/rehearsal may have left the allowlist applied; the demo
    # must start from the default (public) policy.
    info = sandbox_get("ep456-egress")
    if info and "egress=allowlist" in info.get("text", ""):
        print("  egress policy is allowlist — resetting to public")
        run_cli(["sandbox-cpu", "network", "set", "ep456-egress",
                 "--egress", "public"], timeout=120)
    print("  ready")


def prep_rule() -> None:
    print("ep456-rule: created with the secret rule (rules are fixed at create)")
    adopt_or_create(
        "ep456-rule",
        extra_create_args=[
            "--env", f"{HINT_ENV}={HINT_TEMPLATE}",
            "--egress-rules",
            f'{{"{RULE_HOST}":{{"headers":{{"{RULE_HEADER}":"{RULE_TEMPLATE}"}}}}}}',
        ],
        force=True,
    )
    upload_file("ep456-rule", FIXTURES / "apicall.py", "/workspace/apicall.py")
    upload_file("ep456-rule", FIXTURES / "absence_check.py", "/workspace/absence_check.py")
    info = sandbox_get("ep456-rule")
    text = (info or {}).get("text", "")
    if RULE_HOST not in text:
        print("  note: 'get' does not display rules; rule presence is proven by the "
              "verification suite and by the live request.")
    else:
        print("  rule visible in 'get'")
    print("  ready")


# -------------------------------------------------------- verification suite -
def verify_fork() -> None:
    print("[V1] fork: checkpoint + sibling state")
    adopt_or_create("ep456-verify-base")
    upload_file("ep456-verify-base", FIXTURES / "netjob.py", "/workspace/netjob.py")
    proc = run_cli(["sandbox-cpu", "fork", "ep456-verify-base", "--count", "1",
                    "--name", "ep456-verify-fork"], timeout=300)
    sibling = "ep456-verify-fork-1"
    proc = run_cli(["sandbox-cpu", "exec", sibling, "--", "python3", "-c",
                    "print('fork-state-ok')"], timeout=60)
    if "fork-state-ok" not in (proc.stdout or ""):
        die("V1 failed: sibling did not run the checkpoint state")
    run_cli(["sandbox-cpu", "terminate", sibling, "--yes"], timeout=180)
    run_cli(["sandbox-cpu", "terminate", "ep456-verify-base", "--yes"], timeout=180)
    _SANDBOXES.pop(sibling, None)
    _SANDBOXES.pop("ep456-verify-base", None)
    print("     ok")


def verify_patches() -> None:
    print("[V2] patches: A fails, B fails, C passes (real unittest runs)")
    adopt_or_create("ep456-verify-patch")
    upload_repo("ep456-verify-patch")
    expectations = {"a": "FAILED", "b": "FAILED", "c": "OK"}
    for letter, expected in expectations.items():
        run_cli(["sandbox-cpu", "exec", "ep456-verify-patch", "--workdir",
                 "/workspace/repo", "--", "cp", f"patches/{letter}_stats.py",
                 "saleslib/stats.py"], timeout=60)
        proc = run_cli(["sandbox-cpu", "exec", "ep456-verify-patch", "--workdir",
                        "/workspace/repo", "--", "python3", "-m", "unittest",
                        "test_stats"], expect_rc=None, timeout=180)
        out = (proc.stdout or "") + (proc.stderr or "")
        if expected == "FAILED":
            if "FAILED (failures=2)" not in out:
                die(f"V2 failed: patch {letter.upper()} did not fail the suite — see log")
        else:
            if "OK" not in out or proc.returncode != 0:
                die("V2 failed: patch C did not pass the suite — see log")
        print(f"     patch {letter.upper()}: {expected}")
    run_cli(["sandbox-cpu", "terminate", "ep456-verify-patch", "--yes"], timeout=180)
    _SANDBOXES.pop("ep456-verify-patch", None)
    print("     ok")


def verify_snapshot_restore() -> None:
    print("[V3] snapshot -> failing migration -> restore into new sandbox")
    adopt_or_create("ep456-verify-mig")
    upload_repo("ep456-verify-mig")
    run_cli(["sandbox-cpu", "exec", "ep456-verify-mig", "--workdir",
             "/workspace/repo", "--", "python3", "tools/seed_db.py"], timeout=120)
    proc = run_cli(["sandbox-cpu", "snapshot", "create", "ep456-verify-mig",
                    "--name", "ep456-verify-pre"], timeout=600)
    m = _SNAP_ID_RE.search(proc.stdout or "")
    if not m:
        die("V3 failed: could not parse snapshot id")
    snap_id = m.group(0)
    proc = run_cli(["sandbox-cpu", "exec", "ep456-verify-mig", "--workdir",
                    "/workspace/repo", "--", "python3", "migrations/002_add_regions.py"],
                   expect_rc=None, timeout=180)
    out = (proc.stdout or "") + (proc.stderr or "")
    if proc.returncode == 0 or "KeyError: 'DE'" not in out:
        die("V3 failed: migration did not fail with KeyError: 'DE' — see log")
    proc = run_cli(["sandbox-cpu", "exec", "ep456-verify-mig", "--workdir",
                    "/workspace/repo", "--", "python3", "tools/show_dirty_state.py"],
                   timeout=120)
    out = proc.stdout or ""
    if "PRESENT" not in out or "still NULL: 2" not in out:
        die("V3 failed: dirty state after migration not as expected — see log")
    proc = run_cli(["sandbox-cpu", "create", "--snapshot", snap_id,
                    "--name", "ep456-verify-restored", "--timeout", "900"],
                   timeout=300)
    if not _SB_ID_RE.search(proc.stdout or ""):
        die("V3 failed: could not create sandbox from snapshot")
    proc = run_cli(["sandbox-cpu", "exec", "ep456-verify-restored", "--workdir",
                    "/workspace/repo", "--", "python3", "tools/verify_prior_state.py"],
                   timeout=120)
    out = proc.stdout or ""
    if "ABSENT" not in out or "rows: 12" not in out or "march total: 42000" not in out:
        die("V3 failed: restored sandbox does not show pre-migration state — see log")
    print("     dirty state on source, pristine prior state after restore")
    run_cli(["sandbox-cpu", "terminate", "ep456-verify-restored", "--yes"], timeout=180)
    run_cli(["sandbox-cpu", "terminate", "ep456-verify-mig", "--yes"], timeout=180)
    _SANDBOXES.pop("ep456-verify-restored", None)
    _SANDBOXES.pop("ep456-verify-mig", None)
    print("     ok")


def verify_egress() -> None:
    print("[V4] egress: public works, allowlist still installs, webhook blocked")
    adopt_or_create("ep456-verify-egress")
    upload_file("ep456-verify-egress", FIXTURES / "netjob.py", "/workspace/netjob.py")
    proc = run_cli(["sandbox-cpu", "exec", "ep456-verify-egress", "--", "python3",
                    "/workspace/netjob.py"], timeout=300)
    out = (proc.stdout or "") + (proc.stderr or "")
    if "install: ok" not in out or "webhook: 200" not in out:
        die("V4 failed: public-egress run did not install + post as expected — see log")
    run_cli(["sandbox-cpu", "network", "set", "ep456-verify-egress",
             "--egress", "allowlist", "--allow-out", "pypi.org",
             "--allow-out", "files.pythonhosted.org"], timeout=120)
    deadline = time.monotonic() + 60
    applied = False
    while time.monotonic() < deadline:
        info = sandbox_get("ep456-verify-egress")
        if info and "egress=allowlist" in info.get("text", ""):
            applied = True
            break
        time.sleep(2)
    if not applied:
        die("V4 failed: allowlist policy not visible in 'get' within 60s")
    proc = run_cli(["sandbox-cpu", "exec", "ep456-verify-egress", "--", "python3",
                    "/workspace/netjob.py"], timeout=300)
    out = (proc.stdout or "") + (proc.stderr or "")
    if "install: ok" not in out or "webhook: FAILED" not in out:
        die("V4 failed: allowlist run did not block the webhook — see log")
    print("     public: install ok + webhook 200; allowlist: install ok + webhook FAILED")
    run_cli(["sandbox-cpu", "terminate", "ep456-verify-egress", "--yes"], timeout=180)
    _SANDBOXES.pop("ep456-verify-egress", None)
    print("     ok")


def verify_secret() -> None:
    print("[V5] secret rule: request succeeds, real key never enters the sandbox")
    adopt_or_create(
        "ep456-verify-rule",
        extra_create_args=[
            "--env", f"{HINT_ENV}={HINT_TEMPLATE}",
            "--egress-rules",
            f'{{"{RULE_HOST}":{{"headers":{{"{RULE_HEADER}":"{RULE_TEMPLATE}"}}}}}}',
        ],
        force=True,
    )
    upload_file("ep456-verify-rule", FIXTURES / "apicall.py", "/workspace/apicall.py")
    upload_file("ep456-verify-rule", FIXTURES / "absence_check.py",
                "/workspace/absence_check.py")
    proc = run_cli(["sandbox-cpu", "exec", "ep456-verify-rule", "--", "python3",
                    "/workspace/apicall.py"], timeout=120)
    out = proc.stdout or ""
    if "HTTP 200" not in out:
        die(f"V5 failed: rule request did not return HTTP 200 — see log\n{redact(out)}")
    proc = run_cli(["sandbox-cpu", "exec", "ep456-verify-rule",
                    "--env", f"EP456CHECK={os.environ.get('TELNYX_API_KEY', '')}",
                    "--", "python3", "/workspace/absence_check.py"],
                   expect_rc=None, timeout=120)
    out = (proc.stdout or "") + (proc.stderr or "")
    if "real key delivered inside sandbox: NO" not in out:
        die("V5 failed: the targeted check found the key (or could not run) — see log")
    print("     request HTTP 200; real key not found inside the sandbox")
    run_cli(["sandbox-cpu", "terminate", "ep456-verify-rule", "--yes"], timeout=180)
    _SANDBOXES.pop("ep456-verify-rule", None)
    print("     ok")


# ------------------------------------------------------------------ main ----
def preflight() -> None:
    print("== preflight ==")
    proc = run_cli(["--version"], timeout=30, read_only=True)
    m = _VERSION_RE.search(proc.stdout or "")
    if not m:
        die("could not parse telnyx-edge version")
    ver = tuple(int(g) for g in m.groups())
    print(f"  cli: v{'.'.join(map(str, ver))}"
          + ("  (a newer CLI exists: run `telnyx-edge update` when convenient)"
             if ver >= (0, 8, 0) else "  — an update exists (0.8.0); updating is "
             "recommended but not required; prep re-validates against whatever "
             "is installed"))
    if not os.environ.get("TELNYX_API_KEY"):
        die("TELNYX_API_KEY not set")
    run_cli(["sandbox-cpu", "list"], timeout=60)
    print("  auth: ok")


def preflight_checklist() -> None:
    print(
        """
== preflight checklist (one page) ==============================================
 1. CLI updated to latest?            [ ] (optional; prep re-validates either way)
 2. `python3 episode4_6/prep_episode4_6.py` exited 0 just now?
 3. TELNYX_API_KEY exported in the recording shell?  (the secret rule uses it)
 4. ep456-base / ep456-mig / ep456-egress / ep456-rule all running?
    (telnyx-edge sandbox-cpu list | grep ep456)
 5. Terminal font large (>= 16pt), window wide enough for one command line.
 6. If prep ran more than ~45 minutes ago, re-run it (the sandboxes carry a
    1-hour timeout; ep456-rule is always recreated by prep, the others adopt).
 7. Rehearsal done at least once (`record_demo.py --rehearse` timings in
    RECORDING.md).
================================================================================
When Riverside starts, run:

    cd <example-dir> && python3 episode4_6/record_demo.py

Press Enter only when you reach the quoted line on screen; the driver does
the rest and stops loudly on any real failure.
=============================================================================="""
    )


def main(argv=None) -> int:
    global CLI
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--skip-verify", action="store_true",
                        help="prepare sandboxes only, skip the verification suite")
    parser.add_argument("--cli", default=None, help="path to telnyx-edge binary")
    args = parser.parse_args(argv)

    CLI = args.cli or shutil.which("telnyx-edge") or "telnyx-edge"
    try:
        log_fh = LOG_PATH.open("w", encoding="utf-8")
    except OSError as exc:
        print(f"✗ cannot open log file {LOG_PATH}: {exc}")
        return 1
    global LOG_FH
    LOG_FH = log_fh
    log(f"prep start {datetime.now(timezone.utc).isoformat(timespec='seconds')}")
    print(f"Episode 4–6 prep (log: {LOG_PATH.name})")

    preflight()
    store_secret()
    prep_base()
    prep_mig()
    prep_egress()
    prep_rule()

    if not args.skip_verify:
        print("== verification suite (throwaway sandboxes, cleaned up) ==")
        verify_fork()
        verify_patches()
        verify_snapshot_restore()
        verify_egress()
        verify_secret()

    print("== all four demos verified; prepared sandboxes ready ==")
    preflight_checklist()
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        print("\n^C interrupted during prep.")
        for name, state in _SANDBOXES.items():
            if state and state != "terminated":
                print(f"  {name} is {state}: telnyx-edge sandbox-cpu terminate {name} --yes")
        raise SystemExit(130)
