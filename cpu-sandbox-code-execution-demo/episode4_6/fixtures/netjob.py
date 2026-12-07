"""Same script under two policies: install a package, then post a result.

Run 1 (public egress, the sandbox default): the install from the Python
package index works and the webhook POST is accepted.
Run 2 (allowlist for the package hosts only): the SAME script, unchanged —
the install still works, the webhook call is refused.

Real operations end to end; this script prints whatever actually happens.
"""
import json
import subprocess
import sys
import urllib.request

PACKAGE = "six"
WEBHOOK_URL = "https://httpbin.org/post"
INSTALL_ARGS = ["-m", "pip", "install", "--quiet", "--force-reinstall", "--no-cache-dir", PACKAGE]


def install():
    proc = subprocess.run([sys.executable, *INSTALL_ARGS], capture_output=True, text=True)
    tail = (proc.stdout or proc.stderr or "").strip().splitlines()
    detail = tail[-1] if tail else ""
    if proc.returncode == 0:
        print(f"install: ok ({detail})")
    else:
        first = tail[0] if tail else "no output"
        print(f"install: FAILED rc={proc.returncode} ({first[:100]})")
    return proc.returncode == 0


def post_result():
    payload = json.dumps({"job": "netjob", "status": "done", "tool": "six"}).encode()
    req = urllib.request.Request(
        WEBHOOK_URL, data=payload, headers={"Content-Type": "application/json"}
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            print(f"webhook: {resp.status}")
            return True
    except Exception as exc:  # noqa: BLE001 — the real error is the point
        print(f"webhook: FAILED {type(exc).__name__}")
        return False


def main():
    install()
    post_result()


if __name__ == "__main__":
    main()
