---
name: email-sandbox-testing-nodejs
title: "Email Sandbox Testing with Telnyx"
description: "Test email failure scenarios with deterministic @test.telnyx.com addresses — no real emails, no billing, no reputation impact"
language: nodejs
framework: express
telnyx_products: [Email]
---

# Email Sandbox Testing with Telnyx

Test email failure scenarios with deterministic `@test.telnyx.com` addresses — no real emails, no billing, no reputation impact.

## Why Telnyx

Telnyx provides the **AI Communications Infrastructure** behind this demo: the Email Sandbox feature lets developers test 8 deterministic failure scenarios (delivered, hard-bounce, soft-bounce, complaint, suppressed, invalid, DKIM-fail, rate-limit) by sending to `@test.telnyx.com` addresses with `sandbox_mode: true`. No real emails are sent, no billing is incurred, and sender reputation is never affected. The same batch API and event pipeline used in production drives the sandbox, so tests exercise the exact code path your app will use in production.

## Telnyx API Endpoints Used

- **Email Batch Send**: `POST /v2/email_messages/batch` with `sandbox_mode: true` — [API reference](https://developers.telnyx.com/api/email/send-batch-email)
- **Email Events**: `GET /v2/email_messages/{id}/events` — [API reference](https://developers.telnyx.com/api/email/get-email-message-events)
- **Email Webhook**: `email.delivered`, `email.bounced`, `email.failed`, `email.complained`, `email.suppressed` events

## Architecture

```
  Developer                        Telnyx Email API
     │                                   │
     ▼                                   │
 ┌──────────────┐  POST /v2/email_       │
 │  Express API  │ ── messages/batch ───►│  sandbox_mode: true
 │  + SQLite     │ ◄── webhooks ─────────│  → deterministic outcomes
 └──────┬───────┘    + polling           │
        │                                │
        ├──► /api/sandbox/send ──► batch 8 test addresses
        ├──► /api/sandbox/batches ──► history + match rates
        └──► /stream (SSE) ──► real-time event timeline
```

1. Developer selects test addresses from the 8 deterministic scenarios
2. Server sends them via the Telnyx batch API with `sandbox_mode: true`
3. Telnyx returns predictable event chains (delivered, bounced, failed, etc.)
4. Events stream in via webhooks or polling — dashboard animates the timeline
5. KPIs show match rate (actual vs expected), success rate, failure rate

### Test addresses

| Address | Label | Expected | Description |
|---------|-------|----------|-------------|
| `delivered@test.telnyx.com` | Delivered | `delivered` | Complete success path |
| `hard-bounce@test.telnyx.com` | Hard Bounce | `bounced` | Permanent rejection (5.1.1) |
| `soft-bounce@test.telnyx.com` | Soft Bounce | `bounced` | Transient failure (450) |
| `complaint@test.telnyx.com` | Complaint | `complained` | Recipient complaint signal |
| `suppressed@test.telnyx.com` | Suppressed | `suppressed` | Automatic suppression |
| `invalid@test.telnyx.com` | Invalid | `failed` | Invalid recipient error |
| `dkim-fail@test.telnyx.com` | DKIM Fail | `failed` | DKIM unavailable |
| `rate-limit@test.telnyx.com` | Rate Limit | `failed` | Rate limit exceeded |

## Environment Variables

Copy `.env.example` to `.env` and fill in:

| Variable | Type | Example | Required | Description | Where to get it |
|----------|------|---------|----------|-------------|-----------------|
| `TELNYX_API_KEY` | `string` | `KEY0123456789ABCDEF` | yes | Telnyx API v2 key | [Portal](https://portal.telnyx.com/api-keys) · [CLI: `telnyx auth`](https://developers.telnyx.com/development/cli) |
| `FROM_EMAIL` | `string` | `onboarding@msgtelnyx.com` | no | Sender address (auto-provisioned if omitted) | Your verified sending domain |
| `PORT` | `number` | `3000` | no | Server port | — |

> **Agent / CLI access** — provision resources programmatically with the [Telnyx CLI](https://developers.telnyx.com/development/cli):
>
> ```bash
> telnyx auth login
> telnyx api-keys list
> ```
>
> Full API discovery: [llms-full.txt](https://developers.telnyx.com/llms-full.txt) · [CLI docs](https://developers.telnyx.com/development/cli)

## Setup

```bash
git clone https://github.com/team-telnyx/telnyx-code-examples.git
cd telnyx-code-examples/email-sandbox-testing-nodejs
cp .env.example .env    # add your TELNYX_API_KEY
npm install
npm start               # starts on http://localhost:3000
```

<details>
<summary>Programmatic / CLI setup</summary>

```bash
# Install CLI — https://developers.telnyx.com/development/cli
go install github.com/team-telnyx/telnyx-cli/cmd/telnyx@latest
telnyx auth login

# Verify your API key works
telnyx api-keys list
```

For full API discovery, point your agent at [`llms-full.txt`](https://developers.telnyx.com/llms-full.txt).

</details>

### Using the dashboard

1. Open `http://localhost:3000`
2. Click **Send All 8** to send all test addresses in one batch
3. Watch the timeline animate as events arrive — each lane shows the event chain for one address
4. KPIs update in real time: match rate, success rate, failure rate
5. Batch history records every test run with per-address results

### Quick example — send all 8 via curl

```bash
curl -X POST http://localhost:3000/api/sandbox/send \
  -H "Content-Type: application/json" \
  -d '{"addresses": "all"}'
```

**Response:**

```json
{
  "batch_id": "a1b2c3d4-...",
  "emails": [
    { "email_id": "...", "address": "delivered@test.telnyx.com" },
    { "email_id": "...", "address": "hard-bounce@test.telnyx.com" }
  ],
  "sent": 8,
  "failed": 0
}
```

## API Reference

See [`API.md`](https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/email-sandbox-testing-nodejs/API.md) for the full typed endpoint reference.

## Troubleshooting

- **Dashboard shows "Configure your API key to start testing"**: Add `TELNYX_API_KEY` to your `.env` file. This app requires a live API key — there is no demo mode.
- **Batch send returns 502**: Check your API key is valid and has email permissions. The server logs the first 12 characters of the key on startup for verification.
- **Events not arriving**: Sandbox events are near-instant. The poller runs every 3 seconds. If events are slow, check the SSE connection indicator in the dashboard header.
- **Port 3000 in use**: Start with another port: `PORT=3001 npm start`.
- **SQLite error on startup**: Requires Node.js 22+ for the built-in `node:sqlite` module.
- **Inbox provisioning fails**: The server auto-creates a shared_inbound inbox on startup. If this fails, set `FROM_EMAIL` manually in `.env`.

## Related Examples

- [`logistics-email-dashboard-nodejs`](https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/logistics-email-dashboard-nodejs/README.md) — high-volume transactional email delivery and analytics dashboard
- [`email-batch-send-nodejs`](https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/email-batch-send-nodejs/README.md) — batch email send with delivery tracking dashboard
- [`ecommerce-email-support-nodejs`](https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/ecommerce-email-support-nodejs/README.md) — AI agent processes inbound customer emails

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

- [Email API Guide](https://developers.telnyx.com/docs/email)
- [Email Batch Send API Reference](https://developers.telnyx.com/api/email/send-batch-email)
- [Email Events API Reference](https://developers.telnyx.com/api/email/get-email-message-events)
- [Node.js SDK](https://developers.telnyx.com/development/sdk/nodejs)
- [Email API Product Page](https://telnyx.com/products/email-api)
- [Email Pricing](https://telnyx.com/pricing/email)
