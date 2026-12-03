---
name: logistics-email-dashboard-nodejs
title: "Logistics Email Dashboard with Telnyx"
description: "High-volume transactional email delivery and analytics for shipping notifications — track delivery rates, open rates, and carrier performance across millions of emails"
language: nodejs
framework: express
telnyx_products: [Email]
---

# Logistics Email Dashboard with Telnyx

High-volume transactional email delivery and analytics for shipping notifications — track delivery rates, open rates, and carrier performance in a real-time dashboard.

## Why Telnyx

Telnyx provides the **AI Communications Infrastructure** behind this demo: the Email API sends millions of transactional shipping notifications (confirmations, tracking updates, delivery alerts, delay notifications) with per-message event tracking, and Server-Sent Events stream every delivery, open, and click event to a live analytics dashboard. The same architecture scales from a small retailer sending hundreds of shipping emails to a global logistics platform processing millions of notifications daily.

## Telnyx API Endpoints Used

- **Email Batch Send**: `POST /v2/email_messages/batch` — [API reference](https://developers.telnyx.com/api/email/send-batch-email)
- **Email Events**: `GET /v2/email_messages/{id}/events` — [API reference](https://developers.telnyx.com/api/email/get-email-message-events)
- **Email Webhook**: `email.delivered`, `email.opened`, `email.clicked`, `email.bounced` events

## Architecture

```
  Logistics Platform                     Telnyx Email API
       │                                      │
       ▼                                      │
  ┌──────────────┐  POST /v2/email_messages/  │
  │  Express API  │ ───── batch (1000/call) ──►│
  │  + SQLite     │ ◄── webhooks + polling ────│
  └──────┬───────┘                             │
         │                                     │
         ├──► /api/dashboard ──► KPIs, charts, carrier stats
         ├──► /api/simulate  ──► demo shipment generation
         └──► /stream (SSE)  ──► real-time event feed
```

1. Platform generates shipments with tracking numbers, carriers, and routes
2. Each shipment triggers 2-4 notification emails (confirmation, tracking, delivery, alerts)
3. Emails are sent via Telnyx batch API (up to 1,000 per call)
4. Delivery events stream in via webhooks (or polling fallback)
5. Dashboard displays KPIs, volume charts, per-type and per-carrier analytics

## Environment Variables

Copy `.env.example` to `.env` and fill in:

| Variable | Type | Example | Required | Description | Where to get it |
|----------|------|---------|----------|-------------|-----------------|
| `TELNYX_API_KEY` | `string` | `KEY0123456789ABCDEF` | no (demo mode) | Telnyx API v2 key | [Portal](https://portal.telnyx.com/api-keys) · [CLI: `telnyx auth`](https://developers.telnyx.com/development/cli) |
| `FROM_EMAIL` | `string` | `notifications@yourdomain.com` | no | Sender address for outbound emails | Your verified sending domain |
| `TO_EMAIL` | `string` | `you@example.com` | no | Recipient for test emails | — |
| `PORT` | `number` | `3000` | no | Server port | — |
| `DEMO_MODE` | `boolean` | `true` | no | Enable demo mode (default: true) — works without credentials | — |

> **Demo mode** is enabled by default. The dashboard loads pre-seeded 24-hour historical data and simulation controls — no Telnyx credentials needed. Set `DEMO_MODE=false` and provide a `TELNYX_API_KEY` for live email delivery.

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
cd telnyx-code-examples/logistics-email-dashboard-nodejs
cp .env.example .env    # demo mode works out of the box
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

### Demo Mode (default)

Open `http://localhost:3000`. The dashboard loads with ~24 hours of pre-seeded historical data showing realistic shipment notification patterns.

**Controls:**

| Control | Description |
|---------|-------------|
| **Simulate N Shipments** | Burst-generate 1-500 shipments, each producing 2-4 emails with realistic event chains |
| **Scenario: Normal** | Standard distribution of notification types |
| **Scenario: High Volume** | Faster event processing, simulating peak traffic |
| **Scenario: Delay Spike** | 40% of emails become delay alerts, some exceptions bounce |
| **Continuous Toggle** | Ongoing simulation at N shipments/minute |

**Dashboard sections:**

- 8 KPI cards (sent, active shipments, delivery/open/click/bounce rates, avg delivery, failures)
- Volume chart (hourly bars, last 24h)
- Delivery rate by notification type (horizontal bars)
- Per-type metrics table (sent, delivered, opened, clicked, rates)
- Carrier performance cards (FedEx, UPS, DHL, USPS)
- Live event feed with type/event filters

### Live Mode

Add your `TELNYX_API_KEY` to `.env` — the **Send Live** button appears in the dashboard header even in demo mode. Click it to open the live panel, choose how many shipments to send, and deliver real emails via the Telnyx batch API. The server auto-provisions an inbox on startup when an API key is present.

For full live mode (no demo simulation), set `DEMO_MODE=false` in `.env` and optionally configure webhooks:

1. Expose your server: `ngrok http 3000`
2. Set webhook URL in [Telnyx Portal](https://portal.telnyx.com) → Email Settings → `https://<id>.ngrok.io/webhooks/email`
3. Use the dashboard to send real shipment notification emails via the Telnyx batch API

The event poller tracks delivery status for live-sent emails regardless of demo mode.

## API Reference

See [`API.md`](https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/logistics-email-dashboard-nodejs/API.md) for the full typed endpoint reference.

### Quick example — simulate 50 shipments

```bash
curl -X POST http://localhost:3000/api/simulate \
  -H "Content-Type: application/json" \
  -d '{"count": 50, "scenario": "normal"}'
```

**Response:**

```json
{
  "shipment_count": 50,
  "scenario": "normal"
}
```

## Troubleshooting

- **Dashboard shows no data on first load**: Wait a moment — the seed process generates ~1000 shipments on first startup. Refresh the page.
- **"Missing TELNYX_API_KEY" on startup**: Either set `DEMO_MODE=true` (default) or provide a valid API key in `.env`.
- **Events not updating in real time**: Check the connection pill in the header. If it shows "Polling" instead of "Live", the SSE connection dropped — the dashboard falls back to 5-second polling.
- **Port 3000 in use**: Start with another port: `PORT=3001 npm start`.
- **SQLite error on startup**: Requires Node.js 22+ for the built-in `node:sqlite` module.
- **Continuous simulation not stopping**: Restart the server — the interval is cleared on shutdown.

## Related Examples

- [`email-batch-send-nodejs`](https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/email-batch-send-nodejs/README.md) — batch email send with delivery tracking dashboard
- [`ecommerce-email-support-nodejs`](https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/ecommerce-email-support-nodejs/README.md) — AI agent processes inbound customer emails
- [`email-whatsapp-support-python`](https://raw.githubusercontent.com/team-telnyx/telnyx-code-examples/main/email-whatsapp-support-python/README.md) — unified email + WhatsApp support with AI agent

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
