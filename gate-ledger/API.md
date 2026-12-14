# API Reference — `gate-ledger`

The sample exposes exactly **three HTTP routes** — `POST /adopt` (births the actor), `GET /desk` (the read-only desk book), and `POST /drive` (the demo traffic generator) — plus the RPC surface on the `GateLedger` actor (`onAdopt`, `ledger`). The actor is never addressed directly over HTTP — each route resolves it with `env.LEDGER.idFromName(instanceId)` and calls the stub.

Base URL (local / deployed worker): `http://localhost:8787` or `https://<worker>.<account>.edge.telnyx.com`

All request and response bodies are `application/json; charset=utf-8`.

---

## `POST /adopt`

Births (or re-attaches to) the audit book for one Agent Gateway instance. On first call the actor:

1. Creates `spend_rows` and `key_inventory` if absent.
2. Calls `GET /v2/agent_gateways/{id}/keys` and files one `key_inventory` row per key (`max_budget`, `budget_resets_at`, `blocked`, `adopted_at`).
3. Records `blockedAt` for any key already blocked at adopt time.
4. Schedules the recurring sweep: `this.schedule(SWEEP_EVERY, "onSweep", {}, { id: "sweep:" + instanceId })`.

The call is **idempotent**: if the actor already has `adoptedAt` set, it returns the existing book metadata without re-filing inventory or re-scheduling.

### Request body

| Field | Type | Required | Description |
|---|---|---|---|
| `instanceId` | `string` | **yes** | Telnyx Agent Gateway instance id (`gw_...`). Must be a non-empty string after trimming. Doubles as the actor name — `env.LEDGER.idFromName(instanceId)` — so one instance maps to exactly one ledger. |

### Example request

```bash
curl -sS -X POST http://localhost:8787/adopt \
  -H 'Content-Type: application/json' \
  -d '{"instanceId":"gw_01HZX8K4Q2N7V3M9"}'
```

### Response — `200 OK`

```json
{
  "instanceId": "gw_01HZX8K4Q2N7V3M9",
  "keys": 2,
  "adoptedAt": "2026-12-14T08:00:03.412Z"
}
```

| Field | Type | Description |
|---|---|---|
| `instanceId` | `string` | Echo of the adopted instance id (from actor state on re-adopt). |
| `keys` | `number` | Number of `key_inventory` rows currently filed for this instance. |
| `adoptedAt` | `string` (RFC 3339) | Timestamp of the **first** successful adopt; stable across re-adopts. |

### Status codes

| Status | Condition | Body |
|---|---|---|
| `200` | Adopt succeeded, or the ledger was already adopted. | `{ instanceId, keys, adoptedAt }` |
| `400` | Body is not valid JSON. | `{ "error": "invalid JSON body" }` |
| `400` | `instanceId` missing, not a string, or empty/whitespace. | `{ "error": "instanceId is required" }` |
| `404` | Any other method/path combination. | `{ "error": "not found" }` |
| `500` | `LEDGER` actor binding is not configured on the worker. | `{ "error": "LEDGER binding not configured" }` |
| `500` | Adopt threw (Agent Gateway unreachable, `TELNYX_API_KEY` missing, non-2xx from the keys API). The underlying message is logged server-side only. | `{ "error": "adopt failed" }` |

---

## `GET /desk`

The desk read. Resolves the ledger for `?instance=` (or the `AGENT_GATEWAY_INSTANCE_ID` env var) and returns `stub.ledger()`. Each read runs an on-demand sweep first, so the book reflects live spend; the response is the same `DeskBook` the `npm run desk` CLI renders.

### Query parameters

| Param | Type | Required | Description |
|---|---|---|---|
| `instance` | `string` | no | Gateway instance id. Defaults to the `AGENT_GATEWAY_INSTANCE_ID` env var. |
| `format` | `"json" \| "html"` | no | `json` (default) returns the `DeskBook`; `html` — or an `Accept: text/html` request header — returns the one-page desk UI. |

### Example request

```bash
curl -sS "http://localhost:8787/desk?instance=gw_01HZX8K4Q2N7V3M9"
```

### Response — `200 OK` (`format=json`)

```json
{
  "instanceId": "gw_01HZX8K4Q2N7V3M9",
  "adoptedAt": "2026-12-14T08:00:03.412Z",
  "sweepCount": 4,
  "cursors": { "spendLogs": "2026-12-14T09:00:00.000Z" },
  "keys": [ ],
  "totals": { "spendUsd": 0, "keys": 0, "flagged": 0, "violations": 0 }
}
```

`keys` and `totals` follow the `DeskBook` shape below (see `stub.ledger()`).

### Response — `200 OK` (`format=html`)

`text/html; charset=utf-8` — the one-page desk UI: one card per key with a budget bar, flag chips (`⚠ warn`, `✕ budget_exceeded`, `⛔ blocked`, `zzz dormant`), a `🚨 violation` banner when a blocked key served traffic after its grace window, and totals. Auto-refreshes every 15 seconds; `Cache-Control: no-store`.

