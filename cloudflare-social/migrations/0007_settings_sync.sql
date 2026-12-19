-- Settings Sync v2.49.1: pengaturan akun disimpan di D1 supaya
-- Upload dari satu perangkat bisa di-Download lagi di perangkat
-- lain dengan akun yang sama. Satu baris per akun (uid = PK,
-- terikat logis ke profiles.uid; tanpa foreign key mengikuti pola
-- migrasi sebelumnya, integritas dijaga Worker + batch migrasi UID).
-- settings_json = objek JSON utuh apa adanya (maks 64KB, ditegakkan
-- Worker); version naik tiap upload menimpa; device_label opsional
-- hanya label perangkat pengunggah terakhir.
CREATE TABLE IF NOT EXISTS account_settings (
  uid INTEGER PRIMARY KEY,
  settings_json TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at INTEGER NOT NULL,
  device_label TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_account_settings_updated
  ON account_settings(updated_at);
