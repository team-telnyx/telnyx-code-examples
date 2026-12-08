// Talking about a release: signed tokens, the server-side tools the voice
// page answers with, and the assistant's tool config.
//
// The page starts a WebRTC conversation with a Telnyx AI Assistant (created by
// `npm run deploy`). The assistant's tools are client-side: the page answers
// them, calling POST /talk/tools/<name> with the signed token, so the
// assistant itself holds no credential and the tools only ever answer for the
// run whose page is open.

import { b64url, fromB64url, hmac } from "./crypto.ts";
import { MODELS, type FindingRow, type TelnyxClient } from "./types.ts";

/** How long a talk token lives (30 days, like a session of use). */
export const TALK_TTL_S = 30 * 24 * 3600;

/** Daily (UTC) limits for the paid tools, per release. */
export const TALK_LIMITS = {
  search_web: 20,
  read_source: 15,
} as const;
export type TalkTool = keyof typeof TALK_LIMITS;

export interface TalkClaim {
  /** The release id ("<repo>@<tag>"). */
  r: string;
  /** Expiry, unix seconds. */
  e: number;
}

export async function talkToken(key: string, claim: TalkClaim): Promise<string> {
  const encoded = b64url(new TextEncoder().encode(JSON.stringify(claim)));
  return `${encoded}.${await hmac(key, `talk:${encoded}`)}`;
}

export async function verifyTalkToken(key: string, token: string, now = Date.now()): Promise<TalkClaim | undefined> {
  const [encoded, sig] = (token ?? "").split(".");
  if (!encoded || !sig || (await hmac(key, `talk:${encoded}`)) !== sig) return undefined;
  try {
    const c = JSON.parse(new TextDecoder().decode(fromB64url(encoded)));
    if (typeof c?.r !== "string" || typeof c?.e !== "number" || c.e < now / 1000) return undefined;
    return { r: c.r, e: c.e };
  } catch {
    return undefined;
  }
}

/** The agent library, loaded by the page (it resolves the library's React import). */
export const AGENT_LIB = "https://esm.sh/@telnyx/ai-agent-lib@0.7.0";

/** SIP-safe (printable ASCII) header values: dynamic variables reach the assistant as X- headers. */
export function headerValue(s: string, max = 400): string {
  return s
    .replace(/[–—]/g, "-")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/…/g, "...")
    .normalize("NFKD")
    .replace(/[^\x20-\x7E]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

// ── the briefing as the assistant sees it ────────────────────────────────────

export interface BriefFinding {
  id: string;
  kind: FindingRow["kind"];
  area: string | null;
  title: string;
  detail: string | null;
  severity: string | null;
  confidence: string | null;
  source: string;
  source_title: string | null;
}

export function briefingFor(repo: string, tag: string, summary: string | null, findings: FindingRow[]) {
  return {
    repo,
    tag,
    summary: summary ?? "",
    counts: {
      changes: findings.filter((f) => f.kind === "change").length,
      impacts: findings.filter((f) => f.kind === "impact").length,
      questions: findings.filter((f) => f.kind === "question").length,
    },
    changes: findings.filter((f) => f.kind === "change").map(findingBrief),
    impacts: findings.filter((f) => f.kind === "impact").map(findingBrief),
    questions: findings.filter((f) => f.kind === "question").map(findingBrief),
  };
}

function findingBrief(f: FindingRow): BriefFinding {
  return {
    id: f.id,
    kind: f.kind,
    area: f.area,
    title: f.title,
    detail: f.detail,
    severity: f.severity,
    confidence: f.confidence,
    source: f.source_url,
    source_title: f.source_title,
  };
}

// ── tools ────────────────────────────────────────────────────────────────────

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + "…" : "");

const SOURCE_NOTES_PROMPT = (finding: { title: string; source_url: string }, focus: string | undefined) => `You prepare notes for a voice assistant that is discussing one finding from a release briefing. The finding: ${finding.title}. Source page: ${finding.source_url}.

Below is the source page as Markdown. Write plain-text notes, at most 300 words, no headings and no Markdown:
- what it actually is (PR, issue, doc page or release note), in one or two sentences;
- the key facts, numbers and behavior changes it states;
- migration or upgrade guidance it gives, if any;
- limitations, caveats and open threads.
${focus ? `\nThe listener asked: "${focus}". Start with the answer from the page, or say that the page doesn't cover it.\n` : ""}
Use only what the page says. If the page isn't readable (an error page, a login wall), say so in one sentence instead.`;

/** read_source: fetch a finding's source page and condense it into notes to talk from. */
export async function readSource(telnyx: TelnyxClient, f: FindingRow, focus?: string) {
  const res: any = await telnyx.post("/web_search/contents", { body: { urls: [f.source_url], formats: ["markdown", "metadata"] } });
  const page = res?.data?.results?.[0];
  const text: string = page?.markdown ?? "";
  if (!text.trim()) return { finding: f.id, source: f.source_title ?? f.source_url, note: "The source page couldn't be read (it may block readers)." };
  const answer: any = await telnyx.post("/ai/chat/completions", {
    body: {
      model: MODELS.summarizer,
      temperature: 0.2,
      max_tokens: 800,
      reasoning_effort: "none",
      messages: [{ role: "user", content: `${SOURCE_NOTES_PROMPT({ title: f.title, source_url: f.source_url }, focus)}\n\n---\n\n${clip(text, 40_000)}` }],
    },
  });
  const notes = String(answer?.choices?.[0]?.message?.content ?? "").trim();
  return {
    finding: f.id,
    source: f.source_title ?? f.source_url,
    ...(page?.title ? { title: page.title } : {}),
    notes: notes || "No notes: the model returned nothing.",
  };
}

/** search_web: a few results with excerpts, for questions the briefing doesn't answer. */
export async function searchWeb(telnyx: TelnyxClient, query: string) {
  const res: any = await telnyx.post("/web_search", { body: { query: clip(query, 300), count: 5 } });
  const all = [...(res?.data?.results?.web ?? []), ...(res?.data?.results?.news ?? [])].slice(0, 6);
  const results = all.map((r: any) => {
    let source = "";
    try {
      source = new URL(r.url).hostname.replace(/^www\./, "");
    } catch {}
    const excerpt = typeof r.description === "string" && r.description ? r.description : (Array.isArray(r.snippets) ? r.snippets.join(" ") : "");
    return { title: String(r.title ?? ""), source, url: r.url, excerpt: clip(excerpt, 500) };
  });
  return { results };
}
