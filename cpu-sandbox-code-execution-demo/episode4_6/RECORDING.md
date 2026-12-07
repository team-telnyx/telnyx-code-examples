# Episodes 4–6 — one continuous take (recording run sheet)

This is the literal run sheet for the combined Episodes 4–6 video, recorded in
ONE Riverside session. You speak to camera; the terminal sections run live at
the matching lines. Nothing on screen is pre-run or scripted — every number is
real output from the live Telnyx API.

## Before Record (prep)

```bash
cd /Users/sonamgupta/telnyx-code-examples/telnyx-code-examples/cpu-sandbox-code-execution-demo
python3 episode4_6/prep_episode4_6.py
```

Prep takes ~3–5 minutes and: checks CLI version + auth, stores the test secret
(`EP456_TEST_KEY` — the value of your `TELNYX_API_KEY`, never printed), prepares
the four live sandboxes (`ep456-base`, `ep456-mig`, `ep456-egress`, `ep456-rule`),
and verifies all four demos on throwaway sandboxes which it terminates. It never
performs the on-camera sequences on the live sandboxes. Re-run it before any
re-take (it adopts what already exists; `ep456-rule` is always recreated because
secret rules are fixed at create).

### One-page preflight checklist

```
 1. CLI updated to latest?            (optional; `telnyx-edge update` — an
 0.8.0 release exists; a stale-version notice may print on camera otherwise)
 2. `python3 episode4_6/prep_episode4_6.py` exited 0 just now?
 3. TELNYX_API_KEY exported in the recording shell?  (the secret rule uses it)
 4. ep456-base / ep456-mig / ep456-egress / ep456-rule all running?
    telnyx-edge sandbox-cpu list   →   grep ep456
 5. Terminal font ≥ 16 pt; window fits one command line; Riverside window
    arranged so the terminal is visible.
 6. If prep ran more than ~45 minutes ago, re-run it (sandboxes carry a
    1-hour timeout; prep adopts or recreates as needed).
 7. One rehearsal done (timings below), or accept the stated wait windows.
```

## The exact command when Riverside starts

```bash
python3 episode4_6/record_demo.py
```

The driver prints a banner, then the **prepared state** (four sandboxes +
the failing test reproduced in `ep456-base` — that is the episode's starting
premise, shown live). After that it stops at each checkpoint and waits for
you. Press Enter **only** when you reach the quoted line. If any real
operation fails, the driver stops with a clear error — do not improvise a
result; stop the take, fix, re-run prep, re-record.

## Run sheet

Columns: Exact line I say → What I do in terminal → Exact command to paste or key to press → What output I wait for → Next line I say. `(driver)` means `record_demo.py` does it
after your Enter — no pasting needed; the exact underlying command is shown
for reference/fallback.

