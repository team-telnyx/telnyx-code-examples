# The Gate Ledger — a tutorial

A walkthrough of `gate-ledger`, a Telnyx Edge sample that turns one Agent Gateway instance into a durable, self-auditing ledger. By the end you'll understand how the actor is born, how it sweeps spend logs, how it decides a key is drifting toward trouble, and how it survives a pod kill without double-filing a single row.

Everything here maps to `src/index.ts`. Sections are referenced by feature name, not line number, so the guide stays valid as the file grows.

---

## 1. What you're building

Telnyx Agent Gateway runs a dedicated instance on your account's own Network. Each instance issues keys, and each key carries:

- a **model allow list**
- a **USD budget** (`max_budget`, resetting on `budget_resets_at`)
- **rate limits**

Every request through the gateway lands in **spend logs** — a paginated API with rows like `{id, key_id, model, operation, status, spend, prompt_tokens, completion_tokens, started_at}`.

That API has no memory and no alerting. It will happily tell you what happened in the last 24 hours and forget you asked. The questions an ops team actually has are different:

- *Who is about to get locked out?*
- *Did anyone use a key after it was revoked?*
- *Which keys are dead weight?*

`gate-ledger` answers those by being a **durable entity**, not a dashboard export. One `GateLedger` actor per gateway instance. It files every key's limits at birth, polls spend logs on a schedule, warns at 80% of budget, flags `budget_exceeded` refusals, and pages when a blocked key serves traffic after its grace window.

The demo moment: the ledger warns the instant the support key crosses 80% of its two-cent budget, marks `budget_exceeded` when spend reaches it, and the staging key the setup blocked stays refused after the grace window — one staging attempt, no traffic, no violation.

---

## 2. Prerequisites

- Node.js 20+
- A Telnyx account with Agent Gateway enabled
- The `telnyx-edge` CLI
- A dedicated WireGuard Interface, created by `npm run setup` ($0/month — it never touches any other network on the account)
- Budget enforcement only applies to instances created on or after 2026‑10‑29, which is why `npm run setup` creates a fresh instance

Authenticate the CLI once:

```bash
telnyx-edge auth api-key set <YOUR_TELNYX_API_KEY>
```

---

## 3. Project layout

```
gate-ledger/
├── src/
│   ├── index.ts          # the GateLedger actor + the POST /adopt, GET /desk and POST /drive routes
│   ├── book.ts           # DeskBook/DeskKey types — shared by the actor and the desk UI
│   └── desk-page.ts      # the one-page desk UI (GET /desk?format=html), zero dependencies
├── scripts/
│   ├── lib.ts            # shared helpers: .env loader, REST client, formatting
│   ├── setup.ts          # npm run setup  — provisions the live demo (instance + keys)
│   ├── driver.ts         # npm run driver — drives the warn → 422 → post-grace flow
│   └── desk.ts           # npm run desk   — one-screen ANSI table of the book
├── package.json
├── tsconfig.json
├── telnyx.toml           # bindings: actor, secret, SQL database
├── .env.example
└── smoke_test.ts
```

`src/index.ts` is the whole sample. It exports two things:

1. `class GateLedger extends Agent<Env, LedgerState>` — the audit book
2. a default `fetch` handler — the thin `POST /adopt` route that births the actor, the read-only `GET /desk` route that serves the book (JSON, or the desk UI page), and `POST /drive`, the demo traffic generator that reaches the instance through the `GATEWAY_NET` network binding

The scripts are thin clients: they hold no ledger state. `setup.ts` provisions real resources once, `driver.ts` generates real traffic, `desk.ts` renders what the actor serves. There is no separate ops app. The "ops app" in the demo flow *is* that route.

---

## 4. Configure bindings

`telnyx.toml` declares three things the actor needs:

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

# Demo key values (pushed by `npm run setup` via `telnyx-edge secrets add`).
# The ledger never reads them; the demo traffic generator at POST /drive does.
[[secrets]]
binding = "SUPPORT_KEY_VALUE"
name    = "SUPPORT_KEY_VALUE"

[[secrets]]
binding = "STAGING_KEY_VALUE"
name    = "STAGING_KEY_VALUE"

