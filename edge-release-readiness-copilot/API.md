# API Reference

All routes are served by the deployed function at `https://edge-release-readiness-copilot-<id>.telnyxcompute.com`.

Responses are JSON (`application/json`) unless noted. Errors: `{"error": "message"}`.

| Route | Method | Auth | Purpose |
|-------|--------|------|---------|
| `/` | GET | — | Home page (start a run, recent runs) |
| `/health` | GET | — | Liveness probe |
| `/runs` | POST | — | Start a briefing run |
| `/runs` | GET | — | List recent runs |
| `/runs/<id>` | GET | — | Briefing as JSON, or the run page (HTML) |
| `/runs/<id>/feedback` | POST | — | Record feedback on the release or one finding |
| `/runs/<id>/approve` | POST | — | Send the stored email draft (once) |
| `/talk/tools/<name>` | POST | talk token | Server side of the voice assistant's tools |

---

## `GET /health`

Liveness.

**Response 200**

```json
{ "ok": true, "service": "release-readiness-copilot", "now": "2026-12-08T21:48:35.789Z" }
```

---

## `POST /runs`

Starts a briefing run for one release. The release record is created (or reused) and the research agent is dispatched on its own actor conversation.

**Request body**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `repo` | `string` | yes | GitHub repository, `owner/name` — a pasted `https://github.com/owner/name` URL or `git@github.com:owner/name` remote is normalized automatically |
| `tag` | `string` | yes | Release tag (e.g. `v8.4.0`) |

Validation: `repo` matches `[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+`; `tag` matches `[A-Za-z0-9._+-]+`.

**Responses**

- `202` — run dispatched:

```json
{ "id": "vitejs-vite__v8.4.0-0wlyc43", "status": "running" }
```

- `200` — an existing release was POSTed again (idempotency: never duplicated):

```json
{ "id": "vitejs-vite__v8.4.0-0wlyc43", "status": "ready", "existing": true }
```

- `400` — invalid `repo`/`tag`.
- `500` — dispatch failed (see function logs).

The `id` is the internal release id, URL-safe (`[a-z0-9._-]`, no `/` or `@`), with a short hash of the exact `repo@tag` appended. The human-facing identity is `repo` + `tag`.

---

## `GET /runs`

Recent runs, newest first.

**Response 200**

```json
{
  "runs": [
    {
      "id": "vitejs-vite__v8.4.0-0wlyc43",
      "repo": "vitejs/vite",
      "tag": "v8.4.0",
      "status": "ready",
      "updated_at": "2026-12-08T21:57:14.522Z"
    }
  ]
}
```

`status` ∈ `queued` | `running` | `ready` | `failed`.

---

## `GET /runs/<id>`

The briefing. With `Accept: text/html` (or a browser), the run page is served instead of the JSON.

**Response 200**

```json
{
  "id": "vitejs-vite__v8.4.0-0wlyc43",
  "repo": "vitejs/vite",
  "tag": "v8.4.0",
  "status": "ready",
  "summary": "Vite 8.4.0 …",
  "release_url": "https://github.com/vitejs/vite/releases/tag/v8.4.0",
  "published_at": "2026-11-26",
  "counts": { "changes": 4, "impacts": 2, "questions": 1 },
  "changes": [
    {
      "id": "a1b2c3d4",
      "kind": "change",
      "area": "Plugins",
      "title": "Hook errors include the plugin name",
      "detail": "…",
      "severity": null,
      "confidence": "confirmed",
      "source_url": "https://github.com/vitejs/vite/pull/24107",
      "source_title": "feat: add plugin name to hook errors",
      "retrieved_at": "2026-12-08T21:55:41.030Z"
    }
  ],
  "impacts": [ "…same shape, severity: high|medium|low, confidence: null" ],
  "questions": [ "…same shape" ],
  "email": {
    "subject": "vitejs/vite v8.4.0 — release briefing",
    "to": "you@example.com",
    "status": "draft",
    "sent_at": null
  },
  "feedback": [
    { "id": "…", "release_id": "…", "finding_id": "a1b2c3d4", "vote": "up", "comment": null, "source": "web", "created_at": "2026-12-08T22:03:12.104Z" }
  ]
}
```

