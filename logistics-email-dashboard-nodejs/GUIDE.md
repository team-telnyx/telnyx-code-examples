# Guide: Logistics Email Dashboard with Telnyx

This tutorial walks through building a Node.js application that simulates a logistics platform sending millions of transactional emails (shipment confirmations, tracking updates, delivery alerts) via the Telnyx Email API, with a real-time analytics dashboard tracking delivery rates, open rates, and carrier performance.

## Prerequisites

- **Node.js 22+** (required for built-in `node:sqlite`)
- A [Telnyx account](https://portal.telnyx.com) with an API key (optional — demo mode works without credentials)
- [ngrok](https://ngrok.com) or similar tunnel for receiving webhooks locally (live mode only)

## Step 1 — Project setup

Create the project and install the single dependency:

```bash
mkdir logistics-email-dashboard-nodejs && cd logistics-email-dashboard-nodejs
npm init -y
npm install express@5
```

Create a `.env` file:

```bash
TELNYX_API_KEY=KEY_your_api_key_here
FROM_EMAIL=notifications@yourdomain.com
TO_EMAIL=you@example.com
PORT=3000
DEMO_MODE=true
```

Demo mode is enabled by default. The dashboard loads with pre-seeded historical data and simulation controls — no Telnyx credentials needed.

## Step 2 — Environment loading

Node.js `process.loadEnvFile()` does not override existing shell environment variables. Parse `.env` manually with override:

```js
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
try {
  const envPath = path.join(__dirname, ".env");
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    process.env[trimmed.slice(0, eq)] = trimmed.slice(eq + 1);
  }
} catch { /* no .env file */ }
```

## Step 3 — SQLite schema

Node 22 ships a built-in `node:sqlite` module with a synchronous API (`DatabaseSync`). Three tables track the domain model:

```js
import { DatabaseSync } from "node:sqlite";

const db = new DatabaseSync(path.join(dataDir, "logistics.db"));
db.exec("PRAGMA journal_mode = WAL");

// Shipments: physical packages being tracked
db.exec(`
  CREATE TABLE IF NOT EXISTS shipments (
    id TEXT PRIMARY KEY,
    tracking_number TEXT NOT NULL,
    carrier TEXT NOT NULL,
    origin_city TEXT NOT NULL,
    origin_state TEXT NOT NULL,
    destination_city TEXT NOT NULL,
    destination_state TEXT NOT NULL,
    status TEXT DEFAULT 'in_transit',
    created_at TEXT DEFAULT (datetime('now'))
  )
`);

// Emails: notification emails sent for each shipment
db.exec(`
  CREATE TABLE IF NOT EXISTS emails (
    id TEXT PRIMARY KEY,
    shipment_id TEXT NOT NULL,
    notification_type TEXT NOT NULL,
    recipient TEXT NOT NULL,
    subject TEXT NOT NULL,
    status TEXT DEFAULT 'queued',
    telnyx_message_id TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  )
`);

// Events: delivery lifecycle events (sent, delivered, opened, clicked, bounced)
db.exec(`
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email_id TEXT,
    shipment_id TEXT,
    notification_type TEXT,
    event_type TEXT NOT NULL,
    recipient TEXT,
    occurred_at TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  )
`);
```

## Step 4 — Domain data generators

The logistics domain needs carriers, cities, notification types, and tracking number generators:

```js
const CARRIERS = ["FedEx", "UPS", "DHL", "USPS"];

const NOTIFICATION_TYPES = [
  { type: "confirmation", weight: 30 },   // 30% of emails
  { type: "tracking_update", weight: 25 }, // 25%
  { type: "out_for_delivery", weight: 15 },// 15%
  { type: "delivered", weight: 15 },       // 15%
  { type: "delay_alert", weight: 10 },     // 10%
  { type: "exception", weight: 5 },        //  5%
];

function generateTrackingNumber(carrier) {
  const digits = (n) => Array.from({ length: n },
    () => Math.floor(Math.random() * 10)).join("");
  switch (carrier) {
    case "FedEx": return `${digits(4)} ${digits(4)} ${digits(4)}`;
    case "UPS":   return `1Z${digits(3)}A${digits(12)}`;
    case "DHL":   return digits(10);
    case "USPS":  return `9400 ${digits(4)} ${digits(4)} ${digits(4)} ${digits(4)} ${digits(2)}`;
  }
}
```

Each shipment generates 2-4 notification emails with weighted random type selection.

## Step 5 — Status state machine

Email statuses follow a strict progression: `queued → sent → delivered → opened → clicked`. Terminal states (`bounced`, `failed`, `complained`) cannot be overridden:

```js
const STATUS_PRIORITY = {
  queued: 0, sent: 1, delivered: 2, opened: 3, clicked: 4,
  bounced: 99, failed: 99, complained: 99,
};

function shouldUpdateStatus(current, incoming) {
  const cur = STATUS_PRIORITY[current] ?? -1;
  const inc = STATUS_PRIORITY[incoming] ?? -1;
  if (cur >= 99) return false; // terminal
  return inc > cur;
}
```

## Step 6 — SSE streaming

Server-Sent Events push every email event to the browser in real time:

```js
const subscribers = [];

function ssePublish(eventType, data) {
  const payload = JSON.stringify({
    type: eventType, ts: new Date().toISOString(), ...data
  });
  for (const res of subscribers) {
    try { res.write(`data: ${payload}\n\n`); } catch { /* dead */ }
  }
}

app.get("/stream", (req, res) => {
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    "X-Accel-Buffering": "no"
  });
  res.flushHeaders();
  subscribers.push(res);
  // Keepalive + cleanup on disconnect
});
```

## Step 7 — Dashboard analytics endpoint

The `/api/dashboard` endpoint aggregates all the data the frontend needs in a single call:

- **Summary KPIs**: total sent, active shipments, delivery/open/click/bounce rates, avg delivery time, failures
- **Volume by hour**: hourly email counts for the last 24 hours
- **By notification type**: per-type sent/delivered/opened/clicked counts
- **By carrier**: per-carrier shipment counts, email volume, delivery rates

Each metric is computed with SQL aggregations against the SQLite database.

## Step 8 — Simulation engine

For demo mode, the simulation engine generates realistic email event chains:

1. **Burst simulation** (`POST /api/simulate`): creates N shipments, each with 2-4 emails
2. **Continuous simulation** (`POST /api/simulate/continuous`): `setInterval` generating shipments at a configured rate
3. **Event chains**: each email gets `setTimeout` chains — `sent` (immediate), `delivered` (1-3s), `opened` (2-5s), `clicked` (1-3s) — with realistic rates per notification type

Scenarios modify the distribution:
- **Normal**: standard weighted types
- **High Volume**: faster processing, simulating peak traffic
- **Delay Spike**: 40% of emails become delay alerts, some exceptions bounce

## Step 9 — Historical data seeding

On first startup in demo mode, the server generates ~24 hours of historical data inside a SQLite transaction:

```js
function seedHistoricalData() {
  const shipmentCount = 800 + Math.floor(Math.random() * 400);
  db.exec("BEGIN");
  // Generate shipments spread across 24 hours
  // Each with 2-4 emails and realistic event chains
  db.exec("COMMIT");
}
```

This gives the dashboard immediate visual density without waiting for simulated events.

## Step 10 — Live mode with Telnyx API

When `DEMO_MODE=false`, the `/api/send` endpoint sends real emails:

```js
const messages = shipments.map(({ shipment, email, html }) => ({
  from: { email: FROM_EMAIL, name: "ShipTrack Notifications" },
  to: [{ email: TO_EMAIL }],
  subject: email.subject,
  html_body: html,
  tracking_settings: { open_tracking: true, click_tracking: true },
  tags: ["logistics-dashboard", `shipment-${shipment.id}`],
}));

await fetch("https://api.telnyx.com/v2/email_messages/batch", {
  method: "POST",
  headers: {
    Authorization: `Bearer ${TELNYX_API_KEY}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({ messages }),
});
```

Delivery events arrive via webhooks or the polling fallback (every 5 seconds).

## Step 11 — Dashboard frontend

The dashboard is a single HTML file with vanilla CSS and JavaScript:

- **8 KPI cards** with animated number transitions
- **Volume chart**: pure CSS flexbox bars (no canvas library)
- **Delivery rate by type**: horizontal CSS bars with percentage fills
- **Notification type table**: per-type metrics with delivery and open rates
- **Carrier performance cards**: per-carrier delivery rates with meter bars
- **Live event feed**: filterable timeline with notification type and event type pills
- **SSE connection** with exponential backoff reconnection and polling fallback

The design system uses Telnyx green (`#00c08b`) with dark mode support and responsive breakpoints.

