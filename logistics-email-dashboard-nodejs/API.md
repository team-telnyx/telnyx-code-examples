# API Reference — logistics-email-dashboard-nodejs

## Routes

### `GET /`

Serve the ShipTrack Email Analytics dashboard.

**Response:** HTML page

---

### `GET /health`

Health check endpoint.

**Response:**

```json
{
  "status": "ok",
  "demo_mode": true,
  "timestamp": "2026-12-03T10:00:00.000Z"
}
```

---

### `GET /stream`

Server-Sent Events (SSE) stream for real-time dashboard updates.

**Event format:**

```
data: {"type":"event.received","ts":"...","event_type":"delivered","email_id":"...","shipment_id":"...","notification_type":"confirmation"}
```

**Event types:**

| Type | Data | Description |
|------|------|-------------|
| `event.received` | `event_type`, `email_id`, `shipment_id`, `notification_type`, `recipient`, `occurred_at` | Email event (sent, delivered, opened, clicked, bounced, failed) |
| `simulation.started` | `count`, `scenario`, `shipment_count` | Burst simulation initiated |
| `simulation.continuous` | `rate`, `scenario` | Continuous simulation started |
| `simulation.stopped` | — | Continuous simulation stopped |
| `batch.sent` | `count`, `failed` | Live batch sent via Telnyx API |

**Keepalive:** `: keepalive\n\n` every 30 seconds.

---

### `GET /api/config`

Server configuration (safe for client).

**Response:**

```json
{
  "demo_mode": true,
  "from": "on***@m***.com"
}
```

---

### `GET /api/live/status`

Live mode availability and inbox details.

**Response:**

```json
{
  "available": true,
  "from_email": "inbox-abc123@shared.msgtelnyx.com",
  "inbox_address": "inbox-abc123@shared.msgtelnyx.com",
  "demo_mode": true
}
```

| Field | Type | Description |
|-------|------|-------------|
| `available` | `boolean` | `true` if `TELNYX_API_KEY` is configured |
| `from_email` | `string` | Sender address for live emails |
| `inbox_address` | `string` | Provisioned inbox address (empty if not provisioned) |
| `demo_mode` | `boolean` | Whether the server is in demo mode |

---

### `POST /api/live/send`

Send real shipment notification emails via Telnyx batch API. Works regardless of `DEMO_MODE` — requires only a valid `TELNYX_API_KEY`.

**Request Body:**

```json
{
  "count": 5
}
```

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `count` | `number` | `10` | Number of shipments to create and email (1-100) |

**Response:**

```json
{
  "sent": 5,
  "failed": 0,
  "errors": []
}
```

---

### `GET /api/dashboard`

Full analytics payload for the dashboard.

**Response:**

```json
{
  "summary": {
    "total_sent": 6234,
    "active_shipments": 412,
    "delivery_rate": 94.2,
    "open_rate": 58.1,
    "click_rate": 24.3,
    "bounce_rate": 1.8,
    "avg_delivery_secs": 2.3,
    "failed": 12
  },
  "volume_by_hour": [
    { "hour": "2026-12-03T08:00:00", "cnt": 245 },
    { "hour": "2026-12-03T09:00:00", "cnt": 312 }
  ],
  "by_notification_type": [
    {
      "notification_type": "confirmation",
      "sent": 1870,
      "delivered": 1780,
      "opened": 1157,
      "clicked": 356
    }
  ],
  "by_carrier": [
    {
      "carrier": "FedEx",
      "shipments": 310,
      "emails_sent": 930,
      "delivered": 876
    }
  ]
}
```

---

### `GET /api/shipments`

Paginated shipment list.

**Query Parameters:**

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `limit` | `number` | `20` | Results per page (1-100) |
| `offset` | `number` | `0` | Pagination offset |

**Response:**

```json
{
  "shipments": [
    {
      "id": "uuid",
      "tracking_number": "1234 5678 9012",
      "carrier": "FedEx",
      "origin_city": "New York",
      "origin_state": "NY",
      "destination_city": "Los Angeles",
      "destination_state": "CA",
      "status": "in_transit",
      "created_at": "2026-12-03T10:00:00.000Z"
    }
  ],
  "total": 1200,
  "limit": 20,
  "offset": 0
}
```

