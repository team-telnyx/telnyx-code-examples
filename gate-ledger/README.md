---
name: gate-ledger
title: "Gate Ledger — The Key Auditor for Telnyx Agent Gateway"
description: "A durable per-instance audit book that files every Agent Gateway key's limits, sweeps spend logs on a schedule, warns at 80% of budget, flags budget_exceeded refusals, and catches blocked keys still serving traffic."
language: typescript
framework: edge
telnyx_products: [Agent Gateway, Agent SDK, Edge Compute]
---

# Gate Ledger — The Key Auditor

One durable audit book per Telnyx Agent Gateway instance: it files every key's limits, sweeps spend logs hourly, warns at 80% of budget, flags `budget_exceeded` refusals, and pages when a blocked key serves traffic after its grace window.

## The Story

A regional telehealth network runs a 40-seat patient-support desk, and every seat is backed by an LLM key issued through Telnyx Agent Gateway — one key for the support copilot, one for the after-hours triage bot, one for the staging sandbox the engineers test against. Finance gives each key a hard USD budget for the month, and compliance requires that a key the security team blocks on Monday stops serving requests on Monday, not whenever somebody happens to notice. If a key quietly burns past its budget the desk goes dark mid-shift and patients wait on hold; if a blocked key keeps answering, that is a compliance incident with patient data in the logs. Nobody on the team has time to refresh a dashboard, and the spend-log API has no memory and no alerts — it just returns rows.

The actor IS the audit book for that gateway instance. It is born the moment the ops app calls `POST /adopt` with the instance id, and from then on it is the only thing in the system that remembers: it files every key's limits, wakes on its own schedule to pull new spend rows, warns once when the support key crosses 82% on day 4, marks the key the instant a `422 budget_exceeded` refusal lands, and raises an impossible when a key the team blocked on Monday shows traffic after the 60-second grace window. When the pod is killed mid-sweep, the book does not lose its place — the next sweep re-wakes the same actor, resumes from the last filed row, and files nothing twice. The rest of this README is the API surface of that story.

## Why Telnyx

Agent Gateway is where the keys, the budgets, and the per-request audit rows actually live — the ledger is only useful because Telnyx exposes the inventory (`/keys`), the refusals (`422 budget_exceeded`), and the spend logs (`/spend_logs`) as first-class API surfaces on the account's own Network. That is **AI Communications Infrastructure**: the gateway enforces the budget and the block, and the actor on Telnyx Edge Compute remembers what enforcement looked like over time. No separate observability vendor, no log shipper, no dashboard to poll — one durable entity, two GETs, two tables, one schedule.

## Telnyx API Endpoints Used

| Method | Endpoint | Purpose | Called by |
|--------|----------|---------|-----------|
| `GET` | `/v2/agent_gateways/{id}/keys` | Key inventory — `max_budget`, `budget_resets_at`, `blocked`, `name` | ledger actor |
| `GET` | `/v2/agent_gateways/{id}/spend_logs` | Per-request audit rows for a time window (≤31 days, paginated) | ledger actor |
| `PATCH` | `/v2/agent_gateways/{id}/keys/{key_id}` | Block/unblock a key, change its budget (reaches the instance within a minute) | setup (once) |
| `POST` | `{gateway_url}/v1/chat/completions` | Demo model traffic through the instance (private, on the demo network) | `POST /drive` via `env.GATEWAY_NET.fetch()` |
| `POST` | `/v2/networks`, `/v2/wireguard_interfaces` | Provision the demo's dedicated network + interface ($0/month) | `npm run setup` |
| `POST` | `/v2/agent_gateways`, `/v2/agent_gateways/{id}/keys` | Provision the demo instance and its two keys | `npm run setup` |

Local surface exposed by this sample:

| Method | Route / RPC | Purpose |
|--------|-------------|---------|
| `POST` | `/adopt` | Ops app hands the ledger an `instanceId`; the actor is born via `env.LEDGER.idFromName(instanceId)` |
| `GET` | `/desk` | Read-only desk book over `stub.ledger()` — JSON, or the one-page desk UI with `?format=html` |
| `POST` | `/drive` | Demo traffic generator: issues completions to the instance through the network binding (worker-only demo helper, not part of the ledger) |
| `@rpc` | `ledger()` | The one-screen desk book, read through the Agent SDK stub binding |

