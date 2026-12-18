# Patch bot Clash Squad (CS) untuk libmatchserver.so

Patch byte untuk `libmatchserver.so` (Go, arm64) agar mode Clash Squad
(`game_mode=15`) diisi bot AI BR (`spawnBRBots`/`stepBRBots`/`relayBRBots`)
menjadi 4 lawan 4, bukan kosong dan bukan satu bot fallback statis.

**Status: terverifikasi di tingkat byte/disassembly saja. Belum diuji di
perangkat.** Penerimaan join/equip/PRI/revive bot oleh client CS belum
terbukti.

## Cara pakai

```sh
python3 patch_cs_bots.py <input.so> <output.so>
```

Dua varian input diterima, selain itu ditolak (exit 1):

1. Binary asli tanpa patch training → hasil CS saja
   (`libmatchserver-cs.so`).
2. Binary yang sudah terpatch training persis (hasil
   `../training-patch/patch_training_br_bot.py`) → hasil training+CS
   (`libmatchserver-training-cs.so`); cave training dipertahankan dan
   situs gerbang bersama dialihkan ke cave CS yang mendelegasikan
   perilaku training ke cave training.

Menjalankan skrip pada hasil yang sudah terpatch persis bersifat
idempoten (output sama dengan input).

## Env wajib

- `MATCH_CS_BOT=1` — gerbang utama. Bila mati, patch CS tidak aktif dan
  bot fallback lama juga mati.
- `MATCH_BR_BOT_DIFFICULTY` — mengatur AI bot CS: `-1` membuat bot diam
  (step mati, relay tetap jalan), `0` ke atas aktif. Nilai ini juga
  dipakai bot BR/training.
- `MATCH_BOT` tidak wajib untuk CS: target spawn dipaksa lokal khusus CS.
  BR asli tidak berubah.

## Perilaku yang dibangun

- Saat `setupMatch`, CS selalu men-spawn 7 bot (bukan `8 - sesi`, yang
  membuat tim kurang dari 4v4 bila ada sesi ekstra/duplikat saat setup).
  Faction bot diisi ke tim yang totalnya paling kecil, sehingga satu
  manusia + 7 bot berakhir tepat 4 lawan 4 dari faction mana pun.
  Ent di-rekey menjadi `(faction << 24) | slot` sebelum join/PRI
  dikirim, dan map HP/status ditulis ulang dengan ent baru.
- Friendly-fire mati di CS: gerbang di awal `applyDamage` menolak
  damage antar ent se-faction (penyerang bukan 0, bukan diri sendiri,
  faction byte ent sama dan nonzero). Akar masalahnya: `applyDamage`
  asli tidak punya cek friendly — HP dikurang sebelum cek faction
  untuk kredit/ShowDamage, jadi tembakan teammate yang nyasar/salah
  target tetap melukai. Target AI sendiri sudah cek faction
  (`findBRBotTarget.func1`, `notifyBRBotAttacked`).
- Spectator sesudah mati: `spectateFor` versi CS mencari session
  hidup se-faction, lalu bot hidup se-faction, lalu session/bot
  faction lawan. Asli hanya mencari session + bot fallback, sehingga
  pemain solo yang mati menerima target penonton 0 dan tidak bisa
  jadi penonton.
- Bot ditempatkan di titik spawn arena tim masing-masing (arena CS aktif
  di `Match+0x130`) dengan offset formasi kecil, menghadap spawn lawan,
  diberi senjata primary dataID 2 + close dataID 3, vest 301, helmet
  201, gloo 3.
- Bot fallback lama (`spawnFallbackBot`) ditekan bila bot CS aktif;
  bila spawn CS gagal/kosong, fallback asli tetap boleh jalan.
- `stepBRBots` + `relayBRBots` hanya berjalan selama phase fight CS
  (phase 4); gerbang BR dibuka lokal per situs, flag BR global
  (`Match+0x421`) tidak dinyalakan, dan `brPhase` dipaksa 2 hanya lokal
  di step/relay/equip.
- Roam/zone goal AI diarahkan ke tengah arena agar bot maju dan kontak
  (jarak spawn arena 80–140 m, di luar jarak deteksi awal AI).
