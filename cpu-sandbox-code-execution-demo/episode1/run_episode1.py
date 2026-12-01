#!/usr/bin/env python3
"""Episode 1 runner — real end-to-end Telnyx CPU sandbox flow.

Opt-in and live-only: this runner talks to the real `telnyx-edge` CLI
(v0.6.0 or newer, authenticated) and creates a REAL sandbox. It is not
part of, and must not be confused with, the Flask sample's DEMO_MODE
simulation in app.py — record footage for the video from this script,
never from DEMO_MODE.

What it does:

    1. create   a fresh sandbox from --image (default python:3.12-slim)
    2. cp       sales.csv and analyze.py into the sandbox (/workspace/)
    3. exec     python3 /workspace/analyze.py
    4. cp       /workspace/result.json back out
    5. display  the downloaded result
    6. terminate the sandbox

Safety rules baked in:

- Only the sandbox **name this runner minted at startup** (a unique
  `ep1-<hex>`) is ever passed to `terminate` — it cannot terminate a
  sandbox it did not create.
- Cleanup runs on any failure after create and on Ctrl-C
  (KeyboardInterrupt): the sandbox is terminated before exiting.
- `terminate` always runs with `--yes` (non-interactive, script-safe).
- The subprocess uses argv lists only — never a shell — and any API key
  value that could appear in CLI output is redacted before printing.

Usage:

    python3 run_episode1.py               # live run
    python3 run_episode1.py --dry-run     # rehearsal: prints the plan, creates nothing
    python3 run_episode1.py --keep        # live run, skip termination
                                          # (sandbox still self-terminates after
                                          #  the server's default 300 s timeout)

Requires: telnyx-edge v0.7.3+ authenticated (`telnyx-edge auth status`).
v0.6.0 minted short-form sandbox ids its own cp/exec/terminate refused
("is not a sandbox id") — verified broken live on 2026-12-01; use >= 0.7.3.
The full flow was verified live end-to-end on 2026-12-01 with v0.7.3.
"""

from __future__ import annotations

import argparse
import json
import os
import random
import re
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEFAULT_IMAGE = "docker.io/library/python:3.12-slim"
REMOTE_DIR = "/workspace"

CREATE_TIMEOUT = 330  # CLI waits up to 5m for the sandbox to run; add margin
STEP_TIMEOUT = 60

# Boundary validation: every value that reaches the CLI is checked here so
# nothing unvalidated ever flows into a subprocess argument.
IMAGE_RE = re.compile(r"^[a-z0-9.\-]+(/[a-z0-9._\-]+)+:[A-Za-z0-9._\-]+$")
NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$")


def default_name() -> str:
    """A unique sandbox name per run (e.g. ep1-3f9c2a).

    The name — not the id — is the handle used for cp/exec/terminate, so
    the runner can never collide with (or terminate) a sandbox it did not
    create. v0.6.0 note: `terminate` rejects the short-form id that
    `list`/`create --json` print (it wants sb-<region>-<uuid>), while
    lookup by unique name works everywhere.
    """
    return f"ep1-{random.randint(0, 0xFFFFFF):06x}"


class EpisodeError(RuntimeError):
    """A step failed; message is safe to show on screen."""


def redact(text: str) -> str:
    """Strip the API key value out of any CLI output before printing."""
    key = os.environ.get("TELNYX_API_KEY", "")
    if key:
        text = text.replace(key, "TELNYX_API_KEY")
    return text


def run_cli(cli: str, args: list[str], timeout: int) -> subprocess.CompletedProcess:
    """Run `telnyx-edge sandbox-cpu ...` with an argv list (never a shell).

    Stdout/stderr are captured so we control what reaches the screen
    (callers must redact before printing).
    """
    try:
        proc = subprocess.run(
            [cli, "sandbox-cpu", *args],
            capture_output=True,
            text=True,
            timeout=timeout,
        )
    except FileNotFoundError:
        raise EpisodeError(
            f"CLI not found: {cli!r} — set --cli or TELNYX_EDGE_BIN"
        ) from None
    except subprocess.TimeoutExpired:
        raise EpisodeError(f"command timed out after {timeout}s") from None
    return proc


def fail(proc: subprocess.CompletedProcess, step: str) -> EpisodeError:
    """Map a non-zero CLI exit code to a readable error (per the v0.6.0 guide:
    0 ok, 1 failure, 2 usage, 3 auth, 4 not found, 5 API refusal, 6 timeout)."""
    detail = (proc.stderr.strip() or proc.stdout.strip()).splitlines()
    detail = detail[-1] if detail else f"exit code {proc.returncode}"
    hint = {
        3: "authentication failed — run `telnyx-edge auth status`",
        4: "resource not found",
        5: "API refused the call (rate limit or policy)",
        6: "wait timeout — the sandbox did not reach the expected state",
        255: "remote command failed (exit 255)",
    }.get(proc.returncode)
    msg = f"{step} failed: {redact(detail)}"
    if hint:
        msg = f"{msg} ({hint})"
    return EpisodeError(msg)