## Step 12 — Webhook handler

The webhook endpoint receives Telnyx email events and updates the database:

```js
app.post("/webhooks/email", (req, res) => {
  const data = req.body?.data || {};
  const eventType = (data.event_type || "").replace(/^email\./, "");
  const p = data.payload || {};
  const messageId = p.message_id || p.id || data.id;

  // Look up email by telnyx_message_id
  const emailRow = db.prepare(
    "SELECT id, shipment_id, notification_type FROM emails WHERE telnyx_message_id = ?"
  ).get(messageId);

  processEvent(eventType, emailRow?.id, emailRow?.shipment_id,
    emailRow?.notification_type, recipient, occurredAt);

  res.json({ status: "ok" });
});
```

## Step 13 — Live mode from the dashboard

When `TELNYX_API_KEY` is set (even with `DEMO_MODE=true`), the server auto-provisions an inbox via `GET /v2/email_inboxes` (creating one on `shared_inbound` if none exists) and exposes two endpoints:

- `GET /api/live/status` — returns inbox availability, from address, and inbox address
- `POST /api/live/send` — generates N shipments (1-100), sends one real email per shipment via `POST /v2/email_messages/batch` with open/click tracking

The dashboard fetches `/api/live/status` on load. When available, a **Send Live** button appears in the header. Clicking it opens a panel where you choose the count and hit **Send Real Emails**. The event poller picks up delivery events for live-sent messages regardless of demo mode.

```js
app.get("/api/live/status", (_req, res) => {
  res.json({
    available: !!TELNYX_API_KEY,
    from_email: FROM_EMAIL,
    inbox_address: INBOX_ADDRESS,
    demo_mode: DEMO_MODE,
  });
});
```

## Running

```bash
npm start
```

Open `http://localhost:3000`. Click **Simulate 50 Shipments** to generate traffic, then watch the KPIs, charts, and event feed update in real time.

For continuous simulation, toggle the **Continuous** switch and set the rate (shipments per minute).

To send real emails, add `TELNYX_API_KEY` to `.env`, restart the server, and click **Send Live** in the header.

## Next steps

- Connect a real sending domain for production email delivery
- Add recipient segmentation (different emails per customer)
- Integrate with a real logistics API for actual shipment tracking
- Add alerting rules (e.g., notify ops when bounce rate exceeds threshold)
- Scale with dedicated IPs for higher throughput
