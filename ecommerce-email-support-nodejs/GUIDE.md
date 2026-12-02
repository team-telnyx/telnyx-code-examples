# Guide: E-Commerce AI Email Support with Telnyx

This tutorial walks through building a Node.js application where an AI agent processes inbound customer support emails, identifies issues, looks up orders, takes action (replacements, exchanges, refunds), sends personalized replies, and displays every step in a real-time three-panel dashboard.

## Prerequisites

- **Node.js 22+** (required for built-in `node:sqlite`)
- A [Telnyx account](https://portal.telnyx.com) with an API key (optional — demo mode works without credentials)
- [ngrok](https://ngrok.com) or similar tunnel for receiving webhooks locally (live mode only)

## Step 1 — Project setup

Create the project and install the single dependency:

```bash
mkdir ecommerce-email-support-nodejs && cd ecommerce-email-support-nodejs
npm init -y
npm install express@5
```

Create a `.env` file:

```bash
TELNYX_API_KEY=KEY_your_api_key_here
FROM_EMAIL=support@yourdomain.com
PORT=3000
DEMO_MODE=true
```

Demo mode is enabled by default. The dashboard works with five pre-built scenarios and mock AI inference — no Telnyx credentials needed.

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

Node 22 ships a built-in `node:sqlite` module with a synchronous API (`DatabaseSync`). Five tables track customers, orders, support tickets, email threads, and AI reasoning steps:

```js
import { DatabaseSync } from "node:sqlite";

const db = new DatabaseSync(path.join(dataDir, "support.db"));
db.exec("PRAGMA journal_mode = WAL");

// customers — seed with 5 demo customers
// orders — seed with 10 realistic e-commerce orders
// tickets — support tickets with status tracking
// emails — inbound/outbound email thread per ticket
// ai_steps — every AI reasoning step (thinking, tool_call, tool_result, done)
```

Seed data includes five customers (Maria Santos, James Chen, Priya Patel, Lukas Weber, Noah Kim) and five orders with realistic products and prices.

## Step 4 — SSE for real-time updates

Server-Sent Events push every action to the browser dashboard:

```js
const subscribers = [];

function ssePublish(eventType, data) {
  const payload = JSON.stringify({ type: eventType, ts: new Date().toISOString(), ...data });
  for (const res of subscribers) {
    try { res.write(`data: ${payload}\n\n`); } catch { /* dead connection */ }
  }
}

app.get("/stream", (req, res) => {
  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
  res.flushHeaders();
  subscribers.push(res);
  // ... keepalive + cleanup on close
});
```

Eleven event types cover the full lifecycle: `ticket.created`, `ticket.updated`, `ticket.resolved`, `email.inbound`, `email.outbound`, `agent.thinking`, `agent.tool_call`, `agent.tool_result`, `agent.done`, `order.updated`, `demo.reset`.

## Step 5 — AI tool definitions

Six tools give the AI agent the ability to interact with the support system:

```js
const AI_TOOLS = [
  { type: "function", function: { name: "lookup_customer", ... } },
  { type: "function", function: { name: "lookup_order", ... } },
  { type: "function", function: { name: "check_return_eligibility", ... } },
  { type: "function", function: { name: "initiate_return", ... } },
  { type: "function", function: { name: "send_email_response", ... } },
  { type: "function", function: { name: "resolve_ticket", ... } },
];
```

Each tool maps to a function that reads/writes to SQLite and publishes SSE events. For example, `initiate_return` updates the order status, generates a new tracking number, and broadcasts an `order.updated` event that the dashboard renders instantly.

## Step 6 — The agentic loop

The core pattern: build messages, call AI inference, execute tool calls, loop until the AI stops calling tools:

```js
async function runAgentLoop(ticketId, customerEmail, subject, body) {
  const messages = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: `Customer email: ${customerEmail}\n...` },
  ];

  for (let i = 0; i < MAX_ITERATIONS; i++) {
    const data = DEMO_MODE
      ? mockInference(messages, ticketId)   // scripted responses
      : await callInference(messages);       // Telnyx AI API

    const msg = data.choices[0].message;

    if (msg.content) {
      ssePublish("agent.thinking", { ticket_id: ticketId, content: msg.content });
    }

    if (!msg.tool_calls) break;  // AI is done

    messages.push(msg);
    for (const tc of msg.tool_calls) {
      const result = executeTool(tc.function.name, JSON.parse(tc.function.arguments), ticketId);
      ssePublish("agent.tool_result", { ticket_id: ticketId, tool: tc.function.name, result });
      messages.push({ role: "tool", tool_call_id: tc.id, content: result });
    }
  }
}
```

## Step 7 — Demo mode with scripted scenarios

In demo mode, `mockInference()` returns pre-built tool-call sequences instead of calling the real AI API. Each scenario has 4-5 steps that advance through a step counter:

| Scenario | Steps | Outcome |
|----------|-------|---------|
| Damaged Item | lookup_customer → lookup_order → check_return_eligibility → initiate_return → send_email + resolve_ticket | Replacement shipped |
| Wrong Size | lookup_customer → lookup_order → check_return_eligibility → initiate_return → send_email + resolve_ticket | Exchange with label |
| Late Delivery | lookup_customer → lookup_order → send_email → resolve_ticket | Tracking + 15% discount |
| Return Request | lookup_customer → lookup_order → check_return_eligibility → initiate_return → send_email + resolve_ticket | Full refund |
| Promo Code | lookup_customer → lookup_order → initiate_return → send_email + resolve_ticket | Partial refund for missed discount |

Delays between steps (~1.2s) simulate real inference latency for a natural-feeling demo.

## Step 8 — Three-panel dashboard

The frontend is a single HTML file with vanilla CSS and JavaScript:

- **Left panel (260px)**: Ticket list with status badges (New/Processing/Resolved) and live timers
- **Center panel (flex)**: Email thread showing inbound (blue border) and outbound (green border) messages
- **Right panel (340px)**: Customer profile, order details with live status updates, and the AI reasoning chain

The AI reasoning chain shows every step appearing in real time — lookup customer, find order, check eligibility, initiate replacement, send email, resolve — with animated transitions and status icons.

## Step 9 — Recording mode

Press `Ctrl+Shift+R` to toggle recording mode — larger fonts, hidden dev controls — for video capture and screenshots.

## Step 10 — Webhook handler (live mode)

For production use, the `/webhooks/email` endpoint receives Telnyx `email.received` events and triggers the full AI loop:

```js
app.post("/webhooks/email", async (req, res) => {
  const data = req.body?.data || {};
  if (data.event_type !== "email.received") {
    return res.json({ status: "ignored" });
  }

  // Create customer + ticket + store email
  // Run agent loop asynchronously
  runAgentLoop(ticket.id, fromEmail, subject, body);
  res.json({ status: "ok", ticket_id: ticket.id });
});
```

## Running the demo

```bash
npm install
npm start
# Open http://localhost:3000
# Click "Damaged Item" to watch the AI resolve a support ticket in ~10 seconds
```

## Going live

1. Set `DEMO_MODE=false` in `.env`
2. Add your `TELNYX_API_KEY`
3. Set `FROM_EMAIL` to your verified sending domain
4. Expose your server: `ngrok http 3000`
5. Configure the webhook URL in Telnyx Portal → Email Settings
6. Send an email to your Telnyx-connected address — the AI processes it automatically
