// The ReleaseCopilot actor: one instance per run conversation. The managed
// agent loop (from @telnyx/acp) does the research with its web_search and
// fetch_page tools; a custom tool hands it the repo's learned preferences;
// the post-run hook (rememberRun, deliberately overridden) validates the
// reply, writes the briefing to SQL, and stores the email draft — delivery
// itself stays an application action, gated on the user's approval.
import { ManagedAgent, type ManagedAgentSpec } from "@telnyx/acp/managed";
import { tool } from "ai";
import { z } from "zod";
import { INSTRUCTIONS } from "./instructions.ts";
import { MODELS, type AppEnv, type ResearchReport } from "./types.ts";
import { RELEASE_STATUS, emailSubjectOf, findingsFor, getRelease, replaceFindings, saveDraft, setReleaseStatus, upsertReleaseEmailSubject } from "./db.ts";
import { feedbackCountFor, recentFeedback } from "./db.ts";
import { readMemorySummary } from "./memory.ts";
import { buildEmailMarkdown, emailToDefault } from "./email.ts";

const spec: ManagedAgentSpec = {
  name: "release-readiness-copilot",
  model: MODELS.research,
  instructions: INSTRUCTIONS,
  // No freshness filter: releases can be older than a month.
  tools: [{ type: "web_search" }],
  limits: { steps: 30 },
  // No `memory` block: the agent keeps nothing between conversations; what it
  // knows about the repo's reviewers comes in through `release_preferences`.
};

/** Lets the custom tools reach the actor they run in (set right after construction). */
interface ActorHolder {
  actor?: ReleaseCopilot;
}

/** The run this conversation was created for, stored in the actor's state by beginRun. */
interface RunRef {
  runId: string;
  repo: string;
  tag: string;
}

// rememberRun (below) extends ManagedAgent's post-run hook, which @telnyx/acp's types mark private.
// Overriding it is deliberate; the @ts-expect-error stands for the extends clause.
// @ts-expect-error TS2415: overrides the private rememberRun.
export class ReleaseCopilot extends ManagedAgent<AppEnv> {
  private readonly agentEnv: AppEnv;

  constructor(ctx: ConstructorParameters<typeof ManagedAgent>[0], env: AppEnv) {
    const holder: ActorHolder = {};
    super(ctx, env, spec, { tools: preferenceTools(env, holder) });
    holder.actor = this;
    this.agentEnv = env;
  }

  /** Start a briefing run: store the run ref, mark the release running. The router calls receive() right after — it returns at once, and the research proceeds on the task queue. */
  async beginRun(run: { runId: string; repo: string; tag: string }): Promise<{ ok: boolean }> {
    await (this as any).setState({ runRef: run });
    await this.agentEnv.DB.prepare("UPDATE releases SET status = ?, updated_at = ? WHERE id = ?")
      .bind(RELEASE_STATUS.RUNNING, new Date().toISOString(), run.runId)
      .run();
    console.log(JSON.stringify({ run: "begun", runId: run.runId, repo: run.repo, tag: run.tag }));
    return { ok: true };
  }

