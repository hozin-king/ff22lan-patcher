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
- `MATCH_BR_BOT_DIFFICULTY` — kualitas AI BR (reaksi/akurasi).
  Nilai `-1` (Diam, pilihan UI training) TIDAK lagi mematikan bot
  CS: gerbang step CS selalu aktif sejak perbaikan nav arena
  18 Des 2026. Nilai ini tetap dipakai bot BR/training.
- `MATCH_BOT` tidak wajib untuk CS: target spawn dan retire dipaksa
  lokal khusus CS, tidak membaca target `MATCH_BOT`. BR asli tidak
  berubah.

## Perilaku yang dibangun

- Saat `setupMatch`, CS selalu men-spawn 7 bot (bukan `8 - sesi`, yang
  membuat tim kurang dari 4v4 bila ada sesi ekstra/duplikat saat setup).
  Manusia dihitung unik per pointer sesi (`count_humans` mendedup).
  Tim dicap 4: bot yang dipertahankan hanya
  `(4-min(h1,4)) + (4-min(h2,4))`, sisanya dipotong dari slice
  (map HP/status ent lama dihapus, pointer ekor dikosongkan dengan
  write barrier, `len` diturunkan) sebelum rekey. Faction bot diisi
  ke tim yang totalnya paling kecil, sehingga satu manusia + 7 bot
  berakhir tepat 4 lawan 4 dari faction mana pun.
- Rekey slot CS kecil berurutan seperti `allocSlot` manusia (bukan
  slot BR 150+): `slot = ++Match.nextSlot` (`Match+0x20` dinaikkan),
  satu manusia berakhir bot slot 2–8. Ent `(faction << 24) | slot`,
  `bot.slot` ditulis, repID/UID (`bot+8`) = `slot + 999`, dan
  `pl.TeamIdx` (`bot+0xbc`) = ordinal di dalam tim (0–3), bukan
  faction. Map HP/status ditulis ulang dengan ent baru.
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
- Spawn di dalam kotak merah: `spawnA`/`spawnB` adalah titik fence
  klien (`contra_squad_fences_positions.txt`), bukan titik berdiri.
  Manusia digeser 1,1 m ke belakang fence (`spawn_for_back`, semua
  jalur `spawnFor`), bot 0,8 m (ordinal 1/2) / 1,1 m (ordinal 0/3)
  ke belakang fence: lepas dari collider pagar (tidak terdorong ke
  atas) tetapi tetap di dalam area spawn. Geser lama 3,0/2,6 m
  menaruh pemain/bot di luar kotak merah. Y manusia = Y fence
  persis; Y bot = interpolasi arena terclamp ke Y fence sendiri,
  jadi tetap di lantai spawn.
- Bot ditempatkan di titik spawn arena tim masing-masing (arena CS aktif
  di `Match+0x130`) dengan formasi di atas (lateral
  `ordinal*0.9-1.35`), menghadap
  spawn lawan, diberi senjata primary dataID 2 + close dataID 3,
  vest 301, helmet 201, gloo 3. Field path/nav direset
  (`navPath` len, `navIdx`, `nextPathAt`, `pathStep`, flank/reset,
  `zoneGoalStage`, `curSpeed`, `jumpFrac`).
- Nav arena CS (bukan nav Bermuda): `arena_y` menginterpolasi Y
  sepanjang ruas spawnA→spawnB (proyeksi XZ, t diclamp 0..1).
  `brGroundY`/`brGroundYFrom` CS mengembalikan Y arena;
  `brTraceWalkExceptWall` CS mengembalikan tujuan XZ + Y arena +
  ok=1 tanpa trace Bermuda (hybrid lama mengambil XZ+ok dari
  navgrid/collider Bermuda: kotak spawn CS tidak walkable di data
  itu, ok=0 terus, locomotion menolak gerak, bot diam di kotak
  spawn); `brPointBlockedExceptWall`/`brWalkSegmentBlocked`/
  `brSegmentBlocked` (LOS)/`brFindCoverPoint` CS mengembalikan
  false; `brFindPath` CS mengembalikan path kosong (steer langsung
  ke goal arena/combat); `brEjectFromCollider` CS no-op posisi.
  `brWallBetween` sengaja tetap asli agar gloo wall match tetap
  menghalangi. Konsekuensi jujur: bot CS bisa menembak/berjalan
  menembus dinding arena klien yang tidak ada di data server.
  Di luar CS semua intercept ini mendelegasikan ke cave training
  (bila ada) atau fungsi asli.