## Architecture

```
  npm run setup (scripts/setup.ts — control-plane API, local)
       creates a DEDICATED network + WireGuard Interface ($0/mo MRC) →
       Agent Gateway instance on it → `support` + `staging` keys
       (staging blocked via PATCH) → pushes both key values to the worker
       secrets → stamps telnyx.toml → adopts the ledger via POST /adopt
                                        │
                                       ▼
        worker on Telnyx Edge Compute (src/index.ts)
        ├─ POST /adopt    → env.LEDGER.idFromName(instanceId) → GateLedger actor
        ├─ GET  /desk     → stub.ledger() (@rpc)  ── JSON or the desk UI page
        └─ POST /drive    → demo traffic generator (see below)
                                        │
                    ┌───────────────────┴────────────────────┐
                    │  GateLedger  (Agent — one per gateway) │
                    │  state: instanceId, cursors.spendLogs, │
                    │  flaggedKeys, blockedAt,               │
                    │  blockedViolations, dormantKeys        │
                    └───────────────────┬────────────────────┘
               this.schedule()          │ this.sql()         @rpc ledger()
         (SWEEP_EVERY, hourly)          │                        │
                    ▼                   ▼                        ▼
              onSweep() → onBudgetCheck()                    desk surfaces:
              → onBlockedHit()                               npm run desk,
              → onHousekeep()                                GET /desk (UI+JSON)
                    │
                    │ control-plane GETs via SECRETS TELNYX_API_KEY
                    ▼
        Telnyx Agent Gateway instance (private, on the demo network)
        GET   /v2/agent_gateways/{id}/keys          ← ledger reads
        GET   /v2/agent_gateways/{id}/spend_logs   ← ledger reads
        PATCH /v2/agent_gateways/{id}/keys/{key_id} ← setup only
        POST  {gateway_url}/v1/chat/completions      ← POST /drive via
                                                       env.GATEWAY_NET.fetch()
                                                       (the deployed worker is a
                                                        peer of the interface)
```

**Agent SQL tables** (created by `ensureSchema()` on adopt and re-asserted at the top of every sweep):

```sql
spend_rows (
  row_id            TEXT PRIMARY KEY,   -- gateway log-row id → dedupe key
  key_id            TEXT NOT NULL,
  model             TEXT,
  operation         TEXT,               -- acompletion | call_mcp_tool
  status            TEXT,               -- success | failure
  spend_usd         REAL,
  prompt_tokens     INT,
  completion_tokens INT,
  started_at        TIMESTAMPTZ
)

key_inventory (
  key_id            TEXT PRIMARY KEY,
  name              TEXT,
  max_budget        REAL,
  budget_resets_at  TIMESTAMPTZ,
  blocked           BOOL,
  adopted_at        TIMESTAMPTZ
)
```

**Why the actor is load-bearing:** the spend-log API is paginated, stateless, and silent. The cursor, the 80% rule, the blocked-key detector, the dormant list, and the one-screen book exist only inside `GateLedger`. Remove the actor and every sweep re-reads the world from scratch with no memory of what it already flagged.

## Environment Variables

