# FF22LAN Social — Cloudflare Worker + D1

Backend social terbatas: profil/bio, tambah teman + daftar teman,
chat DM + chat global, leaderboard teman, event download-cache,
presence/lobby undangan teman, guild (v2.49), settings sync
per akun (v2.49.1), dan cloud sync replay metadata + status map
+ backsound per akun (v2.49.2).
Se-lobby saja di game, tanpa match publik, tanpa port match.

**Belum deploy.** Menunggu kredensial/akun Cloudflare Kas.
Jangan commit token/secret/private key ke repo atau APK.

## Keamanan

- Auth tanda tangan profil Ed25519 (kunci profil LAN yang sama):
  `POST /v1/auth/challenge` -> nonce sekali pakai 5 menit ->
  tanda tangani `ff22-social-v1\n<nonce>\n<profile_id>\n<uid>` ->
  `POST /v1/auth/verify` -> token sesi 1 jam (D1 hanya hash).
- Public key terikat profil; ganti key ditolak (anti spoof). UID
  8-9 digit (10000000..999999999). Profil lama boleh migrasi ke uid
  baru yang belum dipakai profil lain: auth seperti biasa dengan uid
  baru, dan sesudah tanda tangan terbukti di `/verify` semua
  referensi uid lama (teman, chat, lobby, sesi, moderasi, dll.)
  pindah dalam satu batch D1; uid tujuan yang sudah dipakai ditolak
  `uid_taken`. Pengikatan/migrasi hanya sesudah tanda tangan
  terbukti, jadi challenge saja tidak bisa menyquat/mengambil uid
  orang (public key wajib SPKI Ed25519 44 byte).
- Replay nonce ditolak; sync server HMAC + timestamp + nonce.
- Rate limit IP/profil/uid/chat (atomik di D1); validasi ukuran/tipe ketat.
- Private key tidak pernah dikirim; token/secret tidak dilog.
- Sesi bisa dicabut: `POST /v1/auth/logout`.
- Event manifest: versi wajib monoton naik; aset wajib https + sha256
  hex + size, supaya klien memverifikasi unduhan cache offline.
- Poin leaderboard dari profil bersifat self-reported; jalur otoritatif
  `POST /v1/sync/points` (HMAC game host, monoton naik saja).
- Moderasi chat (`src/moderation.js`, skema `migrations/0002_moderation.sql`):
  porn/ancaman/flood spam ditolak (422, tidak disimpan); kata kotor,
  ejekan/bully, link, email, dan nomor HP disensor persis `***` per span
  (tahan leet `4nj1ng`, huruf berulang, pemisah `a.n.j.i.n.g`; kata polos
  seperti masuk/kelas/babinsa tidak kena). Berlaku chat global, DM,
  nickname, dan bio. Anti-spam: burst 8/10 dtk, global 20/menit,
  DM 30/menit, teks sama 3x/60 dtk ditolak; 5 pelanggaran diblokir
  dalam 10 menit memicu mute sistem otomatis 15 menit.
- Report/block/mute: pengguna bisa report pesan/pemain (alasan enum,
  catatan ikut disensor `***`, report pesan sama idempoten), block
  (DM dua arah ditolak, global saling sembunyi, pertemanan diputus),
  dan mute pribadi berdurasi/permanen (pesan target disembunyikan
  dari pemute).
- Report langsung ditangani otomatis (`src/report-risk.js`,
  `migrations/0003_report_auto.sql`): pesan yang dilaporkan seketika
  disembunyikan dari daftar global/DM semua orang dan masuk antrean
  prioritas moderator (risiko tertinggi dulu, lalu terlama menunggu).
  Skor risiko 0-100 dari kategori alasan, jumlah pelapor unik
  berbobot kepercayaan (riwayat resolved/dismissed + umur akun,
  kontribusi menurun), koroborasi sensor `***` pada pesan, dan
  riwayat target (pelanggaran diblokir, report terbukti, sanksi).
  Auto mute sementara (60 menit, 6 jam bila berulang) hanya bila
  skor >=65 dengan >=2 pelapor unik dan koroborasi/>=3 pelapor;
  auto ban sementara (24 jam, 3 hari bila berulang; chat/profil/
  teman ditolak, baca/report/status tetap boleh) hanya bila
  skor >=85 dengan >=3 pelapor unik dan koroborasi/riwayat terbukti.
  Anti palsu/massal: satu report tidak pernah membungkam, pelapor
  terbukti sering palsu (>=5 dismissed, >=70%) tidak bisa
  menyembunyikan pesan sendirian, ledakan report serentak tanpa
  koroborasi didiskon, report dobel/target sama idempoten, kuota
  10/menit + 30/jam per pelapor. Skor persis tidak dikembalikan ke
  pelapor. Moderator (HMAC sync) bisa mute/unmute/ban/unban/
  resolve/dismiss/restore; dismiss report pending terakhir atau
  restore memulihkan pesan (tetap versi tersensor), resolve/sanksi
  membiarkannya tersembunyi.
