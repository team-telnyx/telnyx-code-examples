// The function's HTTP API and pages. Every route is handled here in-process;
// runs are dispatched to their own actor conversation (env.COPILOT).
//
//   GET  /                       anyone   start a run, recent runs
//   GET  /health                 anyone   liveness
//   POST /runs                   anyone   {repo, tag} → 202 {id, status}
//   GET  /runs                   anyone   JSON list of runs
//   GET  /runs/<id>              anyone   JSON briefing, or HTML page (Accept)
//   POST /runs/<id>/feedback     anyone   {finding_id?, vote, comment?, source?}
//   POST /runs/<id>/approve      anyone   {to?} → sends the email, once
//   POST /talk/tools/<name>      token    the voice assistant's tools
//
// Email and approval are application actions here: nothing in the agent can
// send email, and approve refuses to send twice.
import { env } from "@telnyx/edge-runtime";
import type { AppEnv, FindingRow, ReleaseRow } from "./types.ts";
import { countTalkToolUse, ensureSchema, feedbackForRelease, findingsFor, finding, getRelease, getEmail, insertFeedback, listReleases, markSent, setReleaseStatus, upsertRelease, actorIdFor, RELEASE_STATUS } from "./db.ts";
import { emailFrom, emailToDefault, sendEmail } from "./email.ts";
import { rememberFeedback } from "./memory.ts";
import { briefingFor, readSource, searchWeb, talkToken, TALK_LIMITS, TALK_TTL_S, verifyTalkToken } from "./talk.ts";
import { talkGreeting } from "./talk-instructions.ts";
import { homePage, newNonce, runPage } from "./ui.ts";

const E = () => env as unknown as AppEnv;

const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

/**
 * Accept "owner/name" — or a pasted GitHub URL / ssh remote — and return
 * "owner/name". The API is forgiving so a copy-pasted repo link works.
 */
export function normalizeRepo(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\/[^/]+\//i, "") // https://github.com/owner/name
    .replace(/^git@[^:]+:/i, "") //        git@github.com:owner/name
    .replace(/\.git$/i, "")
    .replace(/^\/+|\/+$/g, "");
}
const TAG_RE = /^[A-Za-z0-9._+-]{1,100}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

let schemaReady: Promise<void> | null = null;
const withSchema = (e: AppEnv): Promise<void> => (schemaReady ??= ensureSchema(e));

export async function route(req: Request): Promise<Response> {
  const e = E();
  const url = new URL(req.url);
  const path = url.pathname;
  const method = req.method;

  try {
    if (path === "/health") return Response.json({ ok: true, service: "release-readiness-copilot", now: new Date().toISOString() });

    if (path === "/" && method === "GET") {
      await withSchema(e);
      const runs = await listReleases(e, 25);
      return page(homePage({ nonce: newNonce(), runs }));
    }

    if (path === "/runs" && method === "POST") {
      await withSchema(e);
      const body = (await req.json().catch(() => ({}))) as { repo?: unknown; tag?: unknown };
      const repo = normalizeRepo(String(body.repo ?? ""));
      const tag = String(body.tag ?? "").trim();
      if (!REPO_RE.test(repo) || !TAG_RE.test(tag)) {
        return Response.json({ error: "repo must be 'owner/name' — pasting the full GitHub URL is fine, e.g. vitejs/vite and v8.4.0" }, { status: 400 });
      }
      const release = await upsertRelease(e, { repo, tag });
      const stuck = release.status === RELEASE_STATUS.FAILED || release.status === RELEASE_STATUS.QUEUED;
      if (release.existing && !stuck) {
        // Idempotent: one record per release, never duplicated, and the email
        // (if any) still waits for its own approval. A ready release returns
        // its briefing; a running one returns its status.
        return Response.json({ id: release.id, status: release.status, existing: true }, { status: 200 });
      }
      // Re-runs are allowed after a failure: the briefing is rewritten, not duplicated.
      // receive() admits the durable run and returns at once; the research
      // proceeds on the task queue and writes back from rememberRun.
      const stub = e.COPILOT.idFromName(actorIdFor(release.id));
      await stub.beginRun({ runId: release.id, repo, tag });
      await stub.receive(`RELEASE BRIEFING REQUEST\nrepo: ${repo}\ntag: ${tag}`);
      return Response.json({ id: release.id, status: RELEASE_STATUS.RUNNING }, { status: 202 });
    }

    if (path === "/runs" && method === "GET") {
      await withSchema(e);
      const runs = await listReleases(e, 50);
      return Response.json({ runs: runs.map(summarize) });
    }

    const runMatch = path.match(/^\/runs\/([^/]+)$/);
    if (runMatch && method === "GET") {
      await withSchema(e);
      const id = decodeURIComponent(runMatch[1]!);
      const release = await getRelease(e, id);
      if (!release) return Response.json({ error: "run not found" }, { status: 404 });
      const findings = await findingsFor(e, id);
      const wantsPage = (req.headers.get("accept") ?? "").includes("text/html");
      if (!wantsPage) return Response.json(briefingJson(release, findings, await getEmail(e, id), await feedbackForRelease(e, id, 20)));
      // The page needs the talk config: assistant id + a token minted for this release.
      const talk = await talkConfig(e, release, findings);
      const email = await getEmail(e, id);
      return page(
        runPage({
          nonce: newNonce(),
          data: { run: release, findings, email, feedback: await feedbackForRelease(e, id, 20), emailFromConfigured: !!(await emailFrom(e)), talk },
        }),
      );
    }

    // Run diagnostics: the actor's trace runs (model + tool calls per step);
    // `?trace=<runId>` returns one trace's full step log.
    const traceMatch = path.match(/^\/runs\/([^/]+)\/traces$/);
    if (traceMatch && method === "GET") {
      const id = decodeURIComponent(traceMatch[1]!);
      try {
        const stub = e.COPILOT.idFromName(actorIdFor(id)) as unknown as {
          traces(l?: number): Promise<{ runs: unknown[] }>;
          trace(runId: string): Promise<unknown>;
        };
        const traceId = url.searchParams.get("trace");
        if (traceId) return Response.json(await stub.trace(traceId));
        return Response.json(await stub.traces(10));
      } catch (err) {
        return Response.json({ runs: [], error: err instanceof Error ? err.message : String(err) });
      }
    }

    const fbMatch = path.match(/^\/runs\/([^/]+)\/feedback$/);
    if (fbMatch && method === "POST") {
      await withSchema(e);
      const id = decodeURIComponent(fbMatch[1]!);
      const release = await getRelease(e, id);
      if (!release) return Response.json({ error: "run not found" }, { status: 404 });
      return await recordFeedback(e, release, await req.json().catch(() => ({})), "web");
    }

    const approveMatch = path.match(/^\/runs\/([^/]+)\/approve$/);
    if (approveMatch && method === "POST") {
      await withSchema(e);
      return await approve(e, decodeURIComponent(approveMatch[1]!), await req.json().catch(() => ({})));
    }

    const toolMatch = path.match(/^\/talk\/tools\/([a-z_]+)$/);
    if (toolMatch && method === "POST") {
      await withSchema(e);
      return await talkTool(e, toolMatch[1]!, req);
    }

    return Response.json({ error: "not found" }, { status: 404 });
  } catch (err) {
    console.log(JSON.stringify({ router: "error", path, error: err instanceof Error ? err.message : String(err) }));
    return Response.json({ error: "something went wrong (see function logs)" }, { status: 500 });
  }
}