### Status codes

| Status | Condition | Body |
|---|---|---|
| `200` | Book rendered (JSON or HTML). | `DeskBook` / the desk UI page |
| `400` | No `instance` param and no `AGENT_GATEWAY_INSTANCE_ID` env var. | `{ "error": "instanceId is required (pass ?instance= or set AGENT_GATEWAY_INSTANCE_ID)" }` |
| `500` | `LEDGER` binding missing, or the RPC/`ledger()` call failed. | `{ "error": "LEDGER binding not configured" }` / `{ "error": "desk read failed" }` |

### `POST /drive`

The demo's traffic generator. Issues `calls` chat completions to the Agent Gateway instance — through the `GATEWAY_NET` network binding (the deployed worker is a peer of the demo interface), using the demo key named in the request — and returns per-call statuses and token usage. **This route is a demo helper, not part of the ledger**: the ledger actor never issues completions, and no key material is ever returned. `npm run driver` drives the whole flow through this route plus `GET /desk`.

**Request body**

```json
{ "key": "support", "calls": 1 }
```

| Field | Type | Required | Description |
|---|---|---|---|
| `key` | `"support" \| "staging"` | **yes** | Which demo key to drive (both live in worker secrets, pushed by `npm run setup`) |
| `calls` | `integer` | no | 1–25 completions to issue (default `1`) |

**Responses**

| Status | Body | Meaning |
|--------|------|---------|
| `200` | `{ "key": "support", "calls": 1, "results": [{ "status": 200, "refused": false, "usage": { "prompt_tokens": 12, "completion_tokens": 1483 } }] }` | Per-call HTTP status, refusal flag (`422`/`budget_exceeded`), and token usage |
| `400` | `{ "error": "key must be \"support\" or \"staging\"" }` / `calls must be an integer between 1 and 25` | Invalid request |
| `400` | `{ "error": "AGENT_GATEWAY_INSTANCE_ID is not set ..." }` | `npm run setup` has not stamped `telnyx.toml` |
| `400` | `{ "error": "SUPPORT_KEY_VALUE secret is not set ..." }` | Key values not pushed — re-run `npm run setup` |
| `409` | `{ "error": "gateway instance has no gateway_url yet (not ready?)" }` | Instance still provisioning |
| `503` | `{ "error": "GATEWAY_NET binding not configured ..." }` | Network binding missing from the deployment |
| `500` | `{ "error": "drive failed" }` | Binding fetch or gateway call failed (details logged, never returned) |

---

## RPC surface (Agent SDK stub)

Reached in-process or from a script via the actor namespace — never over HTTP:

```ts
const stub = env.LEDGER.get(env.LEDGER.idFromName(instanceId));
const book = await stub.ledger();
```

### `stub.onAdopt(instanceId: string)`

Same contract as `POST /adopt`'s `200` body. Throws `Error("instanceId is required")` on an empty id and `Error("ledger not adopted")`-class errors propagate to the caller.

```ts
{ instanceId: string; keys: number; adoptedAt: string }
```

### `stub.ledger()`

Returns the one-screen audit book — the desk surface. Read-only: runs an on-demand sweep (idempotent; upstream `GET`s only), then reads `key_inventory`, `spend_rows`, and actor state. Never blocks a key or changes a budget.

```json
{
  "instanceId": "gw_01HZX8K4Q2N7V3M9",
  "adoptedAt": "2026-12-14T08:00:03.412Z",
  "sweepCount": 4,
  "cursors": { "spendLogs": "2026-12-14T09:00:00.000Z" },
  "keys": [
    {
      "keyId": "key_01HZX9A2",
      "name": "support",
      "maxBudget": 50,
      "budgetResetsAt": "2027-01-01T00:00:00.000Z",
      "blocked": false,
      "spendUsd": 41.0,
      "pctOfBudget": 82.0,
      "flags": { "warn": true, "budgetExceeded": false, "dormant": false },
      "violation": null
    },
    {
      "keyId": "key_01HZX9B7",
      "name": "staging",
      "maxBudget": 25,
      "budgetResetsAt": "2027-01-01T00:00:00.000Z",
      "blocked": true,
      "spendUsd": 3.14,
      "pctOfBudget": 12.56,
      "flags": { "warn": false, "budgetExceeded": false, "dormant": false },
      "violation": "2026-12-14T09:00:07.881Z"
    }
  ],
  "totals": { "spendUsd": 44.14, "keys": 2, "flagged": 1, "violations": 1 }
}
```

#### `DeskBook`

| Field | Type | Description |
|---|---|---|
| `instanceId` | `string` | Adopted gateway instance id (`""` before adopt). |
| `adoptedAt` | `string \| null` | First-adopt timestamp. |
| `sweepCount` | `number` | Completed sweeps since adopt. |
| `cursors.spendLogs` | `string \| null` | High-water `started_at` of the last filed spend row; `null` until the first sweep files a row. |
| `keys` | `DeskKey[]` | One entry per `key_inventory` row, ordered by `key_id`. |
| `totals.spendUsd` | `number` | Sum of month-to-date spend across all keys, rounded to 2 dp. |
| `totals.keys` | `number` | Inventory size. |
| `totals.flagged` | `number` | Keys with `warn` or `budgetExceeded` set. |
| `totals.violations` | `number` | Keys with a non-null `violation`. |

