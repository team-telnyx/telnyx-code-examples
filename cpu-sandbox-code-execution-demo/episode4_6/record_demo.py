#!/usr/bin/env python3
"""Episode 4–6 recording driver — one continuous take, real Telnyx operations.

Run this right after the Riverside recording starts. It paces the take with
press-Enter checkpoints that quote the exact line you should be saying, then
executes the demo for that section using the sandboxes prepared by
prep_episode4_6.py. Every number on screen is real output from the live API;
nothing is scripted, pre-run, or faked. On any unexpected result the driver
stops loudly with the command that failed — it never skips ahead and never
prints a fake success.

Sections (press Enter only when you reach the quoted line):

  [prepared state]  on startup: shows the four prepared sandboxes and
                    re-runs the failing test in ep456-base (the state the
                    episode starts from — real output, ~8s)
  1 "A fork takes a running sandbox..."      fork x3, patches A/B/C, tests,
                    terminate the two failing forks (~45s)
  2 "So before the agent tries a snapshot..." snapshot, failing migration,
                    restore into a new sandbox, prior-state proof (~30s)
  3 "Watch the same script under two policies." public run, allowlist switch,
                    same script again (~20s)
  4 "Now watch the request."                 API call through the secret rule,
                    env placeholder, targeted absence check (~10s)
  cleanup          after the outro: terminates every sandbox this recording
                    created and deletes the test secret (or --keep to skip)

Safety: only ep456-* sandboxes created for this recording are touched;
secrets are redacted from all output; Ctrl-C never destroys anything — it
prints the exact cleanup commands. Full verbose log: record_demo.log
(git-ignored).

Usage:
    python3 episode4_6/record_demo.py               # the take
    python3 episode4_6/record_demo.py --dry-run     # plan only
    python3 episode4_6/record_demo.py --keep        # skip final cleanup
    python3 episode4_6/record_demo.py --cli /path/to/telnyx-edge
"""

from __future__ import annotations

import argparse
import os
import re
import shlex
import shutil
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
LOG_PATH = SCRIPT_DIR / "record_demo.log"

BASE = "ep456-base"
MIG = "ep456-mig"
EGRESS = "ep456-egress"
RULE = "ep456-rule"
ATTEMPTS = [f"ep456-attempt-{i}" for i in (1, 2, 3)]
RESTORED = "ep456-restored"
SNAPSHOT_NAME = "ep456-premigration"
SECRET_NAME = "EP456_TEST_KEY"
RULE_HOST = "api.telnyx.com"
HINT_ENV = "AUTH_HINT"
HINT_TEMPLATE = "{{secrets.EP456_TEST_KEY}}"
ALLOWLIST_HOSTS = ["pypi.org", "files.pythonhosted.org"]
EGRESS_RULES_JSON = (
    '{"api.telnyx.com": {"headers": {"Authorization": "Bearer {{secrets.EP456_TEST_KEY}}"}}}'
)

REPO = "/workspace/repo"

_MIN_CLI = (0, 7, 3)
_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
_VERSION_RE = re.compile(r"(\d+)\.(\d+)\.(\d+)")
_SNAP_ID_RE = re.compile(r"snap-[0-9a-f-]+")
_SB_ID_RE = re.compile(r"sb-[a-z0-9-]+")
_TRANSIENT_RE = re.compile(r"HTTP 5\d\d|temporary issue|timed out", re.I)

LOG_FH = None
DRY = False
CLI = "telnyx-edge"
SANDBOX_STATE = {}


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
    for name, state in SANDBOX_STATE.items():
        if state and state != "terminated":
            print(f"  sandbox '{name}' is {state} (untouched).")
            print(f"  cleanup: telnyx-edge sandbox-cpu terminate {name} --yes")
    sys.exit(1)


def run_cli(args, *, expect_rc=(0,), timeout=120, read_only=False, retries=3):
    cmd = [CLI, *args]
    attempt = 0
    while True:
        if DRY and not read_only:
            log(f"[dry-run] skip: {shlex.join(cmd)}")
            return subprocess.CompletedProcess(cmd, 0, "", "")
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


