# Guide — Email Sandbox Testing with Telnyx

Build a real-time dashboard that tests email failure scenarios using the Telnyx Email Sandbox. Send to 8 deterministic `@test.telnyx.com` addresses and watch delivered, bounced, failed, complained, and suppressed outcomes unfold in an animated timeline.

## Prerequisites

- **Node.js 22+** (for built-in `node:sqlite`)
- **Telnyx account** with an API key — [sign up](https://telnyx.com/sign-up) or [get a key](https://portal.telnyx.com/api-keys)

## Step 1: Create the project

```bash
mkdir email-sandbox-testing-nodejs && cd email-sandbox-testing-nodejs
npm init -y
```

Edit `package.json` — set `"type": "module"` and add Express:

```bash
npm install express@5
```

## Step 2: Configure environment variables

Create a `.env` file:

```
TELNYX_API_KEY=KEY_your_telnyx_api_key_here
FROM_EMAIL=onboarding@msgtelnyx.com
PORT=3000
```

## Step 3: Define the test addresses

The Telnyx Email Sandbox provides 8 deterministic addresses. Each one produces a predictable event chain when you send with `sandbox_mode: true`:

```js
const TEST_ADDRESSES = [
  { address: "delivered@test.telnyx.com",   label: "Delivered",   expected: "delivered",  desc: "Complete success path" },
  { address: "hard-bounce@test.telnyx.com", label: "Hard Bounce", expected: "bounced",    desc: "Permanent rejection (5.1.1)" },
  { address: "soft-bounce@test.telnyx.com", label: "Soft Bounce", expected: "bounced",    desc: "Transient failure (450)" },
  { address: "complaint@test.telnyx.com",   label: "Complaint",   expected: "complained", desc: "Recipient complaint signal" },
  { address: "suppressed@test.telnyx.com",  label: "Suppressed",  expected: "suppressed", desc: "Automatic suppression" },
  { address: "invalid@test.telnyx.com",     label: "Invalid",     expected: "failed",     desc: "Invalid recipient error" },
  { address: "dkim-fail@test.telnyx.com",   label: "DKIM Fail",   expected: "failed",     desc: "DKIM unavailable" },
  { address: "rate-limit@test.telnyx.com",  label: "Rate Limit",  expected: "failed",     desc: "Rate limit exceeded" },
];
```

## Step 4: Set up the server skeleton

Create `server.js` with Express, the .env loader (with override), and SQLite:

```js
import crypto from "node:crypto";
import { readFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import express from "express";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// .env loader with override — process.loadEnvFile won't override shell vars
try {
  const envPath = path.join(__dirname, ".env");
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    process.env[trimmed.slice(0, eq)] = trimmed.slice(eq + 1);
  }
} catch { /* no .env — fine */ }

const TELNYX_API_KEY = process.env.TELNYX_API_KEY || "";
const FROM_EMAIL = process.env.FROM_EMAIL || "onboarding@msgtelnyx.com";
const PORT = Number(process.env.PORT || 3000);
```

## Step 5: Create the database schema

Two tables — `emails` tracks each message sent, `events` records every status change:

```js
const dataDir = path.join(__dirname, "data");
mkdirSync(dataDir, { recursive: true });

const db = new DatabaseSync(path.join(dataDir, "sandbox.db"));
db.exec("PRAGMA journal_mode = WAL");
db.exec(`
  CREATE TABLE IF NOT EXISTS emails (
    id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL,
    test_address TEXT NOT NULL,
    expected_status TEXT NOT NULL,
    subject TEXT NOT NULL,
    status TEXT DEFAULT 'queued',
    telnyx_message_id TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  )
`);
db.exec(`
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email_id TEXT,
    test_address TEXT,
    event_type TEXT NOT NULL,
    detail TEXT,
    occurred_at TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  )
`);
```

## Step 6: Add the status state machine

Email statuses progress forward (queued → sent → delivered) and can reach terminal states (bounced, failed, complained, suppressed):

