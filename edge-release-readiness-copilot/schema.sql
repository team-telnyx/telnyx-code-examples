-- Release Readiness Copilot — Telnyx SQL database schema.
-- Applied by scripts/deploy.mjs with `telnyx-edge storage sqldb execute`.
-- SQLite dialect (Telnyx SQL databases are standalone SQLite databases).

CREATE TABLE IF NOT EXISTS releases (
  id           TEXT PRIMARY KEY,          -- "<owner>/<repo>@<tag>"
  repo         TEXT NOT NULL,             -- e.g. "vitejs/vite"
  tag          TEXT NOT NULL,             -- e.g. "v8.4.0"
  release_url  TEXT,
  published_at TEXT,
  status       TEXT NOT NULL DEFAULT 'queued', -- queued | running | ready | failed
  error        TEXT,
  summary      TEXT,
  email_subject TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS releases_repo_tag ON releases(repo, tag);

CREATE TABLE IF NOT EXISTS findings (
  id           TEXT PRIMARY KEY,          -- "<release_id>#<n>"
  release_id   TEXT NOT NULL,
  kind         TEXT NOT NULL,             -- change | impact | question
  area         TEXT,
  title        TEXT NOT NULL,
  detail       TEXT,
  severity     TEXT,                      -- impacts only: high | medium | low
  confidence   TEXT,                      -- confirmed | likely | unknown
  source_url   TEXT NOT NULL,
  source_title TEXT,
  retrieved_at TEXT NOT NULL,
  sort         INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS findings_release ON findings(release_id, kind, sort);

CREATE TABLE IF NOT EXISTS feedback (
  id          TEXT PRIMARY KEY,
  release_id  TEXT NOT NULL,
  finding_id  TEXT,
  vote        TEXT NOT NULL,              -- up | down | correction
  comment     TEXT,
  source      TEXT,                       -- web | voice
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS feedback_release ON feedback(release_id, created_at);

CREATE TABLE IF NOT EXISTS emails (
  release_id TEXT PRIMARY KEY,
  to_email   TEXT NOT NULL,
  subject    TEXT NOT NULL,
  body_md    TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'draft', -- draft | sent
  sent_at    TEXT,
  message_id TEXT
);

CREATE TABLE IF NOT EXISTS talk_usage (
  release_id TEXT NOT NULL,
  day        TEXT NOT NULL,
  tool       TEXT NOT NULL,
  uses       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (release_id, day, tool)
);