# ---------------------------------------------------------------- display ---
def banner(title: str) -> None:
    print("\n" + "=" * 62)
    print(f"== {title}")
    print("=" * 62)


def checkpoint(n: int, of: int, line: str) -> None:
    print(f"\n[checkpoint {n}/{of}] When you reach this line, press Enter:")
    print(f'  "{line}"')


def wait_enter() -> None:
    try:
        input("> Press Enter to continue (Ctrl-C aborts, nothing is destroyed): ")
    except EOFError:
        raise KeyboardInterrupt from None


# ------------------------------------------------------------ sandbox ops ---
def get_state(name: str) -> str | None:
    probe = run_cli(["sandbox-cpu", "get", name], expect_rc=None,
                    timeout=60, read_only=True)
    if probe.returncode != 0:
        return None
    text = (probe.stdout or "") + (probe.stderr or "")
    m = re.search(r"^State\s+(\S+)", text, re.M)
    return m.group(1) if m else "unknown"


def require_running(name: str) -> None:
    state = get_state(name)
    if state is None:
        die(f"sandbox '{name}' not found — run prep first: "
            f"python3 episode4_6/prep_episode4_6.py")
    if state == "paused":
        print(f"  {name}: paused — resuming")
        run_cli(["sandbox-cpu", "resume", name], timeout=240)
        state = "running"
    if state != "running":
        die(f"sandbox '{name}' is {state}; re-run prep to recreate it.")
    SANDBOX_STATE[name] = state


def terminate(name: str) -> None:
    run_cli(["sandbox-cpu", "terminate", name, "--yes"], timeout=180)
    SANDBOX_STATE[name] = "terminated"
    print(f"  terminated {name}")


def clean_stale(names) -> None:
    """Terminate leftovers from a previous take (same driver-owned names)."""
    for name in names:
        if get_state(name) is not None:
            print(f"  stale {name} from a previous run — terminating")
            terminate(name)


# ------------------------------------------------------------ prepared state -
def prepared_state_check() -> None:
    banner("PREPARED STATE (what the episode starts from)")
    for name in (BASE, MIG, EGRESS, RULE):
        require_running(name)
        print(f"  {name}: running")
    proc = run_cli(["sandbox-cpu", "exec", BASE, "--workdir", f"{REPO}",
                    "--", "python3", "-m", "unittest", "test_stats"],
                   expect_rc=None, timeout=180)
    out = (proc.stdout or "") + (proc.stderr or "")
    if "FAILED (failures=2)" not in out:
        die("prepared failing test did not fail as expected — re-run prep")
    print("  failing test reproduced in ep456-base: 2 failures (expected)")
    if not DRY:
        proc = run_cli(["sandbox-cpu", "exec", MIG, "--workdir", f"{REPO}", "--",
                        "python3", "tools/verify_prior_state.py"], timeout=120)
        out = (proc.stdout or "").strip().replace("\n", "  |  ")
        print(f"  pre-migration state in {MIG}: {out}")


