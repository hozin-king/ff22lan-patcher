-- Moderasi chat: report/block/mute + log ringkas.
-- Log TIDAK menyimpan isi pesan/nomor/link/catatan: hanya uid,
-- aksi, kategori, jenis chat, id pesan, dan ringkasan kategori.
ALTER TABLE chat_messages ADD COLUMN moderation_categories TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS chat_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reporter_uid INTEGER NOT NULL,
  target_uid INTEGER NOT NULL,
  message_id INTEGER,
  reason TEXT NOT NULL CHECK (reason IN
    ('porn','profanity','bullying','spam','link','phone','other')),
  note_censored TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','resolved','dismissed')),
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
-- Satu laporan per pelapor per pesan (anti spam report pesan sama).
CREATE UNIQUE INDEX IF NOT EXISTS idx_report_once
  ON chat_reports(reporter_uid, message_id) WHERE message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_reports_status ON chat_reports(status, id);
CREATE INDEX IF NOT EXISTS idx_reports_target ON chat_reports(target_uid, created_at);

-- Blokir pribadi: DM dua arah ditolak, chat global saling disembunyikan.
CREATE TABLE IF NOT EXISTS user_blocks (
  blocker_uid INTEGER NOT NULL,
  blocked_uid INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (blocker_uid, blocked_uid)
);
CREATE INDEX IF NOT EXISTS idx_blocks_blocked ON user_blocks(blocked_uid);

-- Mute pribadi: pesan target disembunyikan dari pemute saja.
-- expires_at NULL = sampai di-unmute manual.
CREATE TABLE IF NOT EXISTS personal_mutes (
  muter_uid INTEGER NOT NULL,
  muted_uid INTEGER NOT NULL,
  expires_at INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (muter_uid, muted_uid)
);

-- Mute sistem (moderator via HMAC sync, atau otomatis karena
-- pelanggaran berulang): target tidak bisa kirim chat sampai lewat.
CREATE TABLE IF NOT EXISTS user_sanctions (
  uid INTEGER PRIMARY KEY,
  muted_until INTEGER NOT NULL,
  reason_category TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'moderator'
    CHECK (source IN ('moderator','auto')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Log moderasi ringkas, tanpa isi sensitif. detail hanya ringkasan
-- kategori/jumlah (mis. "link:1,profanity:2") atau kode aksi.
CREATE TABLE IF NOT EXISTS moderation_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_uid INTEGER,
  target_uid INTEGER,
  action TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT '',
  message_id INTEGER,
  detail TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_modlog_actor ON moderation_log(actor_uid, created_at);
CREATE INDEX IF NOT EXISTS idx_modlog_created ON moderation_log(created_at);
