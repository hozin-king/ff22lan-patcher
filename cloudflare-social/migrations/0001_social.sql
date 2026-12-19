-- FF22LAN Social Cloudflare D1 schema (v2.40, belum deploy).
-- Cakupan terbatas: profil/bio, teman, chat DM/global,
-- leaderboard teman, event download-cache. Tanpa fitur lain.
CREATE TABLE IF NOT EXISTS profiles (
  uid INTEGER PRIMARY KEY,
  profile_id TEXT NOT NULL UNIQUE,
  public_key TEXT NOT NULL,
  nickname TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  level INTEGER NOT NULL DEFAULT 1,
  ranking_points INTEGER NOT NULL DEFAULT 0,
  head_pic INTEGER NOT NULL DEFAULT 0,
  banner_id INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS auth_challenges (
  nonce TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  uid INTEGER NOT NULL,
  public_key TEXT NOT NULL DEFAULT '',
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  uid INTEGER NOT NULL,
  profile_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS friend_requests (
  from_uid INTEGER NOT NULL,
  to_uid INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (from_uid, to_uid)
);
CREATE TABLE IF NOT EXISTS friendships (
  uid INTEGER NOT NULL,
  friend_uid INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (uid, friend_uid)
);
CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('global','dm')),
  from_uid INTEGER NOT NULL,
  to_uid INTEGER,
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_global ON chat_messages(kind, id);
CREATE INDEX IF NOT EXISTS idx_chat_dm ON chat_messages(kind, from_uid, to_uid, id);
CREATE TABLE IF NOT EXISTS events (
  version INTEGER PRIMARY KEY,
  payload TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sync_nonces (
  nonce TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