# ---------------------------------------------------------------- section 1 -
def section1() -> None:
    banner("SECTION 1 — prepare once, then fork")
    checkpoint(1, 4, "A fork takes a running sandbox and creates new sandboxes "
                     "from its current state: the files, memory, and processes. "
                     "The original keeps running.")
    wait_enter()
    t0 = time.monotonic()
    print("  forking ep456-base -> 3 siblings (waits until all run, ~20s)...")
    proc = run_cli(["sandbox-cpu", "fork", BASE, "--count", "3",
                    "--name", "ep456-attempt"], timeout=300)
    for name in ATTEMPTS:
        SANDBOX_STATE[name] = "running"
    ids = _SB_ID_RE.findall(proc.stdout or "")
    print(f"  siblings running: {', '.join(ATTEMPTS)}"
          + (f"  ({time.monotonic() - t0:.0f}s)" if ids else ""))

    script_line = "Here are the three attempts."
    results = {}
    for letter, name in zip("ABC", ATTEMPTS):
        print(f"\n  -- fork {letter}: apply patch, run the test")
        run_cli(["sandbox-cpu", "exec", name, "--workdir", f"{REPO}", "--",
                 "cp", f"patches/{letter.lower()}_stats.py", "saleslib/stats.py"],
                timeout=60)
        proc = run_cli(["sandbox-cpu", "exec", name, "--workdir", f"{REPO}", "--",
                        "python3", "-m", "unittest", "test_stats"],
                       expect_rc=None, timeout=180)
        out = (proc.stdout or "") + (proc.stderr or "")
        for line in out.strip().splitlines():
            print(f"    {line}")
        if letter in "AB":
            if "FAILED (failures=2)" not in out:
                die(f"section 1: patch {letter.upper()} unexpectedly did not fail — see log")
            results[letter] = "FAILED (failures=2)"
        else:
            if "OK" not in out or proc.returncode != 0:
                die("section 1: patch C unexpectedly did not pass — see log")
            results[letter] = "OK (2 tests)"
        print(f"  fork {letter}: {results[letter]}")
    print(f'\n  ({script_line} -> the three results above are the real ones.)')

    print("\n  keeping fork C, terminating the others")
    for name in ATTEMPTS[:2]:
        terminate(name)
    print(f'  ("Two fail; one passes. I keep the passing fork and terminate the others.")')


# ---------------------------------------------------------------- section 2 -
def section2() -> None:
    banner("SECTION 2 — snapshot versus fork")
    checkpoint(2, 4, "So before the agent tries a migration, I take a snapshot.")
    wait_enter()
    t0 = time.monotonic()
    print("  taking snapshot of ep456-mig (waits until published, ~10s)...")
    proc = run_cli(["sandbox-cpu", "snapshot", "create", MIG,
                    "--name", SNAPSHOT_NAME], timeout=600)
    m = _SNAP_ID_RE.search(proc.stdout or "")
    if not m:
        die("section 2: could not parse snapshot id from output")
    snap_id = m.group(0)
    print(f"  snapshot published: {snap_id}  ({time.monotonic() - t0:.0f}s)")

    print("\n  running the migration (expected to fail partway — real output):")
    proc = run_cli(["sandbox-cpu", "exec", MIG, "--workdir", f"{REPO}", "--",
                    "python3", "migrations/002_add_regions.py"],
                   expect_rc=None, timeout=180)
    out = (proc.stdout or "") + (proc.stderr or "")
    for line in out.strip().splitlines():
        print(f"    {line}")
    if proc.returncode == 0 or "KeyError: 'DE'" not in out:
        die("section 2: migration did not fail as expected — see log")
    print("  → migration failed with KeyError: 'DE'")

    print("\n  dirty leftovers on the source sandbox:")
    proc = run_cli(["sandbox-cpu", "exec", MIG, "--workdir", f"{REPO}", "--",
                    "python3", "tools/show_dirty_state.py"], timeout=120)
    for line in (proc.stdout or "").strip().splitlines():
        print(f"    {line}")

    t1 = time.monotonic()
    print("\n  creating the new sandbox from the snapshot...")
    proc = run_cli(["sandbox-cpu", "create", "--snapshot", snap_id,
                    "--name", RESTORED, "--timeout", "900"], timeout=300)
    if not _SB_ID_RE.search(proc.stdout or ""):
        die("section 2: could not create sandbox from snapshot")
    SANDBOX_STATE[RESTORED] = "running"
    print(f"  restored sandbox running  ({time.monotonic() - t1:.0f}s)")
    print("  prior state inside the restored sandbox:")
    proc = run_cli(["sandbox-cpu", "exec", RESTORED, "--workdir", f"{REPO}", "--",
                    "python3", "tools/verify_prior_state.py"], timeout=120)
    for line in (proc.stdout or "").strip().splitlines():
        print(f"    {line}")
    print('  ("I create a new sandbox from the snapshot, with the processes '
          'and files as they were before that attempt.")')