# Private network the Agent Gateway instance serves on. `npm run setup` stamps
# the WireGuard Interface UUID it provisions (demo-owned, $0/mo) into `id`.
# The deployed worker becomes a peer of this interface and reaches the
# instance's gateway_url through env.GATEWAY_NET.fetch().
[network.GATEWAY_NET]
id = "<wireguard-interface-uuid>"

[storage.sqldb.LEDGER_DB]
id = "<sqldb-namespace-uuid>"
```

Those map directly onto the `Env` interface at the top of `src/index.ts`:

| Binding | Type | Used for |
|---|---|---|
| `LEDGER` | `ActorNamespace` | `env.LEDGER.idFromName(instanceId)` → the one actor for that gateway |
| `LEDGER_DB` | `SqlDatabase` | `spend_rows` and `key_inventory` |
| `SECRETS` | `Secrets` | `TELNYX_API_KEY` for the ledger's REST reads; `SUPPORT_KEY_VALUE` / `STAGING_KEY_VALUE` for the demo traffic at `POST /drive` |
| `GATEWAY_NET` | `NetworkNamespace` | `env.GATEWAY_NET.fetch()` — the deployed worker is a peer of the demo interface, so this reaches the instance's private `gateway_url` |

### Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `TELNYX_API_KEY` | — | Secret. Bearer token for the Agent Gateway REST calls. |
| `SWEEP_EVERY` | `3600` | Seconds between sweeps. |
| `WARN_PCT` | `80` | Percent of `max_budget` that triggers the warning flag. |
| `BLOCK_TTL` | `60` | Grace window (seconds) after a block during which traffic is *not* a violation. |
| `DORMANT_DAYS` | `7` | Days without a spend row before a key is marked dormant. |
| `TELNYX_API_BASE` | `https://api.telnyx.com/v2` | Override for rehearsal against a sandbox base URL. |

All four numeric knobs are read through `intEnv()`, which falls back to the default on anything non-numeric or non-positive — so a typo in `WARN_PCT` degrades to 80 rather than disabling the check.

Set the secret:

```bash
telnyx-edge secrets add TELNYX_API_KEY "<your key>"
```

Then generate types and deploy:

```bash
npm install
telnyx-edge types     # regenerates telnyx-env.d.ts from telnyx.toml
telnyx-edge ship
```

---

## 5. Walkthrough

### 5.1 The durable state

`LedgerState` is the actor's memory. It is deliberately small — everything heavy lives in SQL.

```ts
interface LedgerState {
  instanceId: string;
  adoptedAt: string | null;
  cursors: { spendLogs: string | null };
  flaggedKeys: Record<string, string>;      // flagKey -> ISO timestamp
  blockedViolations: Record<string, string>; // keyId -> ISO timestamp
  blockedAt: Record<string, string>;         // keyId -> ISO timestamp
  dormantKeys: string[];
  sweepCount: number;
}
```

`initialState()` returns the empty book. Note `adoptedAt: null` — that single field is the birth marker. Everything downstream checks it.

The flag maps are keyed by **budget period**, not just key id:

```
warn:<key_id>:<budget_resets_at>
exceeded:<key_id>:<budget_resets_at>
```

That's what makes the 80% warning fire *once per budget period* instead of once per sweep. When the budget resets, `budget_resets_at` changes, the flag key changes, and the warning is eligible to fire again. No cron job needed to clear flags.

### 5.2 Birth — `POST /adopt` → `idFromName` → `onAdopt`

The default export is a `fetch` handler with exactly one route. It validates the body, then hands off:

```ts
const stub = env.LEDGER.get(env.LEDGER.idFromName(instanceId)) as unknown as LedgerStub;
return json(await stub.onAdopt(instanceId), 200);
```

Two things matter here:

- The actor is addressed **by name**, not by HTTP. `idFromName(instanceId)` means the same gateway instance always resolves to the same actor — restart the worker, redeploy, come back next Tuesday, you get the same book.
- The route is thin. It does no work itself; it just wakes the actor.

`onAdopt()` is idempotent. If `state.adoptedAt` is already set, it returns the existing book summary without touching anything:

```ts
if (state.adoptedAt) return { instanceId: state.instanceId, keys: ..., adoptedAt: state.adoptedAt };
```

On first call it:

1. `ensureSchema()` — creates both tables if absent
2. `listKeys(instanceId)` — `GET /v2/agent_gateways/{id}/keys`
3. For each key, records `blockedAt` if the key is already blocked, then `upsertKey()`
4. Writes the full state, including `adoptedAt`
5. Schedules the first sweep

That last step is the heartbeat:

```ts
await this.schedule(this.sweepEvery(), "onSweep", {}, { id: "sweep:" + instanceId });
```

The `id` is **upsert-stable**. Scheduling again with the same id replaces the pending task rather than stacking a second one. That's why the actor can reschedule itself on every sweep without ever accumulating duplicate timers.

### 5.3 The schema

`ensureSchema()` runs `CREATE TABLE IF NOT EXISTS` for both tables. The columns are exactly the spend-log fields plus the inventory fields — no derived columns, no denormalization:

```sql
CREATE TABLE IF NOT EXISTS spend_rows (
  row_id TEXT PRIMARY KEY,
  key_id TEXT NOT NULL,
  model TEXT,
  operation TEXT,
  status TEXT,
  spend_usd REAL,
  prompt_tokens INT,
  completion_tokens INT,
  started_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS key_inventory (
  key_id TEXT PRIMARY KEY,
  name TEXT,
  max_budget REAL,
  budget_resets_at TIMESTAMPTZ,
  blocked BOOL,
  adopted_at TIMESTAMPTZ
);
```

`row_id` is the spend log's own `id`. That's the dedupe key, and it's why re-sweeping the same window is free.

`upsertKey()` uses `ON CONFLICT(key_id) DO UPDATE` on `name`, `max_budget`, `budget_resets_at`, and `blocked` — but **not** `adopted_at`. So when the ops lead raises the support key's budget on Tuesday, the limits row updates and the original adoption timestamp survives.

### 5.4 The sweep

`onSweep()` is the heart of the sample. Read it in this order:

**Reschedule first.**

```ts
await this.schedule(this.sweepEvery(), "onSweep", {}, { id: "sweep:" + state.instanceId });
```

This is the first line of real work, before any network call. If the pod dies mid-sweep, a pending sweep already exists and the actor will wake again. If you rescheduled at the *end* instead, a crash would silently end the audit.

**Refresh the inventory.** The sweep re-lists keys and reconciles `blockedAt`:

- key is blocked and we have no timestamp → stamp it now
- key is unblocked and we have a timestamp → delete it

Then `upsertKey()` for each. This is how a `PATCH /keys/{key_id} {blocked: true}` made outside the ledger gets picked up within one sweep.

**Read from the cursor.**

```ts
const start = state.cursors.spendLogs ?? new Date(Date.now() - 24 * 3600 * 1000).toISOString();
```

First sweep ever: 24 hours back. Every sweep after: from the last filed row's `started_at`. The window is always `start → now`.

**Paginate.** The loop walks `page[number]` from 1 upward at `page[size]=100`, breaking when a page returns fewer than 100 rows. It caps at 100 pages as a safety valve.

**Sort, then file.** Rows are sorted by `started_at` before filing so the cursor only ever moves forward:

```ts
all.sort((a, b) => a.started_at.localeCompare(b.started_at));
```

For each row, `fileSpendRow()` returns `true` only if it actually inserted. The cursor advances only when a row's `started_at` is strictly greater than the current cursor, and it's persisted immediately — so a kill mid-loop leaves the cursor at the last successfully filed row, not at the start of the batch.

**Then run the three checks** — `onBudgetCheck()`, `onBlockedHit()`, `onHousekeep()` — and bump `sweepCount`.

### 5.5 Filing a row — dedupe on `row_id`