- Emote CS awal fight: bot dengan `(idx+ronde)%3==0` mengirim
  cmd 369 (payload sama emote manusia), ID bergilir
  `(idx+ronde)%5`, di semua ronde sebelum rush. Belum uji
  perangkat.
- Bot fallback lama (`spawnFallbackBot`) ditekan bila bot CS aktif;
  bila spawn CS gagal/kosong, fallback asli tetap boleh jalan.
- `stepBRBots` + `relayBRBots` hanya berjalan selama phase fight CS
  (phase 4); gerbang BR dibuka lokal per situs, flag BR global
  (`Match+0x421`) tidak dinyalakan, dan `brPhase` dipaksa 2 hanya lokal
  di step/relay/equip.
- Roam/zone goal AI per-faction: titik t=0.58 dari spawn sendiri
  menuju spawn lawan, digeser lateral tegak lurus ruas arena
  sebesar `ordinal*1.2-1.8`, agar bot maju dan kontak (jarak spawn
  arena 80–140 m, di luar jarak deteksi awal AI).
- Antar-ronde (`postBannerEdge`): HP/status semua bot direset, bot
  dipindah ke arena baru, ordinal tim ditulis ulang, target/timer/
  senjata/mag direset, lalu disiarkan `NotifyRevive` per bot dan
  urutan join → `bindPRIs` ulang semua sesi unik → PRI → equip.
  Awal fight ronde ≥2 memakai urutan yang sama.
- Manusia yang join terlambat: satu bot faction yang sama di-retire
  (`PlayerDead`, map dibersihkan, elemen slice dihapus dengan write
  barrier Go) hanya bila pointer sesinya unik di slice sessions dan
  total faction pendatang (manusia unik + bot) melebihi 4. CS tidak
  pernah fallback ke `retireOneBRBot` dan retire tidak tergantung
  `MATCH_BOT` (target cfg dan cmp total diganti khusus CS).
- Reconnect/takeover mengirim ulang join/equip/PRI bot melalui gerbang
  admit/takeover yang dibuka khusus CS.

## Mekanisme patch

- 43 situs patch 4-byte (gerbang spawn/step/relay/join/equip, phase
  lokal, cap/target spawn, spawn di setup, tekan fallback, reset
  antar-ronde, retire termasuk target bebas `MATCH_BOT`, bind PRI
  admitFirst, gerbang friendly-fire `applyDamage`, spectator
  `spectateFor`, intercept nav `brGroundY`/`brGroundYFrom`/
  `brPointBlockedExceptWall`/`brSegmentBlocked`/
  `brWalkSegmentBlocked`/`brTraceWalkExceptWall`/
  `brEjectFromCollider`/`brFindPath`/`brFindCoverPoint`).
  Delapan situs nav juga situs training: pada varian training+CS
  situs itu dialihkan ke cave CS yang mendelegasikan match non-CS
  ke label nav cave training.
- Cave kode di VA `0x592600` (file offset `0x582600`), sesudah cave
  training di `0x590600`; segmen LOAD R E diperluas
  `filesz/memsz` menjadi `0x584600`. Ukuran cave: 8064 byte (CS
  saja), 7960 byte (training+CS), cadangan region `0x2000`.

## Batas jujur / belum terbukti

- Belum uji perangkat; belum terbukti client CS menerima
  join/equip/PRI/`NotifyRevive` bot BR dan movement replication-nya.
- Senjata dataID 2/3 dan skin 0 belum terbukti pilihan yang benar untuk
  CS.
- Dimensi persis kotak merah klien tidak ada di server; offset
  0,8-1,1 m di belakang fence dipilih agar lepas collider pagar
  sekaligus jauh di dalam kotak, tetapi penerimaan di perangkat
  untuk semua arena belum terbukti. Goal t=0.58 bisa tidak terjangkau
  dan Y interpolasi spawnA–spawnB bisa salah di area bertingkat/
  bercabang (bukan permukaan arena sebenarnya).
- AI BR membawa perilaku loot/medkit/gloo/skill/rescue yang belum
  dipetakan penuh di CS; bot bisa menyimpang dari perilaku CS murni.
- Knock/rescue 4v4 mengikuti jalur damage umum yang sudah menangani
  `brBot`, tetapi belum dipastikan sesuai client CS.
