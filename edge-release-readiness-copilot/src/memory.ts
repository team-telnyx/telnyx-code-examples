// Agent Memory helpers: durable, natural-language feedback per repository.
// Feedback sentences are ingested into a memory namespace (one profile per
// repo) and the summary is read by the research agent on later runs, so what
// a reviewer corrects today shapes the next briefing for that repo.
import type { TelnyxClient } from "./types.ts";

export const MEMORY_NAMESPACE = "release-readiness";

/** One memory profile per repository, so vitejs/vite feedback never colors another repo. */
export function memoryProfile(repo: string): string {
  return "repo-" + repo.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
}

const memoryBase = (profile: string) => `/ai/memory/namespaces/${MEMORY_NAMESPACE}/profiles/${encodeURIComponent(profile)}`;

/**
 * Write (or rewrite in place) the memory for one feedback item; returns the
 * memory source id. The session id is stable per finding+vote, so changing a
 * vote rewrites the same memory instead of piling up.
 */
export async function rememberFeedback(
  telnyx: TelnyxClient,
  p: { repo: string; tag: string; findingId?: string | null; findingTitle?: string | null; vote: string; comment?: string | null },
): Promise<string | undefined> {
  const sentence = feedbackSentence(p);
  if (!sentence) return undefined;
  const session = `rl-${memoryProfile(p.repo)}-${(p.findingId ?? "general").replace(/[^a-zA-Z0-9-]/g, "_")}-${p.vote}`;
  const res: any = await telnyx.post(`${memoryBase(memoryProfile(p.repo))}/ingest`, {
    query: { session_id: session },
    body: { messages: [{ role: "user", content: sentence }] },
  });
  return res?.data?.source_id ?? res?.source_id;
}

export function feedbackSentence(p: { repo: string; tag: string; findingId?: string | null; findingTitle?: string | null; vote: string; comment?: string | null }): string {
  const item = p.findingTitle ? `"${p.findingTitle}"` : "the briefing";
  const what = p.comment ? ` ${p.comment.trim()}` : "";
  const where = `Release feedback (${p.repo} ${p.tag}):`;
  switch (p.vote) {
    case "up":
      return `${where} ${item} matters to me${what ? ` — ${p.comment!.trim()}` : ""}. Keep covering this area in the same detail.`;
    case "down":
      return `${where} ${item} is not relevant to me${what ? ` — ${p.comment!.trim()}` : " skip findings like it"}. Deprioritize similar findings in future briefings.`;
    case "correction":
      return `${where} correction to ${item}:${what || " see the comment"}. Treat the corrected version as what the sources actually say.`;
    default:
      return "";
  }
}

/**
 * The memory summary for a repo, refreshed on demand. A repo with no memory
 * answers fast (no refresh-poll); a refresh in flight is polled briefly.
 */
export async function readMemorySummary(telnyx: TelnyxClient, repo: string, waitMs = 45_000): Promise<string | null> {
  const url = `${memoryBase(memoryProfile(repo))}/summary`;
  const first: any = await telnyx.get(url, { query: { refresh: "true" } }).catch(() => null);
  const text = first?.data?.text ?? first?.text;
  if (!text) return null;
  if (!first?.data?.is_stale && !first?.is_stale) return text;
  const until = Date.now() + waitMs;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 5_000));
    const r: any = await telnyx.get(url).catch(() => null);
    const t = r?.data?.text ?? r?.text;
    if (t && !r?.data?.is_stale && !r?.is_stale) return t;
  }
  return text;
}
