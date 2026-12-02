# API Reference — ecommerce-email-support-nodejs

## Routes

### `GET /`

Serve the three-panel dashboard.

**Response:** HTML page

---

### `GET /health`

Health check endpoint.

**Response:**

```json
{
  "status": "ok",
  "demo_mode": true,
  "timestamp": "2026-12-01T10:00:00.000Z"
}
```

---

### `GET /stream`

Server-Sent Events (SSE) stream for real-time dashboard updates.

**Event format:**

```
data: {"type":"ticket.created","ts":"...","ticket":{...},"customer":{...},"order":{...}}
```

**Event types:**

| Type | Data | Description |
|------|------|-------------|
| `ticket.created` | `ticket`, `customer`, `order` | New support ticket created |
| `ticket.updated` | `ticket` | Ticket status changed |
| `ticket.resolved` | `ticket` | Ticket resolved by AI agent |
| `email.inbound` | `email`, `ticket_id` | Customer email received |
| `email.outbound` | `email`, `ticket_id` | AI sent a reply email |
| `agent.thinking` | `ticket_id`, `content` | AI reasoning step |
| `agent.tool_call` | `ticket_id`, `tool`, `input` | AI calling a tool |
| `agent.tool_result` | `ticket_id`, `tool`, `result` | Tool execution result |
| `agent.error` | `ticket_id`, `error` | AI agent error (e.g. inference failure) |
| `agent.done` | `ticket_id`, `summary` | AI finished processing |
| `order.updated` | `order` | Order status changed |
| `demo.reset` | — | Database reset |

**Keepalive:** `: keepalive\n\n` every 30 seconds.

---

### `GET /api/tickets`

List all tickets with customer and order info.

**Response:**

```json
{
  "tickets": [
    {
      "id": 1,
      "customer_id": 1,
      "order_id": "ORD-7891",
      "subject": "Damaged Headphones — Order ORD-7891",
      "status": "resolved",
      "category": "damaged_item",
      "created_at": "2026-12-01 10:00:00",
      "resolved_at": "2026-12-01 10:00:08",
      "resolution": "Shipped replacement headphones...",
      "response_ms": 8200,
      "customer_name": "Maria Santos",
      "customer_email": "maria.santos@gmail.com",
      "product_name": "Wireless Headphones",
      "order_price": 249.99,
      "order_status": "replacement_shipped"
    }
  ]
}
```

---

### `GET /api/tickets/:id`

Single ticket detail with emails and AI steps.

**Parameters:**

| Param | Type | Description |
|-------|------|-------------|
| `id` | `integer` | Ticket ID |

**Response (200):**

```json
{
  "ticket": {
    "id": 1,
    "customer_id": 1,
    "order_id": "ORD-7891",
    "subject": "Damaged Headphones — Order ORD-7891",
    "status": "resolved",
    "category": "damaged_item",
    "created_at": "2026-12-01 10:00:00",
    "resolved_at": "2026-12-01 10:00:08",
    "resolution": "Shipped replacement headphones...",
    "response_ms": 8200,
    "customer_name": "Maria Santos",
    "customer_email": "maria.santos@gmail.com",
    "avatar_url": null,
    "customer_tier": "Gold",
    "customer_since_year": "2022",
    "customer_total_orders": 7,
    "customer_ltv": "$1,284",
    "product_name": "Wireless Headphones",
    "product_image": "headphones",
    "order_price": 249.99,
    "order_status": "replacement_shipped",
    "order_variant": "Aurora ANC / Midnight Black",
    "order_gradient": "linear-gradient(135deg, #34d399, #059669)",
    "order_icon": "i-headphones",
    "tracking_number": "TRK-RPL-A1B2C3D4",
    "ordered_at": "2024-11-01",
    "delivered_at": "2024-11-05"
  },
  "emails": [
    {
      "id": 1,
      "ticket_id": 1,
      "direction": "inbound",
      "from_addr": "maria.santos@gmail.com",
      "to_addr": "support@yourdomain.com",
      "subject": "Damaged Headphones — Order ORD-7891",
      "body": "Hi TelnyxStore Support...",
      "message_id": "msg-in-a1b2c3d4",
      "created_at": "2026-12-01 10:00:00"
    },
    {
      "id": 2,
      "ticket_id": 1,
      "direction": "outbound",
      "from_addr": "support@yourdomain.com",
      "to_addr": "maria.santos@gmail.com",
      "subject": "Re: Damaged Headphones — Replacement Shipped!",
      "body": "Hi Maria...",
      "message_id": "msg-b2c3d4e5",
      "created_at": "2026-12-01 10:00:07"
    }
  ],
  "steps": [
    {
      "id": 1,
      "ticket_id": 1,
      "step_type": "thinking",
      "content": "Analyzing customer email...",
      "tool_name": null,
      "tool_input": null,
      "tool_output": null,
      "created_at": "2026-12-01 10:00:00"
    },
    {
      "id": 2,
      "ticket_id": 1,
      "step_type": "tool_call",
      "content": null,
      "tool_name": "lookup_customer",
      "tool_input": "{\"email\":\"maria.santos@gmail.com\"}",
      "tool_output": null,
      "created_at": "2026-12-01 10:00:01"
    }
  ]
}
```