#### `DeskKey`

| Field | Type | Description |
|---|---|---|
| `keyId` | `string` | Gateway key id. |
| `name` | `string` | Key name, falling back to `keyId`. |
| `maxBudget` | `number \| null` | USD budget for the period; `null` = unlimited. |
| `budgetResetsAt` | `string \| null` | Period end (RFC 3339). Period start = this value minus one month. |
| `blocked` | `boolean` | Current blocked flag from the last inventory refresh. |
| `spendUsd` | `number` | Month-to-date spend, rounded to 2 dp. |
| `pctOfBudget` | `number \| null` | `spendUsd / maxBudget * 100`, rounded to 2 dp; `null` when `maxBudget` is null/0. |
| `flags.warn` | `boolean` | `warn:{keyId}:{period}` present in `flaggedKeys` — spend crossed `WARN_PCT`. |
| `flags.budgetExceeded` | `boolean` | `exceeded:{keyId}:{period}` present — spend reached `max_budget` this period (the next request is refused with `422 budget_exceeded`). |
| `flags.dormant` | `boolean` | Key is in `dormantKeys` (no spend row within `DORMANT_DAYS`). |
| `violation` | `string \| null` | RFC 3339 timestamp the blocked-key violation was raised; `null` if none. |

---

## Scheduled task surface (internal)

Not callable over HTTP. Dispatched by the Agent SDK scheduler on the actor itself.

| Method | Trigger | Returns |
|---|---|---|
| `onSweep()` | `schedule(SWEEP_EVERY, "onSweep", {}, { id: "sweep:<instanceId>" })` — re-scheduled at the **top** of every run so a mid-sweep kill still leaves a pending sweep. | `{ filed: number; cursor: string \| null }` |
| `onBudgetCheck()` | Called at the end of `onSweep()`. | `{ warned: string[]; exceeded: string[] }` — key ids newly flagged this run (idempotent on the `warn:`/`exceeded:` period key). |
| `onBlockedHit()` | Called at the end of `onSweep()`. | `{ violations: string[] }` — key ids newly paged; at most one entry per key, ever. |
| `onHousekeep()` | Called at the end of `onSweep()`. | `{ dormant: string[] }` — key ids with no spend row inside `DORMANT_DAYS`. |

---

## Upstream Telnyx calls made by the actor

Issued with `Authorization: Bearer $TELNYX_API_KEY` against `TELNYX_API_BASE` (default `https://api.telnyx.com/v2`). Responses are unwrapped from the `{"data": ...}` envelope.

| Method | Path | Used by | Notes |
|---|---|---|---|
| `GET` | `/agent_gateways/{id}/keys` | `onAdopt`, `onSweep` | Inventory refresh. Fields consumed: `id`, `name`, `max_budget`, `budget_resets_at`, `blocked`. |
| `GET` | `/agent_gateways/{id}/spend_logs?start=&end=&page[number]=&page[size]=100` | `onSweep` | Window starts at `cursors.spendLogs` (or now − 24 h on the first sweep). Pages until a short page is returned (max 100 pages). Rows: `id`, `key_id`, `model`, `operation`, `status`, `spend`, `prompt_tokens`, `completion_tokens`, `started_at`. |

`PATCH /agent_gateways/{id}/keys/{key_id}` (block/unblock, budget changes) is performed by the operator or the setup script — the ledger only **observes** the result on the next inventory refresh.

Non-2xx upstream responses throw `Agent Gateway {path} -> {status}: {body-slice}` inside the actor; the HTTP route surfaces only the generic `{"error":"adopt failed"}`.

---

## Configuration knobs affecting responses

Read from the worker environment at call time; invalid or non-positive values fall back to the default.

| Variable | Default | Effect on the contract |
|---|---|---|
| `SWEEP_EVERY` | `3600` | Seconds between `onSweep` runs; changes how fast `sweepCount` and `cursors.spendLogs` advance. |
| `WARN_PCT` | `80` | Threshold for `flags.warn` (spend ≥ this percentage of budget). |
| `BLOCK_TTL` | `60` | Grace seconds after `blockedAt`; traffic inside the window never produces a `violation`. |
| `DORMANT_DAYS` | `7` | Lookback for `flags.dormant`. |
| `TELNYX_API_BASE` | `https://api.telnyx.com/v2` | Upstream base URL (point at a sandbox/proxy for testing). |
| `TELNYX_API_KEY` | — | Secret; missing → `500 {"error":"adopt failed"}` on adopt. |

---

## Error envelope

Every non-2xx HTTP response is a flat object with a single `error` string. No stack traces, upstream bodies, or key material are ever returned to the caller.

```json
{ "error": "instanceId is required" }
```
