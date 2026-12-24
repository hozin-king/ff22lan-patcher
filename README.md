# Universal Patcher

![Logo Universal Patcher](branding/patcher-logo.png)

Patcher kecil gaya LSPatch dengan modul per aplikasi/versi. APK dikenali
dari package, versionName, versionCode, SHA-256 APK, hash entri inti, dan
struktur entri; modul yang tidak cocok atau ambigu ditolak tanpa mengubah
APK. Modul pertama adalah FF22LAN (Free Fire 1.70.0 LAN/offline). Format
dan cara menambah modul: [docs/MODULE_FORMAT.md](docs/MODULE_FORMAT.md).

Pilih APK asli di perangkat, patcher menyisipkan patch dan menghasilkan APK
terpatch siap pasang — tanpa unduh ulang game besar, tanpa unggah APK ke mana pun.

Patcher-nya kecil: server lengkap (15 MB) tidak tertanam, melainkan
diunduh sekali dari aset rilis GitHub tag `server-v3`, diverifikasi
SHA-256, lalu disimpan sebagai cache di aplikasi (patch berikutnya
tanpa unduh). Lihat [server-full/README.md](server-full/README.md).

## Fitur patch

- v2.42.0 kode redeem lama dihapus + mode gelap patcher (belum
  publish, belum terbukti di perangkat Kas): handler, portal khusus,
  tab/label splash/patcher untuk kode lama dihapus dari Minimal+Mabar
  dan patch penuh; kode itu ditolak di portal redeem/Unlock-All,
  portal lamanya 404, akun tidak berubah. Login otomatis, mabar BR
  Ranked LAN, social, moderasi chat, spectate/like, mode Root, dan
  log ringkas dipertahankan. Tombol utama kini **Patch Minimal +
  Mabar** (nama aset/marker internal lama dipertahankan agar root dan
  game terpasang lama tetap dikenali). Patcher punya tombol **Mode
  gelap: Ikuti sistem / Aktif / Mati**, pilihan tersimpan, halaman,
  tombol, radio, progress, log, status/navigation bar, dan dialog
  ikut gelap tanpa membuat ulang Activity. Delta server **delta-v18**
  (445.799 byte, SHA-256
  `fa5101d061c912f8bb484adc855d0eb688b12d77ba3afc8815b2768c5afe10c2`,
  target manifest `d4075fabd06f826c7723a067b0dfa71fdb1d0dfade98a558c77341b6ea8b5614`,
  also-base target delta-v1..v17) — **terbitkan delta-v18 lewat
  browser DULU dan verifikasi URL asetnya, baru APK v2.42.0**
  (948.590 byte, versionCode 43, SHA-256
  `e3cb67743f190510abeed44e2c8d05b33c3b57950d7c6f1a20799d6748abc4c9`).

- v2.41.0 moderasi chat LAN + dashboard publik agregat (belum publish/
  deploy, belum terbukti di perangkat Kas): overlay Minimal+GM naik
  30 -> 32 berkas (`src/tcp/_chatModeration.js` +
  `src/tcp/handlers/ChatReport.js` terdaftar di GmOverlay dex dan
  RootOverlay, versi overlay/root/manifest/build 2.41.0 code 42) —
  sensor persis `***` porn/kata kotor/bully/link/nomor HP (leet,
  huruf berulang, pemisah), blokir porn-link/spam, strike -> mute
  berjenjang, report tombol klien + perintah /block /mute /report
  ditangani otomatis segera (pesan terlapor disembunyikan, skor
  risiko, antrean prioritas, auto-mute/ban chat hanya bukti kuat,
  anti report palsu/massal), tanpa isi chat di log. Patch penuh
  paritas yang sama lewat delta server **delta-v17** (447.111 byte,
  SHA-256 `4d1a8d42d56abe0791570dce4f0f5ca9aa4449b5b842d0706d9fca8c65e7259c`,
  target manifest `fa2f2fe8a66637d49d947330c5a8db6ab092ec7c23ce88e89b6aa19c2f23639b`,
  also-base target delta-v16 + semua alt lama) — **terbitkan
  delta-v17 DULU, baru APK v2.41.0** (944.494 byte, SHA-256
  `0f96b3605df4eb485054659284c3bc6ab89c8b563b72dfb74d8b1427d2509323`).
  Backend Cloudflare social kini menyajikan dashboard publik
  `GET /status` + agregat aman `GET /v1/public/stats` sesuai
  `cloudflare-social/dashboard-draft/CONTRACT.md`: online/chat/
  latensi/error agregat tertunda >= 1 menit, supresi < 5, beban
  proksi terdefinisi (permintaan/menit dibagi kapasitas
  `FF22_PUBLIC_STATS_CAPACITY_RPM` bawaan 1000, bukan CPU), uptime
  `null` (belum ada monitor, tidak dikarang), tanpa data pribadi/
  isi chat/alamat, query ditolak, cache edge + ETag. Sesudah deploy
  (migrasi `0004_public_stats.sql` dulu):
  `https://ff22-social.<akun>.workers.dev/status`.

