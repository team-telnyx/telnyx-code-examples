#!/usr/bin/env python3
"""Episode 3: inspect the in-memory worker (runs INSIDE the sandbox).

Fetches the worker's live in-memory state over localhost, then
independently re-derives the worker's process identity from /proc so the
two must agree: the process answering the query is the same process that
started before the pause. Also compares against the identity file the
worker wrote at startup — the strongest "same process" evidence after a
resume, since the file predates the pause.

Optional argv override for tests: `[worker_url]`.
"""

from __future__ import annotations

import json
import sys
import urllib.request
from pathlib import Path

WORKER_URL = "http://127.0.0.1:8080/value"
IDENTITY_PATH = Path("/workspace/worker_identity.json")


def fetch_state(url: str, timeout: float = 5.0) -> dict:
    with urllib.request.urlopen(url, timeout=timeout) as resp:
        return json.load(resp)


def read_proc_identity(pid: int) -> dict:
    stat = Path(f"/proc/{pid}/stat").read_text()
    start_ticks = int(stat[stat.index(")") + 2:].split()[19])
    boot_id = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
    return {"pid": pid, "start_ticks": start_ticks, "boot_id": boot_id}


def identities_match(a: dict, b: dict) -> bool:
    """True when pid, start_ticks and boot_id all agree (pure function)."""
    keys = ("pid", "start_ticks", "boot_id")
    return all(a.get(key) == b.get(key) for key in keys)


def main(argv: list[str]) -> int:
    url = argv[1] if len(argv) > 1 else WORKER_URL
    try:
        state = fetch_state(url)
    except Exception:
        print(f"worker not reachable at {url}", file=sys.stderr)
        print("start it with the start-worker beat first", file=sys.stderr)
        return 2

    identity = state.get("identity", {})
    try:
        live = read_proc_identity(identity["pid"])
    except (KeyError, OSError):
        print(f"worker pid {identity.get('pid')} not found in /proc", file=sys.stderr)
        return 1

    same_live = identities_match(identity, live)
    file_record = None
    if IDENTITY_PATH.is_file():
        file_record = json.loads(IDENTITY_PATH.read_text(encoding="utf-8"))
    same_file = file_record is not None and identities_match(identity, file_record)

    print(
        f"worker pid={identity['pid']} start_ticks={identity['start_ticks']} "
        f"boot_id={identity['boot_id'][:13]}\u2026"
    )
    print(
        f"in-memory counter={state['counter']}  server started {state['started_at']}"
    )
    print(
        "/proc identity: SAME PROCESS (pid, start_ticks, boot_id all match)"
        if same_live
        else "/proc identity: MISMATCH"
    )
    if file_record is not None:
        print(
            "identity file (written at start): matches live process"
            if same_file
            else "identity file (written at start): MISMATCH"
        )
    return 0 if same_live else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
