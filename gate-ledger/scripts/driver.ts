// gate-ledger driver — the demo's engine. Runs the real ticket flow against a
// live Agent Gateway instance (created by `npm run setup`):
//
//   1. warms up (GET /v1/models — free, never counts against budget)
//   2. drives GLM-5.3-Flash completions with the `support` key until the ledger
//      crosses WARN_PCT  → prints the warn
//   3. keeps driving until the gateway refuses with 422 budget_exceeded → the
//      refusal row lands in spend logs and the ledger flags budget_exceeded
//   4. waits out BLOCK_TTL, then makes exactly ONE call with the `staging` key
//      (blocked via PATCH at setup) — the gateway must refuse it, proving the
//      hold sticks; had it succeeded, the ledger would flag a violation
//   5. prints the final book (desk) — same data the CLI/HTML desk render
//
//   npm run driver                     # needs .gate-ledger-demo.json + WORKER_URL
//   npm run driver -- --help           # all flags
//
// Everything here mutates real keys and real spend. There are no fixtures: the
// point of the demo is that the book fills from the gateway's own logs.

import { existsSync, readFileSync } from "node:fs";
import { ApiError, loadDotEnv, say, sleep, ts, usd } from "./lib";

const MODEL_IN = 0.135 / 1e6; // GLM-5.3-Flash default tier, $/token
const MODEL_OUT = 0.45 / 1e6;

interface DemoFile {
  id: string;
  gateway_url: string | null;
  support_key_id: string;
  support_key_value: string;
  staging_key_id: string;
  staging_key_value: string;
  support_budget_usd: number;
  warn_pct: number;
  block_ttl: number;
}

interface Usage {
  prompt_tokens?: number;
  completion_tokens?: number;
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

  Drives the live demo: warn → 422 budget_exceeded → one post-grace staging call.

  Required (from .gate-ledger-demo.json, created by \`npm run setup\`):
    gateway_url, support_key_value, staging_key_value

  Flags:
    --url <worker-url>   Deployed worker root (for the desk read). Falls back to WORKER_URL in .env
    --model <name>       Instance model id (default: GLM-5.3-Flash)
    --max-tokens <n>     completion max_tokens per call (default: 1500 — sizes each call to ~$0.0007)
    --max-calls <n>      hard stop after n calls even if 422 never lands (default: 80)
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

const MODEL = flag("--model") ?? "GLM-5.3-Flash";
const MAX_TOKENS = Number(flag("--max-tokens") ?? 1500);
const MAX_CALLS = Number(flag("--max-calls") ?? 80);
const INTERVAL = Number(flag("--interval-ms") ?? 750);
const DESK_WAIT = Number(flag("--desk-wait") ?? 120);
const SKIP_STAGING = args.includes("--skip-staging");
const AS_JSON = args.includes("--json");

function loadDemo(): DemoFile {
  const p = new URL("../.gate-ledger-demo.json", import.meta.url);
  if (!existsSync(p)) {
    console.error(`missing .gate-ledger-demo.json — run \`npm run setup\` first (it provisions the instance, both keys, and saves their values)`);
    process.exit(1);
  }
  return JSON.parse(readFileSync(p, "utf8")) as DemoFile;
}

let workerUrl: string | undefined;

function deskUrl(): string | undefined {
  return (workerUrl ?? process.env.WORKER_URL)?.replace(/\/$/, "") || undefined;
}

async function fetchDesk(): Promise<DeskBookJson | null> {
  const base = deskUrl();
  if (!base) return null;
  try {
    const res = await fetch(`${base}/desk`);
    if (!res.ok) return null;
    return (await res.json()) as DeskBookJson;
  } catch {
    return null;
  }
}

function supportKey(book: DeskBookJson | null): DeskBookJson["keys"][number] | undefined {
  const demo = demoFile;
  return book?.keys.find((k) => k.keyId === demo.support_key_id) ?? undefined;
}

let demoFile: DemoFile;

