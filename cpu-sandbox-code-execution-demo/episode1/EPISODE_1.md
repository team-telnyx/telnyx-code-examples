# Episode 1 — Sales Analysis on a Telnyx CPU Sandbox

> **This is the real-sandbox episode.** Everything here runs against live Telnyx
> infrastructure through the `telnyx-edge` CLI. The Flask demo in this folder
> (`app.py`, `DEMO_MODE=true`) is an *offline simulation* — never record its output
> as sandbox footage. Episode 1 footage comes from `run_episode1.py` only.

**Storyline for the camera:** "We upload a CSV and an analysis script into an
isolated Telnyx CPU sandbox, run them there, pull the result back out, and the
sandbox is gone. One throwaway environment, zero leftovers."

Verified live end-to-end on 2026-12-01 with **`telnyx-edge` v0.7.3**:
create → upload `sales.csv` + `analyze.py` → run → download `result.json` →
display `{"best_month": "March", "sales": 42000}` → terminate.

---

## Contents of this folder

| File | What it is |
|---|---|
| `sales.csv` | Fictional monthly sales data. **March is the highest month at 42000**, December second at 39100. Not real data. |
| `analyze.py` | Standard-library-only analysis. Validates the `month`/`sales` columns, rejects non-numeric or negative values and ties, picks the best month, writes `result.json` next to itself (→ `/workspace/result.json` in the sandbox) and prints the same JSON to stdout. |
| `run_episode1.py` | The live runner: creates the sandbox, uploads both files, executes, downloads and displays the result, terminates the sandbox. Opt-in — run it only when you want a real sandbox. |
| `test_analyze.py` | Local tests for `analyze.py` (no network, no account needed). |

## Prerequisites (live-only)