| Exact line I say | What I do in terminal | Exact command to paste or key to press | What output I wait for | Next line I say |
|---|---|---|---|---|
| *(start recording)* | Run the driver | `python3 episode4_6/record_demo.py` | banner + prepared state: `ep456-base/-mig/-egress/-rule: running` | "Our CSV agent has a new job." |
| "Our CSV agent has a new job." | Watch the prepared-state check finish | — | `failing test reproduced in ep456-base: 2 failures (expected)` | "This time, it's working on a repo with a failing test. It has three ideas for fixing the bug." |
| "This time, it's working on a repo with a failing test. It has three ideas for fixing the bug." | keep talking | — | — | "It could try one, undo it, try another, and keep going. But the environment is already set up. Could it try all three approaches from the same starting point?" |
| "It could try one, undo it, try another, and keep going. But the environment is already set up. Could it try all three approaches from the same starting point?" | keep talking | — | — | "And once it has three copies running, two more questions matter: where can their code connect, and which credentials do they hold?" |
| "And once it has three copies running, two more questions matter: where can their code connect, and which credentials do they hold?" | keep talking | — | — | "The repo is cloned, the dependencies are installed, and the failing test is reproduced inside one sandbox. Getting to this point took work. This is the state I want to branch from." |
| "The repo is cloned, the dependencies are installed, and the failing test is reproduced inside one sandbox. Getting to this point took work. This is the state I want to branch from." | point at the prepared-state output | — | (already on screen) | "A fork takes a running sandbox and creates new sandboxes from its current state: the files, memory, and processes. The original keeps running." |
| "A fork takes a running sandbox and creates new sandboxes from its current state: the files, memory, and processes. The original keeps running." | **Press Enter (checkpoint 1/4)** — the fork starts and runs while you finish the sentence | Enter | `forking ep456-base → 3 siblings...` then `siblings running: ep456-attempt-1, ep456-attempt-2, ep456-attempt-3 (~22s)` — keep talking through this wait | "Each new sandbox gets its own machine identity, and from its first instruction, what happens in one copy doesn't change the others." |
| "Each new sandbox gets its own machine identity, and from its first instruction, what happens in one copy doesn't change the others." | (fork results on screen) | — | — | "Here are the three attempts." |
| "Here are the three attempts." | driver applies patch A in fork A and runs the test — real unittest run | (driver) `exec ep456-attempt-1 … cp patches/a_stats.py saleslib/stats.py` then `python3 -m unittest test_stats` | `fork A: FAILED (failures=2)` | "In fork B, another." |
| "In fork B, another." | driver applies patch B, runs the test | (driver) same with `b_stats.py` / `ep456-attempt-2` | `fork B: FAILED (failures=2)` | "In C, a third." |
| "In C, a third." | driver applies patch C, runs the test | (driver) same with `c_stats.py` / `ep456-attempt-3` | `fork C: OK (2 tests)` | "I run the test in each. Two fail; one passes. I keep the passing fork and terminate the others. No undo step, and no rebuilding the environment three times." |
| "Two fail; one passes. I keep the passing fork and terminate the others. No undo step, and no rebuilding the environment three times." | driver terminates the two failing forks, keeps fork C | (driver) `terminate ep456-attempt-1 --yes`, `terminate ep456-attempt-2 --yes` | `terminated ep456-attempt-1` / `terminated ep456-attempt-2` | "A snapshot solves a different problem. Think of it as a save point for a running sandbox. I can take one before a risky change, let the work continue, and later create a new sandbox from that saved state." |
| "A snapshot solves a different problem. … a new sandbox from that saved state." | keep talking | — | — | "So before the agent tries a migration, I take a snapshot." |
| "So before the agent tries a migration, I take a snapshot." | **Press Enter (checkpoint 2/4)** — snapshot starts and publishes during this line | Enter | `snapshot published: snap-…  (~9s)` — wait for this before the next line | "The migration fails." |
| "The migration fails." | driver runs the migration in `ep456-mig` — real traceback — then shows the dirty leftovers | (driver) `exec ep456-mig … python3 migrations/002_add_regions.py` | `KeyError: 'DE'` traceback, then `sales.region column: PRESENT / backfilled rows: 10  still NULL: 2` | "I create a new sandbox from the snapshot, with the processes and files as they were before that attempt." |
| "I create a new sandbox from the snapshot, with the processes and files as they were before that attempt." | driver creates `ep456-restored` from the snapshot and prints the prior-state proof | (driver) `create --snapshot <snap-id> --name ep456-restored` | `restored sandbox running (~2s)` then `sales.region column: ABSENT / rows: 12 / march total: 42000` | "Here's the distinction: fork when you want independent copies now; snapshot when you want a point to return to later. A fork can outlive its source. A snapshot belongs to its source sandbox; terminate that source, and its snapshots go with it." |
| "Here's the distinction: … its snapshots go with it." | keep talking (both states are on screen) | — | — | "But a copy also inherits what was inside the sandbox. If I put a credential there before forking or taking a snapshot, the copies carry it too. That leads to the next control." |
| "But a copy also inherits … the next control." | keep talking | — | — | "First: where can this code connect?" |
| "First: where can this code connect?" | keep talking | — | — | "A sandbox is isolated from my app, but public outbound internet access is the default. …" |
| "A sandbox is isolated from my app, but public outbound internet access is the default. That's useful for installing dependencies and calling APIs. It's also a decision I should make deliberately when code I didn't review is running." | keep talking | — | — | "There are three outbound modes. Public allows internet destinations outside the platform's deny set. Allowlist permits the destinations I specify, such as a domain or IP range. Blocked permits no outbound traffic, including DNS. Private network ranges remain blocked under every mode." |
| "There are three outbound modes. …" | keep talking | — | — | "Watch the same script under two policies." |
| "Watch the same script under two policies." | **Press Enter (checkpoint 3/4)** — run 1 under public egress | Enter | `install: ok (…Successfully installed six…)` then `webhook: 200` | "It installs a package from the Python package index and then posts a result to a webhook. With public egress, both steps work." |
| "It installs a package from the Python package index and then posts a result to a webhook. With public egress, both steps work." | driver applies the allowlist for the package hosts (automatic after run 1) | (driver) `network set ep456-egress --egress allowlist --allow-out pypi.org --allow-out files.pythonhosted.org` | `policy applied: egress=allowlist (pypi.org, files.pythonhosted.org)` | "With an allowlist for the package hosts, the install still works, but the webhook call doesn't. The script is the same. The network policy changed." |
| "With an allowlist for the package hosts, the install still works, but the webhook call doesn't. The script is the same. The network policy changed." | watch run 2 — the same script, unchanged | (driver) same `exec … netjob.py` | `install: ok (…)` then `webhook: FAILED URLError` | "I can replace the outbound policy while a sandbox is running or paused. A useful sequence is to install what the job needs, then tighten access before it handles sensitive data. The new policy also applies to connections already open. Secret-header rules, which I'll show in a moment, are set when the sandbox is created." |
| "I can replace the outbound policy … set when the sandbox is created." | keep talking | — | — | "Inbound access is a separate decision. … Outbound restrictions alone don't make that port private." |
| "Inbound access is a separate decision. …" | keep talking | — | — | "That brings us to the key. Suppose one of these sandboxes needs to call an external API." |
| "That brings us to the key. Suppose one of these sandboxes needs to call an external API." | keep talking | — | — | "The familiar approach is to put the key in an environment variable. The code can read it and make the call. But now the value is inside the sandbox. It can be printed or logged, and a fork or snapshot carries it along." |
| "The familiar approach is to put the key in an environment variable. … a fork or snapshot carries it along." | keep talking | — | — | "For an API that accepts a key in an HTTPS header, there's another approach: keep the secret outside the sandbox. With a Telnyx secret rule, I specify the destination host and the header when I create the sandbox. The code makes a normal request without a key. The platform adds the header as the request goes out." |
| "For an API that accepts a key in an HTTPS header, there's another approach: keep the secret outside the sandbox. …" | keep talking — the driver banner already shows the create-time rule for reference | (driver banner) `rule: api.telnyx.com → Authorization: Bearer {{secrets.EP456_TEST_KEY}} (set at create)` | — | "Now watch the request." |
| "Now watch the request." | **Press Enter (checkpoint 4/4)** — the API call runs through the secret rule | Enter | `HTTP 200  (request sent with no key in this script)` | "It succeeds, even though the script didn't supply the key." |
| "It succeeds, even though the script didn't supply the key." | driver inspects the sandbox: env shows the placeholder, then the targeted absence check | (driver) `exec ep456-rule … env \| grep AUTH_HINT` then `exec --env EP456CHECK=… python3 absence_check.py` | `AUTH_HINT=<opaque token>` (a per-sandbox placeholder, never the real key) and `real key delivered inside sandbox: NO — not in env, files, or any process` | "I inspect the sandbox's environment and files; the credential wasn't delivered there." |
| "I inspect the sandbox's environment and files; the credential wasn't delivered there." | verdict on screen | — | (already shown) | "The rule uses the stored secret outside the VM, so a fork or snapshot doesn't receive that value merely by copying the sandbox." |
| "The rule uses the stored secret outside the VM, so a fork or snapshot doesn't receive that value merely by copying the sandbox." | keep talking | — | — | "There are limits. A rule should target the exact host where possible. A service that echoes request headers could send the key back in its response, putting it inside the sandbox as ordinary data. And a library that refuses to start without a key variable can use a random placeholder; the real header is still added on the way out." |
| "There are limits. …" | keep talking | — | — | "Not every credential fits in an HTTPS header. A database password, SSH key, or client certificate may need to enter as an environment variable or file. That works, but then the sandbox—and copies made from it—hold the value. Choose that path knowing what gets copied." |
| "Not every credential fits in an HTTPS header. … knowing what gets copied." | keep talking | — | — | "So the three decisions are: fork or snapshot the state you need; set where the resulting code can connect; and decide whether a credential ever enters that environment." |
| "So the three decisions are: fork or snapshot the state you need; set where the resulting code can connect; and decide whether a credential ever enters that environment." | keep talking | — | — | "That's how I'd give the agent room to try several fixes without giving every copy unrestricted access or a key it doesn't need." |
| "That's how I'd give the agent room to try several fixes without giving every copy unrestricted access or a key it doesn't need." | outro — then stop Riverside. After the recording stops, return to the terminal | Enter at the cleanup prompt | each `terminated …` line, then `secret EP456_TEST_KEY deleted`, `cleanup complete` | — |