- Guild v2.49 (`migrations/0006_guild.sql`): satu akun satu guild,
  kapasitas 50, nama unik case-insensitive, peran leader/officer/member,
  apply + invite (7 hari) dengan accept/decline, kick/promote/demote,
  transfer leader, leave (leader wajib transfer/bubarkan; sendirian =
  bubar), disband, update nama/tag/deskripsi, pengumuman + news sistem,
  exp/level naik tiap anggota bergabung. Nama/tag/deskripsi/pesan
  aplikasi/pengumuman ikut moderasi (blokir 422, sensor `***`); uid
  pelaku selalu dari sesi, bukan body. Profil publik/teman/users/
  leaderboard menyertakan `guild` {id, name, tag, role} atau null.
  Migrasi UID ikut memindahkan semua referensi guild.
- Settings sync v2.49.1 (`migrations/0007_settings_sync.sql`,
  tabel `account_settings`, satu baris per akun): `POST
  /v1/settings/upload` {settings:{...}, device_label?} menyimpan/
  menimpa pengaturan akun sesi (version naik tiap upload, maks
  64KB, settings wajib objek JSON, kunci `__proto__`/`constructor`/
  `prototype` di kedalaman mana pun ditolak, rate limit 30/menit);
  `GET /v1/settings/download` mengembalikan {settings, version,
  updated_at, device_label} persis seperti diupload, atau 404
  `settings_not_found` dengan settings null bila belum pernah
  upload; `GET /v1/settings/meta` {exists, version, updated_at,
  device_label, size_bytes} tanpa isi. uid selalu dari sesi (uid di
  body diabaikan), akun lain tidak bisa membaca/menimpa, dan
  migrasi UID ikut memindahkan baris settings-nya.
- Cloud sync v2.49.2 (`migrations/0008_cloud_sync.sql`, tabel
  `account_replays`/`account_maps`/`account_backsound`): semua yang
  bisa masuk Cloudflare ikut akun. Replay: `POST /v1/replay/upload`
  {match_id, metadata:{...}} upsert per (akun, match_id) — upload
  ulang menimpa metadata, created_at pertama dipertahankan, metadata
  objek JSON maks 64KB (kunci berbahaya ditolak seperti settings),
  maks 200 replay/akun (terlama dibuang), rate limit 30/menit;
  `GET /v1/replay/list?limit=&metadata=1` daftar terbaru dulu +
  total (metadata hanya bila diminta); `GET /v1/replay/:match_id`
  satu replay atau 404 `replay_not_found`. Map: `POST /v1/maps/sync`
  {maps:[{map_id, downloaded}]} upsert per map (maks 200 entri/
  permintaan, flag boolean/0/1, batch invalid tidak menulis apa
  pun); `GET /v1/maps` semua status + downloaded_count. Backsound:
  `POST /v1/backsound/sync` {items:[{item_id, owned}], selected_id?}
  upsert kepemilikan; selected_id tidak disebut = pilihan lama
  dipertahankan, null = dikosongkan, id = item itu terpilih tunggal
  (memilih berarti memiliki; item yang jadi tidak dimiliki
  kehilangan pilihan); `GET /v1/backsound` items + selected_id.
  ID match/map/item: integer >= 0 atau string
  `[A-Za-z0-9][A-Za-z0-9._:-]{0,127}`, dinormalisasi ke teks.
  Sync bersifat upsert (bukan ganti-total) supaya perangkat lama
  tidak menghapus status perangkat baru. uid selalu dari sesi (uid
  body diabaikan), akun lain tidak bisa membaca, migrasi UID ikut
  memindahkan ketiga tabel (yatim uid tujuan dibuang), dan
  dashboard akun menyertakan replay_count/maps_downloaded/
  backsound_owned per akun (hitungan saja).
