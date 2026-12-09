// SQL helpers for the Release Readiness Copilot.
// All records live in one Telnyx SQL database bound as env.DB (SQLite dialect):
// releases (one per repo+tag — the unique index is what keeps repeat runs from
// duplicating records), findings with their sources, feedback, the email
// audit trail, and voice tool usage counts.
import type { AppEnv, FindingRow, FeedbackRow, ReleaseRow } from "./types.ts";

export const RELEASE_STATUS = {
  QUEUED: "queued",
  RUNNING: "running",
  READY: "ready",
  FAILED: "failed",
} as const;

/**
 * URL-safe unique id for a release (the SQL key, the URL slug and — via
 * actorIdFor — the actor name). Only [a-z0-9._-], no "/" or "@", so it can be
 * used in a path segment and as an actor id. The hash keeps distinct
 * repo/tag pairs distinct even when sanitized the same (e.g. a/b vs a-b).
 */
export function releaseId(repo: string, tag: string): string {
  const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return `${clean(repo)}__${clean(tag)}-${fnv1a(repo.toLowerCase() + "@" + tag.toLowerCase())}`;
}

/** Actor name for a release id: strictly [a-z0-9-], as the platform requires. */
export function actorIdFor(release: string): string {
  return "run-" + release.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36).padStart(7, "0");
}

/** Fallback email subject when the research agent doesn't give one. */
export function emailSubjectOf(repo: string, tag: string): string {
  return `${repo} ${tag} — release briefing`;
}

export async function ensureSchema(env: AppEnv): Promise<void> {
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS releases (
      id           TEXT PRIMARY KEY,
      repo         TEXT NOT NULL,
      tag          TEXT NOT NULL,
      release_url  TEXT,
      published_at TEXT,
      status       TEXT NOT NULL DEFAULT 'queued',
      error        TEXT,
      summary      TEXT,
      email_subject TEXT,
      created_at   TEXT NOT NULL,
      updated_at   TEXT NOT NULL
    )`,
  ).run();
  await env.DB.prepare("CREATE UNIQUE INDEX IF NOT EXISTS releases_repo_tag ON releases(repo, tag)").run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS findings (
      id           TEXT PRIMARY KEY,
      release_id   TEXT NOT NULL,
      kind         TEXT NOT NULL,
      area         TEXT,
      title        TEXT NOT NULL,
      detail       TEXT,
      severity     TEXT,
      confidence   TEXT,
      source_url   TEXT NOT NULL,
      source_title TEXT,
      retrieved_at TEXT NOT NULL,
      sort         INTEGER NOT NULL DEFAULT 0
    )`,
  ).run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS findings_release ON findings(release_id, kind, sort)").run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS feedback (
      id          TEXT PRIMARY KEY,
      release_id  TEXT NOT NULL,
      finding_id  TEXT,
      vote        TEXT NOT NULL,
      comment     TEXT,
      source      TEXT,
      created_at  TEXT NOT NULL
    )`,
  ).run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS feedback_release ON feedback(release_id, created_at)").run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS emails (
      release_id TEXT PRIMARY KEY,
      to_email   TEXT NOT NULL,
      subject    TEXT NOT NULL,
      body_md    TEXT NOT NULL,
      status     TEXT NOT NULL DEFAULT 'draft',
      sent_at    TEXT,
      message_id TEXT
    )`,
  ).run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS talk_usage (
      release_id TEXT NOT NULL,
      day        TEXT NOT NULL,
      tool       TEXT NOT NULL,
      uses       INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (release_id, day, tool)
    )`,
  ).run();
}

export async function upsertRelease(env: AppEnv, row: { repo: string; tag: string }): Promise<ReleaseRow & { existing: boolean }> {
  const id = releaseId(row.repo, row.tag);
  const now = new Date().toISOString();
  const select = () => env.DB.prepare("SELECT * FROM releases WHERE id = ?").bind(id).all<ReleaseRow>();
  // Fresh inserts (a release never seen before) must be distinguished from
  // re-POSTs of an existing one: only the former dispatches the agent.
  let release = (await select()).results[0];
  const existing = !!release;
  if (!release) {
    await env.DB.prepare(
      `INSERT INTO releases (id, repo, tag, status, created_at, updated_at)
       VALUES (?, ?, ?, 'queued', ?, ?)
       ON CONFLICT (id) DO NOTHING`,
    )
      .bind(id, row.repo, row.tag, now, now)
      .run();
    release = (await select()).results[0];
  }
  if (!release) throw new Error("release row vanished right after insert");
  return { ...release, existing };
}

export async function getRelease(env: AppEnv, releaseId: string): Promise<ReleaseRow | undefined> {
  const got = await env.DB.prepare("SELECT * FROM releases WHERE id = ?").bind(releaseId).all<ReleaseRow>();
  return got.results[0];
}

export async function listReleases(env: AppEnv, limit = 25): Promise<ReleaseRow[]> {
  const got = await env.DB.prepare("SELECT * FROM releases ORDER BY updated_at DESC LIMIT ?").bind(limit).all<ReleaseRow>();
  return got.results;
}

export async function setReleaseStatus(
  env: AppEnv,
  releaseId: string,
  status: string,
  patch: { error?: string | null; summary?: string | null; release_url?: string | null; published_at?: string | null; email_subject?: string | null } = {},
): Promise<void> {
  const now = new Date().toISOString();
  // Only fields present in the patch are written, so a success can clear the
  // error (error: null) while a plain status change leaves it untouched.
  const sets = ["status = ?", "updated_at = ?"];
  const binds: unknown[] = [status, now];
  const columns: Array<[string, unknown]> = [
    ["error", patch.error],
    ["summary", patch.summary],
    ["release_url", patch.release_url],
    ["published_at", patch.published_at],
    ["email_subject", patch.email_subject],
  ];
  for (const [col, value] of columns) {
    if (value !== undefined) {
      sets.push(`${col} = ?`);
      binds.push(value);
    }
  }
  binds.push(releaseId);
  await env.DB.prepare(`UPDATE releases SET ${sets.join(", ")} WHERE id = ?`).bind(...binds).run();
}

/** Set (or add) the email subject chosen by the research agent. */
export async function upsertReleaseEmailSubject(env: AppEnv, releaseId: string, subject: string): Promise<void> {
  await env.DB.prepare("UPDATE releases SET email_subject = ?, updated_at = ? WHERE id = ?").bind(subject, new Date().toISOString(), releaseId).run();
}

/** Replace all findings for a release (a re-run rewrites the record; nothing is duplicated). */
export async function replaceFindings(env: AppEnv, releaseId: string, rows: Omit<FindingRow, "id" | "release_id">[]): Promise<void> {
  await env.DB.prepare("DELETE FROM findings WHERE release_id = ?").bind(releaseId).run();
  for (const [i, r] of rows.entries()) {
    await env.DB.prepare(
      `INSERT INTO findings (id, release_id, kind, area, title, detail, severity, confidence, source_url, source_title, retrieved_at, sort)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(`${releaseId}#${i + 1}`, releaseId, r.kind, r.area, r.title, r.detail, r.severity, r.confidence, r.source_url, r.source_title, r.retrieved_at, i).run();
  }
}

