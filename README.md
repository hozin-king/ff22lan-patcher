# FF22LAN Patcher

Patcher kecil gaya LSPatch untuk APK FF22LAN (Free Fire 1.70.0 LAN/offline).
Pilih APK asli di perangkat, patcher menyisipkan patch dan menghasilkan APK
terpatch siap pasang — tanpa unduh ulang game besar, tanpa unggah APK ke mana pun.

## Fitur patch

- Auto-login offline: tanpa layar username/password, profil lokal dibuat/dimuat otomatis.
- V-Badge + Unlock-All aktif otomatis tanpa kode redeem.
- 20 player dummy + 4 guild dummy aktif: online bergiliran, leaderboard/guild bergerak,
  friend request, like berkala, invite grup/room, guild news/applicant, mail, marquee.
- Chat global hidup: 20 dummy chat bergiliran bahasa Indonesia (±1 pesan/45 detik),
  membalas bila disebut namanya / kata kunci mabar-guild-room.
- Room list ramai (8 room dummy) dan bisa dimasuki.
- Mode dibuka: Lone Wolf (11/43) + CS-Ranked, selain BR/BR-Ranked/CS/Training.
- Bot match memakai AI BR: Training ada musuh bergerak+menembak, mati/respawn,
  pilihan Diam/Santai/Normal/Brutal; Clash Squad terisi 4v4 bergerak/menembak;
  bot ranked lebih pintar (reaksi/akurasi/strafe/gloo/medkit), lebih sering
  naik kendaraan dan rush, emote di waiting room BR.
- Download resource/CDN TIDAK diubah — tetap jalur asli game.

## Cara pakai

1. Pasang `ff22lan-patcher.apk` dari Releases.
2. Buka patcher, pilih APK FF22LAN asli, pilih lokasi output, pilih kesulitan Training.
3. Tekan Patch, tunggu selesai.
4. Copot FF22LAN lama (kunci tanda tangan berubah), pasang APK hasil patch.

## Batas jujur

- Belum teruji di perangkat untuk semua fitur; bukti saat ini level
  byte/disassembly + tes handler server.
- SDK eksternal bawaan game (Firebase/Facebook/AppsFlyer) mungkin masih
  mencoba jaringan; login/server game sendiri lokal.
- Bot training bergerak lurus (LOS selalu jelas) bisa menembus dinding;
  emote/skin/senjata bot belum terbukti diterima klien.
- Kunci tanda tangan patcher tertanam di aplikasi (gaya LSPatch): siapa pun
  yang mengekstrak patcher bisa memakai kunci yang sama.

## Build

`bash app-src/build.sh` (JDK 17 + Android SDK build-tools 34). Workflow
GitHub Actions membangun dan merilis APK otomatis tiap push ke `main`.
