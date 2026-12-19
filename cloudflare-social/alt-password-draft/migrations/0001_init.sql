-- FF22LAN social backend — D1 schema v1
-- Apply: wrangler d1 migrations apply ff22lan-social [--local|--remote]

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,               -- uuid
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name  TEXT NOT NULL DEFAULT '',
  bio           TEXT NOT NULL DEFAULT '',
  avatar_url    TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,                  -- pbkdf2$iter$salt_b64$hash_b64
  created_at    INTEGER NOT NULL,               -- epoch ms
  updated_at    INTEGER NOT NULL,
  last_seen_at  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_users_username ON users(username COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,                  -- sha256 hex of bearer token (raw token never stored)
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

-- One row per unordered pair. status: 'pending' | 'accepted'
-- requester_id = who sent the (latest) request; pair stored sorted: user_a < user_b
CREATE TABLE IF NOT EXISTS friendships (
  user_a       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_b       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  requester_id TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('pending','accepted')),
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (user_a, user_b),
  CHECK (user_a < user_b)
);
CREATE INDEX IF NOT EXISTS idx_friendships_a ON friendships(user_a, status);
CREATE INDEX IF NOT EXISTS idx_friendships_b ON friendships(user_b, status);

CREATE TABLE IF NOT EXISTS private_messages (
  id         TEXT PRIMARY KEY,                  -- uuid
  sender_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  peer_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, -- recipient
  body       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pm_pair ON private_messages(sender_id, peer_id, created_at);
CREATE INDEX IF NOT EXISTS idx_pm_peer ON private_messages(peer_id, sender_id, created_at);

CREATE TABLE IF NOT EXISTS global_messages (
  id         TEXT PRIMARY KEY,
  sender_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gm_created ON global_messages(created_at);

-- One score row per user; client submits, server keeps the max per field
-- (monotonic merge) so a stale/offline client cannot lower a score.
CREATE TABLE IF NOT EXISTS scores (
  user_id    TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  score      INTEGER NOT NULL DEFAULT 0,
  kills      INTEGER NOT NULL DEFAULT 0,
  wins       INTEGER NOT NULL DEFAULT 0,
  matches    INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

-- Single-row event manifest. events_json: array of event objects, each may
-- carry download assets {url, sha256, size} the client caches offline.
CREATE TABLE IF NOT EXISTS event_manifest (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  version     INTEGER NOT NULL DEFAULT 0,
  etag        TEXT NOT NULL DEFAULT '"v0"',
  events_json TEXT NOT NULL DEFAULT '[]',
  updated_at  INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO event_manifest (id, version, etag, events_json, updated_at)
VALUES (1, 0, '"v0"', '[]', 0);

-- Device public keys (Ed25519, raw 32-byte, base64url). Private key never leaves device.
ALTER TABLE users ADD COLUMN device_public_key TEXT NOT NULL DEFAULT '';

-- Sessions: session_id is public; secret itself is never stored.
-- signing_key = SHA-256(session_secret) hex, used as HMAC key only when the
-- account has no device Ed25519 key. Prefer Ed25519 (DB leak cannot forge it).
ALTER TABLE sessions ADD COLUMN session_id TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN signing_key TEXT NOT NULL DEFAULT '';
CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_sid ON sessions(session_id);

-- Anti-replay: seen request nonces per session (pruned after expiry window).
CREATE TABLE IF NOT EXISTS nonces (
  session_id TEXT NOT NULL,
  nonce      TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, nonce)
);
CREATE INDEX IF NOT EXISTS idx_nonces_expires ON nonces(expires_at);

-- Fixed-window rate limiting buckets.
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket       TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count        INTEGER NOT NULL DEFAULT 0
);