- v2.40.0 Bermuda Remastered tergerbang bukti + social LAN nyata:
  kandidat map5 NeoParadise / map21 NeoParadise_MAX (pack download +
  picker client-side) hanya dihormati bila pilihan tunggal dan ada
  di `available_maps` semua anggota (sudah download); bucket BR
  Ranked per map final agar host/guest sama, guest belum download
  fallback Bermuda klasik tercatat. Log ringkas satu baris `[map]`
  map_ids/available_maps/candidates/final/fallback/reason. Tanpa
  kartu menu baru. Matchserver hanya world/nav Bermuda klasik —
  ini BUKAN klaim playable/world Remastered, belum terbukti di
  perangkat Kas. Social nyata antar player host/guest tanpa dummy
  di Minimal+GM (overlay 30 berkas, root overlay ikut 2.40):
  satu lobby (undang/gabung/ready/GroupChange presence-aware),
  tambah teman (tanpa push REQUEST_NTF penyebab ProtoException,
  dibaca via HTTP), chat global + DM + chat grup lobby
  (ChannelChat/_socialChat, gateway chatSessions terpisah, listener
  chat 10200 non-blocking), cek akun/profil kawan + leaderboard teman saja
  (pool diri+teman asli, BatchGetSelectedProfiles nyata, target hilang kosong bukan
  pemanggil, virtual_friends disaring, snapshot profil LAN tanpa
  friends/requests/virtual). Port social saja yang sudah ada:
  31050/UDP, 3000, 3001, 3002, 5000, 10300, 10200 — tanpa
  mewajibkan 10100/port match publik. Social hanya hidup saat
  data/WiFi+internet host-guest hidup; semuanya bisa offline:
  data event/social dari cache lokal (splash/activity/login-desc
  lokal, riwayat chat global/DM tersimpan terbatas di
  `social-cache.json`, teman/leaderboard dari DB lokal), diperbarui
  saat online, offline lobby/BR tetap jalan dan social gagal cepat
  kosong tanpa memblokir. Patch
  penuh paritas map/chat-grup/saringan yang sama + delta server.
  Backend Cloudflare social (Worker+D1, `cloudflare-social/`)
  siap deploy tapi BELUM deploy menunggu kredensial Kas: auth
  tanda tangan profil Ed25519, anti spoof/replay/rate limit,
  profil/bio/teman/chat/global/leaderboard teman/event cache.

- v2.38.0 mode **Root overlay** + audit spectate/mabar: overlay
  Minimal+GM (12 berkas) bisa dipasang langsung ke folder server game
  terpasang via root tanpa patch APK ulang — backup + hash +
  rollback (penanda lama ikut pulih), profil/state tidak disentuh,
  gerbang menerima instalasi Minimal+GM sejak v2.30. GmOverlay dex
  menghormati penanda root yang lebih baru dan terverifikasi hash
  (tidak ditimpa balik tiap start; APK game lama sebelum v2.38 masih
  bisa menimpa sebagian). Spectate killer tetap patch byte APK
  (v2.37+), bukan mode Root. Audit: rooms.js ikut overlay Minimal+GM
  (`enable_death_spectate` selalu true, sebelumnya hanya patch
  penuh), party BR Ranked guest offline tidak lagi dapat alamat
  127.0.0.1 (alamat LAN host), enqueue/cancel tidak lagi balapan,
  like match_id=0 dedupe per bucket 15 menit. Belum terbukti di
  perangkat Kas.
- Log ringkas satu tempat: viewer `/events/event-log` (bawaan hanya
  penting: error/mic/player/battle/match/login; filter
  Penting/Semua/Pertempuran/Mic-Player/Error) + tombol unduh/salin
  satu berkas `/events/log.txt` (`ff22-log.txt`) untuk dikirim ke
  Stella, di patch penuh dan Minimal+GM. Duplikat rutin
  (splash/login-desc/activity) diredam+terhitung, mic/player/battle/
  error tidak pernah diredam; HTTP sukses rutin satu baris (rincian
  hanya error/lambat/login/matchmaking/mic, `FF22_HTTP_DEBUG=1` untuk
  http.start); heartbeat dex 30 dtk dan logcat Unity V/D/I dibuang
  (W/E/F tetap). `battle-log.txt`/`event-log.json` tetap ada.
