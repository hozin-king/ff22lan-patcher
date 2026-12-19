-- Dashboard publik agregat v2.41: /status + GET /v1/public/stats.
-- Hanya agregat kasar per bucket 5 menit: jumlah permintaan, galat
-- 5xx, histogram latensi, dan snapshot jumlah online. TIDAK ada
-- uid, isi chat, alamat jaringan, atau identitas apa pun di tabel ini.
ALTER TABLE sessions ADD COLUMN last_seen_at INTEGER NOT NULL DEFAULT 0;
UPDATE sessions SET last_seen_at = created_at WHERE last_seen_at = 0;
CREATE INDEX IF NOT EXISTS idx_sessions_last_seen ON sessions(last_seen_at);
CREATE INDEX IF NOT EXISTS idx_chat_created ON chat_messages(created_at);

CREATE TABLE IF NOT EXISTS public_stats_buckets (
  bucket_start INTEGER PRIMARY KEY,
  requests INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  online_snapshot INTEGER NOT NULL DEFAULT 0,
  lat_0 INTEGER NOT NULL DEFAULT 0,
  lat_1 INTEGER NOT NULL DEFAULT 0,
  lat_2 INTEGER NOT NULL DEFAULT 0,
  lat_3 INTEGER NOT NULL DEFAULT 0,
  lat_4 INTEGER NOT NULL DEFAULT 0,
  lat_5 INTEGER NOT NULL DEFAULT 0,
  lat_6 INTEGER NOT NULL DEFAULT 0,
  lat_7 INTEGER NOT NULL DEFAULT 0,
  lat_8 INTEGER NOT NULL DEFAULT 0,
  lat_9 INTEGER NOT NULL DEFAULT 0
);
