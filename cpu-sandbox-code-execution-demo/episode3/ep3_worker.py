#!/usr/bin/env python3
"""Episode 3: long-running in-memory worker (runs INSIDE the sandbox).

Started from an exec beat with:

    telnyx-edge sandbox-cpu exec <id|name> -- sh -c 'nohup python3 \
        /workspace/ep3_worker.py >/workspace/worker.log 2>&1 & echo $!'

and then keeps running on its own: it survives the end of the exec
session (reparented to init) and — the point of the episode — survives
`sandbox-cpu pause` and `sandbox-cpu resume` with its process identity
and in-memory state intact.

What proves the state is truly in memory:
  - counter      increments on every /value query, never written to disk
  - started_at   process start time, never re-read from disk
  - heartbeat    appends `ts=<epoch> counter=<n>` to /workspace/heartbeat.txt
                 every 2 s, so the pause window shows up as a real gap

Serves GET /value on 127.0.0.1:8080 with:
  {"counter": N, "started_at": ISO, "identity": {"pid", "start_ticks", "boot_id"}}

The identity triple (pid + /proc start_ticks + kernel boot_id) is what
pause/resume must preserve for the demo to be honest: a new process
would have a different start_ticks even if it reused a pid.
"""

from __future__ import annotations

import json
import os
import threading
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

WORK = Path("/workspace")
HEARTBEAT_PATH = WORK / "heartbeat.txt"
IDENTITY_PATH = WORK / "worker_identity.json"
BIND_HOST = "127.0.0.1"
BIND_PORT = 8080
HEARTBEAT_INTERVAL = 2

STATE = {"counter": 0, "started_at": None}


def proc_identity(pid: int | None = None) -> dict:
    """Return the process triple the pause/resume demo compares."""
    pid = os.getpid() if pid is None else pid
    stat = Path(f"/proc/{pid}/stat").read_text()
    # Field 22 (1-indexed) is starttime in clock ticks; after "comm)",
    # state is field 3, so the token at offset 19 is field 22.
    start_ticks = int(stat[stat.index(")") + 2:].split()[19])
    boot_id = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
    return {"pid": pid, "start_ticks": start_ticks, "boot_id": boot_id}


def value_payload(
    counter: int, started_at: str | None, identity: dict | None = None
) -> dict:
    """Assemble the /value response body (kept pure for host tests)."""
    return {
        "counter": counter,
        "started_at": started_at,
        "identity": identity if identity is not None else proc_identity(),
    }


def record_identity() -> None:
    """Write the startup identity once, before anything can pause us."""
    record = {**proc_identity(), "started_at": STATE["started_at"]}
    IDENTITY_PATH.write_text(json.dumps(record) + "\n", encoding="utf-8")


def heartbeat() -> None:
    while True:
        time.sleep(HEARTBEAT_INTERVAL)
        with HEARTBEAT_PATH.open("a") as handle:
            handle.write(f"ts={int(time.time())} counter={STATE['counter']}\n")
            handle.flush()


class Handler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        if self.path.split("?")[0] != "/value":
            self.send_error(404)
            return
        STATE["counter"] += 1
        body = json.dumps(
            value_payload(STATE["counter"], STATE["started_at"]), indent=2
        ).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args) -> None:  # keep worker.log camera-clean
        pass


def main() -> None:
    STATE["started_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    record_identity()
    threading.Thread(target=heartbeat, daemon=True).start()
    identity = proc_identity()
    print(
        f"ep3_worker up pid={identity['pid']} counter=0 "
        f"listening on {BIND_HOST}:{BIND_PORT}",
        flush=True,
    )
    HTTPServer((BIND_HOST, BIND_PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
