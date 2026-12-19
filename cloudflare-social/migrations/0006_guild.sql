-- Guild v2.49: satu akun satu guild, kapasitas ditegakkan Worker (50).
-- Nama unik case-insensitive (COLLATE NOCASE). Tanpa foreign key
-- mengikuti pola migrasi sebelumnya; integritas dijaga Worker + batch.
CREATE TABLE IF NOT EXISTS guilds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  tag TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  leader_uid INTEGER NOT NULL,
  level INTEGER NOT NULL DEFAULT 1,
  exp INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_guilds_name_nocase
  ON guilds(name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_guilds_leader ON guilds(leader_uid);
CREATE INDEX IF NOT EXISTS idx_guilds_level_exp ON guilds(level DESC, exp DESC);

CREATE TABLE IF NOT EXISTS guild_members (
  guild_id INTEGER NOT NULL,
  uid INTEGER NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT 'member'
    CHECK (role IN ('leader','officer','member')),
  joined_at INTEGER NOT NULL,
  contribution INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (guild_id, uid)
);
CREATE INDEX IF NOT EXISTS idx_guild_members_guild_role
  ON guild_members(guild_id, role, joined_at);

CREATE TABLE IF NOT EXISTS guild_applications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id INTEGER NOT NULL,
  uid INTEGER NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','accepted','declined','cancelled')),
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  decided_by INTEGER
);
-- Satu aplikasi pending per (guild, pemohon): apply ulang idempoten.
CREATE UNIQUE INDEX IF NOT EXISTS idx_guild_application_pending
  ON guild_applications(guild_id, uid) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_guild_applications_guild
  ON guild_applications(guild_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_guild_applications_uid
  ON guild_applications(uid, status);

CREATE TABLE IF NOT EXISTS guild_invites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id INTEGER NOT NULL,
  from_uid INTEGER NOT NULL,
  to_uid INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','accepted','declined','cancelled','expired')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  decided_at INTEGER
);
-- Satu invite pending per (guild, target): invite ulang idempoten.
CREATE UNIQUE INDEX IF NOT EXISTS idx_guild_invite_pending
  ON guild_invites(guild_id, to_uid) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_guild_invites_to
  ON guild_invites(to_uid, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_guild_invites_guild
  ON guild_invites(guild_id, status);

-- Pengumuman leader/officer + berita sistem (anggota bergabung/
-- keluar/dikeluarkan, transfer leader) dalam satu umpan news.
CREATE TABLE IF NOT EXISTS guild_announcements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id INTEGER NOT NULL,
  author_uid INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'announcement'
    CHECK (kind IN ('announcement','system')),
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_guild_announcements_guild
  ON guild_announcements(guild_id, id DESC);
