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

| Method | Endpoint | Purpose |
|--------|----------|---------|
| `GET` | `/v2/agent_gateways/{id}/keys` | Key inventory — `max_budget`, `budget_resets_at`, `blocked`, `name` |
| `GET` | `/v2/agent_gateways/{id}/spend_logs` | Per-request audit rows for a time window (≤31 days, paginated) |
| `PATCH` | `/v2/agent_gateways/{id}/keys/{key_id}` | Block/unblock a key, change its budget (reaches the instance within a minute) |

Local surface exposed by this sample:

| Method | Route / RPC | Purpose |
|--------|-------------|---------|
| `POST` | `/adopt` | Ops app hands the ledger an `instanceId`; the actor is born via `env.LEDGER.idFromName(instanceId)` |
| `@rpc` | `ledger()` | The one-screen desk book, read through the Agent SDK stub binding |

## Architecture

```
        ops app  ──POST /adopt {instanceId}──▶  worker (src/index.ts)
                                                        │
                                       env.LEDGER.idFromName(instanceId)
                                                        ▼
                              ┌──────────────────────────────────────────────┐
                              │  GateLedger  (Agent — one per gateway)       │
                              │  state: instanceId, cursors.spendLogs,       │
                              │         flaggedKeys, blockedAt,              │
                              │         blockedViolations, dormantKeys       │
                              └──────────────────────────────────────────────┘
                                 │              │                  │
              this.schedule()    │              │ this.sql()       │ @rpc ledger()
        (SWEEP_EVERY, hourly)    │              │                  ▼
                                 ▼              ▼            desk CLI (npm run desk)
                            onSweep() ──▶ onBudgetCheck()   ── warn @ WARN_PCT
                                      ──▶ onBlockedHit()    ── violation after BLOCK_TTL
                                      ──▶ onHousekeep()     ── dormant after DORMANT_DAYS
                                 │
                                 │ raw REST + TELNYX_API_KEY (SECRETS binding)
                                 ▼
                    Telnyx Agent Gateway instance
                    GET   /v2/agent_gateways/{id}/keys
                    GET   /v2/agent_gateways/{id}/spend_logs?start=&end=&page[number]=&page[size]=
                    PATCH /v2/agent_gateways/{id}/keys/{key_id}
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
| `SWEEP_EVERY` | `string` | `3600` | no | Seconds between sweeps (default `3600`). Used as the `schedule()` delay and re-armed at the top of every sweep. | Set in `telnyx.toml` `[env_vars]` |
| `WARN_PCT` | `string` | `80` | no | Budget percentage that triggers the one-time warning flag (default `80`). | Set in `telnyx.toml` `[env_vars]` |
| `BLOCK_TTL` | `string` | `60` | no | Grace window in seconds after a key is observed blocked; traffic inside it is not a violation (default `60`). | Set in `telnyx.toml` `[env_vars]` |
| `DORMANT_DAYS` | `string` | `7` | no | Days without a spend row before a key is marked dormant (default `7`). | Set in `telnyx.toml` `[env_vars]` |
| `TELNYX_API_BASE` | `string` | `https://api.telnyx.com/v2` | no | Override for the Agent Gateway REST base URL (default `https://api.telnyx.com/v2`). | — |

`TELNYX_API_KEY` is read through the `SECRETS` binding (`await this.env.SECRETS.get("TELNYX_API_KEY")`) and is never written to code, logs, or the repo.

## Setup

```bash
# 1. Clone and enter the sample
git clone https://github.com/team-telnyx/telnyx-code-examples.git
cd telnyx-code-examples/gate-ledger

# 2. Install dependencies
npm install

# 3. Configure secrets and env
cp .env.example .env          # fill in TELNYX_API_KEY
telnyx-edge auth api-key set "$TELNYX_API_KEY"
telnyx-edge secrets add TELNYX_API_KEY "$TELNYX_API_KEY"

# 4. Generate binding types from telnyx.toml, then deploy
telnyx-edge types
telnyx-edge ship
```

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
SWEEP_EVERY  = "3600"
WARN_PCT     = "80"
BLOCK_TTL    = "60"
DORMANT_DAYS = "7"
```

**Adopt the ledger** (this is the "ops app" in the demo flow — a thin route, not a separate service):

```bash
curl -X POST https://<your-worker-host>/adopt \
  -H 'content-type: application/json' \
  -d '{"instanceId":"<agent-gateway-instance-id>"}'