- v2.37.0 spectate + like di Minimal+GM: subset tiga patch byte
  spectate-killer (PHDR + hook emitDeath + cave) kini ikut mode
  Patch Minimal + GM, bukan cuma patch penuh — sesudah mati nonton
  player/bot yang nge-kill selama match berjalan, menang/kalah
  langsung settlement/lobby, tanpa patch bot/training lain. Like:
  handler SendMatchLikeInfo baru di overlay Minimal+GM (penerima
  asli +1 liked, dedupe per match) dan tidak lagi digerbang dummy
  di mode penuh; like penonton in-match (RUDP_OBSERVER_LIKE
  cmd=365, diabaikan matchserver asli) diimpor ke log pertempuran
  sebagai battle:like. Killcam sesudah nge-kill tidak ada jalur
  protokolnya di klien 1.70. Belum terbukti di perangkat Kas.
- v2.36.0 spectate killer + log pertempuran: sesudah mati di room
  (dan mode lain) view/spectate player/bot yang nge-kill selama
  match belum selesai — hook `emitDeath` libmatchserver memaksa
  observe=killer hidup (bukan teammate/bot acak); killer
  0/diri/knocked/mati fallback target lama; match sudah
  menang/kalah (phase akhir) observe=0 langsung settlement/lobby.
  `enable_death_spectate` room selalu true. Log pertempuran gabung
  event log v2.34 di `/events/event-log` (filter pertempuran,
  kill/death/spectate dari baris DEAD matchserver, damage total +
  match result dari settlement, unduh/salin
  `/events/battle-log.txt` untuk dikirim ke Stella; lokal saja,
  async ringan, tanpa unggahan otomatis). Belum terbukti di
  perangkat Kas.
- v2.35.0 UI saja (logika patch tidak berubah): satu kolom scroll
  penuh, hierarki 1 Pilih APK -> 2 Patch -> Status/Log -> Lainnya,
  **Patch Minimal + GM** satu-satunya tombol utama besar beraksen,
  tombol lain sekunder, teks ringkas, target sentuh >=48dp, radio
  kesulitan vertikal, kolom dibatasi ~560dp di layar lebar, sesudah
  Patch ditekan halaman menggulir ke Status. Belum terbukti di
  perangkat Kas.
- Auto-login offline: tanpa layar username/password, profil lokal dibuat/dimuat otomatis.
- V-Badge + Unlock-All aktif otomatis tanpa kode redeem.
- Kode redeem lokal `DIAMOND3LV47` di portal redeem (tab "Diamond 3 + Lv.47"):
  menaikkan rank BR ke minimal Diamond III (2900 RP) dan level ke minimal 47.
  Idempotent, tidak pernah menurunkan rank/level yang sudah lebih tinggi,
  dan tersinkron ke profile LAN (revision naik, snapshot basi tidak menimpa).
- v2.34.0 mode **Patch Minimal+GM full offline**: splash/activity/
  login-desc jawab lokal cepat tanpa URL internet (tautan YouTube/CDN
  dialihkan ke aset/portal lokal), deteksi IP anti-hang (batas 300 ms,
  fallback 127.0.0.1), BR Ranked Play antrean+matchserver lokal tanpa
  syarat internet (alamat matchserver per klien: host solo 127.0.0.1,
  guest IP LAN host dari socket-nya), log kejadian in-game lokal
  `event-log.jsonl` + halaman ringkas `/events/event-log` (login,
  lobby, matchmaking, match, mic on/off/join/leave/error, network;
  tanpa isi suara, token/kunci disensor, jaringan lokal saja).
  Overlay berkas wajib menimpa pohon server lama tiap start dan
  terverifikasi SHA-256 + penanda + log FF22Gm. version.js/download
  resource asli tidak diganggu saat online, state/profil utuh,
  GMMAXALL + mabar BR Ranked tetap. Simulasi offline lulus
  (`server-minimal-gm/tests/offline-sim.test.js`); belum terbukti di
  perangkat Kas — akar lobby offline dari version.js asli (cdn
  Garena + remote_option_version) sengaja tidak diubah demi download
  online, jadi bila klien tetap menolak lobby saat data mati, itu
  jalur berikutnya yang harus dibuktikan di perangkat.