- Manusia lebih dari 4 pada satu tim tidak bisa dicap (manusia tidak
  di-retire); bot tim lawan tetap dicap 4. Join terlambat sesudah bot
  se-faction habis juga dapat membuat total/tim tidak tepat 4v4.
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
  0x65 — mekanisme yang sama dengan `respawnBot` bawaan), lalu
  `bindPRIs` ulang, PRI, dan equip, sesudah posisi/HP/life direset
  ke spawn sisi sendiri.

## Verifikasi yang sudah dilakukan

- Classify varian: binary asli → `orig`, patch training persis →
  `training`, hasil baru → `cs`/`training+cs`; hasil CS lama dan
  binary yang di-flip 1 byte (cave, situs nav/retire, PHDR, cave
  training) ditolak (`None`/exit 1).
- Patch binary asli dan binary training keduanya berhasil
  (35 situs patch); idempotensi kedua varian: output kedua identik
  byte-per-byte (`cmp`).
- Diff terhadap input asli hanya pada PHDR LOAD R E, 35 situs patch,
  dan region cave. Pada varian training+CS, cave training identik
  byte-per-byte dengan input dan situs training non-bersama tidak
  berubah; cabang delegasi nav ke cave training
  (`0x5907d8`/`0x5907f0`/`0x590808`/`0x59082c`) terverifikasi di
  disassembly.
- Disassembly radare2/rasm2 atas kedua cave: tidak ada instruksi
  invalid selain konstanta double di ekor cave; `arena_y`
  (fcmp/fcsel clamp, fdiv) dan cabang intercept diaudit khusus.
- SHA-256 hasil final:
  - `libmatchserver-cs.so`:
    `d816d5acbe1c17e0b02f2a1677cb183f51a183a4e915c9ad4c375cf145624fd6`
  - `libmatchserver-training-cs.so`:
    `5c9a313f4bb09fded07b00103cac7bb440db1d062807b0a2d258e499b44b789c`

v2.6.0: spawn_for_back frame 0x70 (morestack aman); hash cave
training di patch_cs_bots.py diregenerasi mengikuti patch training baru.

Spawn dalam kotak merah: `python3 test_spawn_inside.py` membaca
tabel 12 arena dari `.so`, mencocokkan 24 titik spawnA/spawnB dengan
`contra_squad_fences_positions.txt`, membaca konstanta offset dari
cave hasil `build_cave()` kedua varian, lalu mensimulasikan manusia
+ bot ordinal 0-3 di kedua tim semua arena: belakang fence
0,8-1,1 m, lateral maks 1,35 m, jarak terjauh dari titik fence
1,741 m, Y sama dengan Y fence. Patch kedua varian (orig dan
training) + idempotensi terverifikasi di `/tmp` (39 situs, cave
7480/7400 byte); hash `.so` di atas dan berkas `.so` di direktori
ini masih hasil lama, belum diregenerasi dari binary asli bersih.

Regenerasi 18 Des 2026 (wilayah bot training v3): TRAIN_LABEL
nav_zone_goal, 4 kata TRAIN_SITES, dan TRAIN_CAVE_SHA256 diperbarui
mengikuti cave training baru (3000 byte); rantai training->CS lolos
dan idempotent, `libmatchserver-training-cs.so` diregenerasi
(SHA-256 6c0b4711ae7d779f7b0a1ada6327d7a59623673201dd5302659da290bdbbd19c).

