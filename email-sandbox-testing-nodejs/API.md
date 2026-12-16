# API Reference — email-sandbox-testing-nodejs

## Routes

### `GET /`

Serve the Email Sandbox Tester dashboard.

**Response:** HTML page

---

### `GET /health`

Health check endpoint.

**Response:**

```json
{
  "status": "ok",
  "timestamp": "2026-12-08T10:00:00.000Z"
}
```

---

### `GET /stream`

Server-Sent Events (SSE) stream for real-time event updates.

**Event format:**

```
data: {"type":"email.event","event_type":"delivered","email_id":"...","address":"delivered@test.telnyx.com","batch_id":"...","reason":null,"occurred_at":"..."}
```

**Event types:**

| Type | Data | Description |
|------|------|-------------|
| `email.event` | `event_type`, `email_id`, `address`, `batch_id`, `reason`, `occurred_at` | Email status event (sent, delivered, bounced, failed, complained, suppressed) |
| `batch.sent` | `batch_id`, `count`, `failed` | Batch dispatched to Telnyx API |

**Keepalive:** `: keepalive\n\n` every 30 seconds.

---

### `GET /api/config`

Server configuration (safe for client).

**Response:**

```json
{
  "available": true,
  "from_email": "inbox-abc123@shared.msgtelnyx.com"
}
```

| Field | Type | Description |
|-------|------|-------------|
| `available` | `boolean` | `true` if `TELNYX_API_KEY` is configured |
| `from_email` | `string` | Sender address for outbound emails |

---

### `GET /api/test-addresses`

Returns the 8 deterministic test addresses.

**Response:**

```json
{
  "addresses": [
    {
      "address": "delivered@test.telnyx.com",
      "label": "Delivered",
      "expected": "delivered",
      "desc": "Complete success path"
    }
  ]
}
```

| Field | Type | Description |
|-------|------|-------------|
| `address` | `string` | Full test email address |
| `label` | `string` | Human-readable label |
| `expected` | `string` | Expected terminal status |
| `desc` | `string` | Description of the scenario |

---

### `POST /api/sandbox/send`

Send a sandbox batch to selected test addresses.

**Request body:**

```json
{
  "addresses": ["delivered@test.telnyx.com", "hard-bounce@test.telnyx.com"]
}
```

Or send all 8:

```json
{
  "addresses": "all"
}
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `addresses` | `string[] \| "all"` | yes | Array of test addresses, or `"all"` for all 8 |

**Response (200):**

```json
{
  "batch_id": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  "emails": [
    { "email_id": "uuid-1", "address": "delivered@test.telnyx.com" },
    { "email_id": "uuid-2", "address": "hard-bounce@test.telnyx.com" }
  ],
  "sent": 2,
  "failed": 0,
  "errors": []
}
```

| Field | Type | Description |
|-------|------|-------------|
| `batch_id` | `string` | UUID for this batch |
| `emails` | `array` | Email ID to address mapping |
| `sent` | `number` | Number of messages accepted by Telnyx |
| `failed` | `number` | Number of messages rejected |
| `errors` | `array` | First 5 error details (if any) |

**Error (400):**

```json
{ "error": "No TELNYX_API_KEY configured" }
```

---

### `GET /api/sandbox/batches`

List completed batches with per-address results.

**Response:**

```json
{
  "batches": [
    {
      "id": "a1b2c3d4-...",
      "startedAt": 1733648400000,
      "durationMs": 2780,
      "results": [
        {
          "address": "delivered@test.telnyx.com",
          "expected": "delivered",
          "outcome": "delivered",
          "matched": true,
          "email_id": "uuid-1"
        }
      ]
    }
  ]
}
```

| Field | Type | Description |
|-------|------|-------------|
| `id` | `string` | Batch UUID |
| `startedAt` | `number` | Unix timestamp (ms) |
| `durationMs` | `number` | Time from first to last event |
| `results` | `array` | Per-address outcome with match status |

---

### `GET /api/batches/:id`

Single batch detail with all emails and events.

**Response:**

```json
{
  "batch_id": "a1b2c3d4-...",
  "emails": [
    {
      "id": "uuid-1",
      "batch_id": "a1b2c3d4-...",
      "test_address": "delivered@test.telnyx.com",
      "expected_status": "delivered",
      "subject": "Sandbox Test: Delivered — a1b2c3d4",
      "status": "delivered",
      "telnyx_message_id": "telnyx-msg-id",
      "created_at": "2026-12-08 10:00:00"
    }
  ],
  "events": [
    {
      "id": 1,
      "email_id": "uuid-1",
      "test_address": "delivered@test.telnyx.com",
      "event_type": "delivered",
      "detail": null,
      "occurred_at": "2026-12-08T10:00:01.234Z",
      "created_at": "2026-12-08 10:00:01"
    }
  ]
}
```

---

### `GET /api/events`

Events feed with optional filters.

**Query parameters:**

| Param | Type | Default | Description |
|-------|------|---------|-------------|
| `limit` | `number` | `50` | Max events to return (1–200) |
| `type` | `string` | — | Filter by event type (e.g. `delivered`, `bounced`) |
| `batch_id` | `string` | — | Filter by batch UUID |

**Response:**

```json
{
  "events": [
    {
      "id": 1,
      "email_id": "uuid-1",
      "test_address": "delivered@test.telnyx.com",
      "event_type": "delivered",
      "detail": null,
      "occurred_at": "2026-12-08T10:00:01.234Z",
      "created_at": "2026-12-08 10:00:01"
    }
  ]
}
```

---

### `GET /api/summary`

Aggregate stats across all batches.

**Response:**

```json
{
  "total_sent": 24,
  "status_counts": {
    "delivered": 3,
    "bounced": 6,
    "failed": 9,
    "complained": 3,
    "suppressed": 3
  },
  "terminal_count": 24,
  "match_count": 24,
  "match_rate": 100.0,
  "success_rate": 12.5,
  "failure_rate": 87.5
}
```

| Field | Type | Description |
|-------|------|-------------|
| `total_sent` | `number` | Total emails across all batches |
| `status_counts` | `object` | Count per terminal status |
| `terminal_count` | `number` | Emails in a terminal state |
| `match_count` | `number` | Emails where actual = expected |
| `match_rate` | `number` | Match percentage (0–100) |
| `success_rate` | `number` | Delivered percentage |
| `failure_rate` | `number` | Non-delivered percentage |

---

### `POST /webhooks/email`

Webhook receiver for Telnyx email events.

**Request body** (from Telnyx):

```json
{
  "data": {
    "event_type": "email.delivered",
    "payload": {
      "message_id": "telnyx-msg-id",
      "occurred_at": "2026-12-08T10:00:01.234Z"
    }
  }
}
```

**Response:**

```json
{ "status": "ok" }
```
