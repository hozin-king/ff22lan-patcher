-- Report otomatis: antrean prioritas + pesan langsung disembunyikan
-- + skor risiko + auto mute/ban sementara bila bukti kuat.
-- Semua kolom baru hanya metadata/kategori/hitungan; isi pesan yang
-- tersimpan sudah tersensor "***" dan log tetap tanpa isi sensitif.

-- Pesan dilaporkan langsung disembunyikan dari semua daftar chat
-- sampai moderator dismiss/restore. hidden_reason hanya kategori.
ALTER TABLE chat_messages ADD COLUMN hidden_at INTEGER;
ALTER TABLE chat_messages ADD COLUMN hidden_reason TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_chat_hidden ON chat_messages(hidden_at);

-- Skor risiko per kelompok report (pesan/target yang sama diperbarui
-- bersama supaya urutan antrean prioritas konsisten).
ALTER TABLE chat_reports ADD COLUMN risk_score INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chat_reports ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal'
  CHECK (priority IN ('critical','high','normal','low'));
ALTER TABLE chat_reports ADD COLUMN reporter_weight REAL NOT NULL DEFAULT 1;
ALTER TABLE chat_reports ADD COLUMN auto_action TEXT NOT NULL DEFAULT 'none'
  CHECK (auto_action IN ('none','hide','mute','ban'));
ALTER TABLE chat_reports ADD COLUMN handled_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_reports_queue
  ON chat_reports(status, risk_score DESC, created_at);
CREATE INDEX IF NOT EXISTS idx_reports_message
  ON chat_reports(message_id, status);
CREATE INDEX IF NOT EXISTS idx_reports_reporter
  ON chat_reports(reporter_uid, created_at);

-- Ban sementara sistem: di atas mute (chat + profil + teman ditolak,
-- baca/report/block/status tetap boleh). 0 = tidak diban.
ALTER TABLE user_sanctions ADD COLUMN banned_until INTEGER NOT NULL DEFAULT 0;

-- Umur akun untuk bobot pelapor (anti serbuan akun baru).
-- 0 = profil lama sebelum migrasi ini, diperlakukan netral.
ALTER TABLE profiles ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