| Variable | Type | Example | Required | Description | Where to get it |
|----------|------|---------|----------|-------------|-----------------|
| `TELNYX_API_KEY` | `string` | `your_telnyx_api_key_here` | **yes** | TELNYX_API_KEY | — |
| `SWEEP_EVERY` | `string` | `3600` | no | Seconds between sweeps (default `3600`). Used as the `schedule()` delay and re-armed at the top of every sweep. | Set in `telnyx.toml` `[env_vars.shared]` (read via `process.env`) |
| `WARN_PCT` | `string` | `80` | no | Budget percentage that triggers the one-time warning flag (default `80`). | Set in `telnyx.toml` `[env_vars.shared]` (read via `process.env`) |
| `BLOCK_TTL` | `string` | `60` | no | Grace window in seconds after a key is observed blocked; traffic inside it is not a violation (default `60`). | Set in `telnyx.toml` `[env_vars.shared]` (read via `process.env`) |
| `DORMANT_DAYS` | `string` | `7` | no | Days without a spend row before a key is marked dormant (default `7`). | Set in `telnyx.toml` `[env_vars.shared]` (read via `process.env`) |
| `TELNYX_API_BASE` | `string` | `https://api.telnyx.com/v2` | no | Override for the Agent Gateway REST base URL (default `https://api.telnyx.com/v2`). | — |
| `AGENT_GATEWAY_INSTANCE_ID` | `string` | `32ce035d-3165-4031-...` | no | Default `instanceId` for `GET /desk` when `?instance=` is absent. `npm run setup` stamps it into `telnyx.toml` for you. | `npm run setup` (or the Telnyx Console) |
| `WORKER_URL` | `string` | `https://gate-ledger-<id>.telnyxcompute.com` | no | Deployed worker root, used by `npm run setup`, `npm run driver` and `npm run desk` for the desk read and adoption. | Printed by `telnyx-edge ship` |
| `SUPPORT_KEY_VALUE` | secret | `agw_key_...` | **yes** (worker) | Value of the demo `support` key. Pushed to the worker by `npm run setup`; the ledger never reads it — `POST /drive` does. | `npm run setup` |
| `STAGING_KEY_VALUE` | secret | `agw_key_...` | **yes** (worker) | Value of the demo `staging` key (blocked at setup). Same handling as above. | `npm run setup` |
| `SUPPORT_BUDGET_USD` | `number` | `0.02` | no | Budget for the demo `support` key (setup default `$0.02` — small so the run reaches warn → 422 for pennies). | `npm run setup` |

`TELNYX_API_KEY` is read through the `SECRETS` binding (`await this.env.SECRETS.get("TELNYX_API_KEY")`) and is never written to code, logs, or the repo.

