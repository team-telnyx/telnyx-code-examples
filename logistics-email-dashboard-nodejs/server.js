// Logistics Email Dashboard — high-volume transactional email delivery
// and analytics for shipping notifications, tracking updates, and alerts.
import crypto from "node:crypto";
import { readFileSync, mkdirSync } from "node:fs";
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
let FROM_EMAIL = process.env.FROM_EMAIL || "onboarding@msgtelnyx.com";
const TO_EMAIL = process.env.TO_EMAIL || FROM_EMAIL;
let INBOX_ADDRESS = "";
const PORT = Number(process.env.PORT || 3000);
const DEMO_MODE = (process.env.DEMO_MODE || "true").toLowerCase() === "true";
const API = "https://api.telnyx.com/v2";
// How long the poller keeps asking Telnyx about a message after it was created. Delivered messages stay in
// the window so opens and clicks that arrive after delivery are still fetched.
const POLL_WINDOW_HOURS = Number(process.env.POLL_WINDOW_HOURS || 24);

// Send one batch with a stable Idempotency-Key: created once per logical batch and reused on a retry, so a
// network failure cannot send the batch twice (Telnyx replays the first result for the same key and body).
async function sendTelnyxBatch(messages, idempotencyKey = crypto.randomUUID()) {
  const body = JSON.stringify({ messages });
  const headers = {
    Authorization: `Bearer ${TELNYX_API_KEY}`,
    "Content-Type": "application/json",
    "Idempotency-Key": idempotencyKey,
  };
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetch(`${API}/email_messages/batch`, { method: "POST", headers, body });
    } catch (err) {
      if (attempt >= 2) throw err;
      log.warn("email", `Batch send failed (${err.message}); retrying once with the same Idempotency-Key`);
    }
  }
}

// ---------------------------------------------------------------------------
// Logger — consistent tagged output with levels
// ---------------------------------------------------------------------------
const LOG_LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };
const LOG_LEVEL = LOG_LEVELS[(process.env.LOG_LEVEL || "info").toLowerCase()] ?? LOG_LEVELS.info;

function log(level, tag, msg, data) {
  if ((LOG_LEVELS[level] ?? 2) > LOG_LEVEL) return;
  const ts = new Date().toISOString().slice(11, 23);
  const lbl = level.toUpperCase().padEnd(5);
  const prefix = `[${ts}] ${lbl} [${tag}]`;
  const line = data !== undefined ? `${prefix} ${msg} ${JSON.stringify(data)}` : `${prefix} ${msg}`;
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}
log.info  = (tag, msg, data) => log("info",  tag, msg, data);
log.warn  = (tag, msg, data) => log("warn",  tag, msg, data);
log.error = (tag, msg, data) => log("error", tag, msg, data);
log.debug = (tag, msg, data) => log("debug", tag, msg, data);