- v2.30.0 mode **Patch Minimal+GM**: auto-login metode awal + server asli
  bersih + hanya kode redeem `GMMAXALL` (Heroic BR/CS rank 19, 999.999 RP,
  Level 100, 999.999.999 Gold/Diamond, Unlock All, V-Badge; portal
  `/events/gmmaxall`). Tanpa dummy/social/marquee/pet/mode tambahan, tanpa
  unduh server, version.js dan download resource asli, state tidak
  dibersihkan. Overlay-nya tepat dua berkas berbasis server asli
  (`server-minimal-gm/src/events/index.js` + `src/routes/eventsWeb.js`).
- 20 player dummy + 4 guild dummy aktif: online bergiliran, leaderboard/guild bergerak,
  friend request, like berkala, invite grup/room, guild news/applicant, mail, marquee.
- Chat global hidup: 20 dummy chat bergiliran bahasa Indonesia (±1 pesan/45 detik),
  membalas bila disebut namanya / kata kunci mabar-guild-room.
- Room list ramai (8 room dummy) dan bisa dimasuki.
- Mode dibuka: Lone Wolf (11/43) + CS-Ranked, selain BR/BR-Ranked/CS/Training.
- Skill karakter aktif/pasif disinkronkan dari profil ke lobby dan token semua mode; pilihan pet/nama/skill/skin persisten (efek skill pet di match belum terbukti).
- Bot match memakai AI BR: Training ada musuh bergerak+menembak, mati/respawn,
  pilihan Diam/Santai/Normal/Brutal; Clash Squad terisi tepat 4v4 (scoreboard
  8 pemain, spawn sisi sendiri, tanpa friendly-fire, spectator sesudah mati,
  ronde 2+ musuh tetap terlihat) tanpa clipping tanah/dinding arena.
- Bot seimbang manusiawi, bukan aimbot: reaksi/akurasi/headshot/damage diturunkan,
  skill dan gaya acak per bot (pemula/normal/pintar/brutal; rush/camp/flank),
  bisa jump shot, dan target dekat yang jelas diprioritaskan di atas target
  jauh yang terhalang (tidak menembak target terhalang kecuali gloo musuh).
- Undangan lobby dummy: dummy yang diundang langsung siap, tombol mulai kapten
  aktif; bila kapten dummy, sesudah pemain asli siap matchmaking mulai otomatis.
- Server bawaan game + overlay perbaikan digabung lengkap saat patch
  (72 berkas, manifest hash, fail-closed: overlay gagal = server tidak jalan,
  bukan jalan setengah).
- BR duo/squad: bot teammate dan manusia setim turun mengikuti pemegang
  kendali (manusia pertama tim); tanda map/transfer leader klien belum
  didukung server (payload-nya dibuang, format belum terbukti).
- Download resource/CDN TIDAK diubah — tetap jalur asli game.
- v2.6.0: frame cave morestack-aman (spawn/emote/jump/leader-eject/
  respawn), secret JWT persisten + supervisor matchserver (bunuh instance
  lama via pidfile/MATCH_STOP_FILE, verifikasi bind UDP 10100, restart
  otomatis bila mati), host match guest dari alamat socket lokal (bukan
  pin 127.0.0.1), dan relay UDP guest tahan error per paket.
- v2.8.0: bot Training tersebar per wilayah (anti-menumpuk) + pintu
  masuk/weapon rack diperbaiki, spawn CS di dalam kotak merah fence,
  crash/diam CS diperbaiki (frame broadcast_pri + reset timer antar-ronde),
  skill loadout tersinkron penuh (overlay 72 berkas), dan handoff BR
  (TTL token, alamat host, supervisor matchserver) diperkuat.

- v2.28.0: patch minimal membuka profil offline lama apa adanya.
  Memakai metode auto-login patcher pertama yang terbukti masuk
  lobby: submit kredensial tetap dan LocalProfile membuka profil
  lama apa adanya tanpa menulis ulang state,
  dan semua pilihan layar login diarahkan ke profil offline yang
  sama. Profil baru tetap dibuat jalur asli. version.js/server/
  download/state tidak disentuh. Belum terbukti di perangkat Kas.
- v2.27.0: patch minimal dikembalikan seperti sebelumnya, murni
  hilangkan login saja. Dex minimal dari classes3.dex asli bersih
  hanya mengganti SmokeyLogin jadi auto-login profil lokal;
  ServerBootstrap dan semua kelas asli lain identik. Tidak ada
  berkas server yang diganti: version.js tetap asli persis dari
  vault (SHA-256 a070ba1a...), tanpa probe CDN, tanpa manifest
  lokal, tanpa overlay, tanpa patch byte libmatchserver.so, dan
  tanpa membersihkan folder server/profil/state di perangkat,
  jadi download resource persis seperti sebelumnya dan tidak
  terpicu ulang. Uji ujung ke ujung pada APK asli: 734 entri
  disalin, 0 overlay, hanya classes3.dex yang berbeda dari asli
  (selain tanda tangan). Belum terbukti di perangkat Kas.