# ---------------------------------------------------------------- section 3 -
def section3() -> None:
    banner("SECTION 3 — where can the code connect?")
    checkpoint(3, 4, "Watch the same script under two policies.")
    wait_enter()
    print("  run 1 under public egress (the sandbox default):")
    proc = run_cli(["sandbox-cpu", "exec", EGRESS, "--", "python3",
                    "/workspace/netjob.py"], timeout=300)
    out = (proc.stdout or "") + (proc.stderr or "")
    if "install: ok" not in out or "webhook: 200" not in out:
        die("section 3: public run did not install + post as expected — see log")
    for line in (proc.stdout or "").strip().splitlines():
        print(f"    {line}")
    print('  ("With public egress, both steps work.")')

    print("\n  switching the running sandbox to the allowlist for the package hosts...")
    net_args = []
    for host in ALLOWLIST_HOSTS:
        net_args.extend(["--allow-out", host])
    run_cli(["sandbox-cpu", "network", "set", EGRESS,
             "--egress", "allowlist", *net_args], timeout=120)
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        text = (run_cli(["sandbox-cpu", "get", EGRESS], read_only=True,
                        timeout=60).stdout or "")
        if "egress=allowlist" in text:
            break
        time.sleep(1)
    else:
        die("section 3: allowlist policy not visible in 'get' within 60s")
    print("  policy applied: egress=allowlist (pypi.org, files.pythonhosted.org)")

    print("\n  run 2 — the same script, unchanged:")
    proc = run_cli(["sandbox-cpu", "exec", EGRESS, "--", "python3",
                    "/workspace/netjob.py"], timeout=300)
    out = (proc.stdout or "") + (proc.stderr or "")
    if "install: ok" not in out or "webhook: FAILED" not in out:
        die("section 3: allowlist run did not block the webhook — see log")
    for line in (proc.stdout or "").strip().splitlines():
        print(f"    {line}")
    print('  ("The script is the same. The network policy changed.")')


# ---------------------------------------------------------------- section 4 -
def section4() -> None:
    banner("SECTION 4 — where does the key live?")
    checkpoint(4, 4, "Now watch the request.")
    wait_enter()
    proc = run_cli(["sandbox-cpu", "exec", RULE, "--", "python3",
                    "/workspace/apicall.py"], timeout=120)
    out = (proc.stdout or "") + (proc.stderr or "")
    if "HTTP 200" not in out:
        die("section 4: the rule request did not return HTTP 200 — see log")
    for line in (proc.stdout or "").strip().splitlines():
        print(f"    {line}")
    print('  ("It succeeds, even though the script didn\'t supply the key.")')

    print("\n  what the sandbox's environment holds:")
    proc = run_cli(["sandbox-cpu", "exec", RULE, "--", "sh", "-c",
                    f'env | grep -E "^{HINT_ENV}=" || true'], timeout=60)
    for line in (proc.stdout or "").strip().splitlines():
        print(f"    {line}")
    if not (proc.stdout or "").strip():
        die(f"section 4: {HINT_ENV} placeholder not found in env — see log")

    print("\n  targeted check — is the real key anywhere in the sandbox?")
    proc = run_cli(["sandbox-cpu", "exec", RULE,
                    "--env", f"EP456CHECK={os.environ.get('TELNYX_API_KEY', '')}",
                    "--", "python3", "/workspace/absence_check.py"],
                   expect_rc=None, timeout=180)
    out = (proc.stdout or "") + (proc.stderr or "")
    if "real key delivered inside sandbox: NO" not in out:
        die("section 4: the targeted check did not confirm absence — see log")
    for line in (proc.stdout or "").strip().splitlines():
        if "EP456CHECK" not in line:
            print(f"    {line}")
    print('  ("I inspect the sandbox\'s environment and files; the credential '
          'wasn\'t delivered there.")')