def parse_created_sandbox_id(proc: subprocess.CompletedProcess) -> str | None:
    """Best-effort: extract the sandbox id from OUR OWN create output.

    The CLI may print a pretty multi-line JSON object ({"id": ...} or
    {"data": {"id": ...}}) or the bare id. Returns None if unparseable —
    the id is cosmetic; the unique --name minted at startup is the handle
    used for every subsequent command.
    """
    stdout = proc.stdout.strip()
    if not stdout:
        return None
    try:
        obj = json.loads(stdout)  # pretty multi-line JSON doc first
    except ValueError:
        obj = None
        try:
            obj = json.loads(stdout.splitlines()[-1])  # NDJSON fallback
        except ValueError:
            obj = None
    if isinstance(obj, dict):
        data = obj.get("data") if isinstance(obj.get("data"), dict) else obj
        sid = data.get("id")
        if isinstance(sid, str) and sid:
            return sid
    line = stdout.splitlines()[-1].strip()
    return line if line.startswith("sb-") else None


def build_commands(cli: str, image: str, name: str, out: Path) -> list[str]:
    """Human-readable command list for --dry-run (and EPISODE_1.md)."""
    return [
        f"{cli} sandbox-cpu create --image {image} --size small --name {name} -- sleep infinity",
        f"{cli} sandbox-cpu cp sales.csv {name}:/workspace/sales.csv",
        f"{cli} sandbox-cpu cp analyze.py {name}:/workspace/analyze.py",
        f"{cli} sandbox-cpu exec {name} -- python3 /workspace/analyze.py",
        f"{cli} sandbox-cpu cp {name}:/workspace/result.json {out.name}",
        f"{cli} sandbox-cpu terminate {name} --yes",
    ]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Run the Episode 1 sales-analysis demo on a real Telnyx CPU sandbox."
    )
    parser.add_argument("--image", default=DEFAULT_IMAGE,
                        help=f"sandbox image (default: {DEFAULT_IMAGE}; must be fully qualified)")
    parser.add_argument("--name", default=default_name(),
                        help="sandbox name for this run (default: unique ep1-<hex>; "
                             "the name is the handle for cp/exec/terminate, so it must "
                             "be a name this run mints)")
    parser.add_argument("--cli", default=os.environ.get("TELNYX_EDGE_BIN", "telnyx-edge"),
                        help="path to the telnyx-edge binary (default: telnyx-edge)")
    parser.add_argument("--out", default=str(HERE / "result.json"),
                        help="where to save the downloaded result.json")
    parser.add_argument("--keep", action="store_true",
                        help="do NOT terminate the sandbox when done (it still "
                             "auto-terminates after the server's default 300 s timeout)")
    parser.add_argument("--dry-run", action="store_true",
                        help="rehearsal only: print the command plan and exit; "
                             "creates no sandbox, needs no account")
    args = parser.parse_args(argv)

    # --- validate at the boundary (before anything reaches the CLI) ------
    if not IMAGE_RE.match(args.image):
        raise SystemExit(
            "--image must be a fully qualified ref like "
            f"{DEFAULT_IMAGE} (registry host required by the CLI)"
        )
    if not NAME_RE.match(args.name):
        raise SystemExit(
            "--name must be letters/digits/-/_ only, max 63 chars, "
            "starting with a letter or digit"
        )
    cli_bin = args.cli
    if not (os.path.sep in cli_bin and Path(cli_bin).is_file()) \
            and shutil.which(cli_bin) is None:
        raise SystemExit(f"CLI not found: {cli_bin!r} — set --cli or TELNYX_EDGE_BIN")
    # Version gate: v0.6.0 minted short-form ids its cp/exec/terminate reject.
    ver_proc = subprocess.run([cli_bin, "--version"], capture_output=True, text=True,
                              timeout=15)
    ver_match = re.search(r"v?(\d+)\.(\d+)\.(\d+)", ver_proc.stdout or "")
    if ver_match:
        version = tuple(int(part) for part in ver_match.groups())
        message = (
            f"telnyx-edge {ver_match.group(0)} found; v0.6.0 cannot address the "
            "sandboxes it creates (short-id bug, fixed in v0.7.3). Upgrade: "
            "`telnyx-edge update` or install from "
            "https://github.com/team-telnyx/edge-compute/releases"
        )
        if args.dry_run:
            print(f"warning: {message}")
        elif version < (0, 7, 3):
            raise SystemExit(message)

    out = Path(args.out).expanduser()
    if out.is_dir():
        out = out / "result.json"
    out.parent.mkdir(parents=True, exist_ok=True)

    mode = "DRY-RUN (nothing will be created)" if args.dry_run else "LIVE"
    print("=" * 58)
    print(f" Episode 1 — sales analysis on a Telnyx CPU sandbox [{mode}]")
    print(f" image:  {args.image}")
    print(f" name:   {args.name}")
    print(f" result: {out}")
    print("=" * 58)

    if args.dry_run:
        for cmd in build_commands(args.cli, args.image, args.name, out):
            print("  $", cmd)
        print("dry-run complete — no sandbox was created")
        return 0

    created_id: str | None = None  # cosmetic; the name is the handle
    try:
        # --- 1. create -------------------------------------------------
        print("[1/6] create sandbox ...", flush=True)
        create_args = ["create", "--image", args.image, "--size", "small",
                       "--name", args.name, "--json"]
        create_args += ["--", "sleep", "infinity"]
        proc = run_cli(args.cli, create_args, CREATE_TIMEOUT)
        if proc.returncode != 0:
            raise fail(proc, "create")
        created_id = parse_created_sandbox_id(proc)
        print(f"      created sandbox '{args.name}'" +
              (f" (id {created_id})" if created_id else ""))

        # --- 2. cp sales.csv -------------------------------------------
        print("[2/6] upload sales.csv ...", flush=True)
        proc = run_cli(args.cli, ["cp", str(HERE / "sales.csv"),
                                  f"{args.name}:{REMOTE_DIR}/sales.csv"], STEP_TIMEOUT)
        if proc.returncode != 0:
            raise fail(proc, "cp sales.csv")

        # --- 3. cp analyze.py ------------------------------------------
        print("[3/6] upload analyze.py ...", flush=True)
        proc = run_cli(args.cli, ["cp", str(HERE / "analyze.py"),
                                  f"{args.name}:{REMOTE_DIR}/analyze.py"], STEP_TIMEOUT)
        if proc.returncode != 0:
            raise fail(proc, "cp analyze.py")

        # --- 4. exec -----------------------------------------------------
        print("[4/6] run analysis in the sandbox ...", flush=True)
        proc = run_cli(args.cli, ["exec", args.name, "--",
                                  "python3", f"{REMOTE_DIR}/analyze.py"], STEP_TIMEOUT)
        if proc.returncode != 0:
            raise fail(proc, "exec")
        print("      " + redact(proc.stdout.strip().replace("\n", "\n      ")))
        if proc.stderr.strip():
            print("      (stderr) " + redact(proc.stderr.strip().replace("\n", "\n      ")))

        # --- 5. cp result.json back --------------------------------------
        print("[5/6] download result.json ...", flush=True)
        proc = run_cli(args.cli, ["cp", f"{args.name}:{REMOTE_DIR}/result.json",
                                  str(out)], STEP_TIMEOUT)
        if proc.returncode != 0:
            raise fail(proc, "cp result.json")
        print(f"      saved to {out}")

        # --- 6. display ---------------------------------------------------
        print("[6/6] result:")
        print("-" * 58)
        print(out.read_text(encoding="utf-8").strip())
        print("-" * 58)
    except KeyboardInterrupt:
        print("\ninterrupted — cleaning up", file=sys.stderr)
        _terminate_own(args.cli, args.name, args.keep, verbose=True)
        return 130
    except EpisodeError as exc:
        print(f"error: {exc}", file=sys.stderr)
        _terminate_own(args.cli, args.name, args.keep, verbose=True)
        return 1

    if not args.keep:
        print("terminating sandbox ...", flush=True)
        _terminate_own(args.cli, args.name, args.keep, verbose=True, required=True)
    else:
        print(f"--keep set: sandbox '{args.name}' left running (auto-terminates after "
              f"the server's default 300 s timeout, or terminate it yourself with "
              f"`{args.cli} sandbox-cpu terminate {args.name} --yes`)")

    print("Episode 1 complete.")
    return 0


def _terminate_own(cli: str, name: str, keep: bool,
                   verbose: bool = False, required: bool = False) -> None:
    """Terminate ONLY the sandbox this runner minted, by its unique name.

    `required=True` for the happy-path termination, where failure is fatal;
    otherwise a failed cleanup prints a warning but never masks the
    original error.
    """
    proc = run_cli(cli, ["terminate", name, "--yes"], STEP_TIMEOUT)
    if proc.returncode == 0:
        if verbose:
            print(f"      terminated '{name}'")
        return
    if required:
        raise EpisodeError(f"failed to terminate '{name}': "
                           f"{redact(proc.stderr.strip() or proc.stdout.strip())}")
    if verbose:
        print(f"warning: cleanup terminate failed for '{name}': "
              f"{redact(proc.stderr.strip() or proc.stdout.strip())}", file=sys.stderr)


if __name__ == "__main__":
    sys.exit(main())