**Response (404):**

```json
{ "error": "Ticket not found" }
```

---

### `GET /api/demo/scenarios`

List available demo scenarios.

**Response:**

```json
{
  "scenarios": [
    {
      "id": "damaged_item",
      "label": "Damaged Item",
      "description": "Customer received damaged headphones",
      "customer_email": "maria.santos@gmail.com",
      "order_id": "ORD-7891"
    },
    {
      "id": "wrong_size",
      "label": "Wrong Size",
      "description": "Customer needs a size exchange for jacket",
      "customer_email": "j.chen@outlook.com",
      "order_id": "ORD-7864"
    },
    {
      "id": "late_delivery",
      "label": "Late Delivery",
      "description": "Customer's smartwatch hasn't arrived",
      "customer_email": "priya.patel@icloud.com",
      "order_id": "ORD-7802"
    },
    {
      "id": "return_request",
      "label": "Return Request",
      "description": "Customer wants to return shoes",
      "customer_email": "lukas.weber@gmx.de",
      "order_id": "ORD-7790"
    },
    {
      "id": "promo_code",
      "label": "Promo Code",
      "description": "Discount code not applied at checkout",
      "customer_email": "noah.kim@proton.me",
      "order_id": "ORD-7781"
    }
  ],
  "demo_mode": true
}
```

---

### `POST /api/demo/trigger`

Trigger a demo scenario. Creates a ticket, stores the inbound email, and runs the AI agent loop.

**Request body:**

| Field | Type | Description |
|-------|------|-------------|
| `scenario` | `string` | Scenario ID: `damaged_item`, `wrong_size`, `late_delivery`, `return_request`, or `promo_code` |

```bash
curl -X POST http://localhost:3000/api/demo/trigger \
  -H "Content-Type: application/json" \
  -d '{"scenario": "damaged_item"}'
```

**Response (200):**

```json
{
  "ticket_id": 1,
  "scenario": "damaged_item"
}
```

**Response (400):**

```json
{
  "error": "Unknown scenario",
  "available": ["damaged_item", "wrong_size", "late_delivery", "return_request", "promo_code"]
}
```

---

### `POST /api/demo/reset`

Reset the database — clears all tickets, emails, and AI steps, then re-seeds customer and order data.

```bash
curl -X POST http://localhost:3000/api/demo/reset
```

**Response:**

```json
{
  "status": "ok",
  "message": "Database reset and re-seeded"
}
```

---

### `GET /api/live/status`

Check whether Live Mode is available (requires `TELNYX_API_KEY`).

**Response:**

```json
{
  "available": true,
  "from_email": "support@yourdomain.com",
  "ai_model": "meta-llama/Llama-3.3-70B-Instruct",
  "demo_mode": true
}
```

---

### `POST /api/live/send`

Submit a customer email from the dashboard for real AI processing. Creates a ticket, runs the AI agent with real Telnyx Inference, and sends a real email reply.

**Request body:**

| Field | Type | Description |
|-------|------|-------------|
| `from_email` | `string` | Customer email address (required) |
| `subject` | `string` | Email subject line (required) |
| `body` | `string` | Email body text (required) |

```bash
curl -X POST http://localhost:3000/api/live/send \
  -H "Content-Type: application/json" \
  -d '{"from_email": "maria.santos@gmail.com", "subject": "Help with order", "body": "My headphones arrived damaged."}'
```

**Response (200):**

```json
{
  "ticket_id": 6,
  "status": "processing",
  "live": true
}
```

**Response (400):**

```json
{ "error": "Missing required fields: from_email, subject, body" }
```

**Response (503):**

```json
{ "error": "TELNYX_API_KEY not configured — live mode unavailable" }
```

---

### `POST /webhooks/email`

Telnyx inbound email webhook receiver. Processes `email.received` events and triggers the AI agent loop.

**Request body** (from Telnyx):

```json
{
  "data": {
    "event_type": "email.received",
    "payload": {
      "from": { "email": "customer@example.com" },
      "to": [{ "email": "support@yourdomain.com" }],
      "subject": "Help with my order",
      "text_body": "I need help...",
      "message_id": "msg-abc123"
    }
  }
}
```

**Response:**

```json
{ "status": "ok", "ticket_id": 5 }
```

Non-`email.received` events are ignored:

```json
{ "status": "ignored", "event_type": "email.delivered" }
```

## AI Tools

The AI agent has access to six tools via function calling:

| Tool | Parameters | Description |
|------|-----------|-------------|
| `lookup_customer` | `email` (string, required) | Find customer by email address |
| `lookup_order` | `order_id` (string) or `customer_id` (integer) | Find order by ID or list customer orders |
| `check_return_eligibility` | `order_id` (string, required) | Check if order is within 30-day return window |
| `initiate_return` | `order_id` (string), `action` (replacement/exchange/refund), `reason` (string) | Process return action |
| `send_email_response` | `to_email`, `subject`, `body` (all strings, required) | Send reply email to customer |
| `resolve_ticket` | `resolution` (string), `category` (string, required) | Close ticket with summary |
