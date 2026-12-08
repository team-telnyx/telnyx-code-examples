// Email Sandbox Tester — test email failure scenarios with deterministic
// @test.telnyx.com addresses. No real emails, no billing, no reputation impact.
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
let INBOX_ADDRESS = "";
const PORT = Number(process.env.PORT || 3000);
const API = "https://api.telnyx.com/v2";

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

// ---------------------------------------------------------------------------
// Test addresses — deterministic sandbox outcomes
// ---------------------------------------------------------------------------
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
        body: JSON.stringify({ name: "Sandbox Tester", domain: "shared_inbound" }),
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

// ---------------------------------------------------------------------------
// Status state machine (extended for sandbox outcomes)
// ---------------------------------------------------------------------------
const STATUS_PRIORITY = {
  queued: 0, sandbox: 1, sent: 2, delivered: 3, opened: 4, clicked: 5,
  bounced: 99, failed: 99, complained: 99, suppressed: 99,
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
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

app.get("/api/config", (_req, res) => {
  res.json({ available: !!TELNYX_API_KEY, from_email: FROM_EMAIL });
});

app.get("/api/test-addresses", (_req, res) => {
  res.json({ addresses: TEST_ADDRESSES });
});

app.post("/api/reset", (_req, res) => {
  db.exec("DELETE FROM events");
  db.exec("DELETE FROM emails");
  log.info("reset", "Database cleared");
  res.json({ status: "ok" });
});

// ---------------------------------------------------------------------------
// Shared event processor — used by webhook, poller
// ---------------------------------------------------------------------------
function processEvent(eventType, emailId, testAddress, detail, occurredAt) {
  if (emailId) {
    const current = db.prepare("SELECT status FROM emails WHERE id = ?").get(emailId);
    if (current && shouldUpdateStatus(current.status, eventType)) {
      db.prepare("UPDATE emails SET status = ? WHERE id = ?").run(eventType, emailId);
    }
  }

  db.prepare(
    "INSERT INTO events (email_id, test_address, event_type, detail, occurred_at) VALUES (?, ?, ?, ?, ?)"
  ).run(emailId, testAddress, eventType, detail, occurredAt);

  // Look up batch_id for the email so the frontend can correlate
  let batchId = null;
  if (emailId) {
    const row = db.prepare("SELECT batch_id FROM emails WHERE id = ?").get(emailId);
    if (row) batchId = row.batch_id;
  }

  ssePublish("email.event", {
    event_type: eventType,
    email_id: emailId,
    address: testAddress,
    batch_id: batchId,
    reason: detail,
    occurred_at: occurredAt,
  });
}

// ---------------------------------------------------------------------------
// Route — send sandbox batch
// ---------------------------------------------------------------------------
app.post("/api/sandbox/send", async (req, res) => {
  if (!TELNYX_API_KEY) {
    return res.status(400).json({ error: "No TELNYX_API_KEY configured" });
  }

  let selected;
  const addressesInput = req.body?.addresses;
  if (addressesInput === "all") {
    selected = TEST_ADDRESSES;
  } else if (Array.isArray(addressesInput) && addressesInput.length > 0) {
    selected = TEST_ADDRESSES.filter((t) => addressesInput.includes(t.address));
    if (selected.length === 0) {
      return res.status(400).json({ error: "No valid test addresses provided" });
    }
  } else {
    return res.status(400).json({ error: 'Provide { addresses: ["..."] } or { addresses: "all" }' });
  }

  const batchId = crypto.randomUUID();
  const emailRecords = [];
  const messages = [];

  for (const t of selected) {
    const emailId = crypto.randomUUID();
    const subject = `Sandbox Test: ${t.label} — ${batchId.slice(0, 8)}`;
    emailRecords.push({ id: emailId, testAddress: t.address, expected: t.expected, subject });

    db.prepare(
      "INSERT INTO emails (id, batch_id, test_address, expected_status, subject, status) VALUES (?, ?, ?, ?, ?, 'queued')"
    ).run(emailId, batchId, t.address, t.expected, subject);

    messages.push({
      from: { email: FROM_EMAIL, name: "Sandbox Tester" },
      to: [{ email: t.address }],
      subject,
      html_body: `<h2>Sandbox Test: ${t.label}</h2><p>${t.desc}</p><p>Expected outcome: <strong>${t.expected}</strong></p><p>Batch: <code>${batchId}</code></p><p><a href="https://telnyx.com/products/email-api">Powered by Telnyx Email API</a></p>`,
      text_body: `Sandbox Test: ${t.label} — ${t.desc}. Expected: ${t.expected}. Batch: ${batchId}`,
      tags: ["sandbox-test", `batch-${batchId}`],
    });
  }

  try {
    const response = await fetch(`${API}/email_messages/batch`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TELNYX_API_KEY}`,
        "Content-Type": "application/json",
        "Idempotency-Key": batchId,
      },
      body: JSON.stringify({ messages, sandbox_mode: true }),
    });

    const rawText = await response.text();
    let body;
    try { body = JSON.parse(rawText); } catch { body = { raw: rawText }; }

    if (!response.ok && response.status !== 207) {
      const detail = body.errors?.[0]?.detail || rawText.slice(0, 200);
      return res.status(502).json({ error: "Batch API error", detail });
    }

    const succeeded = body.data || [];
    const errors = body.errors || [];

    for (let i = 0; i < succeeded.length && i < emailRecords.length; i++) {
      const telnyxId = succeeded[i].id || succeeded[i].message_id;
      if (telnyxId) {
        db.prepare("UPDATE emails SET telnyx_message_id = ?, status = 'sent' WHERE id = ?")
          .run(telnyxId, emailRecords[i].id);
      }
    }

    ssePublish("batch.sent", { batch_id: batchId, count: succeeded.length, failed: errors.length });

    // Trigger immediate poll since sandbox events are near-instant
    setTimeout(pollMessageStatuses, 500);
    setTimeout(pollMessageStatuses, 2000);
    setTimeout(pollMessageStatuses, 5000);

    // Return email_id → address mapping so the frontend can track lanes
    const emails = emailRecords.map((r) => ({ email_id: r.id, address: r.testAddress }));
    res.json({ batch_id: batchId, emails, sent: succeeded.length, failed: errors.length, errors: errors.slice(0, 5) });
  } catch (err) {
    log.error("send", `Batch send failed: ${err.message}`);
    res.status(502).json({ error: "Batch send failed", detail: err.message });
  }
});

// ---------------------------------------------------------------------------
// Route — list batches (frontend-facing summary format)
// ---------------------------------------------------------------------------
app.get("/api/sandbox/batches", (_req, res) => {
  const rawBatches = db.prepare(`
    SELECT batch_id, MIN(created_at) as created_at, COUNT(*) as email_count
    FROM emails
    GROUP BY batch_id
    ORDER BY MIN(created_at) DESC
    LIMIT 50
  `).all();

  // Only return completed batches (all emails in terminal state)
  const terminal = new Set(["delivered", "bounced", "failed", "complained", "suppressed"]);
  const batches = [];
  for (const raw of rawBatches) {
    const emails = db.prepare(
      "SELECT id, test_address, expected_status, status FROM emails WHERE batch_id = ? ORDER BY test_address"
    ).all(raw.batch_id);
    if (!emails.every((e) => terminal.has(e.status))) continue;

    // Compute duration from first to last event
    const times = db.prepare(
      "SELECT MIN(occurred_at) as first_at, MAX(occurred_at) as last_at FROM events WHERE email_id IN (SELECT id FROM emails WHERE batch_id = ?)"
    ).get(raw.batch_id);
    const durationMs = times?.first_at && times?.last_at
      ? new Date(times.last_at).getTime() - new Date(times.first_at).getTime()
      : 0;

    batches.push({
      id: raw.batch_id,
      startedAt: new Date(raw.created_at).getTime(),
      durationMs,
      results: emails.map((e) => ({
        address: e.test_address,
        expected: e.expected_status,
        outcome: e.status,
        matched: e.status === e.expected_status,
        email_id: e.id,
      })),
    });
  }

  res.json({ batches });
});

// ---------------------------------------------------------------------------
// Route — single batch detail
// ---------------------------------------------------------------------------
app.get("/api/batches/:id", (req, res) => {
  const emails = db.prepare(
    "SELECT * FROM emails WHERE batch_id = ? ORDER BY test_address"
  ).all(req.params.id);
  if (emails.length === 0) return res.status(404).json({ error: "Batch not found" });

  const emailIds = emails.map((e) => e.id);
  const placeholders = emailIds.map(() => "?").join(",");
  const events = db.prepare(
    `SELECT * FROM events WHERE email_id IN (${placeholders}) ORDER BY occurred_at DESC`
  ).all(...emailIds);

  res.json({ batch_id: req.params.id, emails, events });
});

// ---------------------------------------------------------------------------
// Route — events feed
// ---------------------------------------------------------------------------
app.get("/api/events", (req, res) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const typeFilter = req.query.type || null;
  const batchFilter = req.query.batch_id || null;

  let query = "SELECT ev.* FROM events ev";
  const params = [];
  const clauses = [];

  if (batchFilter) {
    query += " JOIN emails e ON e.id = ev.email_id";
    clauses.push("e.batch_id = ?");
    params.push(batchFilter);
  }
  if (typeFilter) {
    clauses.push("ev.event_type = ?");
    params.push(typeFilter);
  }
  if (clauses.length) query += " WHERE " + clauses.join(" AND ");
  query += " ORDER BY ev.occurred_at DESC LIMIT ?";
  params.push(limit);

  const events = db.prepare(query).all(...params);
  res.json({ events });
});

// ---------------------------------------------------------------------------
// Route — aggregate summary
// ---------------------------------------------------------------------------
app.get("/api/summary", (_req, res) => {
  const totalSent = db.prepare("SELECT COUNT(*) as cnt FROM emails").get().cnt;

  const statusRows = db.prepare(
    "SELECT status, COUNT(*) as cnt FROM emails GROUP BY status"
  ).all();
  const statusCounts = {};
  for (const row of statusRows) statusCounts[row.status] = row.cnt;

  const terminal = ["delivered", "bounced", "failed", "complained", "suppressed"];
  const terminalCount = terminal.reduce((s, k) => s + (statusCounts[k] || 0), 0);

  // Match rate: how many emails reached their expected status
  const matched = db.prepare(
    "SELECT COUNT(*) as cnt FROM emails WHERE status = expected_status"
  ).get().cnt;

  const pct = (num, den) => den > 0 ? +(100 * num / den).toFixed(1) : 0;

  res.json({
    total_sent: totalSent,
    status_counts: statusCounts,
    terminal_count: terminalCount,
    match_count: matched,
    match_rate: pct(matched, terminalCount),
    success_rate: pct(statusCounts.delivered || 0, totalSent),
    failure_rate: pct((statusCounts.bounced || 0) + (statusCounts.failed || 0) + (statusCounts.complained || 0) + (statusCounts.suppressed || 0), totalSent),
  });
});

// ---------------------------------------------------------------------------
// Webhook — Telnyx email events
// ---------------------------------------------------------------------------
app.post("/webhooks/email", (req, res) => {
  const payload = req.body || {};
  const data = payload.data || {};
  let eventType = (data.event_type || "").replace(/^email\./, "");
  const p = data.payload || {};

  if (!eventType) return res.json({ status: "ignored" });
  // Normalize sandbox → queued for consistent frontend display
  if (eventType === "sandbox") eventType = "queued";

  const messageId = p.message_id || p.id || data.id || "";
  const occurredAt = p.occurred_at || data.occurred_at || new Date().toISOString();

  const emailRow = messageId
    ? db.prepare("SELECT id, test_address FROM emails WHERE telnyx_message_id = ?").get(messageId)
    : null;

  log.info("webhook", `${eventType} — msg=${messageId.slice(0, 12)}...`);
  try {
    processEvent(
      eventType,
      emailRow?.id || messageId,
      emailRow?.test_address || null,
      p.detail || null,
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
    const pending = db.prepare(
      "SELECT id, telnyx_message_id, test_address, status FROM emails WHERE telnyx_message_id IS NOT NULL AND status NOT IN ('delivered','bounced','failed','complained','suppressed') LIMIT 50"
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
          let evtType = (evt.type || "").replace(/^email\./, "");
          if (!evtType || evtType === "queued" || evtType === "sending") continue;
          // Sandbox mode emits "sandbox" instead of "queued" — normalize for the frontend
          if (evtType === "sandbox") evtType = "queued";

          const existing = db.prepare("SELECT 1 FROM events WHERE email_id = ? AND event_type = ?").get(email.id, evtType);
          if (existing) continue;

          const occurredAt = evt.occurred_at || new Date().toISOString();
          processEvent(evtType, email.id, email.test_address, evt.payload?.detail || null, occurredAt);
        }
      } catch (err) {
        log.error("poller", `Error checking ${email.telnyx_message_id?.slice(0, 12)}: ${err.message}`);
      }
    }
  } catch (err) {
    log.error("poller", `Top-level error: ${err.message}`);
  }
}

setInterval(pollMessageStatuses, 3_000);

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
  log.info("init", `Email Sandbox Tester running on http://localhost:${PORT}`);
  log.info("init", `From: ${FROM_EMAIL}`);
  if (TELNYX_API_KEY) {
    log.info("init", `Key: ${TELNYX_API_KEY.slice(0, 12)}...`);
    await provisionEmail();
    if (INBOX_ADDRESS) log.info("init", `Inbox ready: ${INBOX_ADDRESS}`);
  } else {
    log.warn("init", "No TELNYX_API_KEY — configure one to start testing");
  }
});