**Errors**

| Status | Body | Meaning |
|--------|------|---------|
| `404` | `{"error": "run not found"}` | Unknown id |

---

## `POST /runs/<id>/feedback`

Records feedback. Written to SQL and ingested into Agent Memory (namespace `release-readiness`, one profile per repo). A repeat vote with the same finding + vote rewrites that memory entry.

**Request body**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `finding_id` | `string` | no | Id from the briefing; omit for general feedback |
| `vote` | `string` | yes | `up` \| `down` \| `correction` |
| `comment` | `string` | no | Free-text note (≤ 1000 chars); required-ish for `correction` |

**Responses**

- `200`:

```json
{ "ok": true, "memory": "stored" }
```

`memory`: `stored` | `skipped` (nothing to remember) | `failed` (memory API down; the SQL row is kept).

- `400` — bad `vote`, or `finding_id` not in this release.
- `404` — unknown run id.

---

## `POST /runs/<id>/approve`

Sends the stored email draft. The only send path in the application.

**Request body**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `to` | `string` | no | Recipient; defaults to the stored draft's recipient |

**Responses**

- `200`:

```json
{ "ok": true, "to": "you@example.com", "id": "email-msg-uuid" }
```

- `409` — `{"error": "this email was already sent"}` (or `no email draft for this release`, `the briefing is not ready yet`).
- `400` — `{"error": "a recipient email address is required"}`.
- `500` — `{"error": "the sender is not configured (set RELEASE_EMAIL_FROM and redeploy)"}` or the send failed.

> Re-running a release rewrites the email as a fresh draft: a new briefing is a new email that requires a new explicit approval. The previous send is never repeated.

---

## `POST /talk/tools/<name>`

The voice assistant's tools run in the browser: the run page answers the assistant's calls by POSTing here with its talk token, so the assistant holds no credentials and tools only ever answer for the run whose page is open.

**Request body**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `t` | `string` | yes | Talk token (minted by the run page, HMAC-signed, expires in 30 days) |
| `args` | `object` | no | Tool arguments |

### Tools

| Tool | Args | Returns | Limits |
|------|------|---------|--------|
| `get_run` | — | The briefing for voice: repo, tag, summary, counts, changes/impacts/questions with `id`, `area`, `title`, `detail`, `source`, `source_title` | — |
| `show_finding` | `finding` (id) | `{ "ok": true }` (the page highlights the card) | — |
| `read_source` | `finding` (id), `focus?` (question) | `{ "finding", "source", "title?", "notes" }` — notes from the source page, condensed | 15 / release / UTC day |
| `search_web` | `query` | `{ "results": [{ "title", "source", "url", "excerpt" }] }` | 20 / release / UTC day |
| `record_feedback` | `finding?`, `vote`, `comment?` | same as `POST /runs/<id>/feedback` | — |
| `log` | any | `{ "ok": true }` | — |

**Responses** — `200` with the tool result; `401` invalid/expired token; `400` unknown finding or missing arg; `409` briefing not ready; `429` daily tool limit reached; `404` unknown tool or run.

> While a run is researching, its actor conversation is busy — diagnostics answered during that window wait for it to finish.

---

## Status codes (all routes)

| Status | Meaning |
|--------|---------|
| `200` | OK (also the idempotent repeat of `POST /runs`) |
| `202` | Run dispatched; research proceeds in the background |
| `400` | Invalid input |
| `401` | Talk token missing or invalid |
| `404` | Unknown run or tool |
| `409` | Not ready / already sent (see routes) |
| `429` | Voice tool daily limit reached |
| `500` | Unexpected failure — see function logs (`telnyx-edge logs <name>`) |