async function callGateway(keyValue: string): Promise<{ status: number; body: unknown; raw: string }> {
  const gw = demoFile.gateway_url;
  if (!gw) throw new Error("gateway_url missing in .gate-ledger-demo.json");
  const res = await fetch(`${gw.replace(/\/$/, "")}/v1/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${keyValue}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      messages: [
        { role: "user", content: "Count from 1 to 500, one number per line. No commentary, no markdown." },
      ],
    }),
  });
  const raw = await res.text();
  let body: unknown = raw;
  try {
    body = JSON.parse(raw);
  } catch {
    /* non-JSON body — keep raw */
  }
  return { status: res.status, body, raw };
}

function estimateUsd(u: Usage | undefined): number {
  const i = (u?.prompt_tokens ?? 0) * MODEL_IN;
  const o = (u?.completion_tokens ?? 0) * MODEL_OUT;
  return i + o;
}

async function main(): Promise<void> {
  loadDotEnv();
  demoFile = loadDemo();
  const desk = deskUrl();
  console.log(`Gate Ledger driver — live flow against ${demoFile.id}`);
  console.log(`  model=${MODEL} max_tokens=${MAX_TOKENS} budget=$${demoFile.support_budget_usd.toFixed(2)} warn=${demoFile.warn_pct}% block_ttl=${demoFile.block_ttl}s`);
  if (!desk) console.log(`  (no WORKER_URL — the driver will estimate spend from usage; set WORKER_URL in .env for exact desk reads)`);
  const support = demoFile.support_key_value;
  const staging = demoFile.staging_key_value;

  // 1. warm-up — /v1/models is free
  const models = await fetch(`${demoFile.gateway_url?.replace(/\/$/, "")}/v1/models`, {
    headers: { Authorization: `Bearer ${support}` },
  });
  if (!models.ok) throw new ApiError(models.status, await models.text());
  const names = ((await models.json()) as { data: Array<{ id: string }> }).data.map((m) => m.id);
  if (!names.includes(MODEL)) throw new Error(`instance does not serve ${MODEL}; it serves: ${names.join(", ")}`);
  say(`gateway reachable · serves ${names.length} models`);

  // 2. drive completions until warn crossed, then until 422 budget_exceeded
  let est = 0;
  let calls = 0;
  let warned = false;
  let refused = false;
  while (calls < MAX_CALLS) {
    calls++;
    const t0 = Date.now();
    const { status, body } = await callGateway(support);
    if (status === 200) {
      const u = (body as { usage?: Usage }).usage;
      est += estimateUsd(u);
      const pct = (est / demoFile.support_budget_usd) * 100;
      const cross = pct >= demoFile.warn_pct;
      process.stdout.write(`[${ts()}] call ${String(calls).padStart(3)} · est ${usd(est)} / $${demoFile.support_budget_usd.toFixed(2)} (${pct.toFixed(0)}%) ${cross && !warned ? "⚠ WARN_PCT crossed — continuing to the refusal" : ""}\n`);
      if (cross) warned = true;
      await sleep(INTERVAL);
      continue;
    }
    const raw = typeof body === "string" ? body : JSON.stringify(body);
    if (status === 422 && raw.includes("budget_exceeded")) {
      refused = true;
      console.log(`[${ts()}] call ${String(calls).padStart(3)} · ✕ 422 budget_exceeded — the gateway refused ${usd(0.0)}: key is spent (${Math.round((Date.now() - t0))}ms)`);
      break;
    }
    throw new ApiError(status, raw);
  }
  if (!refused) {
    throw new Error(`reached max-calls=${MAX_CALLS} without a 422 budget_exceeded. Either spend has not crossed the budget yet (lower SUPPORT_BUDGET_USD, raise MAX_TOKENS, or run again) or budget enforcement is off (instances created before 2026-10-29 do not enforce; setup creates fresh ones).`);
  }

  // 3. wait for the ledger to flag budget_exceeded
  say(`waiting for the ledger to flag budget_exceeded (on-demand sweep on each desk read)...`);
  const deadline = Date.now() + DESK_WAIT * 1000;
  let flagged = false;
  let book: DeskBookJson | null = null;
  while (Date.now() < deadline) {
    await sleep(4_000);
    book = await fetchDesk();
    const k = supportKey(book);
    if (k?.flags.budgetExceeded) {
      flagged = true;
      say(`✓ ledger flags budget_exceeded on ${k.name} at ${k.pctOfBudget?.toFixed(1)}% of budget (sweeps ${book?.sweepCount ?? "?"})`);
      break;
    }
    process.stdout.write(`  ...not flagged yet (desk ${book ? `sweeps ${book.sweepCount}` : "unreachable — set WORKER_URL"} )\n`);
  }
  if (!flagged && desk) throw new Error(`ledger did not flag budget_exceeded within ${DESK_WAIT}s — check worker logs`);
  if (!desk) say(`(skipping desk-based verification: set WORKER_URL and re-run to verify the flag end-to-end)`);

  // 4. wait out BLOCK_TTL, then exactly one staging call
  if (!SKIP_STAGING) {
    const wait = demoFile.block_ttl * 1000;
    say(`holding past BLOCK_TTL (${demoFile.block_ttl}s) before the staging attempt...`);
    await sleep(wait);
    say(`staging key: exactly one call after the grace window (expect refusal)`);
    const { status, body } = await callGateway(staging);
    const raw = typeof body === "string" ? body : JSON.stringify(body);
    if (status === 200) {
      say(`✕ UNEXPECTED: the staging call SUCCEEDED while blocked — if this stands, the ledger will flag a violation on the next desk read`);
    } else {
      const why = raw.includes("budget_exceeded") ? "budget_exceeded" : raw.includes("blocked") || status === 403 ? "key blocked" : `status ${status}`;
      say(`✓ refused (${why}) — no post-grace traffic, no violation`);
    }
    await sleep(4_000);
    book = await fetchDesk();
  }

  // 5. final book
  book = book ?? (await fetchDesk());
  if (AS_JSON) {
    console.log(JSON.stringify(book, null, 2));
    return;
  }
  if (!book) {
    console.log(`\nfinal book: set WORKER_URL in .env (or pass --url) to read the desk — or open GET <worker>/desk?format=html in a browser`);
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
  console.log(`\nopen the desk UI: GET ${deskUrl()}/desk?format=html  (or \`npm run desk\`)`);
}

main().catch((err: Error) => {
  console.error(`\ndriver failed: ${err.message}`);
  process.exit(1);
});