```js
const STATUS_PRIORITY = {
  queued: 0, sandbox: 1, sent: 2, delivered: 3, opened: 4, clicked: 5,
  bounced: 99, failed: 99, complained: 99, suppressed: 99,
};

function shouldUpdateStatus(current, incoming) {
  const cur = STATUS_PRIORITY[current] ?? -1;
  const inc = STATUS_PRIORITY[incoming] ?? -1;
  if (cur >= 99) return false;   // terminal states never change
  return inc > cur;
}
```

## Step 7: Implement SSE for real-time updates

Server-Sent Events push every status change to the browser instantly:

```js
const subscribers = [];

function ssePublish(eventType, data) {
  const payload = JSON.stringify({ type: eventType, ts: new Date().toISOString(), ...data });
  for (const res of subscribers) {
    try { res.write(`data: ${payload}\n\n`); } catch {}
  }
}

app.get("/stream", (req, res) => {
  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
  res.flushHeaders();
  subscribers.push(res);
  req.on("close", () => {
    const idx = subscribers.indexOf(res);
    if (idx !== -1) subscribers.splice(idx, 1);
  });
});
```

## Step 8: Build the sandbox send route

The key route: accept test addresses, send via the Telnyx batch API with `sandbox_mode: true`, and return email IDs for the frontend to track:

```js
app.post("/api/sandbox/send", async (req, res) => {
  const selected = req.body.addresses === "all"
    ? TEST_ADDRESSES
    : TEST_ADDRESSES.filter((t) => req.body.addresses.includes(t.address));

  const batchId = crypto.randomUUID();
  const messages = selected.map((t) => ({
    from: { email: FROM_EMAIL, name: "Sandbox Tester" },
    to: [{ email: t.address }],
    subject: `Sandbox Test: ${t.label}`,
    text_body: `Expected: ${t.expected}`,
  }));

  const response = await fetch("https://api.telnyx.com/v2/email_messages/batch", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${TELNYX_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ messages, sandbox_mode: true }),
  });

  const body = await response.json();
  // Map Telnyx IDs back to email records, publish SSE, trigger polling
  res.json({ batch_id: batchId, sent: body.data.length });
});
```

The critical detail is **`sandbox_mode: true`** at the top level of the batch request. This tells Telnyx to simulate the send without touching any real mail server.

## Step 9: Add the event poller

Sandbox events arrive almost instantly. Poll the events endpoint every 3 seconds to catch them:

```js
async function pollMessageStatuses() {
  const pending = db.prepare(
    "SELECT id, telnyx_message_id, test_address FROM emails WHERE status NOT IN ('delivered','bounced','failed','complained','suppressed')"
  ).all();

  for (const email of pending) {
    const resp = await fetch(
      `https://api.telnyx.com/v2/email_messages/${email.telnyx_message_id}/events`,
      { headers: { Authorization: `Bearer ${TELNYX_API_KEY}` } }
    );
    const body = await resp.json();
    for (const evt of body.data || []) {
      // Process each event: update DB, publish via SSE
    }
  }
}

setInterval(pollMessageStatuses, 3000);
```

## Step 10: Build the dashboard

Create `public/index.html` — a single-file dark-mode dashboard with:

1. **Test Address Grid** — 8 clickable cards with checkbox selection
2. **Batch Timeline** — animated horizontal lanes showing event progression per address
3. **KPI Cards** — total tests, match rate, success rate, failure rate
4. **Batch History** — expandable table of past batches
5. **Live Event Feed** — real-time event list with type filters

The dashboard connects to `/stream` for SSE events and calls `/api/sandbox/send` to trigger batches.

The "wow moment": click **Send All 8** and watch 8 different event chains animate simultaneously — delivered turns green, bounces flash amber, failures go red, and the match rate hits 100%.

## Running the app

```bash
npm start
```

Open `http://localhost:3000`, click **Send All 8**, and watch the sandbox in action.

## Next steps

- **Add webhook support**: Expose your server with ngrok and configure the webhook URL in the [Telnyx Portal](https://portal.telnyx.com) for real-time event delivery
- **Integrate into CI**: Call `POST /api/sandbox/send` from your test suite and assert the match rate is 100%
- **Test edge cases**: Send individual addresses to verify specific failure handling in your email pipeline