### If something fails mid-take

The driver stops with the exact command that failed. Do not fake a result on
camera. Stop the take; fix the cause (usually: re-run `prep_episode4_6.py`);
record again. Ctrl-C is safe: nothing is destroyed; the driver prints the
resume/terminate commands and exits.

## Where live waits extend the video (measured 2026-12-07, CLI 0.7.3; full rehearsed driver time 71 s)

| Wait | Where in the script | Measured (rehearsal) |
|---|---|---|
| Prepared-state check | at the very start (during the intro) | ~8–10 s |
| Fork of 3 siblings | during "A fork takes a running sandbox…" | 16–22 s (fills the sentence; keep talking) |
| Snapshot publish | during "So before the agent tries a migration, I take a snapshot." | ~9 s (section 2 total: 14 s incl. migration + dirty state) |
| Restore into new sandbox | during "I create a new sandbox from the snapshot…" | ~2 s |
| Allowlist apply + rerun | between "both steps work" and the allowlist lines | <1 s apply; run 2 ~8–10 s (real pip install); section 3 total 9 s |
| Secret-rule request + absence check | at "Now watch the request." | ~5 s (section 4 total) |
The pip install in section 3 is the most variable step (network); if it is
slow in rehearsal, consider trimming the spoken line "It installs a package…"
or letting the driver run it slightly earlier. Everything else is
sub-10-second waits that the script's sentences naturally cover.