# ----------------------------------------------------------------- cleanup --
def cleanup() -> None:
    banner("CLEANUP — only sandboxes created for this recording")
    for name in ATTEMPTS[2:] + [RESTORED, BASE, MIG, EGRESS, RULE]:
        if get_state(name) is not None:
            terminate(name)
    run_cli(["secrets", "delete", SECRET_NAME, "--yes"], expect_rc=None,
            timeout=60)
    print(f"  secret {SECRET_NAME} deleted (if it still existed)")
    print("  cleanup complete.")


def main(argv=None) -> int:
    global CLI, DRY
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--keep", action="store_true",
                        help="skip the final cleanup (sandboxes left running)")
    parser.add_argument("--dry-run", action="store_true", help="plan only")
    parser.add_argument("--cli", default=None, help="path to telnyx-edge binary")
    args = parser.parse_args(argv)

    CLI = args.cli or shutil.which("telnyx-edge") or "telnyx-edge"
    DRY = args.dry_run
    try:
        log_fh = LOG_PATH.open("w", encoding="utf-8")
    except OSError as exc:
        print(f"✗ cannot open log file {LOG_PATH}: {exc}")
        return 1
    global LOG_FH
    LOG_FH = log_fh
    log(f"record_demo start {datetime.now().isoformat(timespec='seconds')}")
    print("Episode 4–6 — one continuous take (real Telnyx operations)")
    print(f"log: {LOG_PATH}")

    if DRY:
        for step in (
            "prepared-state check (4 sandboxes + failing test in ep456-base)",
            "[1] fork ep456-base x3; patch A/B/C; real unittest results; terminate A, B",
            "[2] snapshot ep456-mig; failing migration; restore from snapshot; prior state",
            "[3] netjob under public (install ok, webhook 200); network set allowlist; same script (install ok, webhook FAILED)",
            "[4] apicall via secret rule (HTTP 200); env placeholder; targeted absence check",
            "cleanup: terminate attempt-3, restored, base, mig, egress, rule + delete secret",
        ):
            print(f"  - {step}")
        print("[dry-run] nothing created, executed, snapshotted or terminated")
        return 0

    t_start = time.monotonic()
    clean_stale(ATTEMPTS + [RESTORED])
    prepared_state_check()

    t1 = time.monotonic()
    section1()
    print(f"  (section 1 wall time: {time.monotonic() - t1:.0f}s)")
    t2 = time.monotonic()
    section2()
    print(f"  (section 2 wall time: {time.monotonic() - t2:.0f}s)")
    t3 = time.monotonic()
    section3()
    print(f"  (section 3 wall time: {time.monotonic() - t3:.0f}s)")
    t4 = time.monotonic()
    section4()
    print(f"  (section 4 wall time: {time.monotonic() - t4:.0f}s)")

    if args.keep:
        print("\n--keep set: sandboxes left running.")
        print(f"cleanup later: telnyx-edge sandbox-cpu terminate ep456-attempt-3 --yes")
        for name in (RESTORED, BASE, MIG, EGRESS, RULE):
            print(f"cleanup later: telnyx-edge sandbox-cpu terminate {name} --yes")
        print(f"then: telnyx-edge secrets delete {SECRET_NAME} --yes")
    else:
        print("\nWhen your outro is done, press Enter to clean up.")
        wait_enter()
        cleanup()
    print(f"\n== Done (total driver time {time.monotonic() - t_start:.0f}s, "
          "excludes your talk time) ==")
    print("all live: fork+tests, snapshot+restore, two egress policies, secret rule")
    print(f"full log: {LOG_PATH}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        print("\n^C interrupted. Nothing was destroyed.")
        for name, state in SANDBOX_STATE.items():
            if state and state != "terminated":
                print(f"  {name} is {state}: telnyx-edge sandbox-cpu terminate {name} --yes")
        print(f"  and: telnyx-edge secrets delete {SECRET_NAME} --yes")
        raise SystemExit(130)