- v2.25.0: tombol **PATCH MINIMAL — HILANGKAN LOGIN + FULL OFFLINE SAJA**
  di atas tombol patch penuh. Mode minimal wajib dari APK asli bersih
  (APK yang sudah terpatch ditolak): dex dibangun dari classes3.dex
  asli, hanya SmokeyLogin yang diubah jadi auto-login profil lokal dan
  ServerBootstrap diberi dua panggilan MinimalOffline. Server asli
  bersih dari vault, satu-satunya berkas server yang diganti
  `src/routes/version.js` (online CDN asli, offline manifest lokal
  kosong). Tanpa dummy/social/chat global/marquee/pet/mode tambahan,
  tanpa overlay fitur, tanpa patch byte libmatchserver.so, dan tanpa
  unduh server lengkap. Bila folder server di perangkat masih berisi
  overlay patch penuh, folder rilis server dibersihkan agar unpack
  berikutnya mengambil server asli; data akun/profil tidak disentuh.
  Popup "Jaringan Sedang Sibuk" belum terbukti hilang sebelum uji
  perangkat Kas.
- v2.24.0: push undangan grup/room dari aktivitas dummy juga
  dimatikan. Log v2.23.0 di perangkat (19 Des 07:44) menunjukkan
  ProtoException sudah hilang tetapi popup "Jaringan Sedang Sibuk"
  tetap muncul, dan satu-satunya gw.push sesi itu adalah
  ROOM/INVITE_NTF (protocol=14 cmd=23, tcp.RoomInviteNtf) yang tidak
  pernah dikirim server asli. State undangan/mail/marquee/daftar
  room tetap hidup. Server diperbarui lewat delta-v10.
- v2.23.0: push TCP `REQUEST_NTF` (protocol=6 cmd=1) dari aktivitas
  dummy dan dari `RequestAddingFriend` dimatikan — push itu yang
  mendahului ProtoException deserialisasi TCP dan popup "Jaringan
  Sedang Sibuk" di log perangkat 18 dan 19 Des. Daftar request tetap
  terbaca lewat HTTP, push undangan grup/room tetap jalan.
  `FestivalAttendanceSignin` reqType `Empty`; `LoginGetProfile`
  tidak lagi menulis DB pada setiap GET. Server diperbarui lewat
  delta-v9. Tombol kembalikan total v2.22.0 tetap ada.
- v2.22.0: tombol **KEMBALIKAN TOTAL KE AWAL** — menghapus APK hasil
  patch, cache server, cache patcher, log, dan mencopot game terpatch
  beserta profil/save/server patch-nya (jalur root bila ada, selain itu
  dialog copot sistem), lalu memasang lagi APK asli yang dipilih dan
  terbukti asli (hash utuh dikenal / tanpa byte patch). Berkas APK asli
  tidak dihapus; profil/save patch tidak bisa dikembalikan.

## Cara pakai

1. Pasang `ff22lan-patcher.apk` dari Releases.
2. Buka patcher, pilih APK FF22LAN asli — tombol Patch langsung aktif. Kesulitan Training boleh dibiarkan Normal.
3. Tekan Patch, tunggu selesai. Hasil otomatis `Download/UniversalPatcher/ff22lan-patched.apk` menimpa hasil lama; tombol "Folder lain (opsional)" hanya bila ingin folder lain.
4. Copot FF22LAN lama (kunci tanda tangan berubah), pasang APK hasil patch.

## Batas jujur

- Belum teruji di perangkat untuk semua fitur; bukti saat ini level
  byte/disassembly + tes handler server.
- SDK eksternal bawaan game (Firebase/Facebook/AppsFlyer) mungkin masih
  mencoba jaringan; login/server game sendiri lokal.
- Bot training bergerak lurus (LOS selalu jelas) bisa menembus dinding;
  emote/skin/senjata bot belum terbukti diterima klien.
- APK hasil patch versi lama tidak bisa di-patch ulang ke versi baru
  (byte cave berbeda); selalu patch dari APK FF22LAN asli.
- Kunci tanda tangan patcher tertanam di aplikasi (gaya LSPatch): siapa pun
  yang mengekstrak patcher bisa memakai kunci yang sama.

## Build

`bash app-src/build.sh` (JDK 17 + Android SDK build-tools 34). Workflow
GitHub Actions membangun dan merilis APK otomatis tiap push ke `main`.