  /**
   * The post-run hook: called after every finished run. Validates the reply,
   * writes the briefing, and stores the email draft. Delivery waits for the
   * user's approval (POST /runs/<id>/approve); this file never sends email.
   */
  async rememberRun(runId: string, before: number): Promise<void> {
    await (ManagedAgent.prototype as any).rememberRun.call(this, runId, before);
    const run = ((await (this as any).getState()) as { runRef?: RunRef })?.runRef;
    if (!run) return;
    const releaseId = run.runId;
    try {
      const msgs = (await (this as any).messages.all()) as { role: string; content: string }[];
      const reply = [...msgs].reverse().find((m) => m.role === "assistant" && m.content?.trim())?.content ?? "";
      const report = parseReport(reply);
      if (!report) {
        console.log(JSON.stringify({ run: "reply not parseable", runId, replyStart: reply.slice(0, 200) }));
        await setReleaseStatus(this.agentEnv, releaseId, RELEASE_STATUS.FAILED, {
          error: "the research agent's reply could not be parsed as a briefing (see function logs)",
        });
        return;
      }
      const rows = reportRows(report, new Date().toISOString());
      await upsertReleaseEmailSubject(this.agentEnv, releaseId, report.email_subject ?? emailSubjectOf(run.repo, run.tag));
      await setReleaseStatus(this.agentEnv, releaseId, RELEASE_STATUS.READY, {
        error: null,
        summary: report.summary,
        release_url: report.release_url || `https://github.com/${run.repo}/releases/tag/${run.tag}`,
        published_at: report.published_at || null,
      });
      await replaceFindings(this.agentEnv, releaseId, rows);
      const release = await getRelease(this.agentEnv, releaseId);
      const subject = release?.email_subject ?? emailSubjectOf(run.repo, run.tag);
      const bodyMd = buildEmailMarkdown(release!, await findingsFor(this.agentEnv, releaseId), await runUrl(this.agentEnv, releaseId));
      const to = await emailToDefault(this.agentEnv);
      await saveDraft(this.agentEnv, releaseId, to ?? "", subject, bodyMd);
      console.log(JSON.stringify({
        run: "ready", runId, release: releaseId,
        changes: rows.filter((r) => r.kind === "change").length,
        impacts: rows.filter((r) => r.kind === "impact").length,
        questions: rows.filter((r) => r.kind === "question").length,
        emailDraft: true,
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.log(JSON.stringify({ run: "post-run failed", runId, error: message }));
      await setReleaseStatus(this.agentEnv, releaseId, RELEASE_STATUS.FAILED, { error: message }).catch(() => {});
    }
  }
}

/** The function's public URL (PUBLIC_URL secret), empty when unknown. */
export async function publicUrlOf(env: AppEnv): Promise<string> {
  try {
    return (await env.SECRETS?.get("PUBLIC_URL")) ?? "";
  } catch {
    return "";
  }
}

async function runUrl(env: AppEnv, releaseId: string): Promise<string | undefined> {
  const base = await publicUrlOf(env);
  return base ? `${base.replace(/\/+$/, "")}/runs/${encodeURIComponent(releaseId)}` : undefined;
}

/** Turn the report into finding rows; drops entries without a usable source. */
function reportRows(report: ResearchReport, now: string) {
  const clean = (s: string | undefined) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, 4000) : undefined);
  const sourced = (r: { title?: unknown; source_url?: unknown }, kind: string) => {
    if (typeof r?.title !== "string" || !r.title.trim() || typeof r?.source_url !== "string" || !/^https?:\/\//.test(r.source_url)) {
      console.log(JSON.stringify({ report: "dropped entry", kind, reason: "missing title or source_url" }));
      return false;
    }
    return true;
  };
  const rows: Parameters<typeof replaceFindings>[2] = [];
  for (const c of report.changes ?? []) {
    if (!sourced(c, "change")) continue;
    rows.push({
      kind: "change",
      area: clean(c.area) || "Other",
      title: clean(c.title)!.slice(0, 500),
      detail: clean(c.detail) ?? null,
      severity: null,
      confidence: /^(confirmed|likely)$/i.test(String(c.confidence)) ? (c.confidence as string).toLowerCase() : "likely",
      source_url: c.source_url!,
      source_title: clean(c.source_title) ?? null,
      retrieved_at: now,
      sort: 0,
    });
  }
  for (const i of report.impacts ?? []) {
    if (!sourced(i, "impact")) continue;
    rows.push({
      kind: "impact",
      area: clean(i.area) || "Other",
      title: clean(i.title)!.slice(0, 500),
      detail: clean(i.detail) ?? null,
      severity: /high/i.test(String(i.severity)) ? "high" : /low/i.test(String(i.severity)) ? "low" : "medium",
      confidence: null,
      source_url: i.source_url!,
      source_title: clean(i.source_title) ?? null,
      retrieved_at: now,
      sort: 0,
    });
  }
  for (const q of report.questions ?? []) {
    if (typeof q?.question !== "string" || !q.question.trim() || typeof q?.source_url !== "string" || !/^https?:\/\//.test(q.source_url)) {
      console.log(JSON.stringify({ report: "dropped entry", kind: "question", reason: "missing question or source_url" }));
      continue;
    }
    rows.push({
      kind: "question",
      area: "Open questions",
      title: clean(q.question)!.slice(0, 500),
      detail: clean(q.why_it_matters) ?? null,
      severity: null,
      confidence: null,
      source_url: q.source_url!,
      source_title: clean(q.source_title) ?? null,
      retrieved_at: now,
      sort: 0,
    });
  }
  return rows.map((r, i) => ({ ...r, sort: i }));
}

/** Parse the agent's final reply into a ResearchReport (fence-tolerant). */
export function parseReport(reply: string): ResearchReport | undefined {
  let text = reply.trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced?.[1]) text = fenced[1].trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return undefined;
  try {
    const r = JSON.parse(text.slice(start, end + 1)) as ResearchReport;
    if (typeof r?.summary !== "string" || !r.summary.trim()) return undefined;
    for (const list of [r.changes, r.impacts, r.questions]) {
      if (!Array.isArray(list)) return undefined;
    }
    if (typeof r.repo !== "string" || typeof r.tag !== "string") return undefined;
    return r;
  } catch {
    return undefined;
  }
}

/** The preferences tool: the repo's learned feedback + memory summary. */
function preferenceTools(env: AppEnv, holder: ActorHolder) {
  return {
    release_preferences: tool({
      description:
        "This repository's review preferences, learned from feedback on earlier briefings: a memory summary (corrections, what to prioritize or skip) and recent feedback rows. Call once before researching; ignore it if it's empty. It doesn't count toward the research budget.",
      inputSchema: z.object({}),
      execute: async () => {
        const actor = holder.actor;
        const st = actor ? ((await (actor as any).getState()) as { runRef?: RunRef }) : undefined;
        const repo = st?.runRef?.repo;
        if (!repo) return { note: "no run context" };
        const telnyx = env.TELNYX as any;
        let memory: string | null = null;
        try {
          memory = await readMemorySummary(telnyx, repo, 60_000);
        } catch (err) {
          console.log(JSON.stringify({ tool: "release_preferences", memory: "failed", error: err instanceof Error ? err.message : String(err) }));
        }
        const [count, recent] = await Promise.all([
          feedbackCountFor(env, repo).catch(() => 0),
          recentFeedback(env, repo, 10).catch(() => []),
        ]);
        console.log(JSON.stringify({ tool: "release_preferences", repo, memory: memory ? "yes" : "none", feedback: count }));
        // The harness serializes tool output strictly: no undefined values.
        return {
          repo,
          ...(memory ? { memory_summary: memory } : {}),
          feedback_count: count,
          recent_feedback: recent.map((f) => ({
            release: f.tag,
            vote: f.vote,
            comment: f.comment ?? null,
            created_at: f.created_at,
          })),
        };
      },
    }),
  };
}
