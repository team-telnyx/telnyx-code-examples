## `GET /api/health`

Returns server and configuration status without exposing credentials.

### Response `200`

```json
{
  "ok": true,
  "mode": "telnyx-configured",
  "avatarConfigured": true
}
```

## `GET /api/config`

Returns the assistant identifier and non-secret UI mode. The API key is never returned.

### Response `200`

```json
{
  "assistantId": "assistant-...",
  "avatar": "lin",
  "mode": "telnyx-avatar"
}
```

## `POST /api/session`

Creates a synthetic demo session identifier for the portal flow.

### Response `200`

```json
{
  "ok": true,
  "sessionId": "previsit-...",
  "synthetic": true
}
```

## `GET /ws/avatar`

Upgrades to a WebSocket. The server proxies browser conversation frames to the Telnyx AI Assistant conversation endpoint and forwards assistant events back to the browser. The browser sends microphone audio and WebRTC negotiation frames; the server adds the authorization header from `TELNYX_API_KEY`.

The WebSocket endpoint is intentionally not a public unauthenticated production endpoint. Add patient authentication, authorization, rate limits, origin checks, and audit logging before exposing it to real users.
