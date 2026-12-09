# Guide: Release Readiness Copilot

Turn any open-source release into a developer briefing you can actually act on — with sources, a voice conversation, feedback that persists, and email delivery only after your approval.

This guide walks through the deployed app end to end, then explains the pieces that make it trustworthy: where the facts come from, how feedback changes later briefings, and why the email is approval-gated.

## What you get

For a repo + tag (this guide uses `vitejs/vite` and `v8.4.0`), the copilot returns:

- **A summary** — what this release is, in plain language.
- **Confirmed changes**, grouped by area (build, plugins, SSR, …), each with a confidence (confirmed/likely) and a **link to its source** (release notes, PR, issue) plus the time it was retrieved.
- **Likely impacts to check before upgrading** — with severity, grounded in the same sources.
- **Open questions** the sources don't settle — phrased so a reviewer knows what to verify.
- **A voice conversation** about the briefing: ask about any change, have the assistant read the source page aloud-and-rewritten, or search the web for what the briefing doesn't cover. Everything it says is attributed; when the sources don't answer, it says so.
- **Feedback loops**: rate or correct findings (click, or speak the feedback in the voice conversation). Feedback is stored in SQL *and* summarized into Agent Memory per repository — the next run for that repo reads it back.
- **An email** built from the stored briefing, waiting in a draft. Nothing is sent until someone approves it; approving sends once.

## 1. Deploy

Follow the [README setup](https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/edge-release-readiness-copilot/README.md#setup). In short:

```bash
cp .env.example .env     # TELNYX_API_KEY, RELEASE_EMAIL_FROM, RELEASE_EMAIL_TO
npm install
npm run deploy
```

The first deploy registers the function, creates the SQL database (`release-readiness-db`) and applies `schema.sql`, stores secrets, creates the voice assistant, creates the `release-readiness` memory namespace, and ships. It prints the public URL, e.g. `https://edge-release-readiness-copilot-<id>.telnyxcompute.com`.

## 2. Start a run

Open the URL. The home page has two fields: a repository (`vitejs/vite`) and a tag (`v8.4.0`). Start the run; you land on the run page, which shows *Researching…* and refreshes every few seconds while the agent works.

What the agent does, in order:

1. **Reads the repo's memory** — the `release_preferences` tool fetches the memory summary (corrections, priorities) and the last feedback rows for this repository. On a first run this is empty, and stays empty.
2. **Researches the release** — web_search for the release notes, the compare page, and the PRs behind changes; the model is `deepseek-ai/DeepSeek-V4.1-Flash`, capped at 30 steps.
3. **Returns a JSON report** — summary, changes, impacts, questions, each entry with a source URL. The post-run hook (`rememberRun`) validates the report, drops entries without a usable source, writes the rows to SQL with `retrieved_at`, and stores the email draft.

A run usually takes two to five minutes, depending on how chatty the release is.

> **One record per release.** The releases table has a unique index on `(repo, tag)`. POSTing the same release again returns the existing record — it never duplicates a release or re-sends an email. A `failed` run can be re-run: the briefing is rewritten in place.

## 3. Read and interrogate the briefing

The run page groups findings by kind: changes (with confidence pills), impacts (with severity), and open questions. Each card shows its source and retrieval time.

Use the voice dock:

- **Start** — opens a WebRTC conversation with the assistant; it greets you with the release and the counts.
- **"go"** — the short version; then ask about anything: *"the plugin name change"*, *"what breaks for SSR?"*, *"what's still open?"*.
- The assistant **highlights** the finding it discusses on screen (`show_finding`), and **names its source** ("the release notes say…", "the PR says…").
- **"read the source"** — the assistant fetches the source page (`/web_search/contents`), condenses it into notes, and discusses those — so you can ask follow-ups the briefing didn't cover, all still grounded in that one source.
- **Anything else** — for questions outside the briefing, it can search the web (`search_web`), a few times per run-day, and it tells you which source it found.
- **Feedback by voice** — "that's the key one" / "not relevant" / "actually it broke X" are recorded like clicking 👍👎✎, and confirmed out loud in a few words.

## 4. Give feedback that lasts

Each finding has 👍 Useful, 👎 Not relevant, and ✎ Correct (with a comment). Under the hood:

- The row goes into the `feedback` table (SQL), visible in the run page's feedback card — and on later runs of the same release.
- The same sentence is **ingested into Agent Memory** under namespace `release-readiness`, in a profile per repo (`repo-vitejs-vite`), with a stable session id per finding+vote — so changing a vote rewrites the memory in place instead of accumulating duplicates.
- The **next run** for that repository calls `release_preferences` first and reads the summary — so your correction today changes the next briefing.

Try it: rate a finding 👎 with a note, then start another run (or re-run this release after marking it failed). Watch the memory tool log line — `release_preferences` returns the summary and feedback count — and compare the briefing.

## 5. Approve the email

At the bottom of the run page: the subject, the recipient (from `RELEASE_EMAIL_TO`, editable at approval time), and **Approve & send**. The email body is not model-written: `src/email.ts` renders the stored briefing — summary, changes by area, impacts, questions, sources with retrieval times — into HTML and plain text. Approving sends via `POST /v2/emails`, records the message id, and marks the row sent. A second approval is refused (`this email was already sent`).

This is the split that matters: **the model researches; the application delivers.** No prompt, however persuasive, can send an email — there is no tool for it.

## 6. Re-run without duplicating

The demo scenario calls for two runs of the same release (before and after feedback). The safe way to re-run a release that already succeeded is to mark it failed first:

```bash
telnyx-edge storage sqldb execute <sqldb-id> --remote \
  --command "UPDATE releases SET status='failed' WHERE id='<run id>'"
```

Then `POST /runs` again: `failed` releases re-run and rewrite their findings; nothing is duplicated, and the email (if any was sent) is untouched.

## The pieces

| File | Role |
|------|------|
| `src/index.ts` | Function entry: exports the actor and routes HTTP |
| `src/router.ts` | HTTP API + pages; the only send path for email |
| `src/agent.ts` | `ReleaseCopilot` actor: spec, `release_preferences` tool, `rememberRun` post-run hook, report validation |
| `src/instructions.ts` | The research agent's instructions (evidence rules, JSON shape) |
| `src/memory.ts` | Agent Memory ingest/summary helpers, one profile per repo |
| `src/email.ts` | Deterministic email draft + HTML rendering + send |
| `src/talk.ts` | Talk tokens (HMAC), briefing-for-voice shape, `read_source`, `search_web` |
| `src/talk-instructions.ts` | The voice assistant's instructions and greeting |
| `src/ui.ts` | The pages (home, run) with the voice dock |
| `src/db.ts` | SQL helpers and the idempotency guarantees |
| `schema.sql` | Tables: releases, findings, feedback, emails, talk_usage |
| `scripts/` | `deploy.mjs` (provision + ship), `assistant.mjs` (voice assistant config), `lib.mjs` |

## Where each Telnyx service shows up

- **Edge Compute** — the function, actors (one `ReleaseCopilot` conversation per run), the web UI, all APIs.
- **AI Inference** — the research agent's model and the source-notes summarizer (`Qwen/Qwen3.8-27B`).
- **Web Search** — what the agent cites; `contents` turns a cited page into text the voice assistant can read from.
- **SQL** — releases, findings (with source URL + retrieval time), feedback, email audit trail, voice tool usage counts.
- **Email** — the approved delivery, via `POST /v2/emails`.
- **AI Assistants + WebRTC** — the voice dock: a browser-side assistant whose tools are answered by the run page with a signed token.
- **Agent Memory** — the durable, natural-language memory of what a repo's reviewers care about.