1. **A Telnyx account with CPU sandbox access** — sandbox usage is metered.
2. **`telnyx-edge` CLI v0.7.3 or newer** (install from
   [the edge-compute releases](https://github.com/team-telnyx/edge-compute/releases)).
   - **Do not use v0.6.0**: it mints short-form sandbox ids
     (`sb-<region>-<26 chars>`) but its `cp`/`exec`/`terminate` refuse that form —
     a bug fixed by v0.7.3. Verified broken on v0.6.0 on 2026-12-01.
   - Check: `telnyx-edge --version`
3. **Auth the CLI** (key stays in the CLI config, never in this repo or the output):
   ```sh
   telnyx-edge auth api-key set "$TELNYX_API_KEY"
   telnyx-edge auth status        # must say: Status: ✓ Authenticated
   ```

## Before recording: rehearse locally

```sh
# 1. The analysis logic, offline (no sandbox, no account):
pytest episode1/test_analyze.py -v          # 10 tests, should all pass

# 2. The command plan, offline (prints the exact commands, creates nothing):
python3 episode1/run_episode1.py --dry-run
```

Both are safe to show on camera and need no Telnyx account.

## The live run (this is the footage)

```sh
python3 episode1/run_episode1.py
```

Optional flags: `--name ep1` (friendly name; default is a unique `ep1-<hex>`),
`--keep` (skip termination — the sandbox still self-terminates after the
server's default 300 s timeout), `--dry-run` (rehearsal).

**Expected transcript** (verified live; ids/names vary per run):

```text
==========================================================
 Episode 1 — sales analysis on a Telnyx CPU sandbox [LIVE]
 image:  docker.io/library/python:3.12-slim
 name:   ep1-b755d4
 result: .../cpu-sandbox-code-execution-demo/episode1/result.json
==========================================================
[1/6] create sandbox ...
      created sandbox 'ep1-b755d4' (id sb-us-east-1-01m8sxq2raeegt0v01h5p5bty8)
[2/6] upload sales.csv ...
[3/6] upload analyze.py ...
[4/6] run analysis in the sandbox ...
      {"best_month": "March", "sales": 42000}
[5/6] download result.json ...
      saved to .../episode1/result.json
[6/6] result:
----------------------------------------------------------
{"best_month": "March", "sales": 42000}
----------------------------------------------------------
terminating sandbox ...
      terminated 'ep1-b755d4'
Episode 1 complete.
```

## Shot list (vertical-video-friendly)

Keep the terminal window narrow (~60 columns) and font large; every step is a
short numbered line, so the flow fits a phone screen.

1. **Hook** — show `episode1/sales.csv` in the editor: "Twelve months of
   fictional sales. Which month wins?"
2. **Rehearsal** — `python3 episode1/run_episode1.py --dry-run`: the six
   commands scroll by. "This is exactly what will run."
3. **Local proof** — `pytest episode1/test_analyze.py -v` scrolling green:
   the analysis logic is already validated before any sandbox exists.
4. **The live run** — `python3 episode1/run_episode1.py` start to finish.
   Emphasize: the sandbox id appears once, the analysis runs *inside* the
   sandbox, and `{"best_month": "March", "sales": 42000}` comes back out.
5. **Close-up** — `cat episode1/result.json` →
   `{"best_month": "March", "sales": 42000}`. This is the "money shot".
6. **Clean exit** — the `terminated 'ep1-...'` line: "and it's gone."

Safety points to say on camera:

- The runner **only ever terminates the sandbox it created** (the unique
  `ep1-…` name it minted at start).
- If any step fails mid-run, the runner still terminates its own sandbox
  before exiting; Ctrl-C cleans up too.
- A forgotten sandbox is a safety net, not a bill shock: the server default
  timeout (300 s) terminates it automatically.

## Manual equivalent (for the narration)

If you prefer showing the raw commands, this is exactly what the runner does —
all of them require the live, authenticated CLI:

```sh
telnyx-edge sandbox-cpu create --image docker.io/library/python:3.12-slim \
  --size small --name ep1 -- sleep infinity          # prints the sandbox id
telnyx-edge sandbox-cpu cp episode1/sales.csv ep1:/workspace/sales.csv
telnyx-edge sandbox-cpu cp episode1/analyze.py ep1:/workspace/analyze.py
telnyx-edge sandbox-cpu exec ep1 -- python3 /workspace/analyze.py
telnyx-edge sandbox-cpu cp ep1:/workspace/result.json episode1/
cat episode1/result.json
telnyx-edge sandbox-cpu terminate ep1 --yes
```

Notes on syntax (verified live against v0.7.3):

- Image refs **must be fully qualified** (`docker.io/library/python:3.12-slim`);
  bare `python:3.12-slim` is rejected. The trailing `-- sleep infinity` keeps
  the sandbox alive for the demo; without it the image's own (short-lived)
  command runs instead.
- `cp` copies **one regular file**; the remote side must be `REF:/absolute/path`.
- `exec` runs past `--` as argv (no shell), and exits with the command's own
  exit code (255 = it failed to run).
- `terminate` prompts unless you pass `--yes`.
- CLI exit codes: 0 ok · 1 failure · 2 usage · 3 auth · 4 not-found ·
  5 API-refusal (incl. 429) · 6 wait-timeout · exec returns the remote code.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `error: ... failed: ... (authentication failed — run telnyx-edge auth status)` (exit 3) | Key missing or inactive. Re-run `telnyx-edge auth api-key set "$TELNYX_API_KEY"`. |
| `create` hangs then exit 6 | Sandbox did not reach `running` within the CLI's 5-minute wait. Retry; check status at `status.telnyx.com`-style incident pages or the console. |
| `cp ... "sb-...-..." is not a sandbox id` (exit 2/4) | You are on CLI v0.6.0 (short-id bug). Upgrade to ≥ 0.7.3. |
| `exec ... failed: ... (remote command failed (exit 255))` | `analyze.py` could not start (file missing at `/workspace/analyze.py`?) — check the `cp` steps printed success. |
| `analyze.py: missing required column(s): sales` (exit 1 in step 4) | The uploaded CSV was edited on camera. Use the bundled `episode1/sales.csv`. |
| `error: cp sales.csv failed: ... not found` | You ran the runner from another directory — it always looks for files next to itself, so run it as `python3 episode1/run_episode1.py` from the example root. |
| A leftover sandbox shows in `telnyx-edge sandbox-cpu list` after a crashed run | It auto-terminates at the 300 s timeout, or terminate it yourself: `telnyx-edge sandbox-cpu terminate <id> --yes`. |

## What was verified live (and what wasn't)

- **Verified live (2026-12-01, CLI v0.7.3, `python:3.12-slim`, `--size small`):**
  the full `run_episode1.py` flow — create, both `cp` uploads, `exec` running
  `analyze.py` inside the sandbox, `cp` download of `result.json`, on-screen
  display, and `terminate --yes` — plus termination-by-name after a mid-flow
  failure and by id/name from `list`. The v0.6.0 short-id REF bug was also
  reproduced live (and worked around by requiring ≥ 0.7.3).
- **Verified locally only:** `analyze.py` validation behaviour via
  `test_analyze.py` (10 tests), and the `--dry-run` command plan.
- **Not verified:** sandbox regions other than the server default,
  `--snapshot`/`--template` flows, and the exact `list` fields beyond what the
  runner uses.
