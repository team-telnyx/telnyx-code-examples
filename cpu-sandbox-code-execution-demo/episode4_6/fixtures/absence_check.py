"""Targeted check: is the real credential anywhere inside this sandbox?

Receives the value via the EP456CHECK environment variable (set by the driver
from the host — it never appears on screen or in this file). Sweeps the
sandbox's own process environments (excluding this process, which holds the
value by construction) and the filesystem for the value, and prints only a
verdict — never the value itself.
"""
import os
import sys

SELF_PID = str(os.getpid())
SCAN_DIRS = ("/workspace", "/tmp", "/root", "/etc")
MAX_FILE_BYTES = 5 * 1024 * 1024


def scan_files(value: bytes):
    hits = []
    for root in SCAN_DIRS:
        if not os.path.isdir(root):
            continue
        for dirpath, _dirs, files in os.walk(root):
            for name in files:
                path = os.path.join(dirpath, name)
                try:
                    if os.path.getsize(path) > MAX_FILE_BYTES:
                        continue
                    with open(path, "rb") as fh:
                        if value in fh.read():
                            hits.append(path)
                except OSError:
                    continue
    return hits


def scan_processes(value: bytes):
    hits = []
    try:
        pids = os.listdir("/proc")
    except OSError:
        return hits  # not Linux (or /proc hidden) — env/file sweep still runs
    for pid in pids:
        if not pid.isdigit() or pid == SELF_PID:
            continue
        try:
            with open(f"/proc/{pid}/environ", "rb") as fh:
                if value in fh.read():
                    hits.append(f"/proc/{pid}/environ")
        except OSError:
            continue
    return hits


def main():
    value = os.environ.get("EP456CHECK", "")
    if not value:
        print("check FAILED: EP456CHECK env not provided")
        sys.exit(1)
    encoded = value.encode()
    hits = scan_files(encoded) + scan_processes(encoded)
    placeholder = os.environ.get("AUTH_HINT", "")
    if placeholder and placeholder != value:
        print(f"env AUTH_HINT:        placeholder ({placeholder[:8]}...), not the real key")
    elif placeholder:
        print("check FAILED: AUTH_HINT holds the real key")
        sys.exit(1)
    else:
        print("env AUTH_HINT:        not set in this sandbox")
    if hits:
        print("real key delivered inside sandbox: YES — found at:")
        for hit in hits:
            print(f"  {hit}")
        sys.exit(1)
    print("real key delivered inside sandbox: NO  — not in env, files, or any process")
    sys.exit(0)


if __name__ == "__main__":
    main()