- Dashboard publik agregat v2.41 (`GET /status` + `GET /v1/public/stats`,
  kontrak `dashboard-draft/CONTRACT.md`, `src/public-stats.js`, migrasi
  `0004_public_stats.sql`): hanya angka agregat kasar tertunda >= 1 menit
  — online 5 menit (sesi aktif terautentikasi), total chat 1/24 jam semua
  kanal digabung, latensi histogram handler, error rate, dan beban
  PROKSI terdefinisi (permintaan/menit dibagi kapasitas
  `FF22_PUBLIC_STATS_CAPACITY_RPM`, bawaan 1000 — bukan CPU). Nilai < 5
  disembunyikan (`null`), sampel latensi/error < 20 `null`, uptime
  `null` (belum ada monitor eksternal, tidak dikarang), query ditolak
  400, cache edge + ETag/304, tanpa auth/sesi/cookie dibaca dan tanpa
  alamat penonton disimpan. Sesudah deploy:
  `https://ff22-social.<akun>.workers.dev/status`. Sejak v2.49 atas
  permintaan Kas, stats juga membawa `accounts_total` (jumlah profil
  di D1) dan `accounts` maks 100 akun terbaru berisi hanya nickname,
  uid, guild (nama/tag atau null), online boolean, dan sejak
  v2.49.2 jumlah cloud sync (replay_count, maps_downloaded,
  backsound_owned); panel Akun
  Terdaftar di dashboard menampilkannya, refresh 5 detik. Tanpa IP,
  email, profile_id, public key, bio, atau isi chat.
- Log moderasi ringkas (`moderation_log` + console JSON): hanya
  uid/aksi/kategori/kind/id pesan/ringkasan jumlah — tidak pernah isi
  pesan, nomor, link, atau catatan. Retensi log 90 hari.
- Batas jujur: pengikatan uid pertama kali bersifat TOFU (siapa yang
  pertama membuktikan key untuk uid itu yang terikat); token sesi yang
  bocor berlaku maks 1 jam atau sampai logout. `alt-password-draft/`
  adalah draf alternatif auth password+request-signing, TIDAK dipakai
  Worker utama (`src/index.js`).

## Deploy (sesudah Kas siap)

```sh
cd cloudflare-social
npx wrangler login
npx wrangler d1 create ff22-social
# isi database_id di wrangler.toml dari keluaran di atas
npx wrangler d1 migrations apply ff22-social --remote
npx wrangler secret put FF22_SOCIAL_SYNC_SECRET
npx wrangler deploy
```

## Integrasi game/patcher/root

Overlay server (Minimal+GM, patch penuh, root overlay) membawa
`src/utils/socialCloud.js`: cache offline
`social-cloud-cache.json`, refresh async timeout 1,5 dtk saat
online, mirror chat global/DM, refresh event + leaderboard teman.
Offline/gagal tidak memblokir lobby/BR.

Konfigurasi hanya environment server host (bukan APK):

```sh
FF22_SOCIAL_CLOUD_URL=https://ff22-social.<akun>.workers.dev
FF22_SOCIAL_CLOUD_TOKEN=<token sesi profil>
```

Tanpa URL, modul mati dan perilaku lokal persis sebelumnya.

## Tes lokal

```sh
node --test test/*.test.mjs dashboard-draft/test/*.test.mjs   # D1 palsu SQLite Node
# wrangler/miniflare belum terpasang di mesin ini; tes miniflare
# dijalankan sesudah `npm i -D wrangler` bila Kas menyetujui.
```

## Endpoint