## Devdocs references (what each demo relies on)

- Fork: `POST /sandbox/{id}/fork` — siblings from the source's state, new
  machine identity, swarm. https://developers.telnyx.com/docs/edge-compute/sandboxes/common-control-plane/user-controlled-lifecycle#fork
- Snapshots: `phase` reaches `Published` before use; `from.snapshot` starts a
  new sandbox; the snapshot belongs to its source and dies with it.
  https://developers.telnyx.com/docs/edge-compute/sandboxes/common-control-plane/snapshots
- Egress modes + `PUT /sandbox/{id}/network` (the CLI's `network set`):
  `public` (default) / `allowlist` (`allow_out`) / `blocked`; rules are fixed
  at create. https://developers.telnyx.com/docs/edge-compute/sandboxes/common-control-plane/network-limits
- Secrets + rules: `telnyx-edge secrets` (same store as Edge Compute),
  `{{secrets.NAME}}` header templates, the proxy injects the value on
  outbound HTTPS to the rule host, and the value is never placed in the
  sandbox — plus the documented warning about echo destinations.
  https://developers.telnyx.com/docs/edge-compute/sandboxes/organization-resources/secrets

## Files

- `prep_episode4_6.py` — run before Record (and before any re-take).
- `record_demo.py` — the take itself; press Enter only at the quoted lines.
- `fixtures/repo/` — the demo repo (failing test + three patches + migration).
- `fixtures/netjob.py`, `fixtures/apicall.py`, `fixtures/absence_check.py` —
  the demo scripts sections 3 and 4 run inside sandboxes.
- `record_demo.log`, `prep_episode4_6.log` — verbose logs (git-ignored).

## Related

- `episode3/` — Episodes 1–3 deliverables (keep-running + pause/resume demos).
- Root `GUIDE.md` — the full feature walkthrough.
