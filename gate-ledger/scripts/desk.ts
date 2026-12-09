// gate-ledger desk — the terminal face of the ledger. Reads the book over the
// worker's /desk route (which itself reads `stub.ledger()` over the actor RPC)
// and renders it as a one-screen ANSI table: every key's budget, spend, %, and
// flags, the ledger's cursors, and the totals line.
//
//   npm run desk                          # needs WORKER_URL in .env (or --url)
//   npm run desk -- --url https://gate-ledger-<id>.telnyxcompute.com
//   npm run desk -- --watch               # re-render every 5s (for the walkthrough)
//   npm run desk -- --json                # raw book
//
// The same book also renders as a one-page HTML desk: GET /desk?format=html.

import { loadDotEnv } from "./lib";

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

const C = {
  reset: "\x1b[0m",
  dim: "\x1b[2m",
  bold: "\x1b[1m",
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  brightRed: (s: string) => `\x1b[1m\x1b[48;5;52m\x1b[97m${s}\x1b[0m`,
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  amber: (s: string) => `\x1b[33m${s}\x1b[0m`,
  cyan: (s: string) => `\x1b[36m${s}\x1b[0m`,
  grey: (s: string) => `\x1b[90m${s}\x1b[0m`,
};

const usd = (n: number | null): string => (n === null ? "—" : `$${n.toFixed(4)}`);

function render(book: DeskBookJson): string {
  const lines: string[] = [];
  const W = 96;
  const rule = (c: string, label = ""): string => {
    const pad = Math.max(0, W - label.length - 4);
    return `${c}${"─".repeat(2)}${label ? ` ${label} ` : " "}${"─".repeat(pad)}\x1b[0m`;
  };
  lines.push(rule(C.dim, "GATE LEDGER"));
  lines.push(
    `  instance ${C.bold}${book.instanceId}${C.reset}   adopted ${C.grey(String(book.adoptedAt ?? "—"))}   sweeps ${C.bold}${book.sweepCount}${C.reset}   cursor ${C.grey(book.cursors.spendLogs ?? "none")}`,
  );
  lines.push("");

  if (!book.keys.length) {
    lines.push(C.grey("  no keys filed yet — POST /adopt first, then wait for a sweep") + C.reset);
    lines.push("");
    lines.push(rule(C.dim, "TOTALS"));
    lines.push(`  keys 0 · flagged 0 · violations 0 · spend ${usd(0)}`);
    return lines.join("\n");
  }

  const violations = book.keys.filter((k) => k.violation);
  if (violations.length) {
    lines.push(
      `  ${C.brightRed(`🚨 VIOLATION ×${violations.length}`)} ${violations.map((k) => C.red(`${k.name} served traffic after the grace window`)).join("; ")}`,
    );
    lines.push("");
  }

  const nameW = Math.max(8, ...book.keys.map((k) => (k.name || k.keyId.slice(0, 12)).length));
  const spendW = Math.max(11, ...book.keys.map((k) => usd(k.spendUsd).length + (k.maxBudget === null ? 1 : usd(k.maxBudget).length) + 3));
  lines.push(
    `  ${C.grey("KEY".padEnd(nameW))}   ${C.grey("SPEND / BUDGET".padEnd(spendW))}  ${C.grey("PCT".padStart(6))}  ${C.grey("FLAGS")}`,
  );
  for (const k of book.keys) {
    const name = (k.name || k.keyId.slice(0, 12)).padEnd(nameW);
    const spend = `${usd(k.spendUsd)} / ${k.maxBudget === null ? "no budget" : usd(k.maxBudget)}`.padEnd(spendW);
    const pct = k.pctOfBudget === null ? "     —" : `${k.pctOfBudget.toFixed(1)}%`.padStart(6);
    const chips: string[] = [];
    if (k.flags.warn) chips.push(C.amber("⚠ warn"));
    if (k.flags.budgetExceeded) chips.push(C.brightRed("✕ budget_exceeded"));
    if (k.blocked) chips.push(C.red("⛔ blocked"));
    if (k.flags.dormant) chips.push(C.grey("zzz dormant"));
    if (k.violation) chips.push(C.brightRed("🚨 violation"));
    if (!chips.length) chips.push(C.green("✓ clear"));
    lines.push(`  ${name}   ${spend}  ${pct}  ${chips.join(" ")}`);
  }

  lines.push("");
  lines.push(rule(C.dim, "TOTALS"));
  lines.push(
    `  keys ${book.totals.keys} · flagged ${C.amber(String(book.totals.flagged))} · violations ${book.totals.violations ? C.brightRed(String(book.totals.violations)) : C.green("0")} · spend ${C.bold}${usd(book.totals.spendUsd)}${C.reset}`,
  );
  return lines.join("\n");
}

async function fetchBook(base: string): Promise<DeskBookJson> {
  const res = await fetch(`${base.replace(/\/$/, "")}/desk`);
  if (res.status === 400) throw new Error(`desk read refused: ${await res.text()}`);
  if (res.status === 404) throw new Error(`no desk route at ${base}/desk — is the gate-ledger worker deployed there?`);
  if (!res.ok) throw new Error(`desk read failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as DeskBookJson;
}

async function main(): Promise<void> {
  loadDotEnv();
  const args = process.argv.slice(2);
  const at = (n: string): string | undefined => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
  const base = at("--url") ?? process.env.WORKER_URL;
  if (!base) {
    console.error("no worker URL — pass --url <worker-root> or set WORKER_URL in .env (the URL of the deployed gate-ledger function)");
    process.exit(1);
  }
  if (args.includes("--json")) {
    console.log(JSON.stringify(await fetchBook(base), null, 2));
    return;
  }
  if (args.includes("--watch")) {
    const every = Number(at("--watch")) || 5;
    for (;;) {
      process.stdout.write("\x1b[2J\x1b[H");
      try {
        console.log(`${render(await fetchBook(base))}\n\n${C.grey}  (refreshed ${new Date().toLocaleTimeString()} — Ctrl+C to stop)${C.reset}`);
      } catch (err) {
        console.error(`desk read failed: ${(err as Error).message}`);
      }
      await new Promise((r) => setTimeout(r, every * 1000));
    }
  }
  console.log(render(await fetchBook(base)));
}

main().catch((err: Error) => {
  console.error(`desk failed: ${err.message}`);
  process.exit(1);
});
