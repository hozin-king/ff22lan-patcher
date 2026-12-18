# FF22LAN training bot — akar masalah & patch

## Bukti (disassembly libmatchserver.so, simbol Go utuh)

- Env yang dibaca `main.loadConfig` (0x500b70): `MATCH_BOT` → cfg+0x66 dan
  target bot BR (`defaultBRBotTarget`: MATCH_BOT=1 → 42, `MATCH_BR_BOTS`
  menimpa, clamp 0..60); `MATCH_CS_BOT` → cfg+0x78; `MATCH_BR_BOT_DIFFICULTY`
  → cfg+0x70. **Tidak ada env bot training.**
- `ServerBootstrap.java:106` hanya memasang `MATCH_BOT=1` → hanya bot BR
  (game_mode=1). Bot non-BR satu-satunya adalah bot fallback CS
  `spawnFallbackBot` (0x51fd50, ent 0x02000002, nama "BOT"), digerbangi
  `MATCH_CS_BOT`, bukan `MATCH_BOT`.
- Flag mode di `setupMatch` (0x51bb20): training = map 7 && mode 23
  (Match+0x410), social = map 7 && mode bukan 1/15 && bukan training
  (+0x420), BR = mode 1 (+0x421), LoneWolf = map 11 && mode 43 (+0x422).
- Training dikecualikan eksplisit di semua gerbang bot:
  `setupMatch` allocSlot (0x51c280), `advancePhase` fase 2 divert ke fase 4
  (0x5202d0, training tidak pernah mencapai `enterPrepare`),
  `enterPrepare` divert fase 3 (0x51f714), dan spawn di `advancePhase`
  fase 3 (0x520390). Bot BR juga digerbangi flag BR di dalam
  `spawnBRBots`/`stepBRBots`.
- Settings JSON matchmaker (`match:<id>:settings`, `loadMatchSettings`)
  tidak punya field bot (field: round_count/max_hp/economy/shop_items/
  events/flags/room_setting/speed_mul/jump_mul) dan hanya ditulis jalur
  custom room. Jadi settings JSON tidak bisa menghidupkan bot training.
- Damage ke bot juga diblokir: `trainingAllowDamage` (0x52cfa0) mewajibkan
  penyerang DAN korban session nyata; bot bukan session.

Kesimpulan: bot tidak spawn di training karena memang tidak ada jalur
env/settings untuk itu; MATCH_BOT=1 hanya untuk BR.

## Patch (patch_training_bot.py) + env wajib

Empat patch 4-byte (detail & alasan per situs di docstring skrip), memakai
ulang jalur bot fallback CS yang sudah ada. State akhir `startBuyPhase`
(started=1, fase 3, deadline cfg.buyDur) identik dengan cabang training
normal, lalu kedaluwarsa fase 3 → `startFight` fase 4 tanpa zona
(training dikecualikan di startFight) — sama seperti training biasa.
Cabang social/BR/LoneWolf tidak disentuh.

WAJIB bersamaan: tambahkan `MATCH_CS_BOT=1` di env proses match server
(ServerBootstrap.java:106, di samping `MATCH_BOT=1`). Tanpa env itu patch
ini MEMBUAT training masuk enterCancel (tim tak seimbang + csBot mati).
Jangan pasang patch tanpa env, dan env saja (tanpa patch) hanya memberi
bot di CS, bukan training.

## Perilaku bot hasil patch (jujur, dari kode)

- Bot dummy statis: tidak ada step AI untuk bot fallback CS (AI hanya
  stepBRBots untuk BR). Spawn ±2 unit di depan posisi/facing pemain saat
  fase 2 kedaluwarsa (beberapa detik setelah join), menghadap pemain.
- Bisa ditembak/mati (patch 4); mati sekali, tidak respawn
  (stepTraining melewati ent tanpa session — tidak crash).
- Pemain kedua yang join me-retire bot (admitLater, non-BR) seperti CS.
- Tim seimbang (mis. 2 pemain beda faction) → tidak ada bot, seperti CS.
- MATCH_HOLD_PREPARE=1 menahan spawn (jalur hold di enterPrepare).

## Status bukti

Terverifikasi: byte asli per situs, encoding instruksi hasil patch
(disassembly ulang), logika alur fase dari disassembly, skrip menolak
binary yang tidak cocok. BELUM teruji di perangkat — log yang diharapkan:
`cmd=101 BOT fallback ent=0x2000002` dan
`match started (roster=.. bot=0x2000002)`.

---

## Patch baru: bot aktif AI BR (patch_training_br_bot.py)

Bot training bergerak, menembak, bisa ditembak/mati/respawn, dengan
pilihan Diam/Santai/Normal/Brutal. Jalur: pakai ulang AI BR
(`spawnBRBots`/`stepBRBots`/`relayBRBots`) di training lewat patch
per-gerbang — flag BR global TIDAK dinyalakan (91 referensi
Match+0x421; menyalakannya menghidupkan zona/pesawat/loot/GRI BR),
`brPhase` dipaksa 2 hanya lokal di step/relay/equip.

