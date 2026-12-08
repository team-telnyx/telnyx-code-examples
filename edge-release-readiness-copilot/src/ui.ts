// The web UI: server-rendered pages with a small inline script each.
//   /          — start a run (repo + tag) and see recent runs
//   /runs/<id> — the briefing: summary, changes by area, upgrade checks,
//                open questions, sources, feedback, the email panel, and the
//                WebRTC voice dock for follow-up questions.
// Every factual claim on the page links to its source, with the time it was
// retrieved; the email is never sent until the user approves it here.

import { esc } from "./esc.ts";
import { b64url } from "./crypto.ts";
import { AGENT_LIB, briefingFor } from "./talk.ts";
import type { EmailRow, FeedbackRow, FindingRow, ReleaseRow } from "./types.ts";

interface PageMeta {
  nonce: string;
  title: string;
  body: string;
  script: string;
  status?: string; // <meta name="robots" noindex>? keep simple
}

function layout(p: PageMeta): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(p.title)}</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { margin:0; font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif; color:#1f2937; background:#f6f7f9; }
  header { background:#111827; color:#fff; padding:14px 20px; display:flex; align-items:center; gap:10px; }
  header a { color:#fff; text-decoration:none; font-weight:700; }
  header .sub { color:#9ca3af; font-size:12px; }
  main { max-width:880px; margin:0 auto; padding:24px 16px 120px; }
  .card { background:#fff; border:1px solid #e5e7eb; border-radius:12px; padding:20px; margin-bottom:18px; }
  h1 { font-size:22px; margin:0 0 6px; }
  h2 { font-size:17px; margin:0 0 12px; color:#111827; }
  h3 { font-size:14px; margin:18px 0 6px; color:#374151; text-transform:uppercase; letter-spacing:.04em; }
  .muted { color:#6b7280; font-size:13px; }
  .pill { display:inline-block; padding:2px 10px; border-radius:999px; font-size:12px; font-weight:600; }
  .pill.queued { background:#f3f4f6; color:#4b5563; }
  .pill.running { background:#dbeafe; color:#1d4ed8; }
  .pill.ready { background:#dcfce7; color:#15803d; }
  .pill.failed { background:#fee2e2; color:#b91c1c; }
  .pill.high { background:#fee2e2; color:#b91c1c; }
  .pill.medium { background:#fef9c3; color:#a16207; }
  .pill.low { background:#e0f2fe; color:#0369a1; }
  .pill.confirmed { background:#dcfce7; color:#15803d; }
  .pill.likely { background:#fef9c3; color:#a16207; }
  .finding { border:1px solid #f0f1f3; border-left:3px solid #e5e7eb; border-radius:8px; padding:12px 14px; margin:10px 0; background:#fcfcfd; }
  .finding.highlight { border-left-color:#2563eb; box-shadow:0 0 0 3px #dbeafe; }
  .finding .title { font-weight:600; color:#111827; }
  .finding .meta { font-size:12px; color:#6b7280; margin-top:2px; }
  .finding .src { font-size:12px; margin-top:6px; }
  .finding .fb { margin-top:8px; display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
  button { font:inherit; cursor:pointer; border-radius:8px; border:1px solid #d1d5db; background:#fff; padding:6px 12px; }
  button:hover { background:#f3f4f6; }
  button.primary { background:#2563eb; border-color:#2563eb; color:#fff; font-weight:600; }
  button.primary:hover { background:#1d4ed8; }
  button.ghost { border-color:transparent; background:transparent; }
  input, textarea { font:inherit; padding:8px 10px; border:1px solid #d1d5db; border-radius:8px; width:100%; }
  label { font-size:13px; font-weight:600; color:#374151; display:block; margin:10px 0 4px; }
  table { border-collapse:collapse; width:100%; }
  td, th { padding:8px 6px; border-bottom:1px solid #f0f1f3; text-align:left; font-size:14px; }
  a { color:#2563eb; }
  /* voice dock */
  #dock { position:fixed; right:16px; bottom:16px; width:270px; background:#fff; border:1px solid #e5e7eb; border-radius:14px; box-shadow:0 8px 30px rgba(17,24,39,.14); padding:12px; }
  #dock .row { display:flex; gap:8px; margin-top:8px; }
  #dock .orb { width:38px; height:38px; border-radius:50%; background:radial-gradient(circle at 35% 35%, #93c5fd, #2563eb); margin-right:10px; flex:none; }
  #dock[data-s="speaking"] .orb { animation: pulse .9s ease-in-out infinite; }
  #dock[data-s="connecting"] .orb { animation: pulse 1.4s ease-in-out infinite; }
  @keyframes pulse { 0%,100% { transform:scale(1); opacity:.9; } 50% { transform:scale(1.12); opacity:1; } }
  #dock .st { font-size:12px; color:#374151; font-weight:600; }
  #dock .dt { font-size:11px; color:#6b7280; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  #dock button { padding:5px 10px; font-size:12px; }
  #cited { display:none; margin-top:8px; font-size:11px; color:#1d4ed8; background:#eff6ff; border-radius:6px; padding:5px 8px; }
  #toast { position:fixed; left:50%; transform:translateX(-50%); bottom:18px; background:#111827; color:#fff; padding:8px 14px; border-radius:999px; font-size:13px; opacity:0; transition:opacity .2s; pointer-events:none; }
  #toast.on { opacity:1; }
  .cite-chip { display:inline-block; font-size:11px; color:#1d4ed8; background:#eff6ff; border-radius:6px; padding:3px 8px; margin-left:8px; }
</style>
</head>
<body>
<header><a href="/">Release Readiness Copilot</a><span class="sub">· on Telnyx Edge Compute</span></header>
${p.body}
<div id="toast"></div>
<script nonce="${p.nonce}">${p.script}</script>
</body>
</html>`;
}

/** A random per-request nonce for the page's inline script. */
export function newNonce(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(18)));
}

function toast() {
  return `const toast=(m)=>{const t=document.getElementById("toast");t.textContent=m;t.classList.add("on");clearTimeout(toast.t);toast.t=setTimeout(()=>t.classList.remove("on"),2600)};`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Home page

export function homePage(opts: { nonce: string; runs: ReleaseRow[] }): string {
  const rows = opts.runs
    .map(
      (r) => `<tr>
      <td><a href="/runs/${encodeURIComponent(r.id)}">${esc(r.repo)} <code>${esc(r.tag)}</code></a></td>
      <td><span class="pill ${esc(r.status)}">${esc(r.status)}</span></td>
      <td class="muted">${esc(r.updated_at.slice(0, 16).replace("T", " "))} UTC</td>
    </tr>`,
    )
    .join("\n");
  const body = `
<main>
  <div class="card">
    <h1>Brief me on a release</h1>
    <p class="muted">Enter an open-source repository and a release tag. The copilot researches the release notes, PRs and docs on Telnyx Web Search, and returns an evidence-backed briefing — every claim linked to its source. Email stays a draft until you approve it.</p>
    <form id="form">
      <label for="repo">GitHub repository</label>
      <input id="repo" name="repo" placeholder="vitejs/vite — or paste the GitHub URL" autocomplete="off" required>
      <label for="tag">Release tag</label>
      <input id="tag" name="tag" placeholder="v8.4.0" autocomplete="off" required>
      <div style="margin-top:14px"><button class="primary" type="submit">Research release</button></div>
    </form>
  </div>
  <div class="card">
    <h2>Recent runs</h2>
    <table><tr><th>Release</th><th>Status</th><th>Updated</th></tr>${rows || '<tr><td colspan="3" class="muted">No runs yet.</td></tr>'}</table>
  </div>
</main>`;
  const script = `${toast()}
document.getElementById("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const repo = document.getElementById("repo").value.trim()
    .replace(/^https?:\\/\\/[^/]+\\//i, "").replace(/^git@[^:]+:/i, "").replace(/\\.git$/i, "").replace(/^\\/+|\\/+$/g, "");
  const tag = document.getElementById("tag").value.trim();
  const btn = e.target.querySelector("button"); btn.disabled = true; btn.textContent = "Starting…";
  try {
    const r = await fetch("/runs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ repo, tag }) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "could not start the run");
    location.href = "/runs/" + encodeURIComponent(d.id);
  } catch (err) { toast(String(err.message || err)); btn.disabled = false; btn.textContent = "Research release"; }
});`;
  return layout({ nonce: opts.nonce, title: "Release Readiness Copilot", body, script });
}

// ─────────────────────────────────────────────────────────────────────────────
// Run page

export interface RunPageData {
  run: ReleaseRow;
  findings: FindingRow[];
  email: EmailRow | null;
  feedback: FeedbackRow[];
  emailFromConfigured: boolean;
  talk: { token: string; assistantId: string; greeting: string } | null;
}

export function runPage(opts: { nonce: string; data: RunPageData }): string {
  const { run, findings, email, feedback } = opts.data;
  const changes = findings.filter((f) => f.kind === "change");
  const impacts = findings.filter((f) => f.kind === "impact");
  const questions = findings.filter((f) => f.kind === "question");
  const areas = [...new Set(changes.map((f) => f.area || "Other"))];

  const statusNote: Record<string, string> = {
    queued: "Queued — the research agent is about to start.",
    running: "Researching… the agent is reading release notes, PRs and docs (up to a few minutes). This page refreshes automatically.",
    ready: "Briefing ready. Review it, rate findings, then approve the email below.",
    failed: "The run failed. See the error below and try again from the home page.",
  };

  const changesHtml = areas
    .map((a) => {
      const items = changes
        .filter((f) => (f.area || "Other") === a)
        .map((f) => findingCard(f))
        .join("\n");
      return `<h3>${esc(a)}</h3>${items}`;
    })
    .join("\n");

  const emailHtml = email
    ? `<div class="card" id="email-panel">
        <h2>Email</h2>
        <p class="muted">Draft stored for this release. Nothing is sent until you approve it here; approving sends it once and records the message id.</p>
        <p><strong>${esc(email.subject)}</strong></p>
        <p class="muted">To: <code id="email-to">${esc(email.to_email) || "(set RELEASE_EMAIL_TO or type one)"}</code></p>
        ${
          email.status === "sent"
            ? `<p class="pill ready">Sent ${esc(email.sent_at?.slice(0, 16).replace("T", " ") ?? "")} UTC · message id <code>${esc(email.message_id ?? "")}</code></p>`
            : `<label for="approve-to">Send to</label><input id="approve-to" placeholder="${esc(email.to_email || "you@example.com")}">
               <div style="margin-top:10px"><button class="primary" id="approve">Approve & send</button></div>`
        }
      </div>`
    : "";

  const feedbackHtml = `
  <div class="card">
    <h2>Feedback on this release</h2>
    <p class="muted">Ratings and corrections are stored in Telnyx SQL and summarized into Agent Memory per repo — later briefings read them back.</p>
    RECENT_FEEDBACK_ROWS
  </div>`;

  const voiceHtml = opts.data.talk
    ? `<div id="dock" data-s="idle">
        <div style="display:flex;align-items:center"><div class="orb"></div>
        <div><div class="st" id="voice-st">Voice</div><div class="dt" id="voice-dt">${esc(run.repo)} ${esc(run.tag)}</div></div></div>
        <div class="row">
          <button id="voice-go">Start</button>
          <button id="voice-mute" hidden>Mute</button>
          <button id="voice-end" hidden>End</button>
        </div>
        <div id="cited"></div>
        <audio id="voice-audio" autoplay></audio>
      </div>`
    : "";

  const body = `
<main>
  <div class="card">
    <h1>${esc(run.repo)} <code>${esc(run.tag)}</code> <span class="pill ${esc(run.status)}">${esc(run.status)}</span></h1>
    <p class="muted">${run.release_url ? `Release: <a href="${esc(run.release_url)}">${esc(run.release_url)}</a> · ` : ""}${run.published_at ? `published ${esc(run.published_at)} · ` : ""}run ${esc(run.created_at.slice(0, 16).replace("T", " "))} UTC</p>
    ${run.error ? `<p style="color:#b91c1c">${esc(run.error)}</p>` : `<p class="muted">${esc(statusNote[run.status] ?? "")}</p>`}
    ${run.summary ? `<p>${esc(run.summary)}</p>` : ""}
  </div>
  ${changes.length ? `<div class="card"><h2>Confirmed changes</h2><p class="muted">From the release notes and the PRs behind them.</p>${changesHtml}</div>` : ""}
  ${impacts.length ? `<div class="card"><h2>Likely impact — check before upgrading</h2>${impacts.map(findingCard).join("\n")}</div>` : ""}
  ${questions.length ? `<div class="card"><h2>Open questions</h2>${questions.map(findingCard).join("\n")}</div>` : ""}
  ${!findings.length && run.status === "ready" ? `<div class="card"><p class="muted">The research agent returned no findings for this tag.</p></div>` : ""}
  ${feedbackHtml}
  ${emailHtml}
  ${voiceHtml}
</main>`;

  const script = buildRunScript();
  const titles = new Map(findings.map((f) => [f.id, f.title] as const));
  const brief = briefingFor(run.repo, run.tag, run.summary, findings);
  const data = {
    run: run.id,
    status: run.status,
    lib: AGENT_LIB,
    brief: { ...brief, all: [...brief.changes, ...brief.impacts, ...brief.questions] },
    talk: opts.data.talk,
  };
  const dataJson = JSON.stringify(data).replace(/</g, "\\u003c");
  const feedbackRows = feedback
    .map(
      (f) =>
        `<tr><td class="muted">${esc(titles.get(f.finding_id ?? "") ?? (f.finding_id ? f.finding_id : "general"))}</td><td>${esc(f.vote)}</td><td>${esc(f.comment ?? "")}</td><td class="muted">${esc(f.created_at.slice(0, 16).replace("T", " "))}</td></tr>`,
    )
    .join("");
  return layout({
    nonce: opts.nonce,
    title: `${run.repo} ${run.tag} — briefing`,
    body: body
      .replace(
        "RECENT_FEEDBACK_ROWS",
        `<table><tr><th>Finding</th><th>Vote</th><th>Note</th><th>When (UTC)</th></tr>${feedbackRows || '<tr><td colspan="4" class="muted">No feedback yet on this release.</td></tr>'}</table>`,
      )
      .concat(`<script id="data" type="application/json">${dataJson}</script>`),
    script,
  });
}

function findingCard(f: FindingRow): string {
  const chips = [
    f.confidence ? `<span class="pill ${esc(f.confidence)}">${esc(f.confidence)}</span>` : "",
    f.severity ? `<span class="pill ${esc(f.severity)}">${esc(f.severity)} impact</span>` : "",
  ]
    .filter(Boolean)
    .join(" ");
  return `<div class="finding" id="f-${esc(f.id)}" data-id="${esc(f.id)}">
    <div><span class="title">${esc(f.title)}</span> ${chips}</div>
    ${f.detail ? `<div>${esc(f.detail)}</div>` : ""}
    <div class="src">Source: <a href="${esc(f.source_url)}">${esc(f.source_title ?? f.source_url)}</a> · retrieved ${esc(f.retrieved_at.slice(0, 16).replace("T", " "))} UTC</div>
    <div class="fb">
      <button class="fb-btn" data-vote="up" data-finding="${esc(f.id)}">👍 Useful</button>
      <button class="fb-btn" data-vote="down" data-finding="${esc(f.id)}">👎 Not relevant</button>
      <button class="fb-btn" data-vote="correction" data-finding="${esc(f.id)}">✎ Correct</button>
      <span class="muted fb-state" id="fb-state-${esc(f.id)}"></span>
    </div>
  </div>`;
}

function buildRunScript(): string {
  return `
const D = JSON.parse(document.getElementById("data").textContent);
const brief = D.brief;
const byId = new Map(brief.all.map((f) => [f.id, f]));
${toast()}
function highlight(id) {
  document.querySelectorAll(".finding").forEach((el) => el.classList.remove("highlight"));
  const el = document.getElementById("f-" + id);
  if (el) { el.classList.add("highlight"); el.scrollIntoView({ behavior: "smooth", block: "center" }); }
  return !!el;
}
function cite(source) {
  const c = document.getElementById("cited");
  if (!c) return;
  c.textContent = source ? "🎙 sourced from " + source : "";
  c.style.display = source ? "block" : "none";
}
// feedback buttons
document.querySelectorAll(".fb-btn").forEach((b) => b.addEventListener("click", async () => {
  const vote = b.dataset.vote, id = b.dataset.finding;
  let comment = null;
  if (vote === "correction" || vote === "down") { comment = prompt(vote === "correction" ? "What should it say instead?" : "Why isn't this relevant? (optional)") ?? ""; if (vote === "correction" && !comment.trim()) return; }
  const r = await fetch("/runs/" + encodeURIComponent(D.run) + "/feedback", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ finding_id: id, vote, comment }) });
  const st = document.getElementById("fb-state-" + id);
  if (r.ok) { st.textContent = "Saved ✓"; toast("Feedback saved — it reaches Agent Memory for the next run."); }
  else { const e = await r.json().catch(() => ({})); st.textContent = "Failed: " + (e.error || r.status); }
}));
// email approval
const approveBtn = document.getElementById("approve");
if (approveBtn) approveBtn.addEventListener("click", async () => {
  const to = (document.getElementById("approve-to")?.value || "").trim();
  approveBtn.disabled = true; approveBtn.textContent = "Sending…";
  const r = await fetch("/runs/" + encodeURIComponent(D.run) + "/approve", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(to ? { to } : {}) });
  const d = await r.json().catch(() => ({}));
  if (r.ok) { toast("Email sent to " + d.to); document.getElementById("email-to") && (document.getElementById("email-to").textContent = d.to); approveBtn.outerHTML = '<p class="pill ready">Sent ✓</p>'; }
  else { toast("Send failed: " + (d.error || r.status)); approveBtn.disabled = false; approveBtn.textContent = "Approve & send"; }
});
// auto-refresh while running
if (["queued", "running"].includes(D.status)) {
  const t = setTimeout(() => location.reload(), 5000);
  addEventListener("beforeunload", () => clearTimeout(t));
}
// ── voice ─────────────────────────────────────────────────────────────────
if (D.talk) {
const dock = document.getElementById("dock"), go = document.getElementById("voice-go"), muteBtn = document.getElementById("voice-mute"), endBtn = document.getElementById("voice-end");
const stEl = document.getElementById("voice-st"), audio = document.getElementById("voice-audio");
let agent = null, call = null, live = false, busy = false, muted = false, gen = 0;
const set = (s) => dock.dataset.s = s;
const setState = (s) => { stEl.textContent = s[0].toUpperCase() + s.slice(1); };
const api = async (name, args) => {
  const r = await fetch("/talk/tools/" + name, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ t: D.talk.token, args: args ?? {} }) });
  return r.ok ? r.json() : { error: "the tool failed (" + r.status + ")" };
};
const tools = {
  get_run: () => brief,
  show_finding: (a) => { highlight(String(a?.finding || "")); return { ok: true }; },
  read_source: async (a) => { const id = String(a?.finding || ""); highlight(id); const r = await api("read_source", a); if (r.source) cite(r.source); return r; },
  search_web: async (a) => { const r = await api("search_web", a); if (r.results && r.results[0]) cite(r.results[0].source); return r; },
  record_feedback: (a) => api("record_feedback", a),
  log: (a) => api("log", a),
};
async function start() {
  if (busy || live) return;
  const g = ++gen; busy = true; setState("Connecting"); set("connecting");
  try {
    const { TelnyxAIAgent } = await import(D.lib);
    if (g !== gen) return;
    agent = new TelnyxAIAgent({ agentId: D.talk.assistantId, clientTools: tools, clientToolTimeoutMs: 45000 });
    agent.on("conversation.update", (ev) => {
      const c = ev && ev.call; if (!c) return;
      call = c;
      if (c.remoteStream && audio.srcObject !== c.remoteStream) audio.srcObject = c.remoteStream;
      if (c.state === "active" && !live) { live = true; busy = false; setState("Listening"); set("listening"); go.hidden = true; muteBtn.hidden = false; endBtn.hidden = false; }
      if ((c.state === "hangup" || c.state === "destroy") && live) teardown();
    });
    agent.on("conversation.agent.state", (s) => { if (s && s.state && live) { setState(s.state); set(s.state); } });
    const once = (ev) => new Promise((r) => agent.once(ev, r));
    await agent.connect();
    await Promise.all([once("agent.login.success"), once("agent.connected")]);
    if (g !== gen) return;
    await agent.startConversation({ customHeaders: [{ name: "X-Greeting", value: D.talk.greeting }, { name: "X-Release", value: brief.repo + " " + brief.tag }], audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (e) {
    if (g !== gen) return;
    console.error(e); setState("Failed"); set("idle"); busy = false;
    toast("Couldn't start the voice conversation: " + String((e && e.message) || e));
  }
}
function teardown() {
  live = false; busy = false; gen++; setState("Voice"); set("idle");
  go.hidden = false; go.textContent = "Start"; muteBtn.hidden = true; endBtn.hidden = true;
  cite(null);
  const a = agent; agent = null; call = null;
  if (a) (async () => { try { await a.endConversation(); } catch {} try { await a.disconnect(); } catch {} })();
}
go.addEventListener("click", start);
endBtn.addEventListener("click", teardown);
muteBtn.addEventListener("click", () => { if (!call) return; muted = !muted; try { muted ? call.muteAudio() : call.unmuteAudio(); } catch {} muteBtn.textContent = muted ? "Unmute" : "Mute"; });
}
`;
}