---

### `GET /api/shipments/:id`

Single shipment with its emails and events.

**Response:**

```json
{
  "shipment": { "id": "uuid", "tracking_number": "...", "carrier": "UPS", "..." : "..." },
  "emails": [
    {
      "id": "uuid",
      "shipment_id": "uuid",
      "notification_type": "confirmation",
      "recipient": "user@example.com",
      "subject": "Shipment Confirmed: 1234 5678 9012",
      "status": "delivered",
      "telnyx_message_id": null,
      "created_at": "2026-12-03T10:00:00.000Z"
    }
  ],
  "events": [
    {
      "id": 1,
      "email_id": "uuid",
      "shipment_id": "uuid",
      "notification_type": "confirmation",
      "event_type": "delivered",
      "recipient": "user@example.com",
      "occurred_at": "2026-12-03T10:00:02.500Z"
    }
  ]
}
```

---

### `GET /api/report`

KPI summary report.

**Response:**

```json
{
  "total_sent": 6234,
  "counts": {
    "delivered": 5872,
    "opened": 3412,
    "clicked": 1428,
    "bounced": 112,
    "failed": 12,
    "complained": 3
  },
  "rates": {
    "delivery": 94.2,
    "open": 58.1,
    "click": 24.3,
    "bounce": 1.8
  }
}
```

---

### `GET /api/events`

Recent events feed.

**Query Parameters:**

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `limit` | `number` | `50` | Results to return (1-200) |
| `type` | `string` | — | Filter by event type (e.g. `delivered`, `opened`) |

**Response:**

```json
{
  "events": [
    {
      "id": 1,
      "email_id": "uuid",
      "shipment_id": "uuid",
      "notification_type": "tracking_update",
      "event_type": "opened",
      "recipient": "user@example.com",
      "occurred_at": "2026-12-03T10:05:00.000Z",
      "created_at": "2026-12-03T10:05:00.000Z"
    }
  ]
}
```

---

### `POST /api/simulate`

Burst-generate simulated shipments and emails (demo mode only).

**Request Body:**

```json
{
  "count": 50,
  "scenario": "normal"
}
```

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `count` | `number` | `50` | Number of shipments to generate (1-500) |
| `scenario` | `string` | `"normal"` | Simulation scenario: `normal`, `high_volume`, `delay_spike` |

**Response:**

```json
{
  "shipment_count": 50,
  "scenario": "normal"
}
```

---

### `POST /api/simulate/continuous`

Start or stop continuous simulation (demo mode only).

**Request Body:**

```json
{
  "action": "start",
  "rate": 10,
  "scenario": "normal"
}
```

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `action` | `string` | `"start"` | `start` or `stop` |
| `rate` | `number` | `10` | Shipments per minute (1-100) |
| `scenario` | `string` | `"normal"` | Simulation scenario |

**Response (start):**

```json
{
  "status": "running",
  "rate": 10,
  "interval_ms": 6000,
  "scenario": "normal"
}
```

**Response (stop):**

```json
{
  "status": "stopped"
}
```

---

### `POST /api/send`

Send real shipment notification emails via Telnyx batch API (live mode only).

**Request Body:**

```json
{
  "count": 10
}
```

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `count` | `number` | `10` | Number of shipments to create and email (1-500) |

**Response:**

```json
{
  "sent": 10,
  "failed": 0,
  "errors": []
}
```

---

### `POST /webhooks/email`

Telnyx email event webhook receiver.

**Request Body:** Telnyx webhook payload (see [Telnyx Email Webhooks](https://developers.telnyx.com/docs/email)).

**Response:**

```json
{
  "status": "ok"
}
```

## Error Responses

All endpoints return errors in this format:

```json
{
  "error": "Short error description",
  "detail": "Longer explanation if available"
}
```

| Status | Meaning |
|--------|---------|
| `400` | Bad request (e.g., simulation in live mode, live send in demo mode) |
| `404` | Resource not found (e.g., shipment ID not in database) |
| `502` | Upstream Telnyx API error |
