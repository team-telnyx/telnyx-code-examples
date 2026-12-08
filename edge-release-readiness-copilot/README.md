---
name: edge-release-readiness-copilot
title: "Release Readiness Copilot"
description: "Release readiness copilot on Telnyx Edge Compute — turns an open-source release into an evidence-backed developer briefing with a web UI, WebRTC voice Q&A, feedback that persists across runs, and approval-gated email delivery."
language: nodejs
framework: telnyx-edge (Stateful Actors)
telnyx_products: [Edge Compute, AI Inference, Web Search, SQL, Email, AI Assistants, Agent Memory]
---

# Release Readiness Copilot

Release readiness copilot on Telnyx Edge Compute — turns an open-source release into an evidence-backed developer briefing with a web UI, WebRTC voice Q&A, feedback that persists across runs, and approval-gated email delivery. Every factual claim in the briefing links to its source, with the time it was retrieved.

## Telnyx API Endpoints Used

- **Edge Compute (Stateful Actors)**: function deployment + actor conversations — [docs](https://developers.telnyx.com/docs/edge-compute)
- **AI Inference**: `POST /v2/ai/chat/completions` — research agent, source-notes summarizer — [API reference](https://developers.telnyx.com/api/inference/chat-completions)
- **Web Search**: `POST /v2/web_search` (search), `POST /v2/web_search/contents` (page → markdown) — [docs](https://developers.telnyx.com/docs/ai/web-search)
- **SQL**: managed database via `telnyx-edge storage sqldb` — releases, findings, feedback, email audit trail — [docs](https://developers.telnyx.com/docs/edge-compute/sql)
- **Email**: `POST /v2/emails` — sends the approved email only — [API reference](https://developers.telnyx.com/api/messaging/email-api)
- **AI Assistants (WebRTC)**: `GET/POST /v2/ai/assistants` + browser `@telnyx/ai-agent-lib` for the voice Q&A — [docs](https://developers.telnyx.com/docs/ai/assistants)
- **Agent Memory**: `POST /v2/ai/memory/namespaces/{ns}/profiles/{p}/ingest`, `GET .../summary` — durable feedback per repository — [docs](https://developers.telnyx.com/docs/ai/agent-memory)

## Architecture

```
 browser ── GET /                 → home page: start a run (repo + tag), recent runs
 browser ── POST /runs            → release row (queued) → actor beginRun() → receive()
                                    (HTTP returns 202; the research proceeds on the task queue)
        ┌────────────────────────┴────────────────────────┐
        │ ReleaseCopilot actor (one conversation per run) │
        │  · release_preferences tool ← Agent Memory      │
        │  · web_search tool  (Telnyx Web Search)         │
        │  · model: DeepSeek-V4.1-Flash                   │
        └────────────────────────┬────────────────────────┘
                                 │ rememberRun (post-run hook)
                                 ▼
                    Telnyx SQL ── releases / findings (each with
                    source URL + retrieved time) / feedback / emails
                                 │
              run page ──────────┴──────────► email: built by code from the
              (briefing + voice)               stored briefing, SENT ONLY
                    │                          on user approval
                    ▼
        WebRTC voice Q&A (AI Assistant):
        get_run · show_finding · read_source ·
        search_web · record_feedback
        (client-side tools, answered by the run page with a signed token)
```

- **One repo + tag per run.** Runs are manual: you POST a repo and release tag. There is no monitoring, no cron.
- **Idempotent.** `UNIQUE(repo, tag)` on the releases table: a second POST for the same release returns the existing record (and its briefing if ready). A failed run may be re-run — the briefing is rewritten, not duplicated, and feedback survives the rewrite. Email is never sent twice: the approval endpoint refuses after the first send, and a re-run resets the email to a fresh draft (a new briefing is a new email that needs a new approval — the previous send is not repeated).
- **Every claim links to its source.** Each stored finding carries `source_url`, `source_title` and `retrieved_at`; findings without a source URL are dropped before they reach the briefing.
- **Feedback persists.** Ratings and corrections are written to SQL (visible on the run page) and summarized into Agent Memory per repository. The next run for that repo reads the memory summary via a `release_preferences` tool, so a correction today shapes the next briefing.
- **Email is an application action.** The model never composes or sends email: the draft is built deterministically by `src/email.ts` from the stored findings, and `POST /runs/<id>/approve` — the only send path — refuses to send twice.

## Environment Variables

Set in `.env` (copy `.env.example`); the deploy script stores the ones the function needs as Telnyx secrets.

| Variable | Type | Example | Required | Description | Where to get it |
|----------|------|---------|----------|-------------|-----------------|
| `TELNYX_API_KEY` | `string` | `KEY0123...` | **yes** | Telnyx API v2 key (secret) | [Portal](https://portal.telnyx.com/api-keys) |
| `RELEASE_EMAIL_FROM` | `string` | `releases@your-domain.com` | **yes** | Verified sender address for approved emails | [Telnyx Email domains](https://portal.telnyx.com/programmable-mail/domain) |
| `RELEASE_EMAIL_TO` | `string` | `you@your-domain.com` | **yes** | Default recipient; the approve request may override it | — |
| `TALK_VOICE` | `string` | `Telnyx.Ultra.f786b574-...` | no | Voice for the WebRTC talk assistant (a Telnyx stock voice) | Set at deploy time |
| `FUNCTION_NAME` | `string` | `edge-release-readiness-copilot` | no | Function name if you deploy this example under a different folder name | — |
| `TALK_SIGNING_KEY` | `string` | *(generated once by deploy)* | no | Key signing the per-run voice tool tokens | Generated by `npm run deploy` |
| `TALK_ASSISTANT_ID` | `string` | *(written by deploy)* | no | The AI Assistant id behind the voice dock | Written by `npm run deploy` |
| `PUBLIC_URL` | `string` | *(written by deploy)* | no | The deployed function's URL, linked in the email draft | Written by `npm run deploy` |

> **Agent / CLI access** — provision resources programmatically with the [Telnyx CLI](https://developers.telnyx.com/development/cli):
>
> ```bash
> telnyx auth login
> telnyx storage sqldb create --name release-readiness-db
> telnyx ai assistants create --name release-readiness-copilot-talk
> telnyx ai memory namespaces create --name release-readiness
> ```
>
> Full API discovery: [llms-full.txt](https://developers.telnyx.com/llms-full.txt) · [CLI docs](https://developers.telnyx.com/development/cli)

## Setup

```bash
git clone https://github.com/team-telnyx/telnyx-code-examples.git
cd telnyx-code-examples/edge-release-readiness-copilot
cp .env.example .env    # ← fill in your credentials
npm install
npm run deploy          # registers the function, creates the SQL DB, ships
```

<details>
<summary>Programmatic / CLI setup</summary>

The deploy script uses `telnyx-edge` for the platform pieces; the Telnyx CLI covers the account-level resources it does not touch:

```bash
# SQL database (created once, by name; the id is bound into telnyx.toml)
telnyx storage sqldb create --name release-readiness-db

# AI Assistant for the WebRTC voice dock (scripts/assistant.mjs can also create it)
telnyx ai assistants create --name release-readiness-copilot-talk

# Agent Memory namespace that feedback is ingested into, one profile per repo
telnyx ai memory namespaces create --name release-readiness
```

Secrets (values in the request body, never on a command line) are stored by `npm run deploy` with the function's prefix, e.g. `EDGE_RELEASE_READINESS_COPILOT_EMAIL_FROM`.

</details>

### 1. Configure

Fill `.env` from `.env.example`. `RELEASE_EMAIL_FROM` must be an address on a [verified domain](https://developers.telnyx.com/docs/messaging/email/domains) (the shared `*.msgtelnyx.com` domain on your account works out of the box).

### 2. Deploy

```bash
npm run deploy
```

On the first deploy it registers the function (`telnyx-edge new-func`), creates the SQL database by name, applies `schema.sql`, stores secrets, creates/updates the voice assistant, creates the memory namespace, ships the function, and records the public URL (shipping once more so email drafts carry it). Subsequent deploys reuse all of it.

### 3. Run a briefing

Open the printed URL (or `telnyx-edge inspect <name>`), enter `vitejs/vite` and `v8.4.0`, and start the run. The research agent typically needs a few minutes; the run page refreshes automatically. Then:

- review the summary, the changes by area, the likely impacts and open questions — every item links to its source with the retrieval time;
- talk through the briefing with the voice dock (Start → ask about any change; it cites what it reads aloud);
- rate findings or leave corrections — they are stored and summarized into Agent Memory for that repo;
- approve the email at the bottom of the run page; it is sent once, to the address you set (or type another).

### 4. Demo script (3 minutes)

1. **Start a run.** Home page → `vitejs/vite`, `v8.4.0` → *Research release*. The run page opens with status *Researching…*.
2. **Read the briefing.** The summary, changes by area (build, plugins, SSR, …), likely impacts to check before upgrading, and open questions — each claim a link.
3. **Ask by voice.** Press *Start* in the voice dock: "go" gives the short version; "the plugins change" highlights it on screen; "read the source" fetches the PR and discusses it.
4. **Give feedback.** Click 👍 / 👎 / ✎ on a finding, or say it in the voice conversation. Note the memory confirmation.
5. **Run it again.** Start a second run for the same repo — the research agent now reads that repo's memory summary, and the briefing reflects what you corrected.
6. **Approve the email.** Fill the recipient, approve, and watch it arrive — once; a second approval is refused.

## API Reference

All routes are served by the deployed function. Full typed reference in [API.md](https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/edge-release-readiness-copilot/API.md); walkthrough in [GUIDE.md](https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/edge-release-readiness-copilot/GUIDE.md).

- `POST /runs` — `{"repo": "vitejs/vite", "tag": "v8.4.0"}` → `202` (or `200` with `existing: true` for a repeat)
- `GET /runs/<id>` — the briefing as JSON (`Accept: text/html` for the page)
- `POST /runs/<id>/feedback` — `{"finding_id?": "…", "vote": "up|down|correction", "comment?": "…"}`
- `POST /runs/<id>/approve` — `{"to?": "…@… "}` sends the stored draft; refuses if already sent
- `POST /talk/tools/<name>` — the voice assistant's server side of the tools, authenticated by the page's talk token

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| `Failed: the research agent's reply could not be parsed as a briefing (see function logs)` | The model answered outside the required JSON. Re-run from the home page. |
| A run stays `running` | The run page refreshes every 5 s; research can take a few minutes. If it is stuck much longer, `POST /runs` with the same repo/tag after marking it failed: `telnyx-edge storage sqldb execute <id> --remote --command "UPDATE releases SET status='failed' WHERE id='<run id>'"`. |
| Email approval answers `the sender is not configured` | `RELEASE_EMAIL_FROM` is not on a verified domain — see [Email domains](https://developers.telnyx.com/docs/messaging/email/domains), then re-run deploy. |
| Voice dock doesn't connect | The browser needs microphone permission for the page, and the run must be `ready` (the dock appears only then). Check `TALK_ASSISTANT_ID` was stored (deploy log). |
| Voice tools answer `invalid talk token` | The token is minted per run from `TALK_SIGNING_KEY`; reload the run page (or re-run deploy). |
| `SQL: no such table` after a manual database swap | Run `npm run deploy` — it applies `schema.sql` to the bound database. |
| Feedback not in the next briefing | Memory summaries refresh asynchronously; the next run reads the summary (and recent SQL feedback) at start. Check the `release_preferences` tool call in the function logs. |

## Related Examples

- [AI Digest (reference implementation)](https://github.com/kubaodias/ai-digest) — the managed-agent research loop this example builds on
- [Edge URL Summarizer (TypeScript)](https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/edge-url-summarizer/README.md)
- [Edge Prompt A/B Tester (TypeScript)](https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/edge-prompt-ab-tester/README.md)
- [Edge Robo-Call Screener (TypeScript)](https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/edge-robo-call-screener-typescript/README.md)

## Agent Discovery

This example is part of the [Telnyx Code Examples](https://github.com/team-telnyx/telnyx-code-examples) catalog.

- **Agent signup**: [telnyx.com/agent-signup.md](https://telnyx.com/agent-signup.md) — automated account provisioning via agent mail; get an API key with no human intervention
- **Agent CLI**: [github.com/team-telnyx/ai/tree/main/cli](https://github.com/team-telnyx/ai/tree/main/cli) — composite commands for agents ([commands reference](https://github.com/team-telnyx/ai/tree/main/cli/src/commands))
- **Agent skills**: [github.com/team-telnyx/ai/tree/main/skills](https://github.com/team-telnyx/ai/tree/main/skills)
- **Telnyx AI repo**: [github.com/team-telnyx/ai](https://github.com/team-telnyx/ai)
- **LLM-optimized docs**: [`llms-full.txt`](https://developers.telnyx.com/llms-full.txt)
- **Example index**: [`llms.txt`](https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/llms.txt)
- **Telnyx CLI (human)**: [developers.telnyx.com/development/cli](https://developers.telnyx.com/development/cli) — `go install github.com/team-telnyx/telnyx-cli/cmd/telnyx@latest`

## Resources

- [Stateful Actors Quick Start](https://developers.telnyx.com/docs/edge-compute/stateful-actors/quick-start)
- [Edge Compute Guide](https://developers.telnyx.com/docs/edge-compute/platform-overview)
- [AI Inference Guide](https://developers.telnyx.com/docs/inference)
- [Available Inference Models](https://developers.telnyx.com/docs/inference/models)
- [Web Search Guide](https://developers.telnyx.com/docs/ai/web-search)
- [Agent Memory Guide](https://developers.telnyx.com/docs/ai/agent-memory)
- [AI Assistants Guide](https://developers.telnyx.com/docs/ai/assistants)
- [WebRTC API Reference](https://developers.telnyx.com/docs/voice/voice-sdk/webrtc)
- [Email API Guide](https://developers.telnyx.com/docs/messaging/email/introduction)
- [Edge Compute product](https://telnyx.com/products/edge-compute)
- [Pricing](https://telnyx.com/pricing)

## Why Telnyx

Telnyx is an **AI Communications Infrastructure** platform — voice, messaging, SIP, AI, and IoT on one private, global network.

The Release Readiness Copilot leans on that stack end to end: Edge Compute runs the agent orchestrator and the web app (no external server); Inference researches and writes; Web Search keeps the research fresh with cited sources; SQL stores the releases, findings and feedback; Agent Memory carries each repo's learned preferences across runs; the WebRTC AI Assistant talks the briefing through by voice; and Email delivers it after your approval. The result is a review workflow that lives where the work happens — one platform, one API key, every claim still traceable to its source.