```ts
private async fileSpendRow(r: GwSpendRow): Promise<boolean> {
  const existing = await this.env.LEDGER_DB.prepare(`SELECT row_id FROM spend_rows WHERE row_id = ?`).bind(r.id).all();
  if (((existing.results ?? []) as unknown[]).length > 0) return false;
  await this.env.LEDGER_DB.prepare(`INSERT OR IGNORE INTO spend_rows (...) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(...).run();
  return true;
}
```

Two layers of protection: an explicit existence check, and `INSERT OR IGNORE` on a `PRIMARY KEY` for the race. Every value is bound, never interpolated.

The `filed` count returned by `onSweep()` is the number of *new* rows — which is exactly what you want to watch in the logs. A sweep that reports `filed: 0` twice in a row means traffic stopped, not that the sweep broke.

### 5.6 Budget check — the 80% rule and the refusal flag

`onBudgetCheck()` walks the inventory and skips any key without a positive `max_budget` (unlimited keys are never flagged).

For each budgeted key it computes the **budget period start**:

```ts
const periodStart = (resetsAt: string | null): string => {
  if (!resetsAt) return "1970-01-01T00:00:00.000Z";
  const d = new Date(resetsAt);
  if (Number.isNaN(d.getTime())) return "1970-01-01T00:00:00.000Z";
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString();
};
```

Month-to-date spend is `SUM(spend_usd)` for that key since the period start. Then:

```ts
const pct = (spend / k.max_budget) * 100;
// Marked from filed spend: the request that crosses a budget completes,
// the next is refused with 422 budget_exceeded and lands as a `failure`
// row (filed like any other). 429 rows are not given special handling.
const over = spend >= k.max_budget;
```

One way to be `over`: spend reached `max_budget` within the period. The refusal and the spend are two views of the same event — the request that *crosses* the budget completes and is billed (its row lands in spend logs), and the *next* request is refused with `422 budget_exceeded`. Because spend-log rows carry no HTTP status, the refusal row itself can't be distinguished from any other `failure` — so the ledger anchors on the spend sum, which is exact, and the desk surfaces the flag as `budgetExceeded` the moment cumulative spend reaches the budget. Rate-limit refusals (`429` + `retry-after`) are filed like any other row; the ledger gives them no special handling.

Flags are written into `flaggedKeys` under the period-scoped key, and only pushed to the `warned` / `exceeded` return arrays if they were *newly* set. That's the idempotency: sweep 1 warns, sweeps 2..N are silent.

### 5.7 Blocked-key violations — the grace window

`onBlockedHit()` is the detector for the impossible case: a key that was blocked on Monday served a request on Tuesday.

```ts
const ttlMs = this.blockTtl() * 1000;
for (const k of await this.listInventory()) {
  if (!k.blocked || violations[k.key_id]) continue;
  const blockedAt = state.blockedAt[k.key_id];
  if (!blockedAt) continue;
  const graceEnd = new Date(new Date(blockedAt).getTime() + ttlMs).toISOString();
  const res = await this.env.LEDGER_DB.prepare(
    `SELECT row_id FROM spend_rows WHERE key_id = ? AND started_at > ? AND spend_usd > 0 LIMIT 1`
  ).bind(k.key_id, graceEnd).all();
  if (((res.results ?? []) as unknown[]).length > 0) { violations[k.key_id] = new Date().toISOString(); raised.push(k.key_id); }
}
```

Three guards keep this from crying wolf:

- `!k.blocked` — only blocked keys are candidates
- `violations[k.key_id]` — one violation per key, ever. The `blockedViolations` map is the latch.
- `started_at > graceEnd` — traffic inside the `BLOCK_TTL` window (default 60s) is expected propagation lag, not a violation
- `spend_usd > 0` — only *served* traffic counts. A refused attempt files a zero-spend row; a refusal after the grace window is the block working, not a violation.

The `blockedAt` timestamp is the ledger's own observation, not the gateway's. The keys API exposes no block timestamp, so the ledger records the moment it *first saw* the key blocked — or, for keys already blocked at adopt time, the adoption timestamp. That's assumption (3) in the file header, and it's why the grace window exists at all: it absorbs the skew between "when the block actually happened" and "when the ledger noticed."

### 5.8 Housekeeping — dormant keys

```sql
SELECT k.key_id AS key_id
FROM key_inventory k
LEFT JOIN (SELECT key_id, MAX(started_at) AS last_seen FROM spend_rows GROUP BY key_id) s
  ON s.key_id = k.key_id
