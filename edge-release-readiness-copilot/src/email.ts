// Email: built by code from the stored briefing, sent only after the user
// approves. The model never composes or sends email — this file does, from
// the findings already in SQL, so what the reviewer read is what arrives.
import { marked } from "marked";
import type { AppEnv, FindingRow, ReleaseRow } from "./types.ts";

/** Markdown → an email-safe HTML document (inline styles; Gmail drops most <style> rules). */
export function renderEmailHtml(markdown: string, subject: string): string {
  const body = marked.parse(markdown, { async: false, gfm: true, breaks: true }) as string;
  const styled = body
    .replace(/<h2>/g, '<h2 style="font-size:18px;line-height:1.35;margin:28px 0 8px;color:#111827;border-top:1px solid #e5e7eb;padding-top:20px;">')
    .replace(/<h3>/g, '<h3 style="font-size:16px;margin:20px 0 6px;color:#111827;">')
    .replace(/<p>/g, '<p style="margin:0 0 10px;">')
    .replace(/<ul>/g, '<ul style="margin:0 0 12px;padding-left:22px;">')
    .replace(/<li>/g, '<li style="margin:0 0 6px;">')
    .replace(/<a href=/g, '<a style="color:#2563eb;text-decoration:none;" href=')
    .replace(/<code>/g, '<code style="font-family:SFMono-Regular,Menlo,Consolas,monospace;font-size:13px;background:#f3f4f6;padding:1px 4px;border-radius:4px;">')
    .replace(/<strong>/g, '<strong style="color:#111827;">');
  const title = escapeHtml(subject);
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head>
<body style="margin:0;padding:0;background:#f5f5f4;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f5f4;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:680px;background:#ffffff;border-radius:10px;">
<tr><td style="padding:28px 28px 8px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.6;color:#1f2937;">
${styled}
</td></tr>
<tr><td style="padding:14px 28px 22px;border-top:1px solid #f3f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:12px;line-height:20px;color:#9ca3af;">
Release Readiness Copilot · <a href="https://telnyx.com/products/edge-compute" style="color:#9ca3af;text-decoration:underline;">Telnyx Edge Compute</a>
</td></tr>
</table></td></tr></table>
</body></html>`;
}

import { esc } from "./esc.ts";

function escapeHtml(s: string): string {
  return esc(s);
}

/** The email body, assembled from the release record and its findings. */
export function buildEmailMarkdown(release: ReleaseRow, findings: FindingRow[], runUrl?: string): string {
  const changes = findings.filter((f) => f.kind === "change");
  const impacts = findings.filter((f) => f.kind === "impact");
  const questions = findings.filter((f) => f.kind === "question");
  const area = (f: FindingRow) => f.area || "Other";
  const areas = [...new Set(changes.map(area))];

  const lines: string[] = [
    `# ${release.repo} ${release.tag} — release briefing`,
    "",
    release.summary ?? "",
    "",
  ];
  lines.push("## What changed", "");
  if (!changes.length) lines.push("_No confirmed changes were found in this release._", "");
  for (const a of areas) {
    lines.push(`**${a}**`, "");
    for (const f of changes.filter((c) => area(c) === a)) {
      lines.push(`- **${f.title}** — ${f.detail ?? ""} (${f.confidence ?? "likely"}; [${f.source_title ?? "source"}](${f.source_url}))`);
    }
    lines.push("");
  }
  lines.push("## Check before upgrading", "");
  if (!impacts.length) lines.push("_No likely impacts identified — still skim the release notes for your own dependencies._", "");
  for (const f of impacts) {
    lines.push(`- **[${(f.severity ?? "medium").toUpperCase()}] ${f.title}** — ${f.detail ?? ""} ([${f.source_title ?? "source"}](${f.source_url}))`);
  }
  lines.push("", "## Open questions", "");
  if (!questions.length) lines.push("_None._", "");
  for (const f of questions) {
    lines.push(`- **${f.title}** — ${f.detail ?? ""} ([${f.source_title ?? "source"}](${f.source_url}))`);
  }
  lines.push("", "## Sources", "");
  const seen = new Set<string>();
  for (const f of findings) {
    if (seen.has(f.source_url)) continue;
    seen.add(f.source_url);
    lines.push(`- [${f.source_title ?? f.source_url}](${f.source_url}) — retrieved ${f.retrieved_at}`);
  }
  if (runUrl) lines.push("", `Reviewed this briefing? Rate changes and leave corrections in the app: ${runUrl}`);
  lines.push("", "_Sent after your review via the Release Readiness Copilot._");
  return lines.join("\n");
}

/** The default recipient: the EMAIL_TO secret, or the one the approver typed. */
export async function emailToDefault(env: AppEnv): Promise<string> {
  try {
    return (await env.SECRETS?.get("EMAIL_TO")) ?? "";
  } catch {
    return "";
  }
}

/** Load the email sender address (Telnyx secret), empty when missing. */
export async function emailFrom(env: AppEnv): Promise<string> {
  try {
    return (await env.SECRETS?.get("EMAIL_FROM")) ?? "";
  } catch {
    return "";
  }
}

/** Send the approved email. Throws on API failure; the caller decides what to tell the user. */
export async function sendEmail(env: AppEnv, p: { from: string; to: string; subject: string; bodyMd: string }): Promise<{ id: string | null; status: string | null }> {
  const telnyx = env.TELNYX as any;
  const res: any = await telnyx.post("/emails", {
    body: {
      from: p.from,
      to: [p.to],
      subject: p.subject,
      text_body: p.bodyMd,
      html_body: renderEmailHtml(p.bodyMd, p.subject),
    },
  });
  const data = res?.data ?? res;
  return { id: data?.id ?? null, status: data?.status ?? null };
}
