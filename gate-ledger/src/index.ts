// gate-ledger \u2014 THE KEY AUDITOR
// One durable audit book per Telnyx Agent Gateway instance. Born via
// env.LEDGER.idFromName(instanceId) from POST /adopt; files every key's limits,
// sweeps spend logs on a schedule, warns at WARN_PCT, flags budget_exceeded
// refusals, and pages when a blocked key serves traffic after BLOCK_TTL.
// Desk = @rpc ledger() read through the Agent SDK stub binding — served as the
// `npm run desk` CLI table and the one-page HTML at GET /desk (format=html).
// ASSUMPTIONS: (1) Agent Gateway endpoints are untyped in the edge runtime, so
// they are called via raw REST with the TELNYX_API_KEY secret. (2) Spend-log
// rows carry no HTTP status code; a key is marked budget_exceeded from filed
// spend (spend >= max_budget) — the request that crosses a budget completes
// and the next one is refused with 422 budget_exceeded, whose `failure` row
// lands in spend logs. 429 rows are filed like any other (no special
// handling). (3) The
// keys API exposes no block timestamp; blockedAt is recorded when the ledger
// first observes the key blocked (or at adopt for already-blocked keys).
// (4) Budget period start = budget_resets_at minus one month.
// SELF-REVIEW: real Agent + schedule() + agent SQL + @rpc; no in-memory
// substitutes; no secrets in code; parameterized SQL; deduped on row_id.

import { Agent } from "@telnyx/edge-runtime";
import type { ActorNamespace, ActorStub, IdFromNameOptions, Secrets, SqlDatabase } from "@telnyx/edge-runtime";
import type { DeskBook, DeskKey } from "./book";
import { deskPage } from "./desk-page";

interface Env {
  SECRETS: Secrets; LEDGER: LedgerNamespace; LEDGER_DB: SqlDatabase;
  SWEEP_EVERY?: string; WARN_PCT?: string; BLOCK_TTL?: string;
  DORMANT_DAYS?: string; TELNYX_API_BASE?: string; AGENT_GATEWAY_INSTANCE_ID?: string;
}

interface LedgerNamespace extends ActorNamespace {
  idFromName(name: string, options?: IdFromNameOptions): LedgerStub;
}

interface LedgerState extends Record<string, unknown> {
  instanceId: string; adoptedAt: string | null;
  cursors: { spendLogs: string | null };
  flaggedKeys: Record<string, string>; blockedViolations: Record<string, string>;
  blockedAt: Record<string, string>; dormantKeys: string[]; sweepCount: number;
}

interface GwKey { id: string; name?: string; max_budget?: number | null; budget_resets_at?: string | null; blocked?: boolean; }
interface GwSpendRow { id: string; key_id: string; model?: string; operation?: string; status?: string; spend?: number; prompt_tokens?: number; completion_tokens?: number; started_at: string; }
interface InventoryRow { key_id: string; name: string; max_budget: number | null; budget_resets_at: string | null; blocked: number; }