function page(html: string, nonce?: string): Response {
  const headers: Record<string, string> = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" };
  if (nonce) {
    headers["content-security-policy"] = [
      `script-src 'nonce-${nonce}' 'strict-dynamic' https: 'unsafe-inline'`,
      "object-src 'none'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
    ].join("; ");
  }
  return new Response(html, { headers });
}

function summarize(r: ReleaseRow) {
  return { id: r.id, repo: r.repo, tag: r.tag, status: r.status, updated_at: r.updated_at };
}

function briefingJson(release: ReleaseRow, findings: FindingRow[], email: Awaited<ReturnType<typeof getEmail>>, feedback: Awaited<ReturnType<typeof feedbackForRelease>>) {
  return {
    id: release.id,
    repo: release.repo,
    tag: release.tag,
    status: release.status,
    error: release.error ?? undefined,
    summary: release.summary ?? undefined,
    release_url: release.release_url ?? undefined,
    published_at: release.published_at ?? undefined,
    counts: {
      changes: findings.filter((f) => f.kind === "change").length,
      impacts: findings.filter((f) => f.kind === "impact").length,
      questions: findings.filter((f) => f.kind === "question").length,
    },
    changes: findings.filter((f) => f.kind === "change"),
    impacts: findings.filter((f) => f.kind === "impact"),
    questions: findings.filter((f) => f.kind === "question"),
    email: email ? { subject: email.subject, to: email.to_email, status: email.status, sent_at: email.sent_at ?? undefined } : null,
    feedback,
  };
}

async function talkConfig(e: AppEnv, release: ReleaseRow, findings: FindingRow[]) {
  const assistantId = await secret(e, "TALK_ASSISTANT_ID");
  const signingKey = await secret(e, "TALK_SIGNING_KEY");
  if (!assistantId || !signingKey || release.status !== RELEASE_STATUS.READY) return null;
  const token = await talkToken(signingKey, { r: release.id, e: Math.floor(Date.now() / 1000) + TALK_TTL_S });
  const greeting = talkGreeting(release.repo, release.tag, {
    changes: findings.filter((f) => f.kind === "change").length,
    impacts: findings.filter((f) => f.kind === "impact").length,
    questions: findings.filter((f) => f.kind === "question").length,
  });
  return { token, assistantId, greeting };
}

async function secret(e: AppEnv, name: string): Promise<string | undefined> {
  try {
    return (await e.SECRETS?.get(name)) || undefined;
  } catch {
    return undefined;
  }
}

