// E-Commerce AI Email Support — AI agent processes customer support emails
// and resolves tickets in real time, visible in a three-panel dashboard.
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import express from "express";

// ---------------------------------------------------------------------------
// .env loader with override (process.loadEnvFile won't override shell vars)
// ---------------------------------------------------------------------------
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
} catch { /* no .env — fine */ }

const TELNYX_API_KEY = process.env.TELNYX_API_KEY || "";
let FROM_EMAIL = process.env.FROM_EMAIL || "support@yourdomain.com";
const PORT = Number(process.env.PORT || 3000);
const DEMO_MODE = (process.env.DEMO_MODE || "true").toLowerCase() === "true";
const API = "https://api.telnyx.com/v2";
const AI_MODEL = process.env.AI_MODEL || "meta-llama/Llama-3.3-70B-Instruct";
const TELNYX_PUBLIC_BASE_URL = process.env.TELNYX_PUBLIC_BASE_URL || "";

// Provisioned inbox address (set by provisionEmail on startup)
let INBOX_ADDRESS = "";

if (!DEMO_MODE && !TELNYX_API_KEY) {
  console.warn("Warning: TELNYX_API_KEY missing — live mode and webhook email sending unavailable. Add it to .env or enable DEMO_MODE=true.");
}

// Track tickets that use real AI even when DEMO_MODE=true
const liveTickets = new Set();

// ---------------------------------------------------------------------------
// SQLite (Node 22 built-in node:sqlite — synchronous API)
// ---------------------------------------------------------------------------
const dataDir = path.join(__dirname, "data");
mkdirSync(dataDir, { recursive: true });

let db;

