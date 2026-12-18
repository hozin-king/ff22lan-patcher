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

- Auto-login offline: tanpa layar username/password, profil lokal dibuat/dimuat otomatis.
- V-Badge + Unlock-All aktif otomatis tanpa kode redeem.
- Kode redeem lokal `DIAMOND3LV47` di portal redeem (tab "Diamond 3 + Lv.47"):
  menaikkan rank BR ke minimal Diamond III (2900 RP) dan level ke minimal 47.
  Idempotent, tidak pernah menurunkan rank/level yang sudah lebih tinggi,
  dan tersinkron ke profile LAN (revision naik, snapshot basi tidak menimpa).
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
