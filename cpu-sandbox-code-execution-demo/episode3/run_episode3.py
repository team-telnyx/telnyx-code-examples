#!/usr/bin/env python3
"""Episode 3 interactive recording script — real Telnyx CPU sandbox flow.

Opt-in and live-only, like episode1/run_episode1.py: drives the real
`telnyx-edge` CLI (v0.7.3+) against a REAL sandbox. Never fake output.

It adopts an existing sandbox named --name (default ep3-demo): steps you
already ran (create / upload / pip install) are detected and skipped, so you
 can start this script after Demo A beats 1-3. Fresh state is created as
needed. Two press-Enter checkpoints pace the take:

    == Exec 1 ==        python3 /workspace/ep3_analysis.py   (turn 1)
    [checkpoint 1]      Press Enter -> run Exec 2 (will it reinstall?)
    == Exec 2 ==        python3 /workspace/ep3_chart.py      (turn 2)
    start fresh worker, query it twice
    == Before pause ==  identity triple + counter 1 -> 2
    pause; verify exec is refused (409 sandbox_paused)
    [checkpoint 2]      Press Enter -> resume (talk while frozen!)
    == After resume ==  same pid/start_ticks/boot_id? counter continues?
    download chart.svg -> episode3/chart.svg, then terminate (unless --keep)

Safety: only the --name sandbox is ever touched; subprocesses use argv lists
(never a shell); any API key value appearing in output is redacted; Ctrl-C
never destroys the sandbox — it prints the exact cleanup command. Full
verbose log: episode3/run_episode3.log (git-ignored). Terminal output is
kept short and phone-readable; every detail lands in the log.

Usage:
    python3 run_episode3.py                  # interactive live run
    python3 run_episode3.py --keep           # live run, skip final terminate
    python3 run_episode3.py --name ep3-demo-b
    python3 run_episode3.py --dry-run        # plan only (read-only probes ok)
    python3 run_episode3.py --cli /path/to/telnyx-edge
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
from datetime import datetime, timezone
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
LOG_PATH = SCRIPT_DIR / "run_episode3.log"
CHART_PATH = SCRIPT_DIR / "chart.svg"

EPISODE_FILES = (
    "sales.csv",
    "ep3_analysis.py",
    "ep3_chart.py",
    "ep3_worker.py",
    "ep3_query.py",
)
IMAGE = "docker.io/library/python:3.12-slim"
MIN_CLI = (0, 7, 3)

_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
_VERSION_RE = re.compile(r"(\d+)\.(\d+)\.(\d+)")
_QUERY_RE = re.compile(r"worker pid=(\d+) start_ticks=(\d+) boot_id=([0-9a-f-]+)")
_COUNTER_RE = re.compile(r"in-memory counter=(\d+)")
_TS_RE = re.compile(r"^ts=(\d+) ")
_TRANSIENT_RE = re.compile(r"HTTP 5\d\d|temporary issue|timed out", re.I)

# Kills only processes whose argv is exactly [python3, /workspace/ep3_worker.py].
WORKER_KILL_SNIPPET = (
    "import glob, os, signal\n"
    "killed = 0\n"
    "for path in glob.glob('/proc/[0-9]*/cmdline'):\n"
    "    try:\n"
    "        with open(path, 'rb') as fh:\n"
    "            args = fh.read().split(b'\\0')\n"
    "        pid = int(path.split('/')[2])\n"
    "    except (OSError, ValueError):\n"
    "        continue\n"
    "    if len(args) >= 2 and args[0].endswith(b'python3') "
    "and args[1] == b'/workspace/ep3_worker.py':\n"
    "        try:\n"
    "            os.kill(pid, signal.SIGKILL)\n"
    "            killed += 1\n"
    "        except OSError:\n"
    "            pass\n"
    "print(f'killed {killed} stale worker(s)')\n"
)

LOG_FH = None
DRY = False
CLI = "telnyx-edge"
SANDBOX = {"name": None, "state": "absent"}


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


def die(msg: str):
    print(f"✗ {msg}")
    name = SANDBOX.get("name")
    if name and SANDBOX.get("state") not in (None, "absent", "terminated"):
        print(f"  sandbox '{name}' left {SANDBOX['state']} (untouched).")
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
                print(f"↻ timed out; retry {attempt}/{retries}")
                time.sleep(min(8, 2 * attempt))
                continue
            die(f"command timed out after {timeout}s (after {retries} retries)")
        log(f"rc={proc.returncode}\nstdout:\n{redact(proc.stdout or '')}"
            f"stderr:\n{redact(proc.stderr or '')}")
        if expect_rc is not None and proc.returncode not in expect_rc:
            err = redact(proc.stderr or "")
            if _TRANSIENT_RE.search(err) and attempt < retries:
                attempt += 1
                wait = min(8, 2 * attempt)
                print(f"↻ transient service error; retry {attempt}/{retries} in {wait}s")
                time.sleep(wait)
                continue
            lines = err.strip().splitlines()
            die(f"command failed (exit {proc.returncode}): "
                f"{lines[-1] if lines else '?'}")
        return proc


# ----------------------------------------------------------------- parsers --
def valid_name(name: str) -> bool:
    return bool(_NAME_RE.match(name or ""))


def parse_query(out: str) -> dict:
    m = _QUERY_RE.search(out)
    c = _COUNTER_RE.search(out)
    if not m or not c:
        raise ValueError("could not parse worker identity/counter from query output")
    return {
        "pid": int(m.group(1)),
        "start_ticks": int(m.group(2)),
        "boot_id": m.group(3),
        "counter": int(c.group(1)),
        "same_proc": "SAME PROCESS" in out,
        "file_match": "matches live process" in out,
    }


def identity_key(q: dict) -> tuple:
    return (q["pid"], q["start_ticks"], q["boot_id"])


def parse_get(text: str) -> dict:
    def field(name):
        m = re.search(rf"^\s*{re.escape(name)}\s+(\S.*)$", text, re.M)
        return m.group(1).strip() if m else None
    return {"state": field("State"), "expires": field("Expires")}


def heartbeat_gap(lines) -> int | None:
    ts = [int(m.group(1)) for line in lines if (m := _TS_RE.match(line))]
    if len(ts) < 2:
        return None
    return max(b - a for a, b in zip(ts, ts[1:]))


# ------------------------------------------------------------------ checks --
def gate_cli_version():
    proc = run_cli(["--version"], timeout=30, read_only=True)
    m = _VERSION_RE.search(proc.stdout or "")
    if not m:
        die(f"could not parse telnyx-edge version from: {(proc.stdout or '').strip()!r}")
    ver = tuple(int(g) for g in m.groups())
    if ver < MIN_CLI:
        die(f"telnyx-edge v{'.'.join(map(str, ver))} is too old; need >= 0.7.3 — run: telnyx-edge update")


def checkpoint(idx: int, message: str):
    print(f"\n[checkpoint {idx}/2] {message}")
    try:
        input("Press Enter to continue (Ctrl-C to abort): ")
    except EOFError:
        raise KeyboardInterrupt from None


# ------------------------------------------------------------- flow pieces --
def adopt_or_create(name: str) -> None:
    probe = run_cli(["sandbox-cpu", "get", name], expect_rc=None, timeout=60, read_only=True)
    if probe.returncode == 0:
        info = parse_get(probe.stdout or "")
        state = info["state"] or "unknown"
        if state == "paused":
            print("sandbox: paused — resuming it for you")
            run_cli(["sandbox-cpu", "resume", name], timeout=240)
            state = "running"
        SANDBOX["state"] = state
        print(f"sandbox: {name} (adopted, state={state})")
        warn_if_expiring_soon(info)
        return
    combined = (probe.stderr or "") + (probe.stdout or "")
    if probe.returncode == 4 or "No sandbox that isn't terminated" in combined:
        proc = run_cli(["sandbox-cpu", "create", "--image", IMAGE, "--size", "small",
                        "--timeout", "600", "--name", name, "--",
                        "sleep", "infinity"], timeout=300)
        sid = (proc.stdout or "").strip().splitlines()[-1] if (proc.stdout or "").strip() else ""
        if not sid.startswith("sb-"):
            die(f"could not parse created sandbox id from output:\n{proc.stdout or ''}")
        SANDBOX["state"] = "running"
        print(f"sandbox: {name} (created {sid})")
        return
    die(f"could not inspect sandbox '{name}': {(probe.stderr or probe.stdout or '').strip()}")


def warn_if_expiring_soon(info: dict) -> None:
    exp = info.get("expires")
    if not exp or exp == "-":
        return
    try:
        expires = datetime.strptime(exp, "%b %d, %Y, %H:%M")
    except ValueError:
        log(f"could not parse Expires field: {exp!r}")
        return
    remaining = (expires - datetime.now(timezone.utc).replace(tzinfo=None)).total_seconds()
    if 0 < remaining < 180:
        print(f"⚠ sandbox expires in ~{int(remaining // 60)}m — consider a fresh one (new --name)")


def upload_files(name: str) -> None:
    for fname in EPISODE_FILES:
        src = SCRIPT_DIR / fname
        if not src.is_file():
            die(f"missing local file: {src}")
        run_cli(["sandbox-cpu", "cp", str(src), f"{name}:/workspace/{fname}"], timeout=120)
    print(f"uploads: {len(EPISODE_FILES)} ok")


def ensure_pandas(name: str) -> None:
    probe = run_cli(["sandbox-cpu", "exec", name, "--", "python3", "-c",
                     "import importlib.util; "
                     "print('pandas-present' if importlib.util.find_spec('pandas') "
                     "is not None else 'pandas-missing')"],
                    timeout=60)
    out = probe.stdout or ""
    if "pandas-present" in out:
        print("pandas: already installed — skipping pip")
        return
    if "pandas-missing" not in out:
        die("could not determine pandas presence — see log")
    print("pandas: installing (the only pip run — real)")
    run_cli(["sandbox-cpu", "exec", name, "--", "pip3", "install", "pandas"], timeout=420)
    print("pandas: installed ✓")


def exec_beat(name: str, script: str) -> str:
    proc = run_cli(["sandbox-cpu", "exec", name, "--", "python3", f"/workspace/{script}"],
                   timeout=180)
    return proc.stdout or ""


def reset_and_start_worker(name: str) -> str:
    run_cli(["sandbox-cpu", "exec", name, "--", "python3", "-c", WORKER_KILL_SNIPPET],
            timeout=60)
    run_cli(["sandbox-cpu", "exec", name, "--", "rm", "-f", "/workspace/heartbeat.txt",
             "/workspace/worker_identity.json", "/workspace/worker.log"], timeout=60)
    proc = run_cli(["sandbox-cpu", "exec", name, "--", "sh", "-c",
                    "nohup python3 /workspace/ep3_worker.py >/workspace/worker.log 2>&1 & echo $!"],
                   timeout=60)
    pid = (proc.stdout or "").strip().splitlines()[-1].strip()
    if not pid.isdigit():
        die(f"could not parse worker pid from: {pid!r}")
    time.sleep(2.0)
    print(f"worker: started fresh (pid={pid})")
    return pid


def query_worker(name: str, when: str) -> dict:
    proc = run_cli(["sandbox-cpu", "exec", name, "--", "python3", "/workspace/ep3_query.py"],
                   expect_rc=None, timeout=60)
    if proc.returncode == 0:
        return parse_query(proc.stdout or "")
    if proc.returncode == 2 or "worker not reachable" in (proc.stderr or ""):
        die(f"worker not reachable ({when}) — see log")
    die(f"query failed ({proc.returncode}) ({when}): "
        f"{(proc.stderr or proc.stdout or '').strip().splitlines()[-1:]}")


def summarize_exec1(out: str):
    ver = re.search(r"pandas ([\d.]+)", out or "")
    best = re.search(r"best month: (\S+) \((\d+)\)", out or "")
    wrote = re.search(r"wrote (\S+)", out or "")
    if not (ver and best and wrote):
        die("unexpected Exec 1 output — see log")
    print("\n== Exec 1 ==")
    print(f"pandas {ver.group(1)} | best: {best.group(1)} ({best.group(2)}) | wrote {wrote.group(1)}")


def summarize_exec2(out: str):
    no_install = "NO install ran this turn" in (out or "")
    no_upload = "NO re-upload happened" in (out or "")
    chart = re.search(r"chart written: (\S+) \((\d+) bars\)", out or "")
    if not (no_install and no_upload and chart):
        die("Exec 2 did not produce the no-reinstall proof — see log")
    print("\n== Exec 2 ==")
    print(f"no install ✓ | no re-upload ✓ | {chart.group(1)} ({chart.group(2)} bars)")


def before_pause_summary(name: str) -> dict:
    q1 = query_worker(name, "before pause (1/2)")
    q2 = query_worker(name, "before pause (2/2)")
    print("\n== Before pause ==")
    print(f"worker pid={q2['pid']} start_ticks={q2['start_ticks']} boot_id={q2['boot_id']}")
    print(f"counter {q1['counter']} → {q2['counter']} | /proc "
          f"{'SAME PROCESS ✓' if q2['same_proc'] else 'MISMATCH ✗'} | "
          f"identity file {'matches ✓' if q2['file_match'] else 'MISMATCH ✗'}")
    if not (q1["same_proc"] and q2["same_proc"]):
        die("before-pause identity check failed — see log")
    return q2


def pause_and_verify(name: str) -> None:
    t0 = time.monotonic()
    run_cli(["sandbox-cpu", "pause", name], timeout=240)
    SANDBOX["state"] = "paused"
    print(f"paused ✓ in {time.monotonic() - t0:.1f}s")
    proc = run_cli(["sandbox-cpu", "exec", name, "--", "python3", "/workspace/ep3_query.py"],
                   expect_rc=None, timeout=60)
    combined = redact((proc.stdout or "") + (proc.stderr or ""))
    if proc.returncode == 0:
        die("exec while paused unexpectedly SUCCEEDED — sandbox is not paused?")
    if "90032" not in combined and "sandbox_paused" not in combined:
        die(f"exec while paused failed differently than expected:\n{combined.strip()}")
    state = parse_get(run_cli(["sandbox-cpu", "get", name], read_only=True,
                              timeout=60).stdout or "")["state"]
    if state != "paused":
        die(f"expected state paused, got {state!r}")
    print("while paused: exec refused (409 sandbox_paused) ✓ | state=paused ✓")


def after_resume_summary(name: str, before: dict) -> dict:
    q = query_worker(name, "after resume")
    same = identity_key(q) == identity_key(before)
    cont = q["counter"] > before["counter"]
    print("\n== After resume ==")
    triple = f"pid={q['pid']} start_ticks={q['start_ticks']} boot_id={q['boot_id']}"
    print(f"{'same process ✓' if same else '✗ PROCESS CHANGED'} ({triple})")
    print(f"counter {before['counter']} → {q['counter']} | "
          f"{'continued, not reset ✓' if cont else '✗ RESET'}")
    hb = run_cli(["sandbox-cpu", "exec", name, "--", "sh", "-c",
                  "cat /workspace/heartbeat.txt"], timeout=60)
    gap = heartbeat_gap((hb.stdout or "").splitlines())
    print("heartbeat gap: " + (f"{gap}s across the pause" if gap and gap >= 2
                                else "n/a (pause shorter than heartbeat)"))
    if not (same and q["same_proc"]):
        die("identity mismatch across pause/resume — see log")
    if not cont:
        die("counter reset across pause/resume — see log")
    return q


def download_chart(name: str) -> None:
    run_cli(["sandbox-cpu", "cp", f"{name}:/workspace/chart.svg", str(CHART_PATH)],
            timeout=120)
    size = CHART_PATH.stat().st_size if CHART_PATH.is_file() else 0
    if size <= 0:
        die("chart download failed")
    print(f"chart saved: episode3/chart.svg ({size} bytes)")


def main(argv=None) -> int:
    global CLI, DRY
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--name", default="ep3-demo", help="sandbox name (default ep3-demo)")
    parser.add_argument("--keep", action="store_true", help="skip the final terminate")
    parser.add_argument("--dry-run", action="store_true", help="plan only; read-only probes ok")
    parser.add_argument("--cli", default=None, help="path to telnyx-edge binary")
    args = parser.parse_args(argv)

    CLI = args.cli or shutil.which("telnyx-edge") or "telnyx-edge"
    if not valid_name(args.name):
        print("✗ --name must be letters/digits/._- (no spaces)")
        return 1
    SANDBOX["name"] = args.name
    DRY = args.dry_run

    try:
        log_fh = LOG_PATH.open("w", encoding="utf-8")
    except OSError as exc:
        print(f"✗ cannot open log file {LOG_PATH}: {exc}")
        return 1
    global LOG_FH
    LOG_FH = log_fh
    log(f"run_episode3.py start {datetime.now().isoformat(timespec='seconds')}")
    print("Episode 3 — keep running + pause/resume (live, opt-in)")
    print(f"log: {LOG_PATH}")

    gate_cli_version()
    if DRY:
        print(f"[dry-run] cli: {CLI}")
        probe = run_cli(["sandbox-cpu", "get", args.name], expect_rc=None,
                        timeout=60, read_only=True)
        exists = probe.returncode == 0
        print(f"[dry-run] sandbox '{args.name}': "
              f"{'exists — will adopt' if exists else 'not found — will create'}")
        for step in ("upload 5 files", "install pandas only if missing",
                     "Exec 1: python3 /workspace/ep3_analysis.py",
                     "[checkpoint 1] Press Enter -> Exec 2 (turn 2)",
                     "Exec 2: python3 /workspace/ep3_chart.py",
                     "reset + start worker, 2 queries (Before pause)",
                     "pause + verify exec refused (409)",
                     "[checkpoint 2] Press Enter -> resume",
                     "query (After resume), verify same identity + counter",
                     f"download chart -> {CHART_PATH}",
                     "terminate sandbox" if not args.keep else "skip terminate (--keep)"):
            print(f"  - {step}")
        print("[dry-run] nothing created, executed, paused or terminated")
        return 0

    name = args.name
    adopt_or_create(name)
    upload_files(name)
    ensure_pandas(name)

    summarize_exec1(exec_beat(name, "ep3_analysis.py"))
    checkpoint(1, "Exec 1 done — pandas came from this sandbox's site-packages.")
    summarize_exec2(exec_beat(name, "ep3_chart.py"))

    reset_and_start_worker(name)
    before = before_pause_summary(name)

    pause_and_verify(name)
    checkpoint(2, "Sandbox is PAUSED — everything frozen. Take your time; the pause is real.")
    run_cli(["sandbox-cpu", "resume", name], timeout=240)
    SANDBOX["state"] = "running"
    print("running ✓")

    after_resume_summary(name, before)

    download_chart(name)
    if args.keep:
        print(f"sandbox {name} left running (--keep)")
        print(f"cleanup later: telnyx-edge sandbox-cpu terminate {name} --yes")
    else:
        run_cli(["sandbox-cpu", "terminate", name, "--yes"], timeout=180)
        SANDBOX["state"] = "terminated"
        print(f"sandbox {name} terminated")
    print("\n== Done ==")
    print("all live: 2 exec turns, pause/resume verified, chart downloaded")
    print(f"full log: {LOG_PATH}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        print("\n^C interrupted.")
        name = SANDBOX.get("name")
        if name and SANDBOX.get("state") not in (None, "absent", "terminated"):
            print(f"Sandbox '{name}' was left {SANDBOX['state']} (untouched).")
            if SANDBOX["state"] == "paused":
                print(f"Resume it: telnyx-edge sandbox-cpu resume {name}")
            print(f"Terminate it later: telnyx-edge sandbox-cpu terminate {name} --yes")
        raise SystemExit(130)
