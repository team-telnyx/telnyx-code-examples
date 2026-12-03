# Episode 3 — Why is your agent reinstalling everything on every turn?

Opt-in companion episode for the `cpu-sandbox-code-execution-demo` example.
Everything here is live CLI work against real Telnyx CPU sandboxes — there is
no Flask involvement, no DEMO_MODE, and no simulated output anywhere.

The whole episode runs in **one terminal** against **one sandbox** named
`ep3-demo`. That is the thesis: one sandbox is the agent's workspace — it
keeps installed packages and files across turns, and it can pause instead of
die.

> Episode 1 (one sandbox, one script): [EPISODE_1.md](https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/cpu-sandbox-code-execution-demo/episode1/EPISODE_1.md)

---

## The hook (narration)

If your agent calls a code tool that spins up a fresh sandbox for every turn,
it re-downloads and reinstalls the same packages every single turn — pandas
at 12 MB per turn, paid in time on every call.

Telnyx CPU sandboxes give you two fixes:

1. **Keep the sandbox running** — one sandbox survives across turns, so
   installed packages and written files are still there next turn.
2. **Pause instead of kill** — a long-running in-sandbox process (or the
   workspace itself) survives `pause`/`resume` with its identity and memory
   intact. Pause is the safe "walk away" move; terminate is the destructive one.

Each `exec` beat below plays the role of one agent turn. The sandbox plays
the agent's workspace.

---

## Files

| File | Runs where | Role |
|------|-----------|------|
| `sales.csv` | uploaded to the sandbox | Same dataset as Episode 1 (12 months; March = 42000) |
| `ep3_analysis.py` | in sandbox, exec beat 4 | Turn 1: aggregate sales with pandas, write `analysis.json` |
| `ep3_chart.py` | in sandbox, exec beat 5 (and bonus beat 13) | Turn 2: check-first pandas, cross-check, render `chart.svg` |
| `ep3_worker.py` | in sandbox, background | In-memory worker: counter + heartbeat + identity, HTTP on 127.0.0.1:8080 |
| `ep3_query.py` | in sandbox, inspect beats | Reads the worker's live in-memory state and verifies its identity from /proc |
| `run_episode3.py` | host | Interactive scripted take (see below): real CLI ops, 2 press-Enter checkpoints, concise summaries, full log |
| `test_episode3.py` | host | Local tests (`pytest episode3/test_episode3.py`) |