# → {"instanceId":"...","keys":2,"adoptedAt":"2026-12-14T08:00:00.000Z"}
```

**Read the desk book:**

```bash
npm run desk
```

The desk CLI connects through the Agent SDK stub binding (`env.LEDGER.idFromName(instanceId)` → `agent.stub.ledger()`) and prints per-key month-to-date spend vs `max_budget` (and % of budget), flagged states (80% warning, `budget_exceeded`), blocked keys and post-grace violations, dormant flags, and the current sweep cursor.

**Demo vs live:** the sample is read-only against the gateway by default — two GETs and nothing else. Blocking a key or changing a budget is a deliberate `PATCH` you issue yourself (or that the setup script issues). The setup script provisions a real Agent Gateway instance with a `support` key (small `max_budget`) and a `staging` key, then a driver generates real traffic until the support key crosses `WARN_PCT` and the gateway refuses with `422 budget_exceeded`. If a signal cannot be produced live (for example, the gateway edge-rejects blocked calls before they reach the spend log), the setup script seeds that single row and says so. See `GUIDE.md` for the full demo/live walkthrough.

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

### Actor methods (`GateLedger`)

| Method | Trigger | Behaviour |
|--------|---------|-----------|
| `onAdopt(instanceId)` | `POST /adopt` via stub | Creates the SQL schema, files one `key_inventory` row per key from `GET /keys`, records `blockedAt` for already-blocked keys, arms `schedule(SWEEP_EVERY, "onSweep", {id: "sweep:<instanceId>"})`. Idempotent. |
| `onSweep()` | `schedule()` | **Re-arms the schedule first** so a mid-sweep kill still leaves a pending sweep, refreshes the inventory, pages `GET /spend_logs` from the cursor to now (100 rows/page), files each row deduped on `row_id`, advances the cursor, then runs the three checks. |
| `onBudgetCheck()` | end of sweep | Sums month-to-date spend per key (period start = `budget_resets_at` minus one month). Flags `warn:<key>:<period>` at `WARN_PCT`, `exceeded:<key>:<period>` at/over budget or on a `failure` row at/above `WARN_PCT`. Idempotent on the period key. |
| `onBlockedHit()` | end of sweep | For each blocked key with a recorded `blockedAt`, looks for any spend row with `started_at > blockedAt + BLOCK_TTL`. Raises exactly one violation per key. Traffic inside the grace window is ignored. |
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
| Sweep files 0 rows forever | Cursor already past the window, or no traffic yet | Generate traffic; the first sweep starts at `now - 24h` when no cursor exists |
| 80% warning never fires | `max_budget` is null/0 on the key, or spend is under `WARN_PCT` | Set a budget on the key via `PATCH`; lower `WARN_PCT` for testing |
| `budget_exceeded` never marked | No `failure` row at/above `WARN_PCT` in the current period | Drive real traffic past the budget so the gateway returns `422` |
| Blocked-key violation never fires | Traffic arrived inside `BLOCK_TTL`, or `blockedAt` was never observed | Wait past the grace window, then send one call; the sweep records `blockedAt` the first time it sees `blocked: true` |
| Duplicate spend rows | Should not happen — `row_id` is the primary key and inserts use `INSERT OR IGNORE` | Verify the gateway log `id` is stable across pages |
| Sweep stops after a restart | Schedule was cancelled or never armed | `onSweep()` re-arms the schedule before doing any work; re-adopt if the actor state was wiped |
| `npm run desk` prints nothing | Actor not adopted yet | `POST /adopt` first, then re-run the desk |

## Agent Discovery

- Agent signup and onboarding: [telnyx.com/agent-signup.md](https://telnyx.com/agent-signup.md)
- Telnyx AI examples and agent tooling: [github.com/team-telnyx/ai](https://github.com/team-telnyx/ai)
- Machine-readable index for agents: [llms.txt](https://developers.telnyx.com/llms.txt)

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
