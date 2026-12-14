// gate-ledger driver — the demo's engine. Orchestrates the live ticket flow
// against the deployed worker (created by `npm run setup`):
//
//   1. warms up: GET /desk confirms the ledger is adopted and the instance is live
//   2. drives real GLM-5.3-Flash completions through POST /drive (the worker
//      holds the demo key values as secrets and reaches the instance through
//      its GATEWAY_NET network binding — everything runs on Telnyx) until the
//      support key crosses WARN_PCT  → prints the warn
//   3. keeps driving until the gateway refuses with 422 budget_exceeded
//   4. waits out BLOCK_TTL, then makes exactly ONE call with the staging key
//      (blocked via PATCH at setup) — the gateway must refuse it, proving the
//      hold sticks; had it succeeded, the ledger would flag a violation
//   5. prints the final book — same data the desk CLI/HTML render
//
//   npm run driver                     # needs .gate-ledger-demo.json + WORKER_URL
//   npm run driver -- --help           # all flags
//
// Everything here mutates real keys and real spend. There are no fixtures: the
// point of the demo is that the book fills from the gateway's own logs.

import { existsSync, readFileSync } from "node:fs";
import { ApiError, loadDotEnv, say, ts, usd } from "./lib";

const MODEL_IN = 0.135 / 1e6; // GLM-5.3-Flash default tier, $/token
const MODEL_OUT = 0.45 / 1e6;

interface DemoFile {
  id: string;
  support_key_id: string;
  support_budget_usd: number;
  warn_pct: number;
  block_ttl: number;
}

interface DriveResult {
  status: number;
  refused: boolean;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

interface DeskBookJson {
  instanceId: string;
  adoptedAt: string | null;
  sweepCount: number;
  cursors: { spendLogs: string | null };
  keys: Array<{
    keyId: string;
    name: string;
    maxBudget: number | null;
    budgetResetsAt: string | null;
    blocked: boolean;
    spendUsd: number;
    pctOfBudget: number | null;
    flags: { warn: boolean; budgetExceeded: boolean; dormant: boolean };
    violation: string | null;
  }>;
  totals: { spendUsd: number; keys: number; flagged: number; violations: number };
}

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log(`gate-ledger driver

  Drives the live demo through the deployed worker (POST /drive + GET /desk):
  warn → 422 budget_exceeded → one post-grace staging call.

  Required: .gate-ledger-demo.json (from \`npm run setup\`) and WORKER_URL
  in .env (or pass --url <worker-root>).

  Flags:
    --url <worker-url>   Deployed worker root. Falls back to WORKER_URL in .env
    --max-calls <n>      hard stop after n calls even if 422 never lands (default: 80)
    --calls-per-drive <n>  completions per /drive request (default: 1)
    --interval-ms <n>    sleep between calls (default: 750)
    --desk-wait <s>      max seconds waiting for the ledger to flag budget_exceeded (default: 120)
    --skip-staging       do not make the post-grace staging call
    --json               print the final book as JSON instead of a table`);
  process.exit(0);
}

function flag(name: string): string | undefined {
  const i = args.indexOf(name);
  return i !== -1 ? args[i + 1] : undefined;
}

const MAX_CALLS = Number(flag("--max-calls") ?? 80);
const CALLS_PER_DRIVE = Number(flag("--calls-per-drive") ?? 1);
const INTERVAL = Number(flag("--interval-ms") ?? 750);
const DESK_WAIT = Number(flag("--desk-wait") ?? 120);
const SKIP_STAGING = args.includes("--skip-staging");
const AS_JSON = args.includes("--json");

let workerUrl = "";

function loadDemo(): DemoFile {
  const p = new URL("../.gate-ledger-demo.json", import.meta.url);
  if (!existsSync(p)) {
    console.error(`missing .gate-ledger-demo.json — run \`npm run setup\` first (it provisions the instance, both keys, and saves their ids)`);
    process.exit(1);
  }
  return JSON.parse(readFileSync(p, "utf8")) as DemoFile;
}

let demoFile: DemoFile;

/** Transient upstream failures (control-plane 5xx blips) are worth one or two retries before giving up. */
const retryableStatus = (status: number): boolean => status === 429 || status >= 500;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function desk(): Promise<DeskBookJson> {
  let last: ApiError | undefined;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(`${workerUrl}/desk`);
    if (res.ok) return (await res.json()) as DeskBookJson;
    last = new ApiError(res.status, await res.text());
    if (!retryableStatus(res.status)) break;
    await sleep(1_500 * attempt);
  }
  throw last;
}

async function drive(key: "support" | "staging", calls: number): Promise<DriveResult[]> {
  const body = JSON.stringify({ key, calls });
  let last: ApiError | undefined;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(`${workerUrl}/drive`, { method: "POST", headers: { "Content-Type": "application/json" }, body });
    const raw = await res.text();
    if (res.ok) return (JSON.parse(raw) as { results: DriveResult[] }).results;
    last = new ApiError(res.status, raw);
    if (!retryableStatus(res.status)) break;
    await sleep(1_500 * attempt);
  }
  throw last;
}

function estUsd(results: DriveResult[]): number {
  return results.reduce((sum, r) => {
    const i = (r.usage?.prompt_tokens ?? 0) * MODEL_IN;
    const o = (r.usage?.completion_tokens ?? 0) * MODEL_OUT;
    return sum + i + o;
  }, 0);
}