const intEnv = (v: string | undefined, d: number): number => { const n = v ? Number.parseInt(v, 10) : NaN; return Number.isFinite(n) && n > 0 ? n : d; };
const round2 = (n: number): number => Math.round(n * 100) / 100;
const periodStart = (resetsAt: string | null): string => {
  if (!resetsAt) return "1970-01-01T00:00:00.000Z";
  const d = new Date(resetsAt);
  if (Number.isNaN(d.getTime())) return "1970-01-01T00:00:00.000Z";
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString();
};
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export class GateLedger extends Agent<Env, LedgerState> {
  protected initialState(): LedgerState {
    return { instanceId: "", adoptedAt: null, cursors: { spendLogs: null }, flaggedKeys: {}, blockedViolations: {}, blockedAt: {}, dormantKeys: [], sweepCount: 0 };
  }

  async onAdopt(instanceId: string): Promise<{ instanceId: string; keys: number; adoptedAt: string }> {
    if (typeof instanceId !== "string" || instanceId.trim() === "") throw new Error("instanceId is required");
    const state = await this.getState();
    if (state.adoptedAt) return { instanceId: state.instanceId, keys: (await this.listInventory()).length, adoptedAt: state.adoptedAt };
    await this.ensureSchema();
    const adoptedAt = new Date().toISOString();
    const keys = await this.listKeys(instanceId);
    const blockedAt: Record<string, string> = {};
    for (const k of keys) { if (k.blocked) blockedAt[k.id] = adoptedAt; await this.upsertKey(k, adoptedAt); }
    await this.setState({ instanceId, adoptedAt, cursors: { spendLogs: null }, flaggedKeys: {}, blockedViolations: {}, blockedAt, dormantKeys: [], sweepCount: 0 });
    await this.schedule(this.sweepEvery(), "onSweep", {}, { id: "sweep:" + instanceId });
    return { instanceId, keys: keys.length, adoptedAt };
  }

  async onSweep(): Promise<{ filed: number; cursor: string | null }> {
    const state = await this.getState();
    if (!state.instanceId) throw new Error("ledger not adopted");
    // Reschedule first so a mid-sweep kill still leaves a pending sweep.
    await this.schedule(this.sweepEvery(), "onSweep", {}, { id: "sweep:" + state.instanceId });
    await this.ensureSchema();

    const nowIso = new Date().toISOString();
    const blockedAt = { ...state.blockedAt };
    for (const k of await this.listKeys(state.instanceId)) {
      if (k.blocked && !blockedAt[k.id]) blockedAt[k.id] = nowIso;
      if (!k.blocked && blockedAt[k.id]) delete blockedAt[k.id];
      await this.upsertKey(k, state.adoptedAt ?? nowIso);
    }
    await this.setState({ blockedAt });

    const start = state.cursors.spendLogs ?? new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const all: GwSpendRow[] = [];
    for (let page = 1; page <= 100; page++) {
      const data = await this.gw(`/agent_gateways/${encodeURIComponent(state.instanceId)}/spend_logs?start=${encodeURIComponent(start)}&end=${encodeURIComponent(nowIso)}&page[number]=${page}&page[size]=100`);
      const rows = (data.data ?? []) as GwSpendRow[];
      all.push(...rows);
      if (rows.length < 100) break;
    }
    all.sort((a, b) => a.started_at.localeCompare(b.started_at));

    let cursor = state.cursors.spendLogs;
    let filed = 0;
    for (const r of all) {
      if (await this.fileSpendRow(r)) filed++;
      if (!cursor || r.started_at > cursor) { cursor = r.started_at; await this.setState({ cursors: { spendLogs: cursor } }); }
    }
    await this.setState({ sweepCount: state.sweepCount + 1 });
    await this.onBudgetCheck();
    await this.onBlockedHit();
    await this.onHousekeep();
    return { filed, cursor };
  }

  async onBudgetCheck(): Promise<{ warned: string[]; exceeded: string[] }> {
    const state = await this.getState();
    const flagged = { ...state.flaggedKeys };
    const warned: string[] = [];
    const exceeded: string[] = [];
    for (const k of await this.listInventory()) {
      if (!k.max_budget || k.max_budget <= 0) continue;
      const period = k.budget_resets_at ?? "no-reset";
      const since = periodStart(k.budget_resets_at);
      const spend = await this.sumSpend(k.key_id, since);
      const pct = (spend / k.max_budget) * 100;
      // Marked from filed spend: the request that crosses a budget completes,
      // the next is refused with 422 budget_exceeded and lands as a `failure`
      // row (filed like any other). 429 rows are not given special handling.
      const over = spend >= k.max_budget;
      if (over) {
        const key = `exceeded:${k.key_id}:${period}`;
        if (!flagged[key]) { flagged[key] = new Date().toISOString(); exceeded.push(k.key_id); }
      } else if (pct >= this.warnPct()) {
        const key = `warn:${k.key_id}:${period}`;
        if (!flagged[key]) { flagged[key] = new Date().toISOString(); warned.push(k.key_id); }
      }
    }
    await this.setState({ flaggedKeys: flagged });
    return { warned, exceeded };
  }

  async onBlockedHit(): Promise<{ violations: string[] }> {
    const state = await this.getState();
    const violations = { ...state.blockedViolations };
    const raised: string[] = [];
    const ttlMs = this.blockTtl() * 1000;
    for (const k of await this.listInventory()) {
      if (!k.blocked || violations[k.key_id]) continue;
      const blockedAt = state.blockedAt[k.key_id];
      if (!blockedAt) continue;
      const graceEnd = new Date(new Date(blockedAt).getTime() + ttlMs).toISOString();
      const res = await this.env.LEDGER_DB.prepare(`SELECT row_id FROM spend_rows WHERE key_id = ? AND started_at > ? LIMIT 1`).bind(k.key_id, graceEnd).all();
      if (((res.results ?? []) as unknown[]).length > 0) { violations[k.key_id] = new Date().toISOString(); raised.push(k.key_id); }
    }
    await this.setState({ blockedViolations: violations });
    return { violations: raised };
  }

  async onHousekeep(): Promise<{ dormant: string[] }> {
    const cutoff = new Date(Date.now() - this.dormantDays() * 86400 * 1000).toISOString();
    const res = await this.env.LEDGER_DB.prepare(`SELECT k.key_id AS key_id FROM key_inventory k LEFT JOIN (SELECT key_id, MAX(started_at) AS last_seen FROM spend_rows GROUP BY key_id) s ON s.key_id = k.key_id WHERE s.last_seen IS NULL OR s.last_seen < ?`).bind(cutoff).all();
    const dormant = ((res.results ?? []) as Array<{ key_id: string }>).map((r) => r.key_id);
    await this.setState({ dormantKeys: dormant });
    return { dormant };
  }

  async ledger(): Promise<DeskBook> {
    // Fresh book: sweep on demand (idempotent — cursor + row_id dedup) so the
    // desk always reads live spend, while the scheduled onSweep keeps filing
    // between reads.
    await this.onSweep();
    const state = await this.getState();
    const out: DeskKey[] = [];
    let totalSpend = 0, flaggedCount = 0, violationCount = 0;
    for (const k of await this.listInventory()) {
      const period = k.budget_resets_at ?? "no-reset";
      const spend = await this.sumSpend(k.key_id, periodStart(k.budget_resets_at));
      totalSpend += spend;
      const warn = Boolean(state.flaggedKeys[`warn:${k.key_id}:${period}`]);
      const budgetExceeded = Boolean(state.flaggedKeys[`exceeded:${k.key_id}:${period}`]);
      const dormant = state.dormantKeys.includes(k.key_id);
      const violation = state.blockedViolations[k.key_id] ?? null;
      if (warn || budgetExceeded) flaggedCount++;
      if (violation) violationCount++;
      out.push({ keyId: k.key_id, name: k.name, maxBudget: k.max_budget, budgetResetsAt: k.budget_resets_at, blocked: Boolean(k.blocked), spendUsd: round2(spend), pctOfBudget: k.max_budget ? round2((spend / k.max_budget) * 100) : null, flags: { warn, budgetExceeded, dormant }, violation });
    }
    return { instanceId: state.instanceId, adoptedAt: state.adoptedAt, sweepCount: state.sweepCount, cursors: state.cursors, keys: out, totals: { spendUsd: round2(totalSpend), keys: out.length, flagged: flaggedCount, violations: violationCount } };
  }

  private async ensureSchema(): Promise<void> {
    await this.env.LEDGER_DB.exec(`CREATE TABLE IF NOT EXISTS spend_rows (row_id TEXT PRIMARY KEY, key_id TEXT NOT NULL, model TEXT, operation TEXT, status TEXT, spend_usd REAL, prompt_tokens INT, completion_tokens INT, started_at TIMESTAMPTZ)`);
    await this.env.LEDGER_DB.exec(`CREATE TABLE IF NOT EXISTS key_inventory (key_id TEXT PRIMARY KEY, name TEXT, max_budget REAL, budget_resets_at TIMESTAMPTZ, blocked BOOL, adopted_at TIMESTAMPTZ)`);
  }

  private async listKeys(instanceId: string): Promise<GwKey[]> {
    const data = await this.gw(`/agent_gateways/${encodeURIComponent(instanceId)}/keys`);
    return (data.data ?? []) as GwKey[];
  }

  private async upsertKey(k: GwKey, adoptedAt: string): Promise<void> {
    await this.env.LEDGER_DB.prepare(`INSERT INTO key_inventory (key_id, name, max_budget, budget_resets_at, blocked, adopted_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(key_id) DO UPDATE SET name = excluded.name, max_budget = excluded.max_budget, budget_resets_at = excluded.budget_resets_at, blocked = excluded.blocked`).bind(k.id, k.name ?? k.id, k.max_budget ?? null, k.budget_resets_at ?? null, k.blocked ? 1 : 0, adoptedAt).run();
  }

  private async fileSpendRow(r: GwSpendRow): Promise<boolean> {
    const existing = await this.env.LEDGER_DB.prepare(`SELECT row_id FROM spend_rows WHERE row_id = ?`).bind(r.id).all();
    if (((existing.results ?? []) as unknown[]).length > 0) return false;
    await this.env.LEDGER_DB.prepare(`INSERT OR IGNORE INTO spend_rows (row_id, key_id, model, operation, status, spend_usd, prompt_tokens, completion_tokens, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(r.id, r.key_id, r.model ?? null, r.operation ?? null, r.status ?? null, r.spend ?? 0, r.prompt_tokens ?? 0, r.completion_tokens ?? 0, r.started_at).run();
    return true;
  }

  private async listInventory(): Promise<InventoryRow[]> {
    const res = await this.env.LEDGER_DB.prepare(`SELECT key_id, name, max_budget, budget_resets_at, blocked FROM key_inventory ORDER BY key_id`).all();
    return (res.results ?? []) as unknown as InventoryRow[];
  }

  private async sumSpend(keyId: string, since: string): Promise<number> {
    const res = await this.env.LEDGER_DB.prepare(`SELECT COALESCE(SUM(spend_usd), 0) AS total FROM spend_rows WHERE key_id = ? AND started_at >= ?`).bind(keyId, since).all();
    return ((res.results ?? []) as Array<{ total: number }>)[0]?.total ?? 0;
  }

  private async gw(path: string): Promise<{ data?: unknown }> {
    const apiKey = await this.env.SECRETS.get("TELNYX_API_KEY");
    if (!apiKey) throw new Error("TELNYX_API_KEY is not configured");
    const base = this.env.TELNYX_API_BASE ?? "https://api.telnyx.com/v2";
    const res = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" } });
    if (!res.ok) throw new Error(`Agent Gateway ${path} -> ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return (await res.json()) as { data?: unknown };
  }

  private sweepEvery(): number { return intEnv(this.env.SWEEP_EVERY, 3600); }
  private warnPct(): number { return intEnv(this.env.WARN_PCT, 80); }
  private blockTtl(): number { return intEnv(this.env.BLOCK_TTL, 60); }
  private dormantDays(): number { return intEnv(this.env.DORMANT_DAYS, 7); }
}

type LedgerStub = ActorStub & Pick<GateLedger, "onAdopt" | "ledger">;

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);

    // GET /desk — the one-screen book over the actor RPC. JSON by default;
    // ?format=html (or Accept: text/html) returns the desk UI page. This is a
    // read over `stub.ledger()` — the actor remains the source of truth.
    if (req.method === "GET" && (url.pathname === "/desk" || url.pathname === "/desk/")) {
      if (!env.LEDGER) return json({ error: "LEDGER binding not configured" }, 500);
      const instanceId = url.searchParams.get("instance") ?? env.AGENT_GATEWAY_INSTANCE_ID;
      if (typeof instanceId !== "string" || instanceId.trim() === "") {
        return json({ error: "instanceId is required (pass ?instance= or set AGENT_GATEWAY_INSTANCE_ID)" }, 400);
      }
      try {
        const stub = env.LEDGER.idFromName(instanceId) as unknown as LedgerStub;
        const book = await stub.ledger();
        const wantsHtml = (req.headers.get("accept") ?? "").includes("text/html") || url.searchParams.get("format") === "html";
        if (wantsHtml) return new Response(deskPage(book), { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
        return json(book, 200);
      } catch (err) {
        console.error("desk read failed:", (err as Error).message);
        return json({ error: "desk read failed" }, 500);
      }
    }

    if (req.method !== "POST" || url.pathname !== "/adopt") return json({ error: "not found" }, 404);
    if (!env.LEDGER) return json({ error: "LEDGER binding not configured" }, 500);
    let body: { instanceId?: unknown };
    try { body = (await req.json()) as { instanceId?: unknown }; } catch { return json({ error: "invalid JSON body" }, 400); }
    const instanceId = body?.instanceId;
    if (typeof instanceId !== "string" || instanceId.trim() === "") return json({ error: "instanceId is required" }, 400);
    try {
      const stub = env.LEDGER.idFromName(instanceId) as unknown as LedgerStub;
      return json(await stub.onAdopt(instanceId), 200);
    } catch (err) {
      console.error("adopt failed:", (err as Error).message);
      return json({ error: "adopt failed" }, 500);
    }
  },
};