Audit crash/diam CS (18 Des 2026): stub morestack Go men-spill
argumen register ke [sp+8, sp+8+argsize) pemanggil (terbukti
disassembly sendVarAll/spawnFor/brTraceWalk/brFindPath), jadi
lokal hidup + x29/x30 simpanan cave wajib di atas 8+argsize
callee Go langsung. Satu-satunya pelanggaran CS: broadcast_pri
frame 0x40 (x29 di sp+0x30 tertimpa spill sendVarAll sampai
sp+0x38 saat stack tumbuh) -> frame 0x50, m di sp+0x38.
Frame lain aman (trace_walk m sp+0x48 = ujung spill 0x48 persis,
spawn_for_back x29/x30 sp+0x60 di atas spill 0x58, jump behavior
lokal mulai sp+0x50 di atas spill locomotion 0x48); cave CS tidak
memakai x18 (register reserved, nol pemakaian di seluruh .text)
dan x16/x17 di situs gerbang hanya scratch stack-check.
Antar-ronde post_banner kini juga menolkan timer/state tempur
basi yang tidak direset place_bot (landedAt/vehicle, vehGoal/
vehNextAt/vehReverseEnd, nextStrafeAt, stuckSince, lastSeenAt,
reactAt, lastHitAt, reloadTill..reviveFinish termasuk
heal/pause/skill/gloo/patrol/loot/reviveTarget) agar bot tidak
diam di awal ronde baru. Cave 7648 byte (CS saja) / 7560 byte
(training+CS); rantai asli->CS dan asli->training->CS lolos,
idempotent, disassembly broadcast_pri + loop nol terverifikasi.
Integrasi final v2.8.0 (18 Des 2026): rantai asli->training->CS->
behavior->ranked pintar (2 situs difficulty direvert demi UI)->plane
dijalankan ulang dari binary asli; berkas .so di direktori ini
diregenerasi (`libmatchserver-cs.so` SHA-256
47b777fc4dd90e6f4358f00a79fcbad2af90679ab163c3a7e4b3744f00ecb9c6,
`libmatchserver-training-cs.so` SHA-256
e716a6cb83991efc4b381de9cef2a538192389aff467927cc270d28a372f2351),
final gabungan `integration-work/final.so` SHA-256
30262ef2d5979a68817951d9523d7d5151f4ba7226f98eec2ec77ffb8a814045,
dan `MatchServerPatches.java` (107 entri) terverifikasi apply
byte-identik + idempotent. Belum uji perangkat.

Perbaikan bot CS diam di kotak spawn (18 Des 2026): fase buy(3)->
fight(4) dan gerbang run/step/relay terbukti sehat dari disassembly
(`advancePhase`/`enterPrepare`/`startBuyPhase`/`startFight`), jadi
akar diam bukan fase/timer. Dua akar statis diperbaiki: (1) nav CS
masih memakai data Bermuda (trace hybrid ok dari Bermuda + helper
point/segment/walk-segment/cover tidak diintercept + waypoint
Bermuda), kini nav arena penuh seperti di atas; (2) difficulty -1
(Diam training) mematikan step CS, kini gerbang step CS selalu
aktif. Ditambah emote awal fight di cave CS dan jump rush CS di
patch behavior. Bukti: rantai dari binary asli
training->CS (43 situs, cave 7960 byte) SHA-256
86f6577fc0969365c4a1d6533a378cea6fd60c9d4f3adc5ba6f051fa61dac5ac,
CS saja SHA-256
a55036b8290b11e65e2d3067315c1f2527c8baebe7316064502f661255fe16e3,
training->CS->behavior SHA-256
a67d274305475b4e8e71b8d0ea45b293a1f170c7781b32756c97390b2e9e91e9
(output `.chain-tmp/csfix-*.so`), idempotent kedua varian,
diff training->training+CS hanya situs CS + cave CS + PHDR,
situs portal training tidak berubah, flip 1 byte situs nav baru
ditolak, `test_spawn_inside.py` lolos 12 arena. Berkas `.so` di
direktori ini masih hasil lama. Belum uji perangkat: gerak/rush/
tembak/loncat/emote bot CS di klien belum terbukti.

Reseed join bot (18 Des 2026): bot CS ikut terkirim ulang pada
burst `reseedJoinBurst` lewat wrapper cave training (lihat
`training-patch/README.md`); gerbang `gate_joins`/`gate_equips`
cave CS yang membuka CS. `TRAIN_CAVE_SHA256` dan `TRAIN_SITES`
(0x51ec20) diperbarui; rantai training->CS + idempotensi +
CS saja terverifikasi ulang. Varian CS saja (tanpa cave
training) tidak mendapat reseed bot — build final selalu
training+CS. Belum uji perangkat.

Audit item+skill (18 Des 2026): reset antar-ronde CS sudah benar
(`equip_bot` mengisi `medkits=3`/`glooLeft=3`, `post_reset`
menolkan timer heal/gloo/skill). Cave training berubah karena
perbaikan respawn Training (isi ulang item + nol timer), jadi
`TRAIN_CAVE_SHA256` dan kata `TRAIN_SITES` pri_faction/reseed
diperbarui; rantai training->CS dari binary asli lolos +
idempotent. Detail audit: `../training-patch/README.md`.

Portal Training dipulihkan (18 Des 2026): 6 situs portal
regresi v2.10 dihapus dari `TRAIN_SITES` (dan dari
`patch_training_br_bot.py` + `MatchServerPatches.java`);
handler portal/teleport kembali persis binary asli/versi
terbukti. Rantai training->CS dari binary asli lolos +
idempotent. Detail: `../training-patch/README.md`.