if (!DEMO_MODE && !TELNYX_API_KEY) {
  log.error("init", "Missing TELNYX_API_KEY — add it to .env or set DEMO_MODE=true");
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Email Inbox Provisioning — auto-create shared_inbound inbox
// ---------------------------------------------------------------------------
async function provisionEmail() {
  if (!TELNYX_API_KEY) return;
  const headers = { Authorization: `Bearer ${TELNYX_API_KEY}`, "Content-Type": "application/json" };

  try {
    const listResp = await fetch(`${API}/email_inboxes`, { headers });
    if (!listResp.ok) {
      log.warn("email", `Could not list inboxes: ${listResp.status}`);
      return;
    }
    const listData = await listResp.json();
    let inbox = listData.data?.[0];

    if (!inbox) {
      log.info("email", "No inbox found — creating one on shared_inbound domain...");
      const createResp = await fetch(`${API}/email_inboxes`, {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "ShipTrack Notifications", domain: "shared_inbound" }),
      });
      if (!createResp.ok) {
        const err = await createResp.text();
        log.error("email", `Inbox creation failed: ${createResp.status} — ${err.slice(0, 300)}`);
        return;
      }
      const createData = await createResp.json();
      inbox = createData.data;
      log.info("email", `Inbox created: ${inbox.address}`);
    }

    INBOX_ADDRESS = inbox.address;
    FROM_EMAIL = INBOX_ADDRESS;
    log.info("email", `Inbox ready: ${INBOX_ADDRESS}`);
  } catch (err) {
    log.error("email", `Provisioning error: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// SQLite (Node 22 built-in node:sqlite — synchronous API)
// ---------------------------------------------------------------------------
const dataDir = path.join(__dirname, "data");
mkdirSync(dataDir, { recursive: true });

const db = new DatabaseSync(path.join(dataDir, "logistics.db"));
db.exec("PRAGMA journal_mode = WAL");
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
    source TEXT DEFAULT 'demo',
    created_at TEXT DEFAULT (datetime('now'))
  )
`);
db.exec(`
  CREATE TABLE IF NOT EXISTS emails (
    id TEXT PRIMARY KEY,
    shipment_id TEXT NOT NULL,
    notification_type TEXT NOT NULL,
    recipient TEXT NOT NULL,
    subject TEXT NOT NULL,
    status TEXT DEFAULT 'queued',
    telnyx_message_id TEXT,
    source TEXT DEFAULT 'demo',
    created_at TEXT DEFAULT (datetime('now'))
  )
`);
// Migrate existing databases that lack the source column
try { db.exec("ALTER TABLE shipments ADD COLUMN source TEXT DEFAULT 'demo'"); } catch { /* already exists */ }
try { db.exec("ALTER TABLE emails ADD COLUMN source TEXT DEFAULT 'demo'"); } catch { /* already exists */ }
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

// ---------------------------------------------------------------------------
// Domain data — carriers, cities, notification types
// ---------------------------------------------------------------------------
const CARRIERS = ["FedEx", "UPS", "DHL", "USPS"];

const CITIES = [
  { city: "New York", state: "NY" },
  { city: "Los Angeles", state: "CA" },
  { city: "Chicago", state: "IL" },
  { city: "Houston", state: "TX" },
  { city: "Phoenix", state: "AZ" },
  { city: "Philadelphia", state: "PA" },
  { city: "San Antonio", state: "TX" },
  { city: "San Diego", state: "CA" },
  { city: "Dallas", state: "TX" },
  { city: "Seattle", state: "WA" },
  { city: "Denver", state: "CO" },
  { city: "Atlanta", state: "GA" },
  { city: "Miami", state: "FL" },
  { city: "Portland", state: "OR" },
  { city: "Nashville", state: "TN" },
];

// Weighted notification types: [type, weight, subject_template]
const NOTIFICATION_TYPES = [
  { type: "confirmation", weight: 30, subject: "Shipment Confirmed: {tracking}" },
  { type: "tracking_update", weight: 25, subject: "Tracking Update: {tracking}" },
  { type: "out_for_delivery", weight: 15, subject: "Out for Delivery: {tracking}" },
  { type: "delivered", weight: 15, subject: "Delivered: {tracking}" },
  { type: "delay_alert", weight: 10, subject: "Delivery Delay: {tracking}" },
  { type: "exception", weight: 5, subject: "Delivery Exception: {tracking}" },
];

const NOTIFICATION_WEIGHT_TOTAL = NOTIFICATION_TYPES.reduce((s, n) => s + n.weight, 0);

// Open rates by notification type (for demo simulation)
const OPEN_RATES = {
  confirmation: 0.65,
  tracking_update: 0.55,
  out_for_delivery: 0.72,
  delivered: 0.45,
  delay_alert: 0.82,
  exception: 0.78,
};

const CLICK_RATES = {
  confirmation: 0.20,
  tracking_update: 0.35,
  out_for_delivery: 0.40,
  delivered: 0.15,
  delay_alert: 0.25,
  exception: 0.30,
};

// ---------------------------------------------------------------------------
// Data generators
// ---------------------------------------------------------------------------
function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

function weightedPick(items) {
  let r = Math.random() * NOTIFICATION_WEIGHT_TOTAL;
  for (const item of items) {
    r -= item.weight;
    if (r <= 0) return item;
  }
  return items[items.length - 1];
}

function generateTrackingNumber(carrier) {
  const digits = (n) => Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join("");
  switch (carrier) {
    case "FedEx": return `${digits(4)} ${digits(4)} ${digits(4)}`;
    case "UPS": return `1Z${digits(3)}${String.fromCharCode(65 + Math.floor(Math.random() * 26))}${digits(2)}${digits(10)}`;
    case "DHL": return `${digits(10)}`;
    case "USPS": return `9400 ${digits(4)} ${digits(4)} ${digits(4)} ${digits(4)} ${digits(2)}`;
    default: return digits(12);
  }
}

function generateShipment(createdAt) {
  const carrier = pick(CARRIERS);
  const origin = pick(CITIES);
  let dest = pick(CITIES);
  while (dest.city === origin.city) dest = pick(CITIES);

  return {
    id: crypto.randomUUID(),
    tracking_number: generateTrackingNumber(carrier),
    carrier,
    origin_city: origin.city,
    origin_state: origin.state,
    destination_city: dest.city,
    destination_state: dest.state,
    status: "in_transit",
    created_at: createdAt || new Date().toISOString(),
  };
}

function generateEmailForShipment(shipment, notifType, createdAt) {
  const subject = NOTIFICATION_TYPES.find((n) => n.type === notifType)?.subject.replace("{tracking}", shipment.tracking_number)
    || `Shipment Update: ${shipment.tracking_number}`;

  return {
    id: crypto.randomUUID(),
    shipment_id: shipment.id,
    notification_type: notifType,
    recipient: TO_EMAIL,
    subject,
    status: "queued",
    telnyx_message_id: null,
    created_at: createdAt || new Date().toISOString(),
  };
}

function buildEmailHtml(shipment, notifType) {
  const messages = {
    confirmation: `Your shipment ${shipment.tracking_number} via ${shipment.carrier} has been confirmed. It's on its way from ${shipment.origin_city}, ${shipment.origin_state} to ${shipment.destination_city}, ${shipment.destination_state}.`,
    tracking_update: `Your ${shipment.carrier} shipment ${shipment.tracking_number} is in transit from ${shipment.origin_city}, ${shipment.origin_state} to ${shipment.destination_city}, ${shipment.destination_state}.`,
    out_for_delivery: `Great news! Your ${shipment.carrier} shipment ${shipment.tracking_number} is out for delivery to ${shipment.destination_city}, ${shipment.destination_state}.`,
    delivered: `Your ${shipment.carrier} shipment ${shipment.tracking_number} has been delivered to ${shipment.destination_city}, ${shipment.destination_state}.`,
    delay_alert: `We're sorry — your ${shipment.carrier} shipment ${shipment.tracking_number} to ${shipment.destination_city}, ${shipment.destination_state} has been delayed. We'll update you as soon as it's moving again.`,
    exception: `There's an issue with your ${shipment.carrier} shipment ${shipment.tracking_number}. Our team is working to resolve it. We'll notify you with next steps.`,
  };

  return `<h2>Shipment ${notifType.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())}</h2>
<p>${messages[notifType] || "Shipment update."}</p>
<p><strong>Tracking:</strong> ${shipment.tracking_number}<br>
<strong>Carrier:</strong> ${shipment.carrier}<br>
<strong>Route:</strong> ${shipment.origin_city}, ${shipment.origin_state} → ${shipment.destination_city}, ${shipment.destination_state}</p>
<p><a href="https://telnyx.com/products/email-api">Powered by Telnyx Email API</a></p>`;
}

// ---------------------------------------------------------------------------
// Status state machine
// ---------------------------------------------------------------------------
const STATUS_PRIORITY = {
  queued: 0, sent: 1, delivered: 2, opened: 3, clicked: 4,
  bounced: 99, failed: 99, complained: 99,
};

function shouldUpdateStatus(current, incoming) {
  const cur = STATUS_PRIORITY[current] ?? -1;
  const inc = STATUS_PRIORITY[incoming] ?? -1;
  if (cur >= 99) return false;
  return inc > cur;
}

// ---------------------------------------------------------------------------
// Express app
// ---------------------------------------------------------------------------
const app = express();
app.use(express.json({ limit: "2mb" }));

app.use((req, _res, next) => {
  log.debug("http", `${req.method} ${req.path}`);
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
// Routes — health & config
// ---------------------------------------------------------------------------
app.get("/health", (_req, res) => {
  res.json({ status: "ok", demo_mode: DEMO_MODE, timestamp: new Date().toISOString() });
});

app.get("/api/config", (_req, res) => {
  res.json({ demo_mode: DEMO_MODE, from: FROM_EMAIL.replace(/(.{2}).*@/, "$1***@") });
});

// ---------------------------------------------------------------------------
// Routes — live mode (send real emails regardless of DEMO_MODE)
// ---------------------------------------------------------------------------
app.get("/api/live/status", (_req, res) => {
  res.json({
    available: !!TELNYX_API_KEY,
    from_email: FROM_EMAIL,
    inbox_address: INBOX_ADDRESS,
    demo_mode: DEMO_MODE,
  });
});

app.post("/api/live/send", async (req, res) => {
  if (!TELNYX_API_KEY) {
    return res.status(400).json({ error: "No TELNYX_API_KEY configured" });
  }

  const count = Math.max(1, Math.min(100, Number(req.body?.count) || 10));
  const shipments = [];

  for (let i = 0; i < count; i++) {
    const shipment = generateShipment();
    db.prepare(
      "INSERT INTO shipments (id, tracking_number, carrier, origin_city, origin_state, destination_city, destination_state, status, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'live', ?)"
    ).run(shipment.id, shipment.tracking_number, shipment.carrier, shipment.origin_city, shipment.origin_state, shipment.destination_city, shipment.destination_state, shipment.status, shipment.created_at);

    const notif = weightedPick(NOTIFICATION_TYPES);
    const email = generateEmailForShipment(shipment, notif.type);
    const html = buildEmailHtml(shipment, notif.type);

    db.prepare(
      "INSERT INTO emails (id, shipment_id, notification_type, recipient, subject, status, telnyx_message_id, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'live', ?)"
    ).run(email.id, email.shipment_id, email.notification_type, email.recipient, email.subject, email.status, null, email.created_at);

    shipments.push({ shipment, email, html });
  }

  const messages = shipments.map(({ shipment, email, html }) => ({
    from: { email: FROM_EMAIL, name: "ShipTrack Notifications" },
    to: [{ email: TO_EMAIL }],
    subject: email.subject,
    html_body: html,
    text_body: `${email.subject} — Tracking: ${shipment.tracking_number}, Carrier: ${shipment.carrier}`,
    tracking_settings: { open_tracking: true, click_tracking: true },
    tags: ["logistics-dashboard", `shipment-${shipment.id}`],
  }));

  try {
    const response = await sendTelnyxBatch(messages);

    const rawText = await response.text();
    let body;
    try { body = JSON.parse(rawText); } catch { body = { raw: rawText }; }

    if (!response.ok && response.status !== 207) {
      const detail = body.errors?.[0]?.detail || rawText.slice(0, 200);
      return res.status(502).json({ error: "Batch API error", detail });
    }

    const succeeded = body.data || [];
    const errors = body.errors || [];

    for (const msg of succeeded) {
      const telnyxId = msg.id || msg.message_id;
      if (telnyxId) {
        const idx = succeeded.indexOf(msg);
        if (idx < shipments.length) {
          db.prepare("UPDATE emails SET telnyx_message_id = ?, status = 'sent' WHERE id = ?")
            .run(telnyxId, shipments[idx].email.id);
        }
      }
    }

    ssePublish("batch.sent", { count: succeeded.length, failed: errors.length });
    res.json({ sent: succeeded.length, failed: errors.length, errors: errors.slice(0, 5) });
  } catch (err) {
    log.error("live", `Batch send failed: ${err.message}`);
    res.status(502).json({ error: "Batch send failed", detail: err.message });
  }
});

// ---------------------------------------------------------------------------
// Route — dashboard analytics
// ---------------------------------------------------------------------------
app.get("/api/dashboard", (req, res) => {
  const src = req.query.mode === "live" ? "live" : "demo";
  const srcFilter = ` WHERE e2.source = '${src}'`;

  const totalEmails = db.prepare(`SELECT COUNT(*) as cnt FROM emails e2${srcFilter}`).get().cnt;
  const activeShipments = db.prepare(`SELECT COUNT(*) as cnt FROM shipments e2 WHERE e2.status = 'in_transit' AND e2.source = '${src}'`).get().cnt;

  // Event counts — join through emails to filter by source
  const eventRows = db.prepare(`
    SELECT ev.event_type, COUNT(*) as cnt
    FROM events ev
    JOIN emails e2 ON e2.id = ev.email_id${srcFilter}
    GROUP BY ev.event_type
  `).all();
  const counts = {};
  for (const row of eventRows) counts[row.event_type] = row.cnt;

  const delivered = counts.delivered || 0;
  const opened = counts.opened || 0;
  const clicked = counts.clicked || 0;
  const bounced = counts.bounced || 0;
  const failed = counts.failed || 0;
  const pct = (num, den) => den > 0 ? +(100 * num / den).toFixed(1) : 0;

  // Average delivery time
  const avgDelivery = db.prepare(`
    SELECT AVG(
      CAST((julianday(d.occurred_at) - julianday(s.occurred_at)) * 86400 AS REAL)
    ) as avg_secs
    FROM events d
    JOIN events s ON d.email_id = s.email_id AND s.event_type = 'sent'
    JOIN emails e2 ON e2.id = d.email_id
    WHERE d.event_type = 'delivered' AND e2.source = '${src}'
  `).get();
  const avgDeliverySecs = avgDelivery?.avg_secs ? +avgDelivery.avg_secs.toFixed(1) : 0;

  // Volume by hour (last 24h)
  const volumeByHour = db.prepare(`
    SELECT strftime('%Y-%m-%dT%H:00:00', e2.created_at) as hour,
           COUNT(*) as cnt
    FROM emails e2
    WHERE e2.created_at >= datetime('now', '-24 hours') AND e2.source = '${src}'
    GROUP BY hour
    ORDER BY hour
  `).all();

  // By notification type
  const byType = db.prepare(`
    SELECT e.notification_type,
           COUNT(DISTINCT e.id) as sent,
           SUM(CASE WHEN ev.event_type = 'delivered' THEN 1 ELSE 0 END) as delivered,
           SUM(CASE WHEN ev.event_type = 'opened' THEN 1 ELSE 0 END) as opened,
           SUM(CASE WHEN ev.event_type = 'clicked' THEN 1 ELSE 0 END) as clicked
    FROM emails e
    LEFT JOIN events ev ON ev.email_id = e.id
    WHERE e.source = '${src}'
    GROUP BY e.notification_type
  `).all();

  // By carrier
  const byCarrier = db.prepare(`
    SELECT s.carrier,
           COUNT(DISTINCT s.id) as shipments,
           COUNT(DISTINCT e.id) as emails_sent,
           SUM(CASE WHEN ev.event_type = 'delivered' THEN 1 ELSE 0 END) as delivered
    FROM shipments s
    LEFT JOIN emails e ON e.shipment_id = s.id
    LEFT JOIN events ev ON ev.email_id = e.id
    WHERE s.source = '${src}'
    GROUP BY s.carrier
  `).all();

  res.json({
    summary: {
      total_sent: totalEmails,
      active_shipments: activeShipments,
      delivery_rate: pct(delivered, totalEmails),
      open_rate: pct(opened, delivered),
      click_rate: pct(clicked, delivered),
      bounce_rate: pct(bounced, totalEmails),
      avg_delivery_secs: avgDeliverySecs,
      failed: failed,
    },
    volume_by_hour: volumeByHour,
    by_notification_type: byType,
    by_carrier: byCarrier,
  });
});

// ---------------------------------------------------------------------------
// Route — shipment list (paginated)
// ---------------------------------------------------------------------------
app.get("/api/shipments", (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const src = req.query.mode === "live" ? "live" : "demo";

  const shipments = db.prepare(
    "SELECT * FROM shipments WHERE source = ? ORDER BY created_at DESC LIMIT ? OFFSET ?"
  ).all(src, limit, offset);

  const total = db.prepare("SELECT COUNT(*) as cnt FROM shipments WHERE source = ?").get(src).cnt;
  res.json({ shipments, total, limit, offset });
});

// ---------------------------------------------------------------------------
// Route — single shipment detail
// ---------------------------------------------------------------------------
app.get("/api/shipments/:id", (req, res) => {
  const shipment = db.prepare("SELECT * FROM shipments WHERE id = ?").get(req.params.id);
  if (!shipment) return res.status(404).json({ error: "Shipment not found" });

  const emails = db.prepare("SELECT * FROM emails WHERE shipment_id = ? ORDER BY created_at").all(req.params.id);
  const events = db.prepare("SELECT * FROM events WHERE shipment_id = ? ORDER BY occurred_at DESC LIMIT 50").all(req.params.id);
  res.json({ shipment, emails, events });
});

// ---------------------------------------------------------------------------
// Route — KPI report
// ---------------------------------------------------------------------------
app.get("/api/report", (req, res) => {
  const src = req.query.mode === "live" ? "live" : "demo";
  const totalSent = db.prepare("SELECT COUNT(*) as cnt FROM emails WHERE source = ?").get(src).cnt;
  const eventRows = db.prepare(`
    SELECT ev.event_type, COUNT(*) as cnt
    FROM events ev JOIN emails e2 ON e2.id = ev.email_id
    WHERE e2.source = ?
    GROUP BY ev.event_type
  `).all(src);
  const counts = {};
  for (const row of eventRows) counts[row.event_type] = row.cnt;

  const delivered = counts.delivered || 0;
  const pct = (num, den) => den > 0 ? +(100 * num / den).toFixed(1) : 0;

  res.json({
    total_sent: totalSent,
    counts: {
      delivered,
      opened: counts.opened || 0,
      clicked: counts.clicked || 0,
      bounced: counts.bounced || 0,
      failed: counts.failed || 0,
      complained: counts.complained || 0,
    },
    rates: {
      delivery: pct(delivered, totalSent),
      open: pct(counts.opened || 0, delivered),
      click: pct(counts.clicked || 0, delivered),
      bounce: pct(counts.bounced || 0, totalSent),
    },
  });
});

// ---------------------------------------------------------------------------
// Route — recent events feed
// ---------------------------------------------------------------------------
app.get("/api/events", (req, res) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const typeFilter = req.query.type || null;
  const src = req.query.mode === "live" ? "live" : "demo";

  let query = "SELECT ev.* FROM events ev JOIN emails e2 ON e2.id = ev.email_id WHERE e2.source = ?";
  const params = [src];
  if (typeFilter) {
    query += " AND ev.event_type = ?";
    params.push(typeFilter);
  }
  query += " ORDER BY ev.occurred_at DESC LIMIT ?";
  params.push(limit);

  const events = db.prepare(query).all(...params);
  res.json({ events });
});

// ---------------------------------------------------------------------------
// Shared event processor — used by webhook, poller, and simulation
// ---------------------------------------------------------------------------
function processEvent(eventType, emailId, shipmentId, notificationType, recipient, occurredAt) {
  if (emailId) {
    const current = db.prepare("SELECT status FROM emails WHERE id = ?").get(emailId);
    if (current && shouldUpdateStatus(current.status, eventType)) {
      db.prepare("UPDATE emails SET status = ? WHERE id = ?").run(eventType, emailId);
    }
  }

  db.prepare(
    "INSERT INTO events (email_id, shipment_id, notification_type, event_type, recipient, occurred_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(emailId, shipmentId, notificationType, eventType, recipient, occurredAt);

  ssePublish("event.received", {
    event_type: eventType,
    email_id: emailId,
    shipment_id: shipmentId,
    notification_type: notificationType,
    recipient,
    occurred_at: occurredAt,
  });
}

// ---------------------------------------------------------------------------
// Simulation — demo mode burst
// ---------------------------------------------------------------------------
function simulateShipmentBatch(count, scenario) {
  const shipments = [];
  const now = new Date();

  for (let i = 0; i < count; i++) {
    const shipment = generateShipment(now.toISOString());
    db.prepare(
      "INSERT INTO shipments (id, tracking_number, carrier, origin_city, origin_state, destination_city, destination_state, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(shipment.id, shipment.tracking_number, shipment.carrier, shipment.origin_city, shipment.origin_state, shipment.destination_city, shipment.destination_state, shipment.status, shipment.created_at);

    // Each shipment gets 2-4 notification emails
    const emailCount = 2 + Math.floor(Math.random() * 3);
    for (let j = 0; j < emailCount; j++) {
      const notif = weightedPick(NOTIFICATION_TYPES);
      // Adjust for delay_spike scenario
      const actualType = (scenario === "delay_spike" && Math.random() < 0.4) ? "delay_alert" : notif.type;
      const email = generateEmailForShipment(shipment, actualType, now.toISOString());

      db.prepare(
        "INSERT INTO emails (id, shipment_id, notification_type, recipient, subject, status, telnyx_message_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      ).run(email.id, email.shipment_id, email.notification_type, email.recipient, email.subject, email.status, email.telnyx_message_id, email.created_at);

      // Schedule simulated events with realistic delays
      scheduleSimulatedEvents(email, shipment, scenario);
    }

    shipments.push(shipment);
  }

  ssePublish("simulation.started", { count, scenario, shipment_count: shipments.length });
  return shipments;
}

function scheduleSimulatedEvents(email, shipment, scenario) {
  const baseDelay = scenario === "high_volume" ? 200 : 500;

  // sent — immediate-ish
  setTimeout(() => {
    processEvent("sent", email.id, shipment.id, email.notification_type, email.recipient, new Date().toISOString());
  }, baseDelay + Math.random() * 500);

  // delivered — 1-3s after sent
  const deliverDelay = baseDelay + 1000 + Math.random() * 2000;
  const willBounce = scenario === "delay_spike" && email.notification_type === "exception" && Math.random() < 0.3;

  if (willBounce) {
    setTimeout(() => {
      processEvent("bounced", email.id, shipment.id, email.notification_type, email.recipient, new Date().toISOString());
    }, deliverDelay);
    return;
  }

  setTimeout(() => {
    processEvent("delivered", email.id, shipment.id, email.notification_type, email.recipient, new Date().toISOString());

    // opened — based on notification type open rates
    const openRate = OPEN_RATES[email.notification_type] || 0.5;
    if (Math.random() < openRate) {
      const openDelay = 2000 + Math.random() * 5000;
      setTimeout(() => {
        processEvent("opened", email.id, shipment.id, email.notification_type, email.recipient, new Date().toISOString());

        // clicked — based on notification type click rates
        const clickRate = CLICK_RATES[email.notification_type] || 0.2;
        if (Math.random() < clickRate) {
          const clickDelay = 1000 + Math.random() * 3000;
          setTimeout(() => {
            processEvent("clicked", email.id, shipment.id, email.notification_type, email.recipient, new Date().toISOString());
          }, clickDelay);
        }
      }, openDelay);
    }
  }, deliverDelay);
}

// ---------------------------------------------------------------------------
// Route — simulate burst
// ---------------------------------------------------------------------------
app.post("/api/simulate", (req, res) => {
  const count = Math.max(1, Math.min(500, Number(req.body?.count) || 50));
  const scenario = req.body?.scenario || "normal";

  if (!DEMO_MODE) {
    return res.status(400).json({ error: "Simulation only available in demo mode" });
  }

  const shipments = simulateShipmentBatch(count, scenario);
  res.json({ shipment_count: shipments.length, scenario });
});

// ---------------------------------------------------------------------------
// Route — continuous simulation
// ---------------------------------------------------------------------------
let continuousInterval = null;

app.post("/api/simulate/continuous", (req, res) => {
  const action = req.body?.action || "start";
  const rate = Math.max(1, Math.min(100, Number(req.body?.rate) || 10));
  const scenario = req.body?.scenario || "normal";

  if (!DEMO_MODE) {
    return res.status(400).json({ error: "Simulation only available in demo mode" });
  }

  if (action === "stop") {
    if (continuousInterval) {
      clearInterval(continuousInterval);
      continuousInterval = null;
    }
    ssePublish("simulation.stopped", {});
    return res.json({ status: "stopped" });
  }

  if (continuousInterval) {
    clearInterval(continuousInterval);
  }

  // Generate `rate` shipments per minute -> interval = 60000/rate ms per shipment
  const intervalMs = Math.max(200, Math.floor(60000 / rate));
  continuousInterval = setInterval(() => {
    simulateShipmentBatch(1, scenario);
  }, intervalMs);

  ssePublish("simulation.continuous", { rate, scenario });
  res.json({ status: "running", rate, interval_ms: intervalMs, scenario });
});

// ---------------------------------------------------------------------------
// Route — live batch send (non-demo mode)
// ---------------------------------------------------------------------------
app.post("/api/send", async (req, res) => {
  if (DEMO_MODE) {
    return res.status(400).json({ error: "Live send not available in demo mode. Set DEMO_MODE=false." });
  }

  const count = Math.max(1, Math.min(500, Number(req.body?.count) || 10));
  const shipments = [];

  for (let i = 0; i < count; i++) {
    const shipment = generateShipment();
    db.prepare(
      "INSERT INTO shipments (id, tracking_number, carrier, origin_city, origin_state, destination_city, destination_state, status, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'live', ?)"
    ).run(shipment.id, shipment.tracking_number, shipment.carrier, shipment.origin_city, shipment.origin_state, shipment.destination_city, shipment.destination_state, shipment.status, shipment.created_at);

    const notif = weightedPick(NOTIFICATION_TYPES);
    const email = generateEmailForShipment(shipment, notif.type);
    const html = buildEmailHtml(shipment, notif.type);

    db.prepare(
      "INSERT INTO emails (id, shipment_id, notification_type, recipient, subject, status, telnyx_message_id, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'live', ?)"
    ).run(email.id, email.shipment_id, email.notification_type, email.recipient, email.subject, email.status, null, email.created_at);

    shipments.push({ shipment, email, html });
  }

  // Batch send via Telnyx API (chunks of 1000)
  const messages = shipments.map(({ shipment, email, html }) => ({
    from: { email: FROM_EMAIL, name: "ShipTrack Notifications" },
    to: [{ email: TO_EMAIL }],
    subject: email.subject,
    html_body: html,
    text_body: `${email.subject} — Tracking: ${shipment.tracking_number}, Carrier: ${shipment.carrier}`,
    tracking_settings: { open_tracking: true, click_tracking: true },
    tags: ["logistics-dashboard", `shipment-${shipment.id}`],
  }));

  try {
    const response = await sendTelnyxBatch(messages);

    const rawText = await response.text();
    let body;
    try { body = JSON.parse(rawText); } catch { body = { raw: rawText }; }

    if (!response.ok && response.status !== 207) {
      const detail = body.errors?.[0]?.detail || rawText.slice(0, 200);
      return res.status(502).json({ error: "Batch API error", detail });
    }

    const succeeded = body.data || [];
    const errors = body.errors || [];

    // Map Telnyx message IDs back to our records
    for (const msg of succeeded) {
      const telnyxId = msg.id || msg.message_id;
      if (telnyxId) {
        // Match by index in the messages array
        const idx = succeeded.indexOf(msg);
        if (idx < shipments.length) {
          db.prepare("UPDATE emails SET telnyx_message_id = ?, status = 'sent' WHERE id = ?")
            .run(telnyxId, shipments[idx].email.id);
        }
      }
    }

    ssePublish("batch.sent", { count: succeeded.length, failed: errors.length });
    res.json({ sent: succeeded.length, failed: errors.length, errors: errors.slice(0, 5) });
  } catch (err) {
    log.error("send", `Batch send failed: ${err.message}`);
    res.status(502).json({ error: "Batch send failed", detail: err.message });
  }
});

// ---------------------------------------------------------------------------
// Webhook — Telnyx email events
// ---------------------------------------------------------------------------
app.post("/webhooks/email", (req, res) => {
  const payload = req.body || {};
  const data = payload.data || {};
  const eventType = (data.event_type || "").replace(/^email\./, "");
  const p = data.payload || {};

  if (!eventType) return res.json({ status: "ignored" });

  const messageId = p.message_id || p.id || data.id || "";
  const recipient = p.to?.email || p.cc?.email || p.bcc?.email || "";
  const occurredAt = p.occurred_at || data.occurred_at || new Date().toISOString();

  // Look up email record by telnyx_message_id
  const emailRow = messageId ? db.prepare("SELECT id, shipment_id, notification_type FROM emails WHERE telnyx_message_id = ?").get(messageId) : null;

  log.info("webhook", `${eventType} — msg=${messageId.slice(0, 12)}...`);
  try {
    processEvent(
      eventType,
      emailRow?.id || messageId,
      emailRow?.shipment_id || null,
      emailRow?.notification_type || null,
      recipient,
      occurredAt
    );
  } catch (err) {
    log.error("webhook", `processEvent error: ${err.message}`);
  }
  res.json({ status: "ok" });
});

// ---------------------------------------------------------------------------
// Event poller — polls message events from Telnyx API
// ---------------------------------------------------------------------------
async function pollMessageStatuses() {
  if (!TELNYX_API_KEY) return;
  try {
    // Terminal states leave the window; delivered messages stay for POLL_WINDOW_HOURS so later opens and clicks arrive.
    const pending = db.prepare(
      `SELECT id, telnyx_message_id, shipment_id, notification_type, status FROM emails
       WHERE telnyx_message_id IS NOT NULL
         AND status NOT IN ('bounced','failed','complained')
         AND created_at >= datetime('now', '-${POLL_WINDOW_HOURS} hours')
       ORDER BY created_at DESC LIMIT 50`
    ).all();

    if (pending.length === 0) return;

    for (const email of pending) {
      try {
        const resp = await fetch(`${API}/email_messages/${email.telnyx_message_id}/events`, {
          headers: { Authorization: `Bearer ${TELNYX_API_KEY}` },
        });
        if (!resp.ok) {
          if (resp.status === 429) return;
          continue;
        }

        const body = await resp.json();
        const events = body.data || [];

        for (const evt of events) {
          const evtType = (evt.type || "").replace(/^email\./, "");
          if (!evtType || evtType === "queued" || evtType === "sending") continue;

          const existing = db.prepare("SELECT 1 FROM events WHERE email_id = ? AND event_type = ?").get(email.id, evtType);
          if (existing) continue;

          const recipient = evt.payload?.to?.email || TO_EMAIL;
          const occurredAt = evt.occurred_at || new Date().toISOString();
          processEvent(evtType, email.id, email.shipment_id, email.notification_type, recipient, occurredAt);
        }
      } catch (err) {
        log.error("poller", `Error checking ${email.telnyx_message_id?.slice(0, 12)}: ${err.message}`);
      }
    }
  } catch (err) {
    log.error("poller", `Top-level error: ${err.message}`);
  }
}

setInterval(pollMessageStatuses, 5_000);

// ---------------------------------------------------------------------------
// Demo mode — pre-seed 24h of historical data
// ---------------------------------------------------------------------------
function seedHistoricalData() {
  const existing = db.prepare("SELECT COUNT(*) as cnt FROM shipments").get().cnt;
  if (existing > 0) {
    log.info("seed", `Database already has ${existing} shipments — skipping seed`);
    return;
  }

  log.info("seed", "Generating 24h of historical data...");
  const now = Date.now();
  const hours24 = 24 * 60 * 60 * 1000;
  const shipmentCount = 800 + Math.floor(Math.random() * 400); // 800-1200

  const insertShipment = db.prepare(
    "INSERT INTO shipments (id, tracking_number, carrier, origin_city, origin_state, destination_city, destination_state, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
  );
  const insertEmail = db.prepare(
    "INSERT INTO emails (id, shipment_id, notification_type, recipient, subject, status, telnyx_message_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  );
  const insertEvent = db.prepare(
    "INSERT INTO events (email_id, shipment_id, notification_type, event_type, recipient, occurred_at) VALUES (?, ?, ?, ?, ?, ?)"
  );

  // Use a transaction for speed
  db.exec("BEGIN");
  try {
    for (let i = 0; i < shipmentCount; i++) {
      const shipmentTime = new Date(now - Math.random() * hours24).toISOString();
      const shipment = generateShipment(shipmentTime);

      // Mark older shipments as delivered
      const ageMs = now - new Date(shipmentTime).getTime();
      if (ageMs > 12 * 60 * 60 * 1000) shipment.status = "delivered";
      else if (ageMs > 6 * 60 * 60 * 1000 && Math.random() < 0.5) shipment.status = "delivered";

      insertShipment.run(shipment.id, shipment.tracking_number, shipment.carrier, shipment.origin_city, shipment.origin_state, shipment.destination_city, shipment.destination_state, shipment.status, shipment.created_at);

      // 2-4 emails per shipment
      const emailCount = 2 + Math.floor(Math.random() * 3);
      for (let j = 0; j < emailCount; j++) {
        const notif = weightedPick(NOTIFICATION_TYPES);
        const emailTime = new Date(new Date(shipmentTime).getTime() + j * 60000 * Math.random()).toISOString();
        const email = generateEmailForShipment(shipment, notif.type, emailTime);

        // Determine final status based on simulated event chain
        let finalStatus = "sent";
        const roll = Math.random();
        const isFailed = roll < 0.005;             // 0.5% hard failures
        const isBounced = !isFailed && roll < 0.025; // 2% bounces
        const isDelivered = !isFailed && !isBounced && Math.random() < 0.95;
        const openRate = OPEN_RATES[notif.type] || 0.5;
        const clickRate = CLICK_RATES[notif.type] || 0.2;
        const isOpened = isDelivered && Math.random() < openRate;
        const isClicked = isOpened && Math.random() < clickRate;

        if (isClicked) finalStatus = "clicked";
        else if (isOpened) finalStatus = "opened";
        else if (isDelivered) finalStatus = "delivered";
        else if (isBounced) finalStatus = "bounced";
        else if (isFailed) finalStatus = "failed";

        insertEmail.run(email.id, email.shipment_id, email.notification_type, email.recipient, email.subject, finalStatus, null, email.created_at);

        // Insert corresponding events
        const sentTime = new Date(new Date(emailTime).getTime() + 500 + Math.random() * 2000).toISOString();
        insertEvent.run(email.id, shipment.id, notif.type, "sent", email.recipient, sentTime);

        if (isFailed) {
          const failTime = new Date(new Date(sentTime).getTime() + 500 + Math.random() * 2000).toISOString();
          insertEvent.run(email.id, shipment.id, notif.type, "failed", email.recipient, failTime);
        } else if (isBounced) {
          const bounceTime = new Date(new Date(sentTime).getTime() + 1000 + Math.random() * 3000).toISOString();
          insertEvent.run(email.id, shipment.id, notif.type, "bounced", email.recipient, bounceTime);
        } else if (isDelivered) {
          const deliverTime = new Date(new Date(sentTime).getTime() + 1000 + Math.random() * 5000).toISOString();
          insertEvent.run(email.id, shipment.id, notif.type, "delivered", email.recipient, deliverTime);

          if (isOpened) {
            const openTime = new Date(new Date(deliverTime).getTime() + 30000 + Math.random() * 600000).toISOString();
            insertEvent.run(email.id, shipment.id, notif.type, "opened", email.recipient, openTime);

            if (isClicked) {
              const clickTime = new Date(new Date(openTime).getTime() + 5000 + Math.random() * 120000).toISOString();
              insertEvent.run(email.id, shipment.id, notif.type, "clicked", email.recipient, clickTime);
            }
          }
        }
      }
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    log.error("seed", err.message);
    return;
  }

  const emailCount = db.prepare("SELECT COUNT(*) as cnt FROM emails").get().cnt;
  const eventCount = db.prepare("SELECT COUNT(*) as cnt FROM events").get().cnt;
  log.info("seed", `Created ${shipmentCount} shipments, ${emailCount} emails, ${eventCount} events`);
}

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
  log.info("init", `Logistics Email Dashboard running on http://localhost:${PORT}`);
  log.info("init", `Demo mode: ${DEMO_MODE}`);
  log.info("init", `From: ${FROM_EMAIL}`);
  if (TELNYX_API_KEY) log.info("init", `Key: ${TELNYX_API_KEY.slice(0, 12)}...`);

  if (DEMO_MODE) seedHistoricalData();

  if (TELNYX_API_KEY) {
    await provisionEmail();
    if (INBOX_ADDRESS) log.info("init", `Live send ready: ${INBOX_ADDRESS}`);
  }
});