async function main(): Promise<void> {
  loadDotEnv();
  demoFile = loadDemo();
  // resolve after loadDotEnv() — process.env.WORKER_URL is not set at module load
  workerUrl = ((flag("--url") ?? process.env.WORKER_URL) || "").replace(/\/$/, "");
  if (!workerUrl) {
    console.error(`no worker URL — pass --url <worker-root> or set WORKER_URL in .env (the URL of the deployed gate-ledger function)`);
    process.exit(1);
  }
  console.log(`Gate Ledger driver — live flow against ${demoFile.id}`);
  console.log(`  worker=${workerUrl} budget=$${demoFile.support_budget_usd.toFixed(2)} warn=${demoFile.warn_pct}% block_ttl=${demoFile.block_ttl}s`);

  // 1. warm-up — the desk read sweeps on demand and confirms adoption
  let book = await desk();
  const supportEntry = book.keys.find((k) => k.keyId === demoFile.support_key_id);
  if (!supportEntry) throw new Error(`support key not in the book yet — is the ledger adopted? (POST /adopt)`);
  say(`ledger adopted ${book.adoptedAt} · ${book.keys.length} keys filed · sweeps ${book.sweepCount}`);

  // 2. drive completions until warn crossed, then until 422 budget_exceeded
  let est = 0;
  let calls = 0;
  let warned = false;
  let refused = false;
  while (calls < MAX_CALLS) {
    const results = await drive("support", CALLS_PER_DRIVE);
    for (const r of results) {
      calls++;
      est += estUsd([r]);
      if (r.refused) {
        refused = true;
        console.log(`[${ts()}] call ${String(calls).padStart(3)} · ✕ ${r.status} budget_exceeded — the gateway refused: key is spent`);
        break;
      }
      const pct = (est / demoFile.support_budget_usd) * 100;
      const cross = pct >= demoFile.warn_pct;
      process.stdout.write(`[${ts()}] call ${String(calls).padStart(3)} · est ${usd(est)} / $${demoFile.support_budget_usd.toFixed(2)} (${pct.toFixed(0)}%)${cross && !warned ? "  ⚠ WARN_PCT crossed — continuing to the refusal" : ""}\n`);
      if (cross) warned = true;
    }
    if (refused) break;
    await new Promise((r) => setTimeout(r, INTERVAL));
  }
  if (!refused) {
    throw new Error(`reached max-calls=${MAX_CALLS} without a 422 budget_exceeded. Either spend has not crossed the budget yet (lower SUPPORT_BUDGET_USD, raise max_tokens, or run again) or budget enforcement is off (instances created before 2026-10-29 do not enforce; setup creates fresh ones).`);
  }

  // 3. wait for the ledger to flag budget_exceeded (desk reads sweep on demand)
  say(`waiting for the ledger to flag budget_exceeded...`);
  const deadline = Date.now() + DESK_WAIT * 1000;
  let flagged = false;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 4_000));
    try {
      book = await desk();
    } catch {
      process.stdout.write(`  ...desk read blipped, still polling\n`);
      continue;
    }
    const k = book.keys.find((x) => x.keyId === demoFile.support_key_id);
    if (k?.flags.budgetExceeded) {
      flagged = true;
      say(`✓ ledger flags budget_exceeded on ${k.name} at ${k.pctOfBudget?.toFixed(1)}% of budget (sweeps ${book.sweepCount})`);
      break;
    }
    process.stdout.write(`  ...not flagged yet (sweeps ${book.sweepCount})\n`);
  }
  if (!flagged) throw new Error(`ledger did not flag budget_exceeded within ${DESK_WAIT}s — check worker logs`);

  // 4. wait out BLOCK_TTL, then exactly one staging call
  if (!SKIP_STAGING) {
    say(`holding past BLOCK_TTL (${demoFile.block_ttl}s) before the staging attempt...`);
    await new Promise((r) => setTimeout(r, demoFile.block_ttl * 1000));
    say(`staging key: exactly one call after the grace window (expect refusal)`);
    const results = await drive("staging", 1);
    if (results[0]?.refused) {
      say(`✓ refused (status ${results[0].status}) — no post-grace traffic, no violation`);
    } else {
      say(`✕ UNEXPECTED: the staging call SUCCEEDED (status ${results[0]?.status}) while blocked — if this stands, the ledger will flag a violation on the next desk read`);
    }
    await new Promise((r) => setTimeout(r, 4_000));
    book = await desk();
  }

  // 5. final book
  if (AS_JSON) {
    console.log(JSON.stringify(book, null, 2));
    return;
  }
  console.log(`\n── desk ──────────────────────────────────────────────`);
  for (const k of book.keys) {
    const flags = [
      k.flags.warn ? "warn" : null,
      k.flags.budgetExceeded ? "budget_exceeded" : null,
      k.blocked ? "blocked" : null,
      k.flags.dormant ? "dormant" : null,
    ].filter(Boolean).join(",") || "clear";
    console.log(`  ${k.name.padEnd(12)} ${usd(k.spendUsd).padStart(8)} / ${k.maxBudget === null ? "—".padStart(5) : `$${k.maxBudget.toFixed(2)}`}  ${k.pctOfBudget === null ? "     " : `${k.pctOfBudget.toFixed(1)}%`.padStart(6)}  ${flags.padEnd(40)}${k.violation ? ` VIOLATION ${k.violation}` : ""}`);
  }
  console.log(`  instance ${book.instanceId} · adopted ${book.adoptedAt} · sweeps ${book.sweepCount} · cursor ${book.cursors.spendLogs}`);
  console.log(`  totals: spend ${usd(book.totals.spendUsd)} · keys ${book.totals.keys} · flagged ${book.totals.flagged} · violations ${book.totals.violations}`);
  console.log(`\nopen the desk UI: GET ${workerUrl}/desk?format=html  (or \`npm run desk\`)`);
}

main().catch((err: Error) => {
  console.error(`\ndriver failed: ${err.message}`);
  process.exit(1);
});