`chart.svg` is a generated artifact and git-ignored (same policy as Episode 1's `result.json`).

## Scripted take (optional): run_episode3.py

If you'd rather drive the episode with one command — still fully live:

```
python3 episode3/run_episode3.py
```

- Adopts an existing `ep3-demo` (skips what you already did: uploads, pip) or creates a fresh one; safe to start after Demo A beats 1–3.
- Runs Exec 1, waits at `[checkpoint 1/2]` (before Exec 2 — the "will it reinstall?" beat), starts a fresh worker with the Before-pause summary, pauses the sandbox and verifies exec is refused (409), then waits at `[checkpoint 2/2]` — talk as long as you like while it is frozen — resumes, verifies the SAME process (pid/start_ticks/boot_id) and that the counter continued, downloads `episode3/chart.svg`, and terminates.
- Ctrl-C never destroys the sandbox; it prints the exact cleanup command instead.
- Full verbose log for debugging: `episode3/run_episode3.log` (git-ignored); the terminal output is short and phone-readable.
- Flags: `--keep` (skip terminate), `--name`, `--dry-run`, `--cli /path/to/telnyx-edge`.

Prereqs: `telnyx-edge` >= 0.7.3 (their install), authenticated (`telnyx-edge auth status`), and run all commands from the `cpu-sandbox-code-execution-demo/` folder.

---

## Demo A — KEEP RUNNING (beats 1–5)

### Beat 1 — setup: create the sandbox

```
telnyx-edge sandbox-cpu create --image docker.io/library/python:3.12-slim --size small --timeout 600 --name ep3-demo -- sleep infinity
```

Expected (live-verified 2026-12-03):

```
Waiting for sandbox sb-us-east-1-01m8ywy9v8fr1sd08v39htqhtx to be running...
sb-us-east-1-01m8ywy9v8fr1sd08v39htqhtx
```

**Hold on screen:** the full sandbox id. Every later `get`/`cp`/`exec` repeats it — same id across all beats is Demo A's whole point. (Your id will differ.)

### Beat 2 — upload: workspace files land once

```
telnyx-edge sandbox-cpu cp episode3/sales.csv ep3-demo:/workspace/sales.csv
telnyx-edge sandbox-cpu cp episode3/ep3_analysis.py ep3-demo:/workspace/ep3_analysis.py
telnyx-edge sandbox-cpu cp episode3/ep3_chart.py ep3-demo:/workspace/ep3_chart.py
telnyx-edge sandbox-cpu cp episode3/ep3_worker.py ep3-demo:/workspace/ep3_worker.py
telnyx-edge sandbox-cpu cp episode3/ep3_query.py ep3-demo:/workspace/ep3_query.py
```

Expected — one line per file, format `Copied N bytes to <id>:/workspace/<name>` (N varies with edits):

```
Copied 170 bytes to sb-us-east-1-01m8ywy9v8fr1sd08v39htqhtx:/workspace/sales.csv
Copied 3592 bytes to sb-us-east-1-01m8ywy9v8fr1sd08v39htqhtx:/workspace/ep3_analysis.py
Copied 5900 bytes to sb-us-east-1-01m8ywy9v8fr1sd08v39htqhtx:/workspace/ep3_chart.py
Copied 4061 bytes to sb-us-east-1-01m8ywy9v8fr1sd08v39htqhtx:/workspace/ep3_worker.py
Copied 2965 bytes to sb-us-east-1-01m8ywy9v8fr1sd08v39htqhtx:/workspace/ep3_query.py
```

**Narration cue:** "uploaded once — you'll see nothing gets re-uploaded later."

### Beat 3 — step 1: install pandas (the only pip run of the episode)

```
telnyx-edge sandbox-cpu exec ep3-demo -- pip3 install pandas
```

Expected (abridged; pip prints Collecting/Downloading progress lines):

```
Collecting pandas
  Downloading pandas-3.1.2-cp312-cp312-manylinux_2_24_x86_64.manylinux_2_28_x86_64.whl (12.0 MB)
   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ 12.0/12.0 MB ...
Collecting numpy>=2.0.2 (from pandas)
  ...
Installing collected packages: tzdata, numpy, python-dateutil, pandas
Successfully installed numpy-2.5.5 pandas-3.1.2 python-dateutil-4.0.0 tzdata-2026.6
```

**Hold on screen:** `Successfully installed pandas-... numpy-...`. (Exact versions drift; that is fine — do not read versions as fixed.)

**Narration cue:** "12 MB downloaded, installed into this sandbox's site-packages. Remember this cost — we only pay it once."

### Beat 4 — step 1: analyze (turn 1's payload)

```
telnyx-edge sandbox-cpu exec ep3-demo -- python3 /workspace/ep3_analysis.py
```

Expected:

```
pandas 3.1.2 (installed this turn - the only pip run in this episode)
months=12 total_sales=411025
best month: March (42000)
wrote /workspace/analysis.json
```

**Hold on screen:** the `best month: March (42000)` line and the `wrote /workspace/analysis.json` line.

### Beat 5 — step 2: same sandbox, turn 2 — no pip, no re-upload

```
telnyx-edge sandbox-cpu exec ep3-demo -- python3 /workspace/ep3_chart.py
```

Expected:

```
pandas 3.1.2 already in this sandbox - NO install ran this turn
analysis.json from step 1 read back - NO re-upload happened
chart written: /workspace/chart.svg (12 bars)
```

**Hold on screen:** the first two lines. This is the money shot for Demo A — the check-first pattern (`importlib.util.find_spec`) skips the install because the sandbox kept running. The chart is rendered from `sales.csv` re-read **in the sandbox** and cross-checked against the `analysis.json` written **in the previous exec**.

---

## Demo B — PAUSE AND RESUME (beats 6–13, same sandbox)

### Beat 6 — start the in-memory worker

```
telnyx-edge sandbox-cpu exec ep3-demo -- sh -c 'nohup python3 /workspace/ep3_worker.py >/workspace/worker.log 2>&1 & echo $!'
```

Expected: a bare process id, e.g.

```
558
```

(The CLI also prints `Waiting for sandbox ... to be running...` first — normal.) **Narration cue:** "`nohup` + `&` — this process outlives the exec session. It holds a counter in RAM, serves it on localhost:8080, and appends a heartbeat line every 2 seconds."

### Beat 7 — inspect before pause (run twice)

```
telnyx-edge sandbox-cpu exec ep3-demo -- python3 /workspace/ep3_query.py
telnyx-edge sandbox-cpu exec ep3-demo -- python3 /workspace/ep3_query.py
```

Expected (each run bumps the in-memory counter):

```
worker pid=558 start_ticks=369 boot_id=7d4ba3d2-66dd…
in-memory counter=1  server started 2026-12-03T21:28:42+00:00
/proc identity: SAME PROCESS (pid, start_ticks, boot_id all match)
identity file (written at start): matches live process

worker pid=558 start_ticks=369 boot_id=7d4ba3d2-66dd…
in-memory counter=2  server started 2026-12-03T21:28:42+00:00
/proc identity: SAME PROCESS (pid, start_ticks, boot_id all match)
identity file (written at start): matches live process
```

Your pid / start_ticks / boot_id / timestamps will differ. **Hold on screen:** `in-memory counter=2` — the second value lives only in RAM; nothing on disk tracks it.

### Beat 8 — pause

```
telnyx-edge sandbox-cpu pause ep3-demo
```

Expected — this takes ~10–15 s, a good moment to talk over it:

```
Waiting for sandbox sb-us-east-1-01m8ywy9v8fr1sd08v39htqhtx to be paused...
Sandbox sb-us-east-1-01m8ywy9v8fr1sd08v39htqhtx is paused
```

### Beat 9 — prove it is really frozen

```
telnyx-edge sandbox-cpu exec ep3-demo -- python3 /workspace/ep3_query.py
telnyx-edge sandbox-cpu get ep3-demo
```

Expected — exec is refused while paused (exit 255), and the state shows `paused`:

```
Error: ❌ HTTP 409: sandbox_paused: the sandbox is paused: resume it first (while a pause is being taken, retry once it reads paused) (code 90032)
```

```
State          paused
Pause reason   customer
```

**Narration cue:** "every tool call against a paused sandbox fails like this — your agent sees the sandbox is paused and knows to resume."

### Beat 10 — resume

```
telnyx-edge sandbox-cpu resume ep3-demo
```

Expected:

```
Waiting for sandbox sb-us-east-1-01m8ywy9v8fr1sd08v39htqhtx to be running...
Sandbox sb-us-east-1-01m8ywy9v8fr1sd08v39htqhtx is running
```

### Beat 11 — inspect after resume: same process, same memory

```
telnyx-edge sandbox-cpu exec ep3-demo -- python3 /workspace/ep3_query.py
```

Expected — identical identity triple, counter continues (not reset):

```
worker pid=558 start_ticks=369 boot_id=7d4ba3d2-66dd…
in-memory counter=3  server started 2026-12-03T21:28:42+00:00
/proc identity: SAME PROCESS (pid, start_ticks, boot_id all match)
identity file (written at start): matches live process
```

**Hold on screen:** `pid=558 start_ticks=369` matching Beat 7, and `counter=3` — a *new* process would have new `start_ticks` even if it reused the pid; a reset process would restart the counter at 1.

### Beat 12 — the heartbeat gap is the real pause window

```
telnyx-edge sandbox-cpu exec ep3-demo -- sh -c 'cat /workspace/heartbeat.txt'
```

Expected (from the 2026-12-03 verification run — the gap lines up with the pause window, roughly 20 s there; yours will match however long you paused):

```
ts=1796333324 counter=0
ts=1796333326 counter=1
ts=1796333328 counter=2
ts=1796333348 counter=2
ts=1796333350 counter=2
ts=1796333352 counter=3
```

**Hold on screen:** the jump from `…328` to `…348` — twenty seconds with no heartbeat, because the process was frozen. These timestamps are real; do not trim or retime them in the edit.

### Beat 13 (bonus) — installed packages survived the pause too

```
telnyx-edge sandbox-cpu exec ep3-demo -- python3 /workspace/ep3_chart.py
```

Expected — same lines as Beat 5: `pandas ... already in this sandbox - NO install ran this turn`. Even pause/resume did not cost a reinstall.

---

## Download + cleanup (beats 14–15)

### Beat 14 — download the chart (before terminating!)

```
telnyx-edge sandbox-cpu cp ep3-demo:/workspace/chart.svg episode3/chart.svg
```

Expected:

```
Copied 4144 bytes from sb-us-east-1-01m8ywy9v8fr1sd08v39htqhtx:/workspace/chart.svg to episode3/chart.svg
```

Then, off-camera or on it: `open episode3/chart.svg` (macOS) to show the chart in a browser.

### Beat 15 — terminate the one sandbox this episode created

```
telnyx-edge sandbox-cpu terminate ep3-demo --yes
```

Expected:

```
Sandbox sb-us-east-1-01m8ywy9v8fr1sd08v39htqhtx terminating (state: running)
```

Only `ep3-demo` is ever terminated by name. If any take failed mid-flight, clean up with the same command — a paused sandbox keeps its name until terminated, so the name is always safe to re-target after a re-take.

---

## Failure paths (all verified live, v0.7.3, 2026-12-03)

| Mistake | What the CLI prints | Exit | Recovery |
|---|---|---|---|
| `create` with a name already in use | `HTTP 409: name_conflict: another sandbox of the organization holds this name: one that is not terminated (a paused one keeps its name) (code 90010)` | 5 | terminate the old one, or use `ep3-demo-b` for the re-take |
| `pause` a second time / `resume` a second time | `HTTP 409: invalid_state: a pause needs a running sandbox, a resume a paused one ... (code 90033)` | 5 | nothing to do — the state is already where you wanted |
| `exec` while paused | `HTTP 409: sandbox_paused: the sandbox is paused: resume it first (code 90032)` | 255 | resume first (that is Beat 10) |
| name typo / sandbox already terminated | `Error: ❌ No sandbox that isn't terminated is named "..."` | 4 | check `telnyx-edge sandbox-cpu list` |
| query before the worker started | `worker not reachable at http://127.0.0.1:8080/value` | 2 | run Beat 6, then re-query |
| sandbox hits its 600 s timeout mid-take | the sandbox terminates itself; subsequent exec fails | — | re-run Beat 1 with a new name (`ep3-demo-b`); the reinstall in Beat 3 is the demo, not a mistake |

## Recording rules (do not fake any of this)

- No simulated output, ever. Every terminal line on camera comes from a live CLI call.
- No fake elapsed time. Beats 4 and 5 run back-to-back; the episode's claim is *same sandbox, nothing to reinstall* — not "hours passed". The only elapsed-time evidence is Beat 12's real heartbeat gap.
- The pause length is whatever you actually do on camera. Longer hold = bigger real gap.
- Counter values shift between takes (1,2 before pause; continue after). State on camera where the counter was left, not a fixed number.

## Narration → terminal evidence map

| Narration line | Terminal evidence |
|---|---|
| "One sandbox is the agent's workspace" | Beat 1 id stays identical in every later `Copied`/exec line |
| "Install once, not every turn" | Beat 3 `Successfully installed pandas-...` vs Beat 5 `NO install ran this turn` |
| "Files persist across turns too" | Beat 5 reads `analysis.json` from Beat 4; `NO re-upload happened` |
| "A background process outlives the exec session" | Beat 6 prints the pid; Beat 7 proves it answers two separate exec sessions |
| "State is really in memory" | Beat 7 counter 1 → 2 across two queries; `started_at` unchanged |
| "Pause freezes the workspace" | Beat 8 `Sandbox ... is paused`; Beat 9 exec refused with 409 + `State paused` |
| "Resume brings back the SAME process" | Beat 11: same pid/start_ticks/boot_id; counter=3 continues; identity file matches |
| "Time actually passed while paused" | Beat 12 heartbeat gap |
| "Nothing was lost, even installed packages" | Beat 13 rerun: `NO install ran this turn` |

## What the footage cannot show (say so on camera)

- The pause mechanism itself (checkpoint/restore internals) is not visible — the observable contract is: state reads `paused`, exec refuses, and the same process identity + memory come back.
- Timeout semantics around pause are shown at minute granularity; do not claim pause extends the 10-minute timeout.
- `exec` is foreground: there is no live mid-run streaming view of the worker. The heartbeat file is the honest stand-in for "the process is alive over time".
- No synthetic waiting is inserted anywhere: the same-terminal continuity in Demo A is real (beats run back-to-back), and the Demo B gap is the real pause.

## Local tests

```
pytest episode3/test_episode3.py -v
```

14 tests: compilation of all four scripts, dataset integrity (12 months, March 42000, total 411025), full analyze→chart pipeline (pandas on host), check-first behavior with pandas absent, stale-analysis detection, SVG determinism and edge cases, identity-match logic, worker payload shape, startup identity file, and worker-unreachable exit code.