Env runtime:

- `MATCH_BOT=1` wajib (sudah dipasang ServerBootstrap).
- `MATCH_BR_BOTS=<total entity>` opsional; training dicap total 5
  (1 pemain + maks 4 bot; default target 42 tetap jadi 4 bot).
  Contoh `MATCH_BR_BOTS=2` = 1 bot.
- `MATCH_BR_BOT_DIFFICULTY=-1` Diam: bot spawn/equip/relay posisi
  statis, bisa ditembak/mati/respawn, AI step tidak berjalan.
- `=0` Santai (hit chance dasar 0.22), `=1` Normal (0.34, default),
  `=2` Brutal (0.48). Nilai yang sama juga mengatur bot BR asli;
  -1 di match BR berperilaku seperti Normal (cabang default).
- `MATCH_CS_BOT` tidak diperlukan; jangan gabung dengan patch lama
  `patch_training_bot.py` (pilih salah satu).

Isi patch (34 situs 4-byte + cave 1760 byte di VA 0x590600, padding
nol sesudah .text; LOAD R E filesz/memsz 0x580580 -> 0x582600):

- Gerbang OR training|BR: setupMatch spawn, spawnBRBots, run
  movement, stepBRBots, relayBRBots, admitFirst/Later/takeover,
  sendBRBotJoinsTo/EquipsTo.
- Cap total entity training 5; teamSize training dipaksa 1 dan team
  bot dibuat unik (20+i) agar musuh manusia (groupMode training
  default 3 akan membuat bot jadi rekan setim).
- Sesudah spawn, cave memindah bot ke titik respawn training
  (slice global 42 titik), menghadap spawn training, equip primary
  dataID 2 + close dataID 3 (katalog senjata training server),
  heldWeapon diisi, vest 301/helmet 201 tier-1, gloo 3.
- Damage dua arah: kedua `cbz` session-nil di trainingAllowDamage
  diarahkan ke return-1 (manusia<->bot dan bot<->bot boleh;
  manusia<->manusia tetap aturan zona/boxing asli).
- Respawn: `cbz` session-nil di stepTraining diarahkan ke cave yang
  menghidupkan bot (life=0, hp=maxHP), memindah ke titik respawn
  acak, reset state tempur, broadcast NotifyRevive cmd 0x184 +
  PRI 0x384 + training GRI 0x385. Jadwal respawn asli 2,5 detik dari
  killEntity/scheduleTrainingRespawn.
- Navigasi Bermuda diganti khusus training: setBotPathGoal direct
  steer (navPath dikosongkan), roam/zone goal = titik respawn
  training acak, ground/trace Y konstan 8.61, segment/walk/point/
  wall blocked = false, cover = tidak ada, eject = posisi tetap.

Batas jujur:

- LOS selalu jelas dan bot bergerak lurus: bot dapat menembus
  dinding training dan menembak menembus penghalang. Y dipaksa
  8.61 di area combat; di area bertingkat bot bisa melayang/
  terkubur visual.
- Cave berada di luar pclntab Go: traceback/GC stack scan yang
  melewati frame cave bisa berhenti/melewatkan frame. Mitigasi:
  frame mengikuti pola Go, pointer penting dimuat ulang dari heap
  sesudah call, bot/match tetap reachable dari Match.
- Weapon/vest/helmet ID dari katalog/loadout training server;
  penerimaan client belum terbukti.
- Belum uji perangkat. Terverifikasi lokal: byte asli 34 situs,
  disassembly cave + situs hasil patch, phdr, idempotent (jalan dua
  kali = file sama), binary rusak ditolak, ukuran file tidak berubah.

## v2 (18 Des 2026): 20 bot + anti-tembus jaringan titik aman

Cap total entity 21 (20 bot, tersebar titik i*2+3 dari 42 titik
respawn). Navigasi tidak lagi Y konstan 8.61 + LOS selalu jelas:
ground Y dari titik respawn terdekat (semua lantai 8.61-12.83),
segment/walk/wall/point blocked menolak segmen yang sampelnya
>9 m dari jaringan 42 titik aman atau beda lantai >2.5 m, trace
walk menolak langkah menembus dan mengembalikan Y lantai tujuan.
Batas jujur: ini aproksimasi jaringan titik, bukan collider asli
map Training (server tidak punya data collider Training); cover
kecil di dekat titik aman masih bisa tertembus. Belum uji perangkat.

v2.6.0: frame spawn_wrap 0x80 (bot 0x48/i 0x50/m 0x58), respawn_bot
0x90 (lokal +0x20), dan len slice di x22 (bukan x18) — morestack
arg-area aman, ukuran cave/instruksi sama.