> **Agent / CLI access** — provision resources programmatically with the [Telnyx CLI](https://developers.telnyx.com/development/cli):
>
> ```bash
> telnyx auth login
> telnyx-edge network list                                     # find a WireGuard Interface for the instance
> telnyx-edge auth api-key set "$TELNYX_API_KEY"               # local auth for telnyx-edge
> telnyx-edge secrets add TELNYX_API_KEY "$TELNYX_API_KEY"     # deploy-time secret for the worker
> ```
>
> Full API discovery: [llms-full.txt](https://developers.telnyx.com/llms-full.txt) · [CLI docs](https://developers.telnyx.com/development/cli)

## Setup

```bash
# 1. Clone and enter the sample
git clone https://github.com/team-telnyx/telnyx-code-examples.git
cd telnyx-code-examples/gate-ledger

# 2. Install dependencies
npm install

# 3. Configure secrets and env
cp .env.example .env          # fill in TELNYX_API_KEY (and WORKER_URL after first deploy)
telnyx-edge auth api-key set "$TELNYX_API_KEY"
telnyx-edge secrets add TELNYX_API_KEY "$TELNYX_API_KEY"

# 4. Provision the demo on the live account (dedicated network + interface,
#    instance, both keys; key values go straight to the worker secrets)
npm run setup

# 5. Generate binding types from telnyx.toml, deploy, adopt, and drive the demo flow
telnyx-edge types
telnyx-edge ship
npm run driver

# 6. Read the book — terminal or browser
npm run desk                        # one-screen ANSI table
npm run desk -- --watch             # live re-render every 5s
# or open GET https://<your-worker-host>/desk?format=html for the one-page desk UI
```

<details>
<summary>Programmatic / CLI setup</summary>

```bash
# Install CLIs — https://developers.telnyx.com/development/cli
go install github.com/team-telnyx/telnyx-cli/cmd/telnyx@latest
telnyx auth login

# Provision the demo's dedicated network + WireGuard Interface ($0/month) and instance
telnyx networks create gate-ledger-demo
telnyx network interfaces create gate-ledger-demo --region ashburn-va --wait
telnyx agent-gateways create --name gate-ledger-demo --wireguard-interface-id <iface-uuid>
telnyx agent-gateways keys create --gateway-id <gateway-id> --name support --max-budget 0.02 --budget-resets-every 30d
telnyx agent-gateways keys create --gateway-id <gateway-id> --name staging --max-budget 0.02 --budget-resets-every 30d
telnyx agent-gateways keys patch --gateway-id <gateway-id> --key-id <staging-key-id> --blocked true
# Push the two key values to the worker as secrets before deploying:
telnyx-edge secrets add SUPPORT_KEY_VALUE "<support-key-value>"
telnyx-edge secrets add STAGING_KEY_VALUE "<staging-key-value>"
```

For full API discovery, point your agent at [`llms-full.txt`](https://developers.telnyx.com/llms-full.txt).

</details>

`npm run setup` is the provisioning step: it creates a **dedicated** private network and WireGuard Interface for the demo (`gate-ledger-demo-*` — $0/month; it never reuses or touches any other network on the account), creates a fresh Agent Gateway instance on that interface (fresh so budget enforcement is active — instances created before 2026‑10‑29 do not enforce), issues the two keys, blocks `staging` via `PATCH /keys/{key_id}`, pushes both key values to the worker as deploy-time secrets (`telnyx-edge secrets add` — values are shown in the create response only and are never written to disk), stamps `AGENT_GATEWAY_INSTANCE_ID` and the `[network.GATEWAY_NET]` interface id into `telnyx.toml`, and adopts the ledger when `WORKER_URL` is set.

`telnyx.toml` declares the actor binding, the SQL database, and the secret:

```toml
name = "gate-ledger"
main = "src/index.ts"
compatibility_date = "2026-07-28"

[[actors]]
binding = "LEDGER"
type    = "GateLedger"

[[secrets]]
binding = "TELNYX_API_KEY"
name    = "TELNYX_API_KEY"

[storage.sqldb.LEDGER_DB]
id = "<sqldb-namespace-uuid>"

[env_vars]
# stamped here by `npm run setup` (function only)
AGENT_GATEWAY_INSTANCE_ID = ""

[env_vars.shared]
# tuning knobs reach the ledger actor too, so they live in the shared scope
SWEEP_EVERY  = "3600"
WARN_PCT     = "80"
BLOCK_TTL    = "60"
DORMANT_DAYS = "7"
TELNYX_API_BASE = "https://api.telnyx.com/v2"
```

`npm run setup` also creates (or reuses) the demo's SQL database — `gate-ledger-demo-db` — and stamps its id into `telnyx.toml`, so `telnyx-edge types` succeeds out of the box. Set `SQLDB_NAMESPACE_ID` only to point the ledger at an existing database instead.

**Adopt the ledger** (this is the "ops app" in the demo flow — a thin route, not a separate service):

```bash
curl -X POST https://<your-worker-host>/adopt \
  -H 'content-type: application/json' \
  -d '{"instanceId":"<agent-gateway-instance-id>"}'
# → {"instanceId":"...","keys":2,"adoptedAt":"2026-12-14T08:00:00.000Z"}
```

**Read the desk book:**

```bash
npm run desk                  # one-screen ANSI table in the terminal
npm run desk -- --watch       # re-render every 5s (Ctrl+C to stop)
curl https://<your-worker-host>/desk            # JSON book
# or open https://<your-worker-host>/desk?format=html — the one-page desk UI
```

The desk reads the same book everywhere: `GET /desk` on the worker calls `stub.ledger()` over the Agent SDK stub binding (the `@rpc` read), and `npm run desk` renders that JSON as an ANSI table while the browser page renders it as a one-page dashboard-style panel — budget bars, flags, and the violation banner, auto-refreshing every 15s. The actor remains the single source of truth; both surfaces are read-only.

**Demo vs live:** every signal in this sample is produced live. The ledger is read-only against the gateway — two GETs and nothing else; blocking a key or changing a budget is a deliberate `PATCH` the setup script issues once. `npm run setup` provisions a real Agent Gateway instance with a `support` key (small `max_budget`) and a `staging` key (blocked via `PATCH`), then `npm run driver` generates real completions through `POST /drive` until the support key crosses `WARN_PCT`, keeps going until the gateway refuses with `422 budget_exceeded`, waits out `BLOCK_TTL`, and makes exactly one call with the blocked staging key — which the gateway refuses, proving the hold sticks. No rows are seeded anywhere: the book fills from the gateway's own spend logs. See `GUIDE.md` for the full demo/live walkthrough.

## API Reference

### `POST /adopt`

The only HTTP route on the worker. It never touches the actor's internals directly — it resolves the actor by name and calls a public method.

**Request body**

```json
{ "instanceId": "gw_01HZX..." }
```

**Responses**

| Status | Body | Meaning |
|--------|------|---------|
| `200` | `{ "instanceId": "...", "keys": 2, "adoptedAt": "..." }` | Ledger born (or already adopted — idempotent, returns the original `adoptedAt`) |
| `400` | `{ "error": "instanceId is required" }` | Missing or non-string `instanceId` |
| `400` | `{ "error": "invalid JSON body" }` | Body was not JSON |
| `404` | `{ "error": "not found" }` | Any other method/path |
| `500` | `{ "error": "adopt failed" }` | Gateway call failed or `LEDGER` binding missing (details logged, never returned) |

### `GET /desk`

The desk read. Resolves the ledger actor by `instanceId` (`?instance=` query param, else the `AGENT_GATEWAY_INSTANCE_ID` env var) and calls `stub.ledger()` — the same `@rpc` read the desk CLI renders. Each read first runs an on-demand sweep, so the book reflects live spend.

**Query parameters**

| Param | Default | Meaning |
|-------|---------|---------|
| `instance` | `AGENT_GATEWAY_INSTANCE_ID` env var | Which gateway instance's ledger to read |
| `format` | `json` | `json` returns the `DeskBook`; `html` (or an `Accept: text/html` header) returns the one-page desk UI |

**Responses**

| Status | Body | Meaning |
|--------|------|---------|
| `200` (JSON) | `DeskBook` — see below | The one-screen book |
| `200` (HTML) | `text/html` | The one-page desk UI, auto-refreshing every 15s |
| `400` | `{ "error": "instanceId is required ..." }` | No `instance` param and no `AGENT_GATEWAY_INSTANCE_ID` |
| `500` | `{ "error": "LEDGER binding not configured" }` / `{ "error": "desk read failed" }` | Binding missing, or the RPC/`ledger()` call failed (details logged, never returned) |

**`DeskBook` shape**

```json
{
  "instanceId": "32ce035d-3165-4031-b1a7-a7c0c259590a",
  "adoptedAt": "2026-12-09T08:00:00.000Z",
  "sweepCount": 14,
  "cursors": { "spendLogs": "2026-12-09T09:58:21.000Z" },
  "keys": [
    {
      "keyId": "kk_01J...",
      "name": "support",
      "maxBudget": 0.02,
      "budgetResetsAt": "2027-01-08T08:00:00.000Z",
      "blocked": false,
      "spendUsd": 0.0161,
      "pctOfBudget": 80.5,
      "flags": { "warn": true, "budgetExceeded": false, "dormant": false },
      "violation": null
    }
  ],
  "totals": { "spendUsd": 0.0161, "keys": 1, "flagged": 1, "violations": 0 }
}
```

### Actor methods (`GateLedger`)

| Method | Trigger | Behaviour |
|--------|---------|-----------|
| `onAdopt(instanceId)` | `POST /adopt` via stub | Creates the SQL schema, files one `key_inventory` row per key from `GET /keys`, records `blockedAt` for already-blocked keys, arms `schedule(SWEEP_EVERY, "onSweep", {id: "sweep:<instanceId>"})`. Idempotent. |
| `onSweep()` | `schedule()` | **Re-arms the schedule first** so a mid-sweep kill still leaves a pending sweep, refreshes the inventory, pages `GET /spend_logs` from the cursor to now (100 rows/page), files each row deduped on `row_id`, advances the cursor, then runs the three checks. |
| `onBudgetCheck()` | end of sweep | Sums month-to-date spend per key (period start = `budget_resets_at` minus one month). Flags `warn:<key>:<period>` at `WARN_PCT`, `exceeded:<key>:<period>` once spend reaches `max_budget` (the request that crosses a budget completes; the next is refused with `422 budget_exceeded`). Idempotent on the period key. |
| `onBlockedHit()` | end of sweep | For each blocked key with a recorded `blockedAt`, looks for any spend row with `spend_usd > 0` and `started_at > blockedAt + BLOCK_TTL`. Raises exactly one violation per key. Refusals file zero-spend rows — a refused call is the block *working*, not a violation. Traffic inside the grace window is ignored. |
| `onHousekeep()` | end of sweep | Marks keys with no spend row in `DORMANT_DAYS` as dormant. |
| `ledger()` | `@rpc` via stub | Returns the `DeskBook`: per-key spend, `pctOfBudget`, flags, violation, plus `sweepCount`, `cursors.spendLogs`, and totals. |

### Telnyx endpoints consumed

**`GET /v2/agent_gateways/{id}/keys`** — inventory. Fields used: `id`, `name`, `max_budget`, `budget_resets_at`, `blocked`.

**`GET /v2/agent_gateways/{id}/spend_logs?start=<RFC3339>&end=<RFC3339>&page[number]=1&page[size]=100`** — audit rows. Fields used: `id`, `key_id`, `model`, `operation` (`acompletion` | `call_mcp_tool`), `status` (`success` | `failure`), `spend`, `prompt_tokens`, `completion_tokens`, `started_at`. Window ≤ 31 days; ≥ 10k rows sets `total_results_capped`.

**`PATCH /v2/agent_gateways/{id}/keys/{key_id}`** — `{ "blocked": true }` or a budget change. Reaches the instance within a minute; the next sweep re-files the inventory row.

**Refusal signals:** `422 budget_exceeded` past budget (lands as a `failure` row in spend logs), `429` + `retry-after` past a rate limit.

## Troubleshooting

| Symptom | Likely cause | Fix |
|---------|--------------|-----|
| `{"error":"LEDGER binding not configured"}` | `[[actors]] binding = "LEDGER"` missing from `telnyx.toml` | Add the binding, run `telnyx-edge types`, redeploy with `telnyx-edge ship` |
| `TELNYX_API_KEY is not configured` | Secret not set on the deployed worker | `telnyx-edge secrets add TELNYX_API_KEY "<key>"` |
| `Agent Gateway /agent_gateways/... -> 401` | Key lacks Agent Gateway scope, or wrong account | Re-issue the key with gateway access; confirm the instance belongs to the same account |
| `Agent Gateway ... -> 404` | Wrong `instanceId` | Re-check the id passed to `/adopt`; the actor is keyed on it forever |
| `POST /drive` → `GATEWAY_NET binding not configured` | The `[network.GATEWAY_NET]` id is still the placeholder | Re-run `npm run setup` (stamps the interface id), then `telnyx-edge types && telnyx-edge ship` |
| `POST /drive` → `SUPPORT_KEY_VALUE secret is not set` | Key values were not pushed to the worker | Re-run `npm run setup`; if the keys already exist, delete them (`DELETE /keys/{id}`) so setup re-issues with fresh values |
| `POST /drive` → `drive failed` | The instance or its interface was deleted, or the binding points at a different interface | Re-run `npm run setup` to re-provision end-to-end |
| Sweep files 0 rows forever | Cursor already past the window, or no traffic yet | Generate traffic; the first sweep starts at `now - 24h` when no cursor exists |
| 80% warning never fires | `max_budget` is null/0 on the key, or spend is under `WARN_PCT` | Set a budget on the key via `PATCH`; lower `WARN_PCT` for testing |
| `budget_exceeded` never marked | Spend has not reached `max_budget` in the current period | Drive real traffic past the budget (`npm run driver`); the flag comes from filed spend, so the sweep must see spend ≥ budget |
| Blocked-key violation never fires | Traffic arrived inside `BLOCK_TTL`, or `blockedAt` was never observed | Wait past the grace window, then send one call; the sweep records `blockedAt` the first time it sees `blocked: true` |
| Driver exits with "max-calls without a 422" | Budget too large for the demo, or the instance predates 2026‑10‑29 (enforcement off) | Lower `SUPPORT_BUDGET_USD` (setup default `$0.02`), raise `--max-tokens`, or provision a fresh instance (setup creates new ones) |
| `npm run desk` prints "no desk route" | Wrong `WORKER_URL`, or the worker is not the gate-ledger function | Point `WORKER_URL` at the URL `telnyx-edge ship` printed, then re-run |
| `GET /desk` returns `instanceId is required` | No `?instance=` param and no `AGENT_GATEWAY_INSTANCE_ID` env var | Re-run `npm run setup` (stamps the id into `telnyx.toml`), or pass `?instance=<id>` |
| Duplicate spend rows | Should not happen — `row_id` is the primary key and inserts use `INSERT OR IGNORE` | Verify the gateway log `id` is stable across pages |
| Sweep stops after a restart | Schedule was cancelled or never armed | `onSweep()` re-arms the schedule before doing any work; re-adopt if the actor state was wiped |
| `npm run desk` prints nothing | Actor not adopted yet | `POST /adopt` first, then re-run the desk |

## Agent Discovery

This example is part of the [Telnyx Code Examples](https://github.com/team-telnyx/telnyx-code-examples) catalog.

- **Agent signup**: [telnyx.com/agent-signup.md](https://telnyx.com/agent-signup.md) — automated account provisioning via agent mail; get an API key with no human intervention
- **Agent CLI**: [github.com/team-telnyx/ai/tree/main/cli](https://github.com/team-telnyx/ai/tree/main/cli) — composite commands for agents ([commands reference](https://github.com/team-telnyx/ai/tree/main/cli/src/commands))
- **Agent skills**: [github.com/team-telnyx/ai/tree/main/skills](https://github.com/team-telnyx/ai/tree/main/skills)
- **Telnyx AI repo**: [github.com/team-telnyx/ai](https://github.com/team-telnyx/ai)
- **LLM-optimized docs**: [`llms-full.txt`](https://developers.telnyx.com/llms-full.txt)
- **Example index**: [`llms.txt`](https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/llms.txt)
- **Telnyx CLI (human)**: [developers.telnyx.com/development/cli](https://developers.telnyx.com/development/cli) — `go install github.com/team-telnyx/telnyx-cli/cmd/telnyx@latest`

## Related Examples

- **AI Gateway token metering** (`DEV-1227`, `DEV-1435`) — the `/llm_token_gateway` family with `x-ltg-*` headers. Different surface, different failure signals; this sample uses the Agent Gateway instance API instead.
- **Edge stateful actor patterns** — repo path `edge-compute-statefulactor` for the `Agent` + `schedule()` + agent SQL baseline this sample builds on.
- **Spend-governance flagship** — the Vercel/Cloudflare edge benchmark pattern that inspired the cursor + flag-state design.

## Resources

- [Agent Gateway docs](https://developers.telnyx.com/docs/agent-gateway)
- [API reference](https://developers.telnyx.com/api-reference)
- [Budgets and rate limits](https://developers.telnyx.com/docs/agent-gateway/traffic/budgets-and-rate-limits)
- [Spend logs](https://developers.telnyx.com/docs/agent-gateway/observability/spend-logs)
- [Keys](https://developers.telnyx.com/docs/agent-gateway/authentication/keys)
- [Agent SDK](https://developers.telnyx.com/docs/agent-sdk)
- [Agent Gateway product page](https://telnyx.com/products/agent-gateway)
- [Pricing](https://telnyx.com/pricing)
