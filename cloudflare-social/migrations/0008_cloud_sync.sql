-- Cloud Sync v2.49.2: replay metadata, status unduhan map, dan
-- kepemilikan/pilihan backsound per akun di D1, supaya semua yang
-- bisa masuk Cloudflare ikut akun (bukan hanya perangkat).
-- uid terikat logis ke profiles.uid; tanpa foreign key mengikuti
-- pola migrasi sebelumnya, integritas dijaga Worker + batch
-- migrasi UID (baris yatim uid tujuan dibuang, baris lama pindah).
-- ID (match/map/item) TEXT ternormalisasi Worker: string
-- [A-Za-z0-9][A-Za-z0-9._:-]{0,127} atau integer >= 0 -> teks.

-- Satu baris per (akun, match): upload ulang match yang sama
-- menimpa metadata_json (created_at pertama dipertahankan,
-- updated_at naik). metadata_json objek JSON utuh maks 64KB dan
-- maks 200 replay/akun (terlama dibuang), ditegakkan Worker.
CREATE TABLE IF NOT EXISTS account_replays (
  uid INTEGER NOT NULL,
  match_id TEXT NOT NULL,
  metadata_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (uid, match_id)
);
CREATE INDEX IF NOT EXISTS idx_account_replays_uid_updated
  ON account_replays(uid, updated_at DESC);

-- Status unduhan map per akun: downloaded 1 = sudah terunduh di
-- perangkat mana pun akun ini. Sync = upsert per map_id.
CREATE TABLE IF NOT EXISTS account_maps (
  uid INTEGER NOT NULL,
  map_id TEXT NOT NULL,
  downloaded INTEGER NOT NULL DEFAULT 0 CHECK (downloaded IN (0, 1)),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (uid, map_id)
);
CREATE INDEX IF NOT EXISTS idx_account_maps_uid_downloaded
  ON account_maps(uid, downloaded);

-- Kepemilikan + pilihan backsound per akun: owned 1 = dimiliki,
-- selected 1 = sedang dipakai (maks satu per akun, ditegakkan
-- Worker dalam satu batch; memilih item berarti memilikinya).
CREATE TABLE IF NOT EXISTS account_backsound (
  uid INTEGER NOT NULL,
  item_id TEXT NOT NULL,
  owned INTEGER NOT NULL DEFAULT 0 CHECK (owned IN (0, 1)),
  selected INTEGER NOT NULL DEFAULT 0 CHECK (selected IN (0, 1)),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (uid, item_id)
);
CREATE INDEX IF NOT EXISTS idx_account_backsound_uid_owned
  ON account_backsound(uid, owned, selected);
