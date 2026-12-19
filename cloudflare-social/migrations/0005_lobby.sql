-- Lobby jarak jauh + presence v2.48: heartbeat presence, lobby
-- undangan teman (invite 120 detik), roster + ready + start host.
-- Mode game/match/group disimpan TEXT supaya nilai angka maupun
-- nama (solo/duo/quad/...) dari klien sama-sama diterima; map_ids
-- JSON array int (maks 8, divalidasi Worker).
CREATE TABLE IF NOT EXISTS presence (
  uid INTEGER PRIMARY KEY,
  state TEXT NOT NULL DEFAULT 'idle'
    CHECK (state IN ('idle','online','lobby','match')),
  lobby_id TEXT,
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_presence_updated ON presence(updated_at);
CREATE INDEX IF NOT EXISTS idx_presence_lobby ON presence(lobby_id);

CREATE TABLE IF NOT EXISTS lobbies (
  id TEXT PRIMARY KEY,
  host_uid INTEGER NOT NULL,
  game_mode TEXT NOT NULL DEFAULT '0',
  match_mode TEXT NOT NULL DEFAULT '0',
  group_mode TEXT NOT NULL DEFAULT 'quad',
  map_ids TEXT NOT NULL DEFAULT '[]',
  state TEXT NOT NULL DEFAULT 'open'
    CHECK (state IN ('open','started','closed')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  started_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_lobbies_host_state ON lobbies(host_uid, state);
CREATE INDEX IF NOT EXISTS idx_lobbies_state_updated ON lobbies(state, updated_at);

CREATE TABLE IF NOT EXISTS lobby_members (
  lobby_id TEXT NOT NULL,
  uid INTEGER NOT NULL,
  ready INTEGER NOT NULL DEFAULT 0,
  joined_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (lobby_id, uid)
);
CREATE INDEX IF NOT EXISTS idx_lobby_members_uid ON lobby_members(uid);

CREATE TABLE IF NOT EXISTS lobby_invites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lobby_id TEXT NOT NULL,
  from_uid INTEGER NOT NULL,
  to_uid INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','accepted','declined','expired','cancelled')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
-- Satu invite pending per (lobby, target): invite ulang idempoten.
CREATE UNIQUE INDEX IF NOT EXISTS idx_lobby_invite_pending
  ON lobby_invites(lobby_id, to_uid) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_lobby_invites_to
  ON lobby_invites(to_uid, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_lobby_invites_lobby
  ON lobby_invites(lobby_id, status);