- Antar-ronde (`postBannerEdge`): HP/status semua bot direset, bot
  dipindah ke arena baru, target/timer/senjata/mag direset, lalu
  disiarkan `NotifyRevive` per bot, PRI, dan equip ke semua session.
- Manusia kedua yang join terlambat: satu bot faction yang sama
  di-retire (`PlayerDead`, map dibersihkan, elemen slice dihapus dengan
  write barrier Go) agar total tetap 8.
- Reconnect/takeover mengirim ulang join/equip/PRI bot melalui gerbang
  admit/takeover yang dibuka khusus CS.

## Mekanisme patch

- 28 situs patch 4-byte (gerbang spawn/step/relay/join/equip, phase
  lokal, cap/target spawn, spawn di setup, tekan fallback, reset
  antar-ronde, retire, bind PRI admitFirst, gerbang friendly-fire
  `applyDamage`, spectator `spectateFor`).
- Cave kode di VA `0x592600` (file offset `0x582600`), sesudah cave
  training di `0x590600`; segmen LOAD R E diperluas
  `filesz/memsz` menjadi `0x584600`. Ukuran cave: 5328 byte (CS saja),
  5256 byte (training+CS), cadangan region `0x2000`.

## Batas jujur / belum terbukti

- Belum uji perangkat; belum terbukti client CS menerima
  join/equip/PRI/`NotifyRevive` bot BR dan movement replication-nya.
- Senjata dataID 2/3 dan skin 0 belum terbukti pilihan yang benar untuk
  CS.
- Offset formasi bisa menaruh bot di dalam collider/dinding arena
  tertentu; tengah arena sebagai goal bisa tidak terjangkau dan Y
  rata-rata spawn bisa salah di area bertingkat.
- AI BR membawa perilaku loot/medkit/gloo/skill/rescue yang belum
  dipetakan penuh di CS; bot bisa menyimpang dari perilaku CS murni.
- Knock/rescue 4v4 mengikuti jalur damage umum yang sudah menangani
  `brBot`, tetapi belum dipastikan sesuai client CS.
- Manusia lebih dari 4 pada satu tim, custom room tidak seimbang, atau
  join terlambat sesudah bot se-faction habis dapat membuat total/tim
  tidak tepat 4v4.
- Cave berada di luar pclntab Go: traceback, async preemption, stack
  growth, dan GC stack scan yang melewati frame cave berisiko
  berhenti/melewatkan frame (pola yang sama dengan cave training).
- Predikat CS (csBot menyala, bukan training/social/BR/Lone Wolf,
  `game_mode=15`) disimpulkan dari disassembly, belum terbukti di
  perangkat.

- Visibilitas ronde 2+: klien menghapus avatar bot yang mati
  (`PlayerDead`); `NotifyRevive` saja tidak membuat avatar lagi,
  sehingga musuh tak terlihat tetapi tetap menembak. Antar-ronde
  (`post_banner`) dan awal fight ronde >=2 (`start_fight`) kini
  mengirim ulang `PlayerJoin` semua bot (`sendBRBotJoinsTo`, cmd
  0x65 — mekanisme yang sama dengan `respawnBot` bawaan) + PRI +
  equip, sesudah posisi/HP/life direset ke spawn sisi sendiri.

## Verifikasi yang sudah dilakukan

- Skrip menolak binary rusak/sebagian terpatch (exit 1).
- Idempotensi kedua varian: output kedua identik byte-per-byte (`cmp`).
- Diff terhadap input hanya pada PHDR LOAD R E, 29 situs patch, dan
  region cave.
- Disassembly Capstone atas cave dan situs patch: tidak ada instruksi
  invalid selain konstanta double di ekor cave; cabang kondisional dan
  instruksi FP diaudit khusus (dua bug assembler — pemetaan kode
  kondisi dan basis encoding `fadd`/`fsub` — ditemukan dan diperbaiki
  sebelum hasil final dibuat).
- SHA-256 hasil final:
  - `libmatchserver-cs.so`:
    `b2d0401d20adf3d294d5948a21c55102cccbaf1542b4ae6255df20457cbfea09`
  - `libmatchserver-training-cs.so`:
    `3babfd18be834158d4882d3ed3a8f17cf1d9cffb03c7e204189d67d348fad15d`