async function recordFeedback(e: AppEnv, release: ReleaseRow, body: unknown, source: "web" | "voice"): Promise<Response> {
  const p = (body ?? {}) as { finding_id?: unknown; vote?: unknown; comment?: unknown };
  const vote = String(p.vote ?? "");
  if (!/^(up|down|correction)$/.test(vote)) return Response.json({ error: "vote must be up, down or correction" }, { status: 400 });
  const comment = typeof p.comment === "string" ? p.comment.trim().slice(0, 1000) : null;
  let findingTitle: string | null = null;
  if (p.finding_id !== undefined && p.finding_id !== null && p.finding_id !== "") {
    const f = await finding(e, String(p.finding_id));
    if (!f || f.release_id !== release.id) return Response.json({ error: "unknown finding" }, { status: 400 });
    findingTitle = f.title;
  }
  await insertFeedback(e, { release_id: release.id, finding_id: findingTitle ? String(p.finding_id) : null, vote, comment, source });
  let memory: string | undefined;
  try {
    const sourceId = await rememberFeedback(e.TELNYX as any, { repo: release.repo, tag: release.tag, findingId: findingTitle ? String(p.finding_id) : null, findingTitle, vote, comment });
    memory = sourceId ? "stored" : "skipped";
  } catch (err) {
    console.log(JSON.stringify({ feedback: "memory failed", error: err instanceof Error ? err.message : String(err) }));
    memory = "failed";
  }
  return Response.json({ ok: true, memory });
}

async function approve(e: AppEnv, releaseId: string, body: unknown): Promise<Response> {
  const release = await getRelease(e, releaseId);
  if (!release) return Response.json({ error: "run not found" }, { status: 404 });
  if (release.status !== RELEASE_STATUS.READY) return Response.json({ error: "the briefing is not ready yet" }, { status: 409 });
  const email = await getEmail(e, releaseId);
  if (!email) return Response.json({ error: "no email draft for this release" }, { status: 409 });
  if (email.status === "sent") return Response.json({ error: "this email was already sent" }, { status: 409 });
  const to = (String((body as { to?: unknown })?.to ?? "").trim() || email.to_email || (await emailToDefault(e))).trim();
  if (!to || !EMAIL_RE.test(to)) return Response.json({ error: "a recipient email address is required" }, { status: 400 });
  const from = await emailFrom(e);
  if (!from) return Response.json({ error: "the sender is not configured (set RELEASE_EMAIL_FROM and redeploy)" }, { status: 500 });
  const sent = await sendEmail(e, { from, to, subject: email.subject, bodyMd: email.body_md });
  await markSent(e, releaseId, sent.id);
  console.log(JSON.stringify({ approve: "sent", release: releaseId, to, messageId: sent.id, status: sent.status }));
  return Response.json({ ok: true, to, id: sent.id });
}

// ── the voice assistant's tools (served to the page, which answers them) ────

async function talkTool(e: AppEnv, name: string, req: Request): Promise<Response> {
  const body = (await req.json().catch(() => ({}))) as { t?: unknown; args?: unknown };
  const key = await secret(e, "TALK_SIGNING_KEY");
  if (!key) return Response.json({ error: "voice is not configured" }, { status: 500 });
  const claim = await verifyTalkToken(key, String(body.t ?? ""));
  if (!claim) return Response.json({ error: "invalid talk token" }, { status: 401 });
  const args = (body.args ?? {}) as Record<string, unknown>;
  const release = await getRelease(e, claim.r);
  if (!release) return Response.json({ error: "run not found" }, { status: 404 });

  switch (name) {
    case "get_run": {
      if (release.status !== RELEASE_STATUS.READY) return Response.json({ error: "the briefing is not ready" }, { status: 409 });
      return Response.json(briefingFor(release.repo, release.tag, release.summary, await findingsFor(e, release.id)));
    }
    case "show_finding":
      return Response.json({ ok: true });
    case "read_source": {
      const f = await finding(e, String(args.finding ?? ""));
      if (!f || f.release_id !== release.id) return Response.json({ error: "unknown finding" }, { status: 400 });
      if (!(await countTalkToolUse(e, release.id, "read_source", TALK_LIMITS.read_source))) return Response.json({ error: `the daily limit of ${TALK_LIMITS.read_source} source reads is reached; answer from what you know` }, { status: 429 });
      return Response.json(await readSource(e.TELNYX as any, f, typeof args.focus === "string" ? args.focus : undefined));
    }
    case "search_web": {
      const q = String(args.query ?? "").trim();
      if (!q) return Response.json({ error: "query required" }, { status: 400 });
      if (!(await countTalkToolUse(e, release.id, "search_web", TALK_LIMITS.search_web))) return Response.json({ error: `the daily limit of ${TALK_LIMITS.search_web} searches is reached; answer from what you know` }, { status: 429 });
      return Response.json(await searchWeb(e.TELNYX as any, q));
    }
    case "record_feedback":
      return await recordFeedback(e, release, args, "voice");
    case "log":
      console.log(JSON.stringify({ talk: "log", release: release.id, ...(args as object) }));
      return Response.json({ ok: true });
    default:
      return Response.json({ error: "unknown tool" }, { status: 404 });
  }
}