| Method | Path | Auth | Fungsi |
|---|---|---|---|
| GET | `/v1/health` | publik | status |
| GET | `/status` | publik | dashboard agregat (HTML/CSS/JS tertanam) |
| GET | `/v1/public/stats` | publik, ETag/304 | agregat aman dashboard (tanpa query) |
| POST | `/v1/auth/challenge` | publik | nonce + teks yang ditandatangani |
| POST | `/v1/auth/verify` | tanda tangan profil | token sesi 1 jam |
| POST | `/v1/auth/logout` | sesi | cabut sesi |
| POST | `/v1/profile` | sesi | update profil/bio/level/poin |
| GET | `/v1/profile/:uid` | sesi | profil pemain lain |
| GET | `/v1/users?search=` | sesi | daftar/cari pemain |
| POST | `/v1/friends/request` | sesi | kirim permintaan teman |
| POST | `/v1/friends/confirm` | sesi | terima permintaan |
| POST | `/v1/friends/decline` | sesi | tolak permintaan |
| POST | `/v1/friends/remove` | sesi | hapus teman |
| GET | `/v1/friends` | sesi | daftar teman + permintaan masuk |
| POST/GET | `/v1/chat/global` | sesi | chat global (`?since=<id>`) |
| POST/GET | `/v1/chat/dm` | sesi | chat pribadi (`?peer=<uid>&since=<id>`) |
| POST | `/v1/chat/report` | sesi | report pesan/pemain (`message_id`/`target_uid`, `reason`, `note?`); pesan langsung disembunyikan, balas `handled`/`message_hidden`/`priority` |
| GET | `/v1/chat/reports` | sesi | report saya + status/prioritasnya |
| POST | `/v1/chat/block` `/v1/chat/unblock` | sesi | blokir/buka blokir pemain |
| GET | `/v1/chat/blocks` | sesi | daftar blokir saya |
| POST | `/v1/chat/mute` `/v1/chat/unmute` | sesi | mute pribadi (`duration_minutes?`, kosong=permanen) |
| GET | `/v1/chat/mutes` | sesi | daftar mute pribadi aktif |
| GET | `/v1/chat/moderation` | sesi | status mute/ban sistem saya |
| GET | `/v1/moderation/reports?status=` | HMAC sync | antrean prioritas report (skor risiko, pelapor unik, isi tersensor `***`) |
| POST | `/v1/moderation/action` | HMAC sync | `mute`/`unmute`/`ban`/`unban`/`resolve`/`dismiss`/`restore` |
| GET | `/v1/leaderboard/friends` | sesi | leaderboard teman |
| GET | `/v1/guild` | sesi | guild saya + anggota (+ aplikasi pending untuk leader/officer) |
| POST | `/v1/guild/create` | sesi | buat guild (`name`, `tag?`, `description?`) |
| POST | `/v1/guild/update` | sesi leader/officer | ubah nama/tag/deskripsi guild |
| GET | `/v1/guild/list?q=` | sesi | daftar/cari guild |
| POST | `/v1/guild/apply` | sesi | melamar (`guild_id`, `message?`) |
| GET | `/v1/guild/applications` | sesi leader/officer | aplikasi pending guild saya |
| POST | `/v1/guild/application/accept` `/decline` | sesi leader/officer | terima/tolak aplikasi (`application_id`) |
| POST | `/v1/guild/invite` | sesi leader/officer | undang pemain (`to_uid`) |
| GET | `/v1/guild/invites` | sesi | undangan guild untuk saya |
| POST | `/v1/guild/invite/accept` `/decline` | sesi | terima/tolak undangan (`invite_id`) |
| POST | `/v1/guild/leave` | sesi | keluar guild (leader: transfer/bubarkan dulu) |
| POST | `/v1/guild/disband` | sesi leader | bubarkan guild |
| POST | `/v1/guild/kick` | sesi leader/officer | keluarkan anggota (`target_uid`) |
| POST | `/v1/guild/promote` | sesi leader/officer | member -> officer (`target_uid`) |
| POST | `/v1/guild/demote` | sesi leader | officer -> member (`target_uid`) |
| POST | `/v1/guild/transfer-leader` | sesi leader | serahkan leader (`target_uid`) |
| POST | `/v1/guild/announcement` | sesi leader/officer | pengumuman guild (`content`) |
| GET | `/v1/guild/news` | sesi | pengumuman + berita sistem guild saya |
| POST | `/v1/settings/upload` | sesi | simpan/timpa pengaturan akun (`settings`, `device_label?`, maks 64KB) |
| GET | `/v1/settings/download` | sesi | pengaturan akun saya / 404 `settings_not_found` |
| GET | `/v1/settings/meta` | sesi | {exists, version, updated_at, device_label, size_bytes} |
| POST | `/v1/replay/upload` | sesi | upsert replay (`match_id`, `metadata`, maks 64KB, 200/akun) |
| GET | `/v1/replay/list?limit=&metadata=1` | sesi | daftar replay saya terbaru dulu + total |
| GET | `/v1/replay/:match_id` | sesi | satu replay saya / 404 `replay_not_found` |
| POST | `/v1/maps/sync` | sesi | upsert status map (`maps:[{map_id, downloaded}]`) |
| GET | `/v1/maps` | sesi | status map saya + downloaded_count |
| POST | `/v1/backsound/sync` | sesi | upsert backsound (`items:[{item_id, owned}]`, `selected_id?`) |
| GET | `/v1/backsound` | sesi | backsound saya + selected_id |
| GET | `/v1/events` | publik, ETag/304 | manifest event (cache offline) |
| POST | `/v1/events` | HMAC sync | terbit manifest versi baru |
| POST | `/v1/sync/points` | HMAC sync | poin otoritatif monoton |