WHERE s.last_seen IS NULL OR s.last_seen < ?
```

A key with no spend row in `DORMANT_DAYS` (default 7) — or with no rows at all — is dormant. The result replaces `state.dormantKeys` wholesale, so a key that starts serving traffic again clears its own flag on the next sweep. Nothing is deleted; the list is surfaced for a human to decide.

### 5.9 The desk — `@rpc ledger()`

`ledger()` is a public async method on the actor, which makes it callable over RPC from a stub. It returns a `DeskBook`: one screen. Each read runs an on-demand sweep first — idempotent (cursor + `row_id` dedup) — so the book always reflects live spend.

```ts
const stub = env.LEDGER.get(env.LEDGER.idFromName(instanceId));
const book = await stub.ledger();
```

Per key it reports:

| Field | Meaning |
|---|---|
| `spendUsd` | month-to-date spend, rounded to 2dp |
| `maxBudget` / `pctOfBudget` | the limit and how close you are to it |
| `flags.warn` | crossed `WARN_PCT` this period |
| `flags.budgetExceeded` | refusal detected this period |
| `flags.dormant` | no traffic in `DORMANT_DAYS` |
| `violation` | ISO timestamp if post-grace traffic was seen under a blocked key |

Plus `totals` (`spendUsd`, `keys`, `flagged`, `violations`) and the current `cursors.spendLogs` — so you can tell at a glance whether the sweep is keeping up.

The book has three surfaces, all read-only, all rendering the same `DeskBook`:

- `npm run desk` — the CLI: fetches `GET /desk` and prints a one-screen ANSI table (add `--watch` to re-render every 5s, `--json` for the raw book).
- `GET /desk` — the JSON book over `stub.ledger()`.
- `GET /desk?format=html` — the one-page desk UI: budget bars, flag chips, the violation banner, auto-refreshing every 15s. One dependency-free HTML file served from the same worker; the actor stays the source of truth and the page stays a read.

### 5.10 The gateway client

Every Agent Gateway call goes through one private helper:

```ts
private async gw(path: string): Promise<{ data?: unknown }> {
  const apiKey = await this.env.SECRETS.get("TELNYX_API_KEY");
  if (!apiKey) throw new Error("TELNYX_API_KEY is not configured");
  const base = this.env.TELNYX_API_BASE ?? "https://api.telnyx.com/v2";
  const res = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" } });
  if (!res.ok) throw new Error(`Agent Gateway ${path} -> ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as { data?: unknown };
}
```

Raw REST, not a typed SDK resource — the Agent Gateway instance API is untyped in the edge runtime, and a raw call that works beats a typed chain that throws `AttributeError`. The key comes from `SECRETS` on every call; it is never stored in state, never logged, and never written to SQL.

Only two endpoints are used:

- `GET /agent_gateways/{id}/keys`
- `GET /agent_gateways/{id}/spend_logs?start=…&end=…&page[number]=…&page[size]=100`

The ledger is **read-only** against the gateway. It never PATCHes a budget, never blocks a key. That's a design choice, not an omission — an auditor that can also mutate is an auditor you have to audit.

---

## 6. The demo, end to end

```
setup (npm run setup)
        provisions the demo: creates a DEDICATED network + WireGuard Interface
        ($0/month — it never touches any other network on the account), creates a
        fresh Agent Gateway instance on it, issues `support` (max_budget=$0.02/30d)
        and `staging` (blocked=true via PATCH), pushes both key values to the
        worker secrets, stamps AGENT_GATEWAY_INSTANCE_ID and the GATEWAY_NET
        interface id into telnyx.toml, adopts the ledger.

driver (npm run driver, local — talks only to the worker over HTTPS)
        1. warms up: GET /desk confirms the ledger is adopted
        2. drives GLM-5.3-Flash completions through POST /drive (the worker
           holds the demo key values as secrets and reaches the instance's
           gateway_url through its GATEWAY_NET network binding — no local
           tunnel, no key values on the laptop); est spend ticks up per call
        3. est crosses WARN_PCT (80% of $0.02) → warn printed; calls continue
        4. gateway refuses with 422 budget_exceeded → refusal printed; loop ends
        5. polls the desk until the ledger flags budget_exceeded
        6. holds past BLOCK_TTL (60s), then makes exactly ONE call with the
           blocked staging key — the gateway refuses it; no violation fires
        7. prints the final book

desk (npm run desk, or GET /desk?format=html)
        renders the book the ledger serves: every key's spend/pct/flags, the
        cursors, and the totals line — in the terminal or the browser.
```

Concretely, a desk read after the driver runs looks roughly like:

```json
{
  "instanceId": "32ce035d-3165-4031-b1a7-a7c0c259590a",
  "adoptedAt": "2026-12-14T08:00:03.114Z",
  "sweepCount": 26,
  "cursors": { "spendLogs": "2026-12-15T09:00:00.000Z" },
  "keys": [
    {
      "keyId": "kk_01J...",
      "name": "support",
      "maxBudget": 0.02,
      "budgetResetsAt": "2027-01-08T00:00:00.000Z",
      "blocked": false,
      "spendUsd": 0.0161,
      "pctOfBudget": 80.5,
      "flags": { "warn": true, "budgetExceeded": false, "dormant": false },
      "violation": null
    },
    {
      "keyId": "kk_01K...",
      "name": "staging",
      "maxBudget": 0.02,
      "budgetResetsAt": "2027-01-08T00:00:00.000Z",
      "blocked": true,
      "spendUsd": 0,
      "pctOfBudget": 0,
      "flags": { "warn": false, "budgetExceeded": false, "dormant": true },
      "violation": null
    }
  ],
  "totals": { "spendUsd": 0.0161, "keys": 2, "flagged": 1, "violations": 0 }
}
```

The same book renders as the desk UI (budget bars, flag chips, the `✕ budget_exceeded` badge once spend reaches the budget, the `🚨 violation` banner only if a blocked key served traffic after its grace window).

Other states the book catches over time — re-block or re-budget with a `PATCH` and the next sweep picks it up:

```
Monday 14:00  team blocks a key (PATCH keys/{key_id} {blocked: true})
              → next sweep notices, stamps blockedAt

Tuesday 09:00 that key's row appears in spend logs (with real spend — a
              refusal files a zero-spend row and is not a violation)
              → started_at > blockedAt + 60s
              → exactly one violation raised, latched in blockedViolations

Tuesday 10:00 ops lead raises the support key's budget (PATCH max_budget)
              → next sweep re-files the limits row (adopted_at preserved)
              → new budget_resets_at → new period key → warning eligible again

Any day       a key with no traffic for 7 days → dormantKeys, listed for housekeeping

Mid-sweep     pod killed
              → the reschedule-first line already left a pending sweep
              → next sweep resumes from cursors.spendLogs
              → rows land exactly once (deduped on row_id)
```

---

## 7. Live mode (the only mode)

The auditor itself is **always safe**. It only issues `GET` requests against Agent Gateway and writes to its own SQL database. Running it never spends money, never blocks a key, never changes a budget. There is no dry-run flag to flip because there is nothing to dry-run.

Everything else is live, on purpose:

- `npm run setup` provisions a real Agent Gateway instance on a real WireGuard Interface, issues two real keys, and blocks one of them with a real `PATCH`. It never seeds anything.
- `npm run driver` generates real completions through the real gateway: the support key crosses `WARN_PCT`, the gateway refuses with `422 budget_exceeded`, and — after `BLOCK_TTL` — exactly one staging call, which the gateway refuses because the key is blocked.
- The book fills only from the gateway's own spend logs. If the desk shows a flag, a refusal, or a violation, there is a real row behind it. Nothing is seeded, so you are never looking at a green desk and wondering whether it's real.

Costs: the demo budget defaults to `$0.02` (`SUPPORT_BUDGET_USD`), so the whole run spends at most two cents on inference — and nothing for networking: the demo's dedicated WireGuard Interface is $0/month (only the SIP variant carries an MRC).

To re-run: `npm run setup` (idempotent — reuses the saved instance), `npm run driver`. Nothing in `src/index.ts` changes.

---

## 8. Tuning

| Knob | Default | Turn it down when | Turn it up when |
|---|---|---|---|
| `SWEEP_EVERY` | `3600` | you need near-real-time budget warnings | you're rate-limited on `spend_logs` |
| `WARN_PCT` | `80` | you want earlier warning | you're getting noise on keys that recover |
| `BLOCK_TTL` | `60` | blocks propagate instantly on your network | you see false violations right after a block |
| `DORMANT_DAYS` | `7` | housekeeping is urgent | you have weekly-batch keys |

`SWEEP_EVERY` also bounds the spend-log window: the sweep reads from the cursor to now, so a longer interval means a wider window per call. The API caps a single window at 31 days and sets `total_results_capped` past ~10k rows — if you set `SWEEP_EVERY` very high, expect to page.

---

## 9. Failure and resume semantics

Three properties make this safe to run unattended:

**Reschedule-first.** `onSweep()` schedules the next sweep before doing any work. A kill at any point after that line leaves a pending sweep behind.

**Cursor persisted per row.** `setState({ cursors: { spendLogs: cursor } })` runs inside the filing loop, immediately after each row that advances the cursor. A kill mid-batch resumes from the last filed row, not the start of the window.

**Dedupe on `row_id`.** Even if the cursor is stale and a window is re-read, `fileSpendRow()` returns `false` for anything already in `spend_rows`. Re-sweeping the same window never creates a second row for the same log id.

The flag maps are latches, not counters. `warn:<key>:<period>` is set once and stays set until the period rolls over. A restart doesn't re-warn, and it doesn't lose the warning either — it's in `flaggedKeys`, which is durable state.

---

## 10. Troubleshooting

**`ledger not adopted`** — `onSweep()` ran before `onAdopt()`. The schedule is created inside `onAdopt()`, so this only happens if you invoked the sweep manually. Call `POST /adopt` first.

**`TELNYX_API_KEY is not configured`** — the secret isn't bound. Run `telnyx-edge secrets add TELNYX_API_KEY "<key>"` and redeploy.

**`Agent Gateway /agent_gateways/... -> 404`** — the `instanceId` doesn't resolve on this account, or `TELNYX_API_BASE` points somewhere unexpected. Check the base override first.

**Desk shows zero keys** — `onAdopt()` filed nothing, which means `GET /keys` returned an empty `data` array. Confirm the instance actually has keys before adopting.

**Warning never fires** — check `max_budget` on the key. Keys with `max_budget` null or `<= 0` are skipped by design. Also check `budget_resets_at`: if it's null, the period start falls back to the epoch, so month-to-date spend is all-time spend and the percentage may be misleading.

**Violation fires immediately after a block** — `BLOCK_TTL` is too short for your propagation. Raise it.

**`filed: 0` on every sweep** — no new traffic, or the cursor has run ahead of the gateway's clock. Compare `cursors.spendLogs` against the newest `started_at` in the desk output.

---

## 11. Next steps

- **Agent Gateway overview** — [developers.telnyx.com/docs/agent-gateway](https://developers.telnyx.com/docs/agent-gateway)
- **Budgets and rate limits** — [developers.telnyx.com/docs/agent-gateway/traffic/budgets-and-rate-limits](https://developers.telnyx.com/docs/agent-gateway/traffic/budgets-and-rate-limits)
- **Spend logs** — [developers.telnyx.com/docs/agent-gateway/observability/spend-logs](https://developers.telnyx.com/docs/agent-gateway/observability/spend-logs)
- **Keys** — [developers.telnyx.com/docs/agent-gateway/authentication/keys](https://developers.telnyx.com/docs/agent-gateway/authentication/keys)
- **Agent SDK** — [developers.telnyx.com/docs/agent-sdk](https://developers.telnyx.com/docs/agent-sdk)

Things worth building on top of this:

- **429 paging.** Rate-limit refusals are filed like any other row today — the sweep treats every spend-log row uniformly. A `429` detector that reads `retry-after` and flags keys that are throttling would be a natural extension, and it's deliberately out of scope here so the `422 budget_exceeded` path stays the only refusal-specific logic.
- **Budget auto-raise.** The ledger already knows a key is at 82% on day 4. Wiring `PATCH /keys/{key_id}` to a policy — raise by N% when the projection says the key runs out before reset — turns the auditor into a controller. Keep it a separate actor if you do; an auditor that mutates is harder to trust.
- **Multi-instance rollup.** One actor per instance is the right grain. A second actor that reads the `ledger()` of each instance and sums them gives you the account-wide book without weakening the per-instance isolation.
- **Violation delivery.** `blockedViolations` is a latch in state. Push it somewhere — a webhook, a page, a Slack message — and the detector becomes an alert.