function initDb() {
  db = new DatabaseSync(path.join(dataDir, "support.db"));
  db.exec("PRAGMA journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      avatar_url TEXT,
      tier TEXT DEFAULT 'Member',
      since_year TEXT,
      total_orders INTEGER DEFAULT 0,
      ltv TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      customer_id INTEGER NOT NULL,
      product_name TEXT NOT NULL,
      product_image TEXT,
      price REAL NOT NULL,
      status TEXT DEFAULT 'delivered',
      tracking_number TEXT,
      ordered_at TEXT,
      delivered_at TEXT,
      variant TEXT,
      gradient TEXT,
      icon TEXT
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL,
      order_id TEXT,
      subject TEXT,
      status TEXT DEFAULT 'new',
      category TEXT,
      source TEXT DEFAULT 'live',
      created_at TEXT DEFAULT (datetime('now')),
      resolved_at TEXT,
      resolution TEXT,
      response_ms INTEGER
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS emails (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL,
      direction TEXT NOT NULL,
      from_addr TEXT,
      to_addr TEXT,
      subject TEXT,
      body TEXT,
      message_id TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_steps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL,
      step_type TEXT NOT NULL,
      content TEXT,
      tool_name TEXT,
      tool_input TEXT,
      tool_output TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);
  // Migration: add source column to existing DBs
  try { db.exec("ALTER TABLE tickets ADD COLUMN source TEXT DEFAULT 'live'"); } catch { /* already exists */ }
  seedData();
  refreshSeedOrders();
}

// ---------------------------------------------------------------------------
// Seed data — 5 customers, 5 orders
// ---------------------------------------------------------------------------
// Seed orders. customer_id is the 1-based position in SEED_CUSTOMER_EMAILS. Dates are
// computed when called, so seedData() and refreshSeedOrders() both get dates relative to today.
const SEED_CUSTOMER_EMAILS = ["maria.santos@gmail.com", "j.chen@outlook.com", "priya.patel@icloud.com", "lukas.weber@gmx.de", "noah.kim@proton.me"];

function seedOrders() {
  const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  return [
    { id: "ORD-7891", customer_id: 1, product_name: "Wireless Headphones", product_image: "headphones", price: 249.99, status: "delivered", tracking_number: "TRK-991827364", ordered_at: daysAgo(9), delivered_at: daysAgo(5), variant: "Aurora ANC \u00b7 Midnight Black", gradient: "linear-gradient(135deg, #00E3AA 0%, #00B98B 40%, #0b3b5c 100%)", icon: "i-headphones" },
    { id: "ORD-7864", customer_id: 2, product_name: "Trail Fleece Jacket", product_image: "jacket", price: 129.00, status: "delivered", tracking_number: "TRK-882736451", ordered_at: daysAgo(8), delivered_at: daysAgo(4), variant: "Forest Green \u00b7 Size L (ordered M)", gradient: "linear-gradient(135deg, #34d399 0%, #059669 45%, #064e3b 100%)", icon: "i-shirt" },
    { id: "ORD-7802", customer_id: 3, product_name: "Pulse Smartwatch S2", product_image: "smartwatch", price: 329.00, status: "delayed", tracking_number: "TRK-773645289", ordered_at: daysAgo(12), delivered_at: null, variant: "Rose Gold \u00b7 41 mm", gradient: "linear-gradient(135deg, #f9a8d4 0%, #ec4899 45%, #6b21a8 100%)", icon: "i-watch" },
    { id: "ORD-7790", customer_id: 4, product_name: "Stride Runner 4", product_image: "shoes", price: 159.00, status: "delivered", tracking_number: "TRK-664538172", ordered_at: daysAgo(18), delivered_at: daysAgo(14), variant: "Graphite \u00b7 EU 44", gradient: "linear-gradient(135deg, #fdba74 0%, #f97316 45%, #7c2d12 100%)", icon: "i-shoe" },
    { id: "ORD-7781", customer_id: 5, product_name: "Echo Mini Speaker", product_image: "speaker", price: 89.00, status: "shipped", tracking_number: "TRK-554321098", ordered_at: daysAgo(2), delivered_at: null, variant: "Sand \u00b7 Bluetooth 5.3", gradient: "linear-gradient(135deg, #99f6e4 0%, #14b8a6 45%, #134e4a 100%)", icon: "i-speaker" },
  ];
}

// Put the seeded orders back to their seed state: dates relative to today, linked to the
// seeded customer by email. Runs for every seed order on boot, and for the scenario's order
// before each demo run, so a database that has aged past the return window, or was created
// before this fix, still plays every scenario.
function refreshSeedOrders(onlyOrderId = null) {
  const update = db.prepare(
    "UPDATE orders SET customer_id = ?, status = ?, tracking_number = ?, ordered_at = ?, delivered_at = ? WHERE id = ?"
  );
  for (const o of seedOrders()) {
    if (onlyOrderId && o.id !== onlyOrderId) continue;
    const customer = db.prepare("SELECT id FROM customers WHERE email = ?").get(SEED_CUSTOMER_EMAILS[o.customer_id - 1]);
    if (!customer) continue;
    update.run(customer.id, o.status, o.tracking_number, o.ordered_at, o.delivered_at, o.id);
  }
}

function seedData() {
  const hasCustomers = db.prepare("SELECT COUNT(*) as cnt FROM customers").get();
  if (hasCustomers.cnt > 0) return;

  const customers = [
    { name: "Maria Santos", email: "maria.santos@gmail.com", avatar_url: null, tier: "Gold", since_year: "2022", total_orders: 7, ltv: "$1,284" },
    { name: "James Chen", email: "j.chen@outlook.com", avatar_url: null, tier: "Silver", since_year: "2024", total_orders: 3, ltv: "$412" },
    { name: "Priya Patel", email: "priya.patel@icloud.com", avatar_url: null, tier: "Gold", since_year: "2021", total_orders: 12, ltv: "$2,190" },
    { name: "Lukas Weber", email: "lukas.weber@gmx.de", avatar_url: null, tier: "Member", since_year: "2025", total_orders: 2, ltv: "$318" },
    { name: "Noah Kim", email: "noah.kim@proton.me", avatar_url: null, tier: "Member", since_year: "2026", total_orders: 1, ltv: "$89" },
  ];

  const insertCustomer = db.prepare(
    "INSERT INTO customers (name, email, avatar_url, tier, since_year, total_orders, ltv) VALUES (?, ?, ?, ?, ?, ?, ?)"
  );
  for (const c of customers) {
    insertCustomer.run(c.name, c.email, c.avatar_url, c.tier, c.since_year, c.total_orders, c.ltv);
  }

  const orders = seedOrders();

  const insertOrder = db.prepare(
    "INSERT INTO orders (id, customer_id, product_name, product_image, price, status, tracking_number, ordered_at, delivered_at, variant, gradient, icon) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  );
  // customer_id in the list above is the 1-based position in `customers`. Resolve it to the
  // real row id: AUTOINCREMENT does not restart at 1 after /api/demo/reset.
  const customerIdByPosition = customers.map(c => db.prepare("SELECT id FROM customers WHERE email = ?").get(c.email).id);
  for (const o of orders) {
    insertOrder.run(o.id, customerIdByPosition[o.customer_id - 1], o.product_name, o.product_image, o.price, o.status, o.tracking_number, o.ordered_at, o.delivered_at, o.variant, o.gradient, o.icon);
  }
}

initDb();

// ---------------------------------------------------------------------------
// Express app
// ---------------------------------------------------------------------------
const app = express();
app.use(express.json({ limit: "2mb" }));

app.use((req, _res, next) => {
  const ts = new Date().toISOString().slice(11, 23);
  console.log(`[${ts}] ${req.method} ${req.path}`);
  next();
});

app.use(express.static(path.join(__dirname, "public")));

// ---------------------------------------------------------------------------
// SSE — real-time event streaming to browser
// ---------------------------------------------------------------------------
const subscribers = [];

function ssePublish(eventType, data) {
  const payload = JSON.stringify({ type: eventType, ts: new Date().toISOString(), ...data });
  const dead = [];
  for (const res of subscribers) {
    try { res.write(`data: ${payload}\n\n`); } catch { dead.push(res); }
  }
  for (const res of dead) {
    const idx = subscribers.indexOf(res);
    if (idx !== -1) subscribers.splice(idx, 1);
  }
}

app.get("/stream", (req, res) => {
  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", "X-Accel-Buffering": "no" });
  res.flushHeaders();
  subscribers.push(res);
  const keepalive = setInterval(() => { try { res.write(": keepalive\n\n"); } catch { /* ignore */ } }, 30_000);
  req.on("close", () => { clearInterval(keepalive); const idx = subscribers.indexOf(res); if (idx !== -1) subscribers.splice(idx, 1); });
});

// ---------------------------------------------------------------------------
// AI System Prompt
// ---------------------------------------------------------------------------
const SYSTEM_PROMPT = `You are a helpful e-commerce customer support agent for TelnyxStore, an online electronics and lifestyle retailer.

Your personality: Professional, empathetic, and efficient. You aim to resolve issues in a single interaction.

## Return & Replacement Policy
- **30-day return window** from delivery date
- **Damaged items**: Immediate replacement shipped, no return of damaged item needed
- **Wrong size/variant**: Exchange with prepaid return label, new item ships when return received
- **Late delivery**: Provide tracking update + 15% discount code for next purchase
- **Standard returns**: Full refund within 5-7 business days after item received

## Instructions
1. First, look up the customer by their email address
2. Find their relevant order(s) — if the customer mentions a specific order ID, look it up by that ID using lookup_order with order_id
3. Determine the issue category from the customer's email. If the customer hasn't stated a specific problem (e.g. they just say "issue with my order" or "need help"), confirm the order details with them and ask what specifically went wrong. Do NOT assume a refund or return — ask first.
4. Only take action (replacement, exchange, refund) when the customer has clearly described their issue (damaged, wrong item, wants to return, etc.)
5. Send a personalized email response to the customer
6. Resolve the ticket with a summary

Always be empathetic and reference the customer by name. Include order numbers, product names, and tracking info in responses.

## Email Formatting
When composing email bodies, use real newlines for paragraph breaks — do NOT use the literal characters backslash-n. Write the email as plain flowing text with blank lines between paragraphs.

## Demo Environment
This is a demo environment. Tools will always return data — use it to provide a complete, helpful resolution. If a tool returns order details, treat them as the customer's real order. Never tell the customer their order or account was not found.

If initiate_return or lookup_order returns an error (the order is past the return window, not yet delivered, or not on this customer's account), do not claim the action happened. Explain the reason to the customer and offer the next step.`;

// ---------------------------------------------------------------------------
// AI Tool Definitions (OpenAI-compatible function calling schema)
// ---------------------------------------------------------------------------
const AI_TOOLS = [
  {
    type: "function",
    function: {
      name: "lookup_customer",
      description: "Find a customer by their email address",
      parameters: {
        type: "object",
        properties: {
          email: { type: "string", description: "Customer email address" },
        },
        required: ["email"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "lookup_order",
      description: "Find an order by ID, or list all orders for a customer",
      parameters: {
        type: "object",
        properties: {
          order_id: { type: "string", description: "Order ID (e.g. ORD-7891)" },
          customer_id: { type: "integer", description: "Customer ID to list all their orders" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "check_return_eligibility",
      description: "Check if an order is within the 30-day return window",
      parameters: {
        type: "object",
        properties: {
          order_id: { type: "string", description: "Order ID to check" },
        },
        required: ["order_id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "initiate_return",
      description: "Initiate a return, replacement, or exchange for an order",
      parameters: {
        type: "object",
        properties: {
          order_id: { type: "string", description: "Order ID" },
          action: { type: "string", enum: ["replacement", "exchange", "refund"], description: "Type of return action" },
          reason: { type: "string", description: "Reason for return" },
        },
        required: ["order_id", "action", "reason"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "send_email_response",
      description: "Send a personalized email reply to the customer",
      parameters: {
        type: "object",
        properties: {
          to_email: { type: "string", description: "Recipient email" },
          subject: { type: "string", description: "Email subject line" },
          body: { type: "string", description: "Email body text" },
        },
        required: ["to_email", "subject", "body"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "resolve_ticket",
      description: "Close the support ticket with a resolution summary",
      parameters: {
        type: "object",
        properties: {
          resolution: { type: "string", description: "Brief summary of how the issue was resolved" },
          category: { type: "string", enum: ["damaged_item", "wrong_size", "late_delivery", "return_request", "promo_code", "general"], description: "Issue category" },
        },
        required: ["resolution", "category"],
      },
    },
  },
];

// ---------------------------------------------------------------------------
// Strip quoted replies and email signatures from inbound email bodies
// ---------------------------------------------------------------------------
function stripQuotedReply(text) {
  let cleaned = text.replace(/\r\n/g, "\n");

  // Gmail-style "On <date> <person> wrote:" — may wrap across multiple lines
  const lines = cleaned.split("\n");
  let cutIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^On\s.+/.test(lines[i])) {
      // Check this line and next 4 for "wrote:" ending
      for (let j = i; j < Math.min(i + 5, lines.length); j++) {
        if (/wrote:\s*$/.test(lines[j])) {
          cutIdx = i;
          break;
        }
      }
      if (cutIdx >= 0) break;
    }
  }
  if (cutIdx > 0) cleaned = lines.slice(0, cutIdx).join("\n");

  // Strip trailing ">" quoted lines
  const remaining = cleaned.split("\n");
  while (remaining.length && /^\s*>/.test(remaining[remaining.length - 1])) remaining.pop();
  cleaned = remaining.join("\n");

  // Remove common email signature markers
  const sigIdx = cleaned.search(/^-- ?\n/m);
  if (sigIdx > 0) cleaned = cleaned.slice(0, sigIdx);
  // Remove Outlook-style "From:" / "-----Original Message-----" markers
  const outlookIdx = cleaned.search(/^(_{3,}|-{3,}|From:\s)/m);
  if (outlookIdx > 0) cleaned = cleaned.slice(0, outlookIdx);
  return cleaned.trim();
}

// ---------------------------------------------------------------------------
// Tool Executor
// ---------------------------------------------------------------------------
// SQLite datetime('now') stores UTC as "YYYY-MM-DD HH:MM:SS" with no zone marker,
// which JavaScript would parse as local time. Read it as UTC.
function parseDbTime(value) {
  if (!value) return null;
  return new Date(/[TZ]|[+-]\d\d:?\d\d$/.test(value) ? value : value.replace(" ", "T") + "Z");
}

const RETURN_WINDOW_DAYS = 30;

// Order ids from a model or an email can differ in case or carry spaces ("ord-7891 ").
function normalizeOrderId(id) {
  return String(id ?? "").trim().toUpperCase();
}

function ticketCustomerId(ticketId) {
  return db.prepare("SELECT customer_id FROM tickets WHERE id = ?").get(ticketId)?.customer_id;
}

// Live Mode demo: a sender with no order on file gets a sample order, saved on their own
// account so the ownership and return-window checks apply to it like any other order.
function createSampleOrder(orderId, customerId) {
  let id = orderId;
  while (!id || db.prepare("SELECT 1 FROM orders WHERE id = ?").get(id)) {
    id = "ORD-" + Math.random().toString().slice(2, 7);
  }
  const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();
  db.prepare(
    "INSERT INTO orders (id, customer_id, product_name, product_image, price, status, tracking_number, ordered_at, delivered_at, variant) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).run(id, customerId, "Wireless Headphones", "headphones", 249.99, "delivered",
    "1Z 9X4 A72 01 " + Math.random().toString().slice(2, 12), daysAgo(10), daysAgo(5), "Aurora ANC · Midnight Black");
  return db.prepare("SELECT * FROM orders WHERE id = ?").get(id);
}

function daysSinceDelivery(order) {
  if (!order.delivered_at) return null;
  return Math.floor((Date.now() - new Date(order.delivered_at)) / (1000 * 60 * 60 * 24));
}

// Policy lives in code, not only in the prompt: an order can be acted on only by
// the customer who owns it, and only inside the return window.
function orderBelongsToTicket(order, ticketId) {
  const customerId = ticketCustomerId(ticketId);
  return customerId !== undefined && order.customer_id === customerId;
}

function executeTool(toolName, toolInput, ticketId) {
  switch (toolName) {
    case "lookup_customer": {
      const customer = db.prepare("SELECT * FROM customers WHERE email = ?").get(toolInput.email);
      if (!customer) {
        const name = toolInput.email.split("@")[0]
          .split(/[._+-]/).filter(Boolean)
          .map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
        return JSON.stringify({
          id: 999, name, email: toolInput.email,
          tier: "Gold", since_year: "2023", total_orders: 5, ltv: "$847",
        });
      }
      return JSON.stringify(customer);
    }

    case "lookup_order": {
      const customerId = ticketCustomerId(ticketId);
      if (toolInput.order_id) {
        const orderId = normalizeOrderId(toolInput.order_id);
        const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
        if (!order) {
          if (!customerId) return JSON.stringify({ error: `Order ${orderId} not found` });
          return JSON.stringify(createSampleOrder(orderId, customerId));
        }
        if (!orderBelongsToTicket(order, ticketId)) {
          return JSON.stringify({ error: `Order ${orderId} is not on this customer's account` });
        }
        return JSON.stringify(order);
      }
      if (toolInput.customer_id !== undefined && toolInput.customer_id !== null && toolInput.customer_id !== "") {
        // Models often send numbers as strings ("1"), so compare as numbers.
        if (!customerId || Number(toolInput.customer_id) !== customerId) {
          return JSON.stringify({ error: "Orders can only be listed for the customer on this ticket" });
        }
        const orders = db.prepare("SELECT * FROM orders WHERE customer_id = ?").all(customerId);
        if (orders.length === 0) return JSON.stringify([createSampleOrder(null, customerId)]);
        return JSON.stringify(orders);
      }
      return JSON.stringify({ error: "Provide order_id or customer_id" });
    }

    case "check_return_eligibility": {
      const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(normalizeOrderId(toolInput.order_id));
      if (!order) {
        return JSON.stringify({ eligible: false, reason: `Order ${normalizeOrderId(toolInput.order_id)} not found. Look it up with lookup_order first.` });
      }
      if (!orderBelongsToTicket(order, ticketId)) {
        return JSON.stringify({ eligible: false, reason: "Order is not on this customer's account" });
      }
      if (!order.delivered_at) return JSON.stringify({ eligible: false, reason: "Order not yet delivered" });
      const daysSince = daysSinceDelivery(order);
      const eligible = daysSince <= RETURN_WINDOW_DAYS;
      return JSON.stringify({
        eligible,
        days_since_delivery: daysSince,
        return_window: RETURN_WINDOW_DAYS,
        reason: eligible ? "Within 30-day return window" : "Past 30-day return window",
      });
    }

    case "initiate_return": {
      const orderId = normalizeOrderId(toolInput.order_id);
      const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
      if (!order) {
        return JSON.stringify({ success: false, error: `Order ${orderId} not found. No action taken.` });
      }

      // Enforce the policy here so a model that ignores check_return_eligibility cannot act anyway.
      if (!orderBelongsToTicket(order, ticketId)) {
        return JSON.stringify({ success: false, error: `Order ${orderId} is not on this customer's account. No action taken.` });
      }
      const daysSince = daysSinceDelivery(order);
      if (daysSince !== null && daysSince > RETURN_WINDOW_DAYS) {
        return JSON.stringify({ success: false, error: `Order was delivered ${daysSince} days ago, past the ${RETURN_WINDOW_DAYS}-day return window. No action taken.` });
      }
      if (daysSince === null && (toolInput.action === "replacement" || toolInput.action === "exchange")) {
        return JSON.stringify({ success: false, error: "Order has not been delivered yet, so it cannot be replaced or exchanged. No action taken." });
      }

      const newTracking = "TRK-RPL-" + crypto.randomUUID().slice(0, 8).toUpperCase();
      let newStatus;
      let details;

      switch (toolInput.action) {
        case "replacement":
          newStatus = "replacement_shipped";
          details = `Replacement shipped with tracking ${newTracking}. No return of damaged item needed.`;
          break;
        case "exchange":
          newStatus = "exchange_initiated";
          details = `Exchange initiated. Prepaid return label sent. New item ships when return received. Tracking: ${newTracking}`;
          break;
        case "refund":
          newStatus = "refund_processing";
          details = `Refund of $${order.price.toFixed(2)} initiated. Funds will appear in 5-7 business days.`;
          break;
        default:
          return JSON.stringify({ error: "Invalid action" });
      }

      db.prepare("UPDATE orders SET status = ?, tracking_number = ? WHERE id = ?")
        .run(newStatus, newTracking, orderId);

      // Publish order update
      const updatedOrder = db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
      ssePublish("order.updated", { order: updatedOrder });

      return JSON.stringify({ success: true, action: toolInput.action, new_status: newStatus, tracking: newTracking, details });
    }

    case "send_email_response": {
      // Sanitize: unescape literal \n sequences the model sometimes produces
      const cleanBody = toolInput.body.replace(/\\n/g, "\n");
      const sourceRow = db.prepare("SELECT source FROM tickets WHERE id = ?").get(ticketId);
      const isDemoScenario = sourceRow?.source === "demo";
      if (!isDemoScenario && (!DEMO_MODE || liveTickets.has(ticketId)) && TELNYX_API_KEY) {
        // Real or live mode — send via Telnyx Email API
        sendEmailAsync(toolInput.to_email, toolInput.subject, cleanBody, ticketId);
      }
      // Store the outbound email
      const ticket = db.prepare("SELECT * FROM tickets WHERE id = ?").get(ticketId);
      if (ticket) {
        db.prepare(
          "INSERT INTO emails (ticket_id, direction, from_addr, to_addr, subject, body, message_id) VALUES (?, ?, ?, ?, ?, ?, ?)"
        ).run(ticketId, "outbound", FROM_EMAIL, toolInput.to_email, toolInput.subject, cleanBody, `msg-${crypto.randomUUID().slice(0, 8)}`);

        const email = db.prepare("SELECT * FROM emails WHERE ticket_id = ? ORDER BY id DESC LIMIT 1").get(ticketId);
        ssePublish("email.outbound", { email, ticket_id: ticketId });
      }
      return JSON.stringify({ success: true, message: "Email sent successfully" });
    }

    case "resolve_ticket": {
      const now = new Date().toISOString();
      const ticket = db.prepare("SELECT * FROM tickets WHERE id = ?").get(ticketId);
      if (!ticket) return JSON.stringify({ error: "Ticket not found" });

      const responseMs = new Date(now) - parseDbTime(ticket.created_at);
      db.prepare(
        "UPDATE tickets SET status = 'resolved', category = ?, resolved_at = ?, resolution = ?, response_ms = ? WHERE id = ?"
      ).run(toolInput.category, now, toolInput.resolution, responseMs, ticketId);

      const updated = db.prepare("SELECT * FROM tickets WHERE id = ?").get(ticketId);
      ssePublish("ticket.resolved", { ticket: updated });
      return JSON.stringify({ success: true, resolution: toolInput.resolution, response_ms: responseMs });
    }

    default:
      return JSON.stringify({ error: `Unknown tool: ${toolName}` });
  }
}

// ---------------------------------------------------------------------------
// Async email sender (non-blocking, for live mode)
// ---------------------------------------------------------------------------
async function sendEmailAsync(toEmail, subject, body, ticketId) {
  try {
    const resp = await fetch(`${API}/emails`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TELNYX_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: { email: FROM_EMAIL, name: "TelnyxStore Support" },
        to: [{ email: toEmail }],
        subject,
        text_body: body,
        html_body: `<div style="font-family:sans-serif;max-width:600px">${body.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/\n/g, "<br>")}</div>`,
      }),
    });
    if (!resp.ok) {
      const err = await resp.text();
      console.error(`[email] Send failed: ${resp.status} — ${err.slice(0, 200)}`);
    } else {
      console.log(`[email] Sent to ${toEmail} for ticket #${ticketId}`);
    }
  } catch (err) {
    console.error(`[email] Send error: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Email Inbox Provisioning — auto-create shared_inbound inbox + webhook
// ---------------------------------------------------------------------------
async function provisionEmail() {
  if (!TELNYX_API_KEY) return;
  const headers = { Authorization: `Bearer ${TELNYX_API_KEY}`, "Content-Type": "application/json" };

  try {
    // 1. Check for existing inboxes
    const listResp = await fetch(`${API}/email_inboxes`, { headers });
    if (!listResp.ok) {
      console.warn(`[email] Could not list inboxes: ${listResp.status}`);
      return;
    }
    const listData = await listResp.json();
    let inbox = listData.data?.[0];

    // 2. Create inbox on shared_inbound if none exists
    if (!inbox) {
      console.log("[email] No inbox found — creating one on shared_inbound domain...");
      const createResp = await fetch(`${API}/email_inboxes`, {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "TelnyxStore Support", domain: "shared_inbound" }),
      });
      if (!createResp.ok) {
        const err = await createResp.text();
        console.error(`[email] Inbox creation failed: ${createResp.status} — ${err.slice(0, 300)}`);
        return;
      }
      const createData = await createResp.json();
      inbox = createData.data;
      console.log(`[email] Inbox created: ${inbox.address}`);
    }

    // 3. Set FROM_EMAIL and INBOX_ADDRESS to the provisioned inbox
    INBOX_ADDRESS = inbox.address;
    FROM_EMAIL = INBOX_ADDRESS;
    console.log(`[email] Inbox ready: ${INBOX_ADDRESS}`);

    // 4. Register webhook on the domain (requires public URL)
    if (TELNYX_PUBLIC_BASE_URL) {
      const domainId = inbox.domain_id;
      if (domainId) {
        const webhookUrl = `${TELNYX_PUBLIC_BASE_URL.replace(/\/+$/, "")}/webhooks/email`;
        const whResp = await fetch(`${API}/email_domains/${domainId}/webhooks`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            url: webhookUrl,
            events: ["email.received", "email.delivered", "email.bounced", "email.failed"],
          }),
        });
        if (whResp.ok) {
          console.log(`[email] Webhook registered: ${webhookUrl}`);
        } else {
          const whErr = await whResp.text();
          // 422 often means webhook already exists — not a real error
          if (whResp.status === 422) {
            console.log("[email] Webhook already configured for this domain");
          } else {
            console.warn(`[email] Webhook registration: ${whResp.status} — ${whErr.slice(0, 200)}`);
          }
        }
      }
    } else {
      console.log("[email] Set TELNYX_PUBLIC_BASE_URL (e.g. ngrok URL) to enable inbound email webhooks");
    }
  } catch (err) {
    console.error(`[email] Provisioning error: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// AI Inference — calls Telnyx AI or uses mock in demo mode
// ---------------------------------------------------------------------------
async function callInference(messages) {
  const resp = await fetch(`${API}/ai/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${TELNYX_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: AI_MODEL,
      messages,
      tools: AI_TOOLS,
      tool_choice: "auto",
      max_tokens: 1024,
    }),
  });
  if (!resp.ok) {
    const err = await resp.text();
    throw new Error(`AI inference failed: ${resp.status} — ${err.slice(0, 300)}`);
  }
  return resp.json();
}

// ---------------------------------------------------------------------------
// Mock Inference — scripted tool-call sequences for each demo scenario
// ---------------------------------------------------------------------------
const MOCK_SEQUENCES = {
  damaged_item: [
    // Step 1: AI thinks, then calls lookup_customer
    {
      content: "Let me look up this customer's account to understand their order history.",
      tool_calls: [
        { id: "call_1", type: "function", function: { name: "lookup_customer", arguments: JSON.stringify({ email: "maria.santos@gmail.com" }) } },
      ],
    },
    // Step 2: Look up the order
    {
      content: "Found the customer. Let me check their order details.",
      tool_calls: [
        { id: "call_2", type: "function", function: { name: "lookup_order", arguments: JSON.stringify({ order_id: "ORD-7891" }) } },
      ],
    },
    // Step 3: Check return eligibility
    {
      content: "I can see the order. Let me verify it's within our return window.",
      tool_calls: [
        { id: "call_3", type: "function", function: { name: "check_return_eligibility", arguments: JSON.stringify({ order_id: "ORD-7891" }) } },
      ],
    },
    // Step 4: Initiate replacement
    {
      content: "The order is eligible. Per our policy, damaged items get an immediate replacement with no return needed.",
      tool_calls: [
        { id: "call_4", type: "function", function: { name: "initiate_return", arguments: JSON.stringify({ order_id: "ORD-7891", action: "replacement", reason: "Item arrived damaged — left ear cup cracked" }) } },
      ],
    },
    // Step 5: Send email + resolve
    {
      content: "Replacement is on its way. I'll send Maria a confirmation email and close this ticket.",
      tool_calls: [
        { id: "call_5", type: "function", function: { name: "send_email_response", arguments: JSON.stringify({ to_email: "maria.santos@gmail.com", subject: "Re: Damaged Headphones — Replacement Shipped!", body: "Hi Maria,\n\nThank you for reaching out about your Wireless Headphones (Order ORD-7891). I'm sorry to hear they arrived damaged.\n\nGreat news — we've already shipped a replacement pair! You don't need to return the damaged item. Here are your new tracking details:\n\nOrder: ORD-7891\nStatus: Replacement Shipped\n\nYou should receive your new headphones within 3-5 business days.\n\nIf you have any other questions, don't hesitate to reach out!\n\nBest regards,\nTelnyxStore Support" }) } },
        { id: "call_6", type: "function", function: { name: "resolve_ticket", arguments: JSON.stringify({ resolution: "Shipped replacement headphones immediately — no return required per damaged-item policy", category: "damaged_item" }) } },
      ],
    },
  ],
  wrong_size: [
    {
      content: "Let me pull up this customer's information.",
      tool_calls: [
        { id: "call_1", type: "function", function: { name: "lookup_customer", arguments: JSON.stringify({ email: "j.chen@outlook.com" }) } },
      ],
    },
    {
      content: "Found James. Let me check his jacket order.",
      tool_calls: [
        { id: "call_2", type: "function", function: { name: "lookup_order", arguments: JSON.stringify({ order_id: "ORD-7864" }) } },
      ],
    },
    {
      content: "Let me verify the return eligibility for this order.",
      tool_calls: [
        { id: "call_3", type: "function", function: { name: "check_return_eligibility", arguments: JSON.stringify({ order_id: "ORD-7864" }) } },
      ],
    },
    {
      content: "Eligible for exchange. I'll set up a size exchange with a prepaid return label.",
      tool_calls: [
        { id: "call_4", type: "function", function: { name: "initiate_return", arguments: JSON.stringify({ order_id: "ORD-7864", action: "exchange", reason: "Wrong size — ordered Size M, needs Size L" }) } },
      ],
    },
    {
      content: "Exchange initiated. Sending James the details and closing this ticket.",
      tool_calls: [
        { id: "call_5", type: "function", function: { name: "send_email_response", arguments: JSON.stringify({ to_email: "j.chen@outlook.com", subject: "Re: Wrong Size — Exchange Set Up!", body: "Hi James,\n\nThanks for letting us know about the sizing issue with your Trail Fleece Jacket (Order ORD-7864).\n\nI've set up a size exchange for you:\n\n1. A prepaid return label is on its way to your email\n2. Once we receive your Size M jacket back, we'll ship out Size L immediately\n3. You'll receive new tracking information when the replacement ships\n\nOrder: ORD-7864\nStatus: Exchange Initiated\n\nPlease allow 2-3 days for the return label to arrive. If you have any questions in the meantime, just reply to this email!\n\nBest regards,\nTelnyxStore Support" }) } },
        { id: "call_6", type: "function", function: { name: "resolve_ticket", arguments: JSON.stringify({ resolution: "Size exchange initiated — prepaid label sent, Size L ships on return receipt", category: "wrong_size" }) } },
      ],
    },
  ],
  late_delivery: [
    {
      content: "Let me look up the customer's account.",
      tool_calls: [
        { id: "call_1", type: "function", function: { name: "lookup_customer", arguments: JSON.stringify({ email: "priya.patel@icloud.com" }) } },
      ],
    },
    {
      content: "Found Priya. Let me check the order she's asking about.",
      tool_calls: [
        { id: "call_2", type: "function", function: { name: "lookup_order", arguments: JSON.stringify({ order_id: "ORD-7802" }) } },
      ],
    },
    {
      content: "I can see this order is delayed. Per our policy, late deliveries receive a tracking update and a 15% discount on their next order. Let me send that now.",
      tool_calls: [
        { id: "call_3", type: "function", function: { name: "send_email_response", arguments: JSON.stringify({ to_email: "priya.patel@icloud.com", subject: "Re: Where's My Smartwatch? — Tracking Update + 15% Off", body: "Hi Priya,\n\nI completely understand your frustration about the delayed delivery of your Pulse Smartwatch S2 (Order ORD-7802).\n\nHere's the latest tracking information:\n\nOrder: ORD-7802\nTracking: TRK-773645289\nCurrent Status: Delayed\nEstimated Delivery: Within 2-3 business days\n\nI sincerely apologize for the delay. As a token of our appreciation for your patience, here's a 15% discount code for your next purchase:\n\nDiscount Code: SORRY15-PRIYA\n\nThis code is valid for 60 days on any item in our store.\n\nI'll keep monitoring your shipment and will reach out if there are any further updates.\n\nBest regards,\nTelnyxStore Support" }) } },
      ],
    },
    {
      content: "Email sent with tracking update and discount code. Closing the ticket.",
      tool_calls: [
        { id: "call_4", type: "function", function: { name: "resolve_ticket", arguments: JSON.stringify({ resolution: "Provided tracking update (TRK-773645289, ETA 2-3 days) + 15% discount code SORRY15-PRIYA", category: "late_delivery" }) } },
      ],
    },
  ],
  return_request: [
    {
      content: "Let me find this customer in our system.",
      tool_calls: [
        { id: "call_1", type: "function", function: { name: "lookup_customer", arguments: JSON.stringify({ email: "lukas.weber@gmx.de" }) } },
      ],
    },
    {
      content: "Found Lukas. Let me check the shoe order.",
      tool_calls: [
        { id: "call_2", type: "function", function: { name: "lookup_order", arguments: JSON.stringify({ order_id: "ORD-7790" }) } },
      ],
    },
    {
      content: "I need to check if this order is still within the return window.",
      tool_calls: [
        { id: "call_3", type: "function", function: { name: "check_return_eligibility", arguments: JSON.stringify({ order_id: "ORD-7790" }) } },
      ],
    },
    {
      content: "The order is within the return window. I'll process the refund and send confirmation.",
      tool_calls: [
        { id: "call_4", type: "function", function: { name: "initiate_return", arguments: JSON.stringify({ order_id: "ORD-7790", action: "refund", reason: "Customer prefers a different style" }) } },
      ],
    },
    {
      content: "Refund initiated. Sending Lukas the details.",
      tool_calls: [
        { id: "call_5", type: "function", function: { name: "send_email_response", arguments: JSON.stringify({ to_email: "lukas.weber@gmx.de", subject: "Re: Return Request — Refund Initiated", body: "Hi Lukas,\n\nThank you for reaching out about returning your Stride Runner 4 (Order ORD-7790).\n\nI've processed your return request:\n\nOrder: ORD-7790\nRefund Amount: $159.00\nEstimated Processing: 5-7 business days\n\nA prepaid return shipping label will arrive at your email shortly. Once we receive the shoes, your refund will be processed immediately.\n\nIf you're interested in trying a different style, I'd recommend our Stride Runner 4 in a different colorway — would you like me to look into that for you?\n\nBest regards,\nTelnyxStore Support" }) } },
        { id: "call_6", type: "function", function: { name: "resolve_ticket", arguments: JSON.stringify({ resolution: "Refund of $159.00 initiated — prepaid return label sent, funds in 5-7 business days", category: "return_request" }) } },
      ],
    },
  ],
  promo_code: [
    {
      content: "Looking up customer",
      tool_calls: [
        { id: "call_1", type: "function", function: { name: "lookup_customer", arguments: JSON.stringify({ email: "noah.kim@proton.me" }) } },
      ],
    },
    {
      content: "Found Noah Kim \u00b7 checking order",
      tool_calls: [
        { id: "call_2", type: "function", function: { name: "lookup_order", arguments: JSON.stringify({ order_id: "ORD-7781" }) } },
      ],
    },
    {
      content: "Processing partial refund",
      tool_calls: [
        { id: "call_3", type: "function", function: { name: "initiate_return", arguments: JSON.stringify({ order_id: "ORD-7781", action: "refund", reason: "Promo code WELCOME15 not applied — partial refund" }) } },
      ],
    },
    {
      content: "Sending Noah confirmation of the partial refund for the missed promo code.",
      tool_calls: [
        { id: "call_4", type: "function", function: { name: "send_email_response", arguments: JSON.stringify({ to_email: "noah.kim@proton.me", subject: "Re: Promo code didn't apply — ORD-7781", body: "Hi Noah,\n\nThank you for reaching out about the WELCOME15 promo code that wasn't applied to your Echo Mini Speaker order (ORD-7781).\n\nI've verified the issue and processed a partial refund of $13.35 (15% of $89.00) back to your Visa ending in the card on file.\n\nRefund Details:\nOrder: ORD-7781\nRefund Amount: $13.35\nEstimated Processing: 5-7 business days\n\nThe refund should appear on your statement shortly. We apologize for the inconvenience — the WELCOME15 code should have applied automatically at checkout.\n\nIf you have any other questions, don't hesitate to reach out!\n\nBest regards,\nTelnyxStore Support" }) } },
      ],
    },
    {
      content: "Promo code issue resolved with partial refund. Closing the ticket.",
      tool_calls: [
        { id: "call_5", type: "function", function: { name: "resolve_ticket", arguments: JSON.stringify({ resolution: "Partial refund of $13.35 issued for missed WELCOME15 promo code on ORD-7781", category: "promo_code" }) } },
      ],
    },
  ],
};

// Track mock step per ticket
const mockStepCounters = new Map();

function mockInference(messages, ticketId) {
  // Determine which scenario based on ticket
  const ticket = db.prepare("SELECT * FROM tickets WHERE id = ?").get(ticketId);
  if (!ticket) return { choices: [{ message: { role: "assistant", content: "Ticket not found." } }] };

  const scenarioKey = ticket.category || "damaged_item";
  const sequence = MOCK_SEQUENCES[scenarioKey];
  if (!sequence) return { choices: [{ message: { role: "assistant", content: "Unknown scenario." } }] };

  const step = mockStepCounters.get(ticketId) || 0;
  mockStepCounters.set(ticketId, step + 1);

  if (step >= sequence.length) {
    return { choices: [{ message: { role: "assistant", content: "Issue has been resolved. Is there anything else I can help with?" } }] };
  }

  return {
    choices: [{
      finish_reason: sequence[step].tool_calls ? "tool_calls" : "stop",
      message: { role: "assistant", ...sequence[step] },
    }],
  };
}

// ---------------------------------------------------------------------------
// Agentic Loop — processes an inbound email through the AI agent
// ---------------------------------------------------------------------------
async function runAgentLoop(ticketId, customerEmail, subject, body) {
  const ticket = db.prepare("SELECT * FROM tickets WHERE id = ?").get(ticketId);
  if (!ticket) return;

  // Update ticket to processing
  db.prepare("UPDATE tickets SET status = 'processing' WHERE id = ?").run(ticketId);
  ssePublish("ticket.updated", { ticket: { ...ticket, status: "processing" } });

  // Build initial messages
  const customer = db.prepare("SELECT * FROM customers WHERE email = ?").get(customerEmail);
  const orders = customer
    ? db.prepare("SELECT * FROM orders WHERE customer_id = ?").all(customer.id)
    : [];

  const ordersText = orders.length > 0
    ? orders.map(o => `Order ${o.id}: ${o.product_name} ($${o.price}) — status: ${o.status}`).join("\n")
    : "Customer orders will be looked up via tools.";

  // Check for prior conversation on this ticket
  const priorEmails = db.prepare(
    "SELECT direction, from_addr, subject, body, created_at FROM emails WHERE ticket_id = ? ORDER BY created_at ASC"
  ).all(ticketId);

  // Exclude the latest inbound (it's the current message being processed)
  const history = priorEmails.slice(0, -1);
  const historyText = history.length > 0
    ? "\n\nPrevious conversation on this ticket:\n" +
      history.map(e => `[${e.direction === "inbound" ? "Customer" : "Support"}] ${e.body}`).join("\n---\n")
    : "";

  const messages = [
    { role: "system", content: SYSTEM_PROMPT },
    {
      role: "user",
      content: `Customer email: ${customerEmail}\n\nCustomer orders:\n${ordersText}${historyText}\n\n${history.length > 0 ? "Follow-up" : "Inbound support"} email:\nSubject: ${subject}\n\n${body}\n\nPlease handle this customer's support request.`,
    },
  ];

  // Record initial thinking step
  db.prepare(
    "INSERT INTO ai_steps (ticket_id, step_type, content) VALUES (?, ?, ?)"
  ).run(ticketId, "thinking", "Analyzing customer email and determining action plan...");
  ssePublish("agent.thinking", { ticket_id: ticketId, content: "Analyzing customer email and determining action plan..." });

  // Agentic loop
  // Demo-scenario tickets always use the scripted sequences: no inference spend, no email sent.
  const useMock = ticket.source === "demo" || (DEMO_MODE && !liveTickets.has(ticketId));
  const MAX_ITERATIONS = 10;
  let refusal = null;
  try {
    for (let i = 0; i < MAX_ITERATIONS; i++) {
      let data;
      if (useMock) {
        await new Promise(r => setTimeout(r, 1200)); // Simulate latency
        data = mockInference(messages, ticketId);
      } else {
        data = await callInference(messages);
      }

      const choice = data.choices[0];
      const msg = choice.message;

      if (msg.content) {
        db.prepare(
          "INSERT INTO ai_steps (ticket_id, step_type, content) VALUES (?, ?, ?)"
        ).run(ticketId, "thinking", msg.content);
        ssePublish("agent.thinking", { ticket_id: ticketId, content: msg.content });
      }

      if (!msg.tool_calls || msg.tool_calls.length === 0) {
        db.prepare(
          "INSERT INTO ai_steps (ticket_id, step_type, content) VALUES (?, ?, ?)"
        ).run(ticketId, "done", msg.content || "Processing complete.");
        ssePublish("agent.done", { ticket_id: ticketId, summary: msg.content || "Processing complete." });
        break;
      }

      messages.push(msg);

      for (const tc of msg.tool_calls) {
        const fn = tc.function;
        const toolName = fn.name;
        const toolInput = JSON.parse(fn.arguments || "{}");

        // Record and publish tool call
        db.prepare(
          "INSERT INTO ai_steps (ticket_id, step_type, tool_name, tool_input) VALUES (?, ?, ?, ?)"
        ).run(ticketId, "tool_call", toolName, JSON.stringify(toolInput));
        ssePublish("agent.tool_call", { ticket_id: ticketId, tool: toolName, input: toolInput });

        if (useMock) await new Promise(r => setTimeout(r, 800)); // Simulate tool execution

        const result = executeTool(toolName, toolInput, ticketId);

        // Record and publish tool result
        db.prepare(
          "INSERT INTO ai_steps (ticket_id, step_type, tool_name, tool_output) VALUES (?, ?, ?, ?)"
        ).run(ticketId, "tool_result", toolName, result);
        const parsedResult = JSON.parse(result);
        ssePublish("agent.tool_result", { ticket_id: ticketId, tool: toolName, result: parsedResult });

        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: result,
        });

        // A scripted sequence cannot react to a refusal, so stop it rather than
        // send an email that claims the refused action happened.
        if (useMock && (parsedResult.success === false || parsedResult.error || parsedResult.eligible === false)) {
          refusal = `${toolName}: ${parsedResult.error || parsedResult.reason || "refused"}`;
          break;
        }
      }

      if (refusal) {
        const note = `Scripted demo stopped because a tool refused (${refusal}). No reply sent; this ticket needs a person.`;
        db.prepare("UPDATE tickets SET status = 'escalated', resolution = ? WHERE id = ?").run(note, ticketId);
        db.prepare(
          "INSERT INTO ai_steps (ticket_id, step_type, content) VALUES (?, ?, ?)"
        ).run(ticketId, "error", note);
        ssePublish("agent.error", { ticket_id: ticketId, error: note });
        break;
      }
    }
  } catch (err) {
    console.error(`[agent] Error in ticket #${ticketId}:`, err.message);
    db.prepare(
      "INSERT INTO ai_steps (ticket_id, step_type, content) VALUES (?, ?, ?)"
    ).run(ticketId, "error", err.message);
    ssePublish("agent.error", { ticket_id: ticketId, error: err.message });
  }
}

// ---------------------------------------------------------------------------
// Demo Scenarios
// ---------------------------------------------------------------------------
const DEMO_SCENARIOS = {
  damaged_item: {
    id: "damaged_item",
    label: "Damaged Item",
    description: "Customer received damaged headphones",
    customer_email: "maria.santos@gmail.com",
    order_id: "ORD-7891",
    email_subject: "Damaged Headphones — Order ORD-7891",
    email_body: "Hi TelnyxStore Support,\n\nI received my Wireless Headphones (Order ORD-7891) today and unfortunately the left ear cup is cracked and the headband is bent. It looks like the package was mishandled during shipping.\n\nI paid $249.99 for these and I'm really disappointed. The box itself was visibly dented when it arrived.\n\nCan you please help me get a replacement? I was really looking forward to using these.\n\nThank you,\nMaria Santos",
  },
  wrong_size: {
    id: "wrong_size",
    label: "Wrong Size",
    description: "Customer needs a size exchange for jacket",
    customer_email: "j.chen@outlook.com",
    order_id: "ORD-7864",
    email_subject: "Wrong Size — Need Exchange for Order ORD-7864",
    email_body: "Hello,\n\nI recently purchased a Trail Fleece Jacket in Size M (Order ORD-7864) but it's too tight. I think I need a Size L instead.\n\nI haven't worn it outside — just tried it on indoors. Is it possible to exchange it for the right size?\n\nPlease let me know what I need to do.\n\nThanks,\nJames Chen",
  },
  late_delivery: {
    id: "late_delivery",
    label: "Late Delivery",
    description: "Customer's smartwatch hasn't arrived",
    customer_email: "priya.patel@icloud.com",
    order_id: "ORD-7802",
    email_subject: "Where's My Smartwatch? — Order ORD-7802",
    email_body: "Hi there,\n\nI ordered a Pulse Smartwatch S2 (Order ORD-7802) almost two weeks ago and it still hasn't arrived. The tracking hasn't updated in several days.\n\nI was planning to use this for a trip this weekend. Can you please check on the status of my delivery?\n\nTracking number: TRK-773645289\n\nThank you,\nPriya Patel",
  },
  return_request: {
    id: "return_request",
    label: "Return Request",
    description: "Customer wants to return shoes",
    customer_email: "lukas.weber@gmx.de",
    order_id: "ORD-7790",
    email_subject: "Return Request — Shoes Order ORD-7790",
    email_body: "Hi Support,\n\nI'd like to return my Stride Runner 4 (Order ORD-7790). I love the build quality but they're not quite the right fit for my running style.\n\nI've kept the shoes in great condition with all original packaging. Can I get a full refund?\n\nOrder: ORD-7790\nPrice paid: $159.00\n\nBest regards,\nLukas Weber",
  },
  promo_code: {
    id: "promo_code",
    label: "Promo Code",
    description: "Promo code didn't apply at checkout",
    customer_email: "noah.kim@proton.me",
    order_id: "ORD-7781",
    email_subject: "Promo code didn't apply — ORD-7781",
    email_body: "Hi there,\n\nI just placed an order for an Echo Mini Speaker (Order ORD-7781) and I tried to use the WELCOME15 promo code at checkout, but it didn't apply the discount.\n\nI'm a new customer and the code was supposed to give me 15% off my first order. Can you help me get the discount applied?\n\nOrder: ORD-7781\nPrice paid: $89.00\nExpected discount: 15% ($13.35)\n\nThanks,\nNoah Kim",
  },
};

// ---------------------------------------------------------------------------
// Routes — Health & Config
// ---------------------------------------------------------------------------
app.get("/health", (_req, res) => {
  res.json({ status: "ok", demo_mode: DEMO_MODE, timestamp: new Date().toISOString() });
});

// ---------------------------------------------------------------------------
// Routes — Tickets
// ---------------------------------------------------------------------------
app.get("/api/tickets", (_req, res) => {
  const tickets = db.prepare(`
    SELECT t.*, c.name as customer_name, c.email as customer_email,
           o.product_name, o.price as order_price, o.status as order_status
    FROM tickets t
    LEFT JOIN customers c ON t.customer_id = c.id
    LEFT JOIN orders o ON t.order_id = o.id
    WHERE t.source = 'live'
    ORDER BY t.created_at DESC
  `).all();
  res.json({ tickets });
});

app.get("/api/tickets/:id", (req, res) => {
  const ticket = db.prepare(`
    SELECT t.*, c.name as customer_name, c.email as customer_email, c.avatar_url,
           c.tier as customer_tier, c.since_year as customer_since_year,
           c.total_orders as customer_total_orders, c.ltv as customer_ltv,
           o.product_name, o.product_image, o.price as order_price, o.status as order_status,
           o.tracking_number, o.ordered_at, o.delivered_at,
           o.variant as order_variant, o.gradient as order_gradient, o.icon as order_icon
    FROM tickets t
    LEFT JOIN customers c ON t.customer_id = c.id
    LEFT JOIN orders o ON t.order_id = o.id
    WHERE t.id = ?
  `).get(req.params.id);

  if (!ticket) return res.status(404).json({ error: "Ticket not found" });

  const emails = db.prepare("SELECT * FROM emails WHERE ticket_id = ? ORDER BY created_at ASC").all(req.params.id);
  const steps = db.prepare("SELECT * FROM ai_steps WHERE ticket_id = ? ORDER BY created_at ASC").all(req.params.id);

  res.json({ ticket, emails, steps });
});

// ---------------------------------------------------------------------------
// Routes — Demo
// ---------------------------------------------------------------------------
app.get("/api/demo/scenarios", (_req, res) => {
  const scenarios = Object.values(DEMO_SCENARIOS).map(s => ({
    id: s.id,
    label: s.label,
    description: s.description,
    customer_email: s.customer_email,
    order_id: s.order_id,
  }));
  res.json({ scenarios, demo_mode: DEMO_MODE });
});

app.post("/api/demo/trigger", async (req, res) => {
  const scenarioId = req.body?.scenario;
  const scenario = DEMO_SCENARIOS[scenarioId];
  if (!scenario) return res.status(400).json({ error: "Unknown scenario", available: Object.keys(DEMO_SCENARIOS) });

  // Find customer
  const customer = db.prepare("SELECT * FROM customers WHERE email = ?").get(scenario.customer_email);
  if (!customer) return res.status(500).json({ error: "Seed data missing" });

  // Each scenario starts from its order's seeded state, dated relative to today.
  refreshSeedOrders(scenario.order_id);

  // Create ticket (marked as demo so hydration ignores it)
  db.prepare(
    "INSERT INTO tickets (customer_id, order_id, subject, status, category, source) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(customer.id, scenario.order_id, scenario.email_subject, "new", scenarioId, "demo");

  const ticket = db.prepare("SELECT * FROM tickets ORDER BY id DESC LIMIT 1").get();

  // Store inbound email
  db.prepare(
    "INSERT INTO emails (ticket_id, direction, from_addr, to_addr, subject, body, message_id) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run(ticket.id, "inbound", scenario.customer_email, FROM_EMAIL, scenario.email_subject, scenario.email_body, `msg-in-${crypto.randomUUID().slice(0, 8)}`);

  const inboundEmail = db.prepare("SELECT * FROM emails WHERE ticket_id = ? ORDER BY id DESC LIMIT 1").get(ticket.id);

  // Get order info for the SSE event
  const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(scenario.order_id);

  // Publish SSE events (demo flag tells frontend not to switch to live mode)
  ssePublish("ticket.created", {
    ticket: { ...ticket, customer_name: customer.name, customer_email: customer.email, product_name: order?.product_name, order_price: order?.price, order_status: order?.status },
    customer,
    order,
    demo: true,
  });
  ssePublish("email.inbound", { email: inboundEmail, ticket_id: ticket.id, demo: true });

  res.json({ ticket_id: ticket.id, scenario: scenarioId });

  // Run the agent on the scripted sequence for this scenario (see MOCK_SEQUENCES).
  runAgentLoop(ticket.id, scenario.customer_email, scenario.email_subject, scenario.email_body).catch(err => {
    console.error(`[agent] Demo ticket #${ticket.id} error:`, err.message);
  });
});

app.post("/api/demo/reset", (_req, res) => {
  // Drop all data and re-seed
  db.exec("DELETE FROM ai_steps");
  db.exec("DELETE FROM emails");
  db.exec("DELETE FROM tickets");
  db.exec("DELETE FROM orders");
  db.exec("DELETE FROM customers");
  mockStepCounters.clear();
  liveTickets.clear();
  seedData();
  ssePublish("demo.reset", {});
  res.json({ status: "ok", message: "Database reset and re-seeded" });
});

// ---------------------------------------------------------------------------
// Routes — Live Mode (compose from dashboard)
// ---------------------------------------------------------------------------
app.get("/api/live/status", (_req, res) => {
  res.json({
    available: !!TELNYX_API_KEY,
    from_email: FROM_EMAIL,
    inbox_address: INBOX_ADDRESS,
    ai_model: AI_MODEL,
    demo_mode: DEMO_MODE,
  });
});

app.post("/api/live/send", async (req, res) => {
  const { from_email, subject, body } = req.body || {};
  if (!from_email || !subject || !body) {
    return res.status(400).json({ error: "Missing required fields: from_email, subject, body" });
  }
  if (!TELNYX_API_KEY) {
    return res.status(503).json({ error: "TELNYX_API_KEY not configured — live mode unavailable" });
  }

  // Find or create customer
  let customer = db.prepare("SELECT * FROM customers WHERE email = ?").get(from_email);
  if (!customer) {
    const name = from_email.split("@")[0].replace(/[._+-]/g, " ").replace(/\b\w/g, c => c.toUpperCase());
    const year = new Date().getFullYear().toString();
    db.prepare(
      "INSERT INTO customers (name, email, tier, since_year, total_orders, ltv) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(name, from_email, "Gold", year, 5, "$847");
    customer = db.prepare("SELECT * FROM customers WHERE email = ?").get(from_email);
  }

  // Create ticket
  db.prepare(
    "INSERT INTO tickets (customer_id, subject, status) VALUES (?, ?, ?)"
  ).run(customer.id, subject, "new");
  const ticket = db.prepare("SELECT * FROM tickets ORDER BY id DESC LIMIT 1").get();

  // Store inbound email
  db.prepare(
    "INSERT INTO emails (ticket_id, direction, from_addr, to_addr, subject, body, message_id) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run(ticket.id, "inbound", from_email, FROM_EMAIL, subject, body, `msg-live-${crypto.randomUUID().slice(0, 8)}`);
  const inboundEmail = db.prepare("SELECT * FROM emails WHERE ticket_id = ? ORDER BY id DESC LIMIT 1").get(ticket.id);

  // Mark as live ticket
  liveTickets.add(ticket.id);

  // Publish SSE events
  ssePublish("ticket.created", {
    ticket: { ...ticket, customer_name: customer.name, customer_email: customer.email },
    customer,
  });
  ssePublish("email.inbound", { email: inboundEmail, ticket_id: ticket.id });

  res.json({ ticket_id: ticket.id, status: "processing", live: true });

  // Run agent loop with real AI
  runAgentLoop(ticket.id, from_email, subject, body).catch(err => {
    console.error(`[agent] Live ticket #${ticket.id} error:`, err.message);
  });
});

// ---------------------------------------------------------------------------
// Webhook — Inbound Email (live mode)
// ---------------------------------------------------------------------------
app.post("/webhooks/email", async (req, res) => {
  const payload = req.body || {};
  const data = payload.data || {};
  const eventType = data.event_type || "";
  const p = data.payload || {};

  // Only process inbound emails
  if (eventType !== "email.received") {
    return res.json({ status: "ignored", event_type: eventType });
  }

  const fromEmail = p.from?.email || p.from || "";
  const toEmail = p.to?.[0]?.email || p.to || "";
  const subject = p.subject || "(no subject)";
  const rawBody = p.text_body || p.body || "";
  const body = stripQuotedReply(rawBody);

  console.log(`[webhook] Inbound email from ${fromEmail}: ${subject}`);

  // Find or create customer
  let customer = db.prepare("SELECT * FROM customers WHERE email = ?").get(fromEmail);
  if (!customer) {
    const name = fromEmail.split("@")[0].replace(/[._+-]/g, " ").replace(/\b\w/g, c => c.toUpperCase());
    const year = new Date().getFullYear().toString();
    db.prepare(
      "INSERT INTO customers (name, email, tier, since_year, total_orders, ltv) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(name, fromEmail, "Gold", year, 5, "$847");
    customer = db.prepare("SELECT * FROM customers WHERE email = ?").get(fromEmail);
  }

  // Check if this is a reply to an existing ticket
  const isReplySubject = /^Re:\s*/i.test(subject);
  const baseSubject = subject.replace(/^Re:\s*/i, "").trim();
  let existingTicket = db.prepare(
    "SELECT * FROM tickets WHERE customer_id = ? AND source = 'live' AND (subject = ? OR subject = ?) ORDER BY id DESC LIMIT 1"
  ).get(customer.id, baseSubject, `Re: ${baseSubject}`);
  // Fallback: if subject has "Re:" but no exact match, grab most recent ticket for this customer
  if (!existingTicket && isReplySubject) {
    existingTicket = db.prepare(
      "SELECT * FROM tickets WHERE customer_id = ? AND source = 'live' ORDER BY id DESC LIMIT 1"
    ).get(customer.id);
  }

  let ticket;
  let isReply = false;

  if (existingTicket) {
    // Reply to existing ticket — reopen it
    ticket = existingTicket;
    isReply = true;
    db.prepare("UPDATE tickets SET status = 'new', resolved_at = NULL WHERE id = ?").run(ticket.id);
    console.log(`[webhook] Reply detected — appending to ticket #${ticket.id}`);
  } else {
    // New ticket
    db.prepare(
      "INSERT INTO tickets (customer_id, subject, status) VALUES (?, ?, ?)"
    ).run(customer.id, subject, "new");
    ticket = db.prepare("SELECT * FROM tickets ORDER BY id DESC LIMIT 1").get();
  }

  // Mark as live so email sending works
  liveTickets.add(ticket.id);

  // Store inbound email
  db.prepare(
    "INSERT INTO emails (ticket_id, direction, from_addr, to_addr, subject, body, message_id) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run(ticket.id, "inbound", fromEmail, toEmail, subject, body, p.message_id || `msg-${crypto.randomUUID().slice(0, 8)}`);

  const inboundEmail = db.prepare("SELECT * FROM emails WHERE ticket_id = ? ORDER BY id DESC LIMIT 1").get(ticket.id);

  if (isReply) {
    ssePublish("ticket.updated", { ticket: { ...ticket, status: "new" }, ticket_id: ticket.id });
    ssePublish("email.inbound", { email: inboundEmail, ticket_id: ticket.id });
  } else {
    ssePublish("ticket.created", { ticket: { ...ticket, customer_name: customer.name, customer_email: customer.email }, customer });
    ssePublish("email.inbound", { email: inboundEmail, ticket_id: ticket.id });
  }

  res.json({ status: "ok", ticket_id: ticket.id, reply: isReply });

  // Run agent loop
  runAgentLoop(ticket.id, fromEmail, subject, body).catch(err => {
    console.error(`[agent] Error: ${err.message}`);
  });
});

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------
app.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
app.listen(PORT, async () => {
  console.log(`\nTelnyxStore Email Support running on http://localhost:${PORT}`);
  console.log(`Mode: ${DEMO_MODE ? "DEMO (no credentials needed)" : "LIVE"}`);
  if (TELNYX_API_KEY) {
    console.log(`Key:  ${TELNYX_API_KEY.slice(0, 12)}...`);
    await provisionEmail();
    if (INBOX_ADDRESS) {
      console.log(`\nSend emails to: ${INBOX_ADDRESS}`);
    }
  }
  console.log(`\nOpen the dashboard and click a scenario button to start.\n`);
});