export async function findingsFor(env: AppEnv, releaseId: string): Promise<FindingRow[]> {
  const got = await env.DB.prepare("SELECT * FROM findings WHERE release_id = ? ORDER BY kind, sort").bind(releaseId).all<FindingRow>();
  return got.results;
}

export async function finding(env: AppEnv, id: string): Promise<FindingRow | undefined> {
  const got = await env.DB.prepare("SELECT * FROM findings WHERE id = ?").bind(id).all<FindingRow>();
  return got.results[0];
}

export async function insertFeedback(env: AppEnv, row: { release_id: string; finding_id?: string | null; vote: string; comment?: string | null; source?: string | null }): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO feedback (id, release_id, finding_id, vote, comment, source, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(crypto.randomUUID(), row.release_id, row.finding_id ?? null, row.vote, row.comment ?? null, row.source ?? null, new Date().toISOString()).run();
}

export async function recentFeedback(env: AppEnv, repo: string, limit = 10): Promise<(FeedbackRow & { repo: string; tag: string })[]> {
  const got = await env.DB.prepare(
    `SELECT f.*, r.repo, r.tag FROM feedback f JOIN releases r ON r.id = f.release_id
     WHERE r.repo = ? ORDER BY f.created_at DESC LIMIT ?`,
  ).bind(repo, limit).all<FeedbackRow & { repo: string; tag: string }>();
  return got.results;
}

export async function feedbackForRelease(env: AppEnv, releaseId: string, limit = 20): Promise<FeedbackRow[]> {
  const got = await env.DB.prepare("SELECT * FROM feedback WHERE release_id = ? ORDER BY created_at DESC LIMIT ?").bind(releaseId, limit).all<FeedbackRow>();
  return got.results;
}

export async function feedbackCountFor(env: AppEnv, repo: string): Promise<number> {
  const got = await env.DB.prepare("SELECT COUNT(*) AS n FROM feedback f JOIN releases r ON r.id = f.release_id WHERE r.repo = ?").bind(repo).all<{ n: number }>();
  return got.results[0]?.n ?? 0;
}

export async function getEmail(env: AppEnv, releaseId: string) {
  const got = await env.DB.prepare("SELECT * FROM emails WHERE release_id = ?").bind(releaseId).all<{ release_id: string; to_email: string; subject: string; body_md: string; status: string; sent_at: string | null; message_id: string | null }>();
  return got.results[0];
}

export async function saveDraft(env: AppEnv, releaseId: string, to: string, subject: string, bodyMd: string): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO emails (release_id, to_email, subject, body_md, status) VALUES (?, ?, ?, ?, 'draft')
     ON CONFLICT (release_id) DO UPDATE SET to_email = excluded.to_email, subject = excluded.subject, body_md = excluded.body_md, status = 'draft', sent_at = NULL, message_id = NULL`,
  ).bind(releaseId, to, subject, bodyMd).run();
}

export async function markSent(env: AppEnv, releaseId: string, messageId: string | null): Promise<void> {
  await env.DB.prepare("UPDATE emails SET status = 'sent', sent_at = ?, message_id = ? WHERE release_id = ?").bind(new Date().toISOString(), messageId, releaseId).run();
}

export async function countTalkToolUse(env: AppEnv, releaseId: string, tool: string, limit: number): Promise<boolean> {
  const day = new Date().toISOString().slice(0, 10);
  const got = await env.DB.prepare("SELECT uses FROM talk_usage WHERE release_id = ? AND day = ? AND tool = ?").bind(releaseId, day, tool).all<{ uses: number }>();
  const used = got.results[0]?.uses ?? 0;
  if (used >= limit) return false;
  await env.DB.prepare(
    `INSERT INTO talk_usage (release_id, day, tool, uses) VALUES (?, ?, ?, 1)
     ON CONFLICT (release_id, day, tool) DO UPDATE SET uses = uses + 1`,
  ).bind(releaseId, day, tool).run();
  return true;
}
