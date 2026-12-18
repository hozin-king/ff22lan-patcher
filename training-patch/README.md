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

## v3 (18 Des 2026): wilayah per bot, anti-menumpuk

Screenshot map menunjukkan 20 bot menumpuk di satu area. Akarnya:
spawn i*2+3 menaruh 4 bot berjejal di baris utara z~80 (jarak
antar-spawn minimum hanya 7,1 m), goal roam/zone adalah titik acak
bersama dari 42 titik (zone goal bahkan diacak ulang tiap tick,
sehingga arah gerak semua bot rata-rata menuju centroid map), dan
respawn acak bersama. Perbaikan di `patch_training_br_bot.py`:
40 dari 42 titik respawn dipartisi jadi 20 wilayah (spawn,patroli)
berbeda per bot (`TERRITORY`; 39/41 duplikat atap XZ tidak dipakai).
Jarak antar-spawn minimum 11,97 m, bbox spawn x -35,5..48,3 /
z 13,9..89,4 (seluruh map), kaki patroli 8,4-27,0 m dan segmennya
maks 8,39 m dari jaringan titik aman (batas seg_blocked 9 m).
Goal roam bergantian spawn<->patroli wilayah sendiri (cache
bot+0x2e8), goal zone lengket pada cache bot+0x208 sampai bot tiba
<3,5 m baru ganti ujung, respawn pulang ke titik spawn wilayahnya,
dan cache goal warisan BR dikosongkan saat spawn/respawn. Goal body
leaf tanpa call/frame (tidak menyentuh sp); frame spawn_wrap 0x80
dan respawn_bot 0x90 tidak berubah. Cave 2464 -> 3000 byte;
label nav_zone_goal/path_goal/spawn_wrap/respawn_bot bergeser,
konstanta rantai di `cs-patch/patch_cs_bots.py` (TRAIN_LABEL,
TRAIN_SITES, TRAIN_CAVE_SHA256) diregenerasi dan rantai
training->CS->behavior->ranked pintar->plane-drop dijalankan ulang
(situs difficulty ranked direvert demi UI seperti integrasi lama),
`MatchServerPatches.java` + `integration-work/final.so` diperbarui.
Sekalian diperbaiki encoding `fcmpd` (basis 0x1E602020 -> 0x1E602000;
yang lama membuat Rn=rn|1 sehingga nearest_pt membandingkan komponen
Z saja dan cek beda-lantai seg_blocked selalu lolos). Batas jujur:
tempur tetap bisa menarik bot tetangga mengejar target; jangkar
wilayah mengembalikan bot ke areanya sesudahnya, bukan mencegah
kontak tempur. Belum uji perangkat.

## Perbaikan weapon rack/shop (18 Des 2026)

Audit handler ambil senjata Training (`libmatchserver.so` final,
simbol Go utuh): route ada dan bukan stub — cmd 334
(`ENTERINVERTORYSHOP`) dan cmd 466 (interaksi entity/teleport door)
keduanya di-route `routeMatch` ke `handleTrainingEnterShop`
(0x52e200), yang membalas daftar shop cmd 323 (show) / 322
(exchange) dari katalog senjata 62 item + ammo; memilih item cmd 326
di-route ke `handleTrainingRequestAddInv` (grant + sukses 324/325),
QuickBuy 585/586 juga utuh. Relay UDP generik (buffer 64K, tanpa
filter cmd) dan overlay JS server-patch tidak menangani pesan ini
(mode Training map 7/mode 23 sudah benar), jadi bukan relay/stub.

Akar gagalnya guard di handler itu sendiri (training.go:424-428):
cmd 334 dengan `enter=0` (keluar shop) ditolak — benar — tetapi
cmd 466 dengan `enter=1` JUGA ditolak tanpa balasan, padahal 466
adalah interaksi entity di weapon rack dan satu-satunya alasan
route 466 ke handler ini adalah membuka shop. Hasilnya daftar
senjata tidak pernah terkirim saat rack diinteraksi.

Perbaikan satu instruksi di situs 0x52e350: `tbz w0,#0,0x52e360`
(80000036) menjadi `b 0x52e360` (04000014), sehingga 466 selalu
mengirim daftar shop (enter=0 pun sebelumnya sudah mengirim; kini
enter=1 juga). Jalur 334 tidak berubah. Situs ditambahkan ke
`patch_training_br_bot.py` (total 35 situs), `TRAIN_SITES` di
`cs-patch/patch_cs_bots.py`, dan `MatchServerPatches.java`
(offset berkas 0x51e350). Belum uji perangkat: yang diharapkan di
log `[mm-udp] TRAINING cmd=466 open shop=1001 enter=true` diikuti
`cmd=323 ... shop=1001 n=68`, lalu `cmd=326 add item=...` saat
senjata dipilih.

## Reseed join bot waiting island semua mode (18 Des 2026)

Akar bot tidak masuk/tidak terlihat di waiting island (BR/
BR-Ranked), area buy CS, dan Training: `PlayerJoin` bot hanya
dikirim sekali saat admit (`admitFirst`/`admitLater`/`takeover`
-> `sendBRBotJoinsTo`), tepat sesudah `JoinMatchRes` saat klien
masih memuat scene. Burst yang hilang di fase itu tidak pernah
diulang: mekanisme pemulihan bawaan `reseedJoinBurst` (dipicu
`handleClientPos`, maks 12 burst berjarak >=1 dtk) hanya
mengirim ulang join manusia + bot fallback, bukan bot
BR/CS/Training, dan untuk Training langsung return. PRI/GRI
memang di-stream berkala (`stream`: PRI semua mode, GRI BR hanya
fase !=0, GRI Training), tetapi tanpa `PlayerJoin` avatar bot
tidak pernah dibuat klien. Spawn/posisi bot sendiri sudah benar:
BR di waiting island (x -10..18, z -6,5..6,5), CS di kotak spawn
arena (`place_bot` saat setup), Training di titik wilayah.

Perbaikan: hook entry `reseedJoinBurst` (0x51ec20) ke cave
training `reseed_bots`. Non-Training menjalankan reseed asli
lalu, hanya bila burst asli terjadi (counter `m+0x80` naik),
mengirim ulang `sendBRBotJoinsTo` -> `bindPRIs` ->
`sendBRBotEquipsTo` ke tiap sesi terhubung. Training menjalankan
throttle yang sama sendiri (counter/waktu `m+0x80`/`m+0x88`)
karena reseed asli return untuk Training. Gerbang mode di dalam
`sendBRBotJoinsTo`/`sendBRBotEquipsTo` (BR asli, Training
`gate_orr`, CS gate cave CS) menentukan mode yang mengirim;
sosial/Lone Wolf slice bot kosong. Custom room ikut karena
`match_mode=3` tidak mengubah flag mode matchserver
(`game_mode` 1=BR, 15=CS, map7+23=Training). Handoff
matchmaker/RoomStart diaudit: triple mode + `group_mode` + team
sudah konsisten untuk BR/BR-Ranked/CS/Training/custom, tidak
diubah.

Bukti: patch dari binary asli (43 situs, cave 3408 byte),
idempotent, flip 1 byte situs reseed ditolak; rantai
training->CS dan CS saja idempotent (hash cave training +
`TRAIN_SITES` 0x51ec20 diperbarui di `patch_cs_bots.py`);
disassembly `reseed_bots` terverifikasi (frame 0x80, lokal di
atas spill morestack `time.Time.Sub`); integrasi
`MatchServerPatches.java` 119 entri apply ke binary asli +
keadaan idempotent terverifikasi, diff terhadap integrasi
sebelumnya hanya cave training + situs reseed, `javac` lolos.
Belum uji perangkat: yang diharapkan bot terlihat di waiting
island/buy/Training sejak detik pertama dan tetap terlihat;
re-join berkala maks 12x berjarak >=1 dtk mengikuti pola reseed
manusia bawaan.

## Audit item+skill matchserver (18 Des 2026)

Handler manusia asli utuh dan tidak dinonaktifkan patch kita
(diff rantai final vs binary asli: nol byte berubah di
`routeMatch`, `handleUseInventory` cmd 113, `handleTryUseInventory`
cmd 131, `handlePlaceIcewall` cmd 218, `handleUseActiveSkill`
cmd 244, `handleStopActiveSkill` cmd 245, `lookupActiveSkill`,
`stepHeal`, `stepSkill`; satu-satunya sentuhan di fungsi item bot
adalah ambang ranked: heal bot HP<=65% dan cooldown gloo 8-12 dtk).
Skill aktif manusia diproses matchserver: gerbang kepemilikan
`player.Skills`, cooldown, tabel `lookupActiveSkill` per grup
skill (skillID/100; Alok 2206 durasi 10 dtk/CD 55 dtk, Chrono
3806 durasi 6 dtk/CD 120 dtk + `spawnChronoShieldAt`), broadcast
cmd 246, efek berkala `stepSkill`. Kelly 206 pasif, tidak ada
pemrosesan pasif di matchserver. Grenade manusia: cmd 160/162/163
tidak ada di `routeMatch` sehingga jatuh ke `handleUnknown`
(log + dibuang); damage ledakan hanya lewat cmd 106
`handleTakeDamage` laporan klien. Bot tidak punya grenade.
Bot medkit/gloo/skill memakai AI BR yang sama di BR/CS/Training;
skill bot hanya untuk kosmetik Alok/Chrono (2 dari 8), sisanya
skillID 0.

Perbaikan respawn Training: cave `respawn_bot` kini mengisi ulang
`medkits=3`/`glooLeft=3` dan menolkan
`healTill`/`nextWallAt`/`glooCrouchUntil`/`skillEnd`/`skillCD`/
`skillLastTick`. Sebelumnya stok item bot Training habis permanen
(tidak ada loot BR untuk mengisi ulang) dan timer basi sebelum
mati menahan heal/gloo/skill sesudah respawn; reset antar-ronde
CS sudah melakukan hal yang sama. Cave 3408 -> 3488 byte;
`TRAIN_CAVE_SHA256` + 2 kata `TRAIN_SITES` (pri_faction/reseed)
di `cs-patch/patch_cs_bots.py` diperbarui. Rantai dari binary
asli training->CS->behavior->ranked pintar->plane-drop->
spawn-ground lolos dan idempotent byte-identik di tiap tahap;
cave lama/korup ditolak. Integrator wajib meregenerasi
`MatchServerPatches.java` (app-src/integration) dari rantai baru
sebelum build berikutnya. Belum uji perangkat.

## Portal Training dipulihkan ke versi terbukti (18 Des 2026)

Regresi: portal merah tidak bisa masuk arena lagi sesudah v2.10
menambahkan 6 situs portal (0x531ce0/0x531ce8/0x531cf0/0x531e50/
0x531ee0/0x532668) yang mengklaim mengalihkan portal zona sosial
ke arena. Perbandingan binary: handler portal
`handleTrainingIntoPortal` (0x531bc0, 1712 byte),
`handleTrainingQuitZone` (0x532270), `teleportTraining`
(0x532640), dan `routeMatch` (cmd 330/333 -> IntoPortal,
321/598 -> QuitZone) di versi lama terbukti (binary asli
SHA-256 a7c0fd50...e567 dan hasil `MatchServerPatches.java`
v2.3.0 dari tarball repo lama) identik dengan binary asli;
satu-satunya diff jalur portal di final rusak adalah 6 situs
itu. Klaim lama juga salah fakta: tabel `trainingPortals`
(map.init.6) hanya berisi 1002->zona2 battleZoneSpawns,
1003->zona4, 1004/1010->zona3, 1005->zona5,
1011->zona8 trainingRaceSpawns, 1012->zona9 — tidak ada
portal 1009 dan tidak ada tujuan zona 1, jadi blokir zona 1
adalah kode mati dan 1009 adalah portal tak dikenal.

Pemulihan persis (bukan reka ulang): 6 situs portal dihapus
dari `patch_training_br_bot.py` (43 -> 37 situs),
`TRAIN_SITES` di `cs-patch/patch_cs_bots.py`, dan 4 entri
`BytePatch` portal di `MatchServerPatches.java`
(119 -> 115 entri, app-src + integration-work + repo staging).
Perilaku kembali seperti terbukti: portal terdaftar berperilaku
asli (1002/fallback 2 masuk arena battle zona 2,
1004/1010/fallback 3 ke zona 3, dst.), portal sosial
1/1001/1006 ditolak log "social portal disabled", portal tak
dikenal (termasuk 1009) ditolak log "unknown portal", dan
kembali lewat QuitZone cmd 321/598 tidak berubah. Jangan
tambahkan situs portal lagi tanpa bukti log perangkat.

Bukti: rantai dari binary asli training->CS->behavior->ranked
pintar (2 situs difficulty direvert)->plane-drop->spawn-ground
menghasilkan `integration-work/final.so` SHA-256
12c44559241b380ca085b77e3f2537e9a8ccf5a92be8f7696508e4a856a7b04a;
diff terhadap final rusak sebelumnya hanya 6 kata portal itu;
handler portal/QuitZone/teleport/route byte-identik dengan
binary asli dan v2.3.0; tiap tahap idempotent;
`MatchServerPatches.java` 115 entri apply ke binary asli dan
ke final baru sama-sama menghasilkan final baru persis;
`javac` lolos. Belum uji perangkat: log penentu saat masuk
portal merah adalah
`[mm-udp] TRAINING cmd=330/333 portal=1002 -> zone=2 pos=(...)`
diikuti `cmd=145 TRAINING teleport zone=2 pos=(...)`;
bila yang muncul "social portal disabled"/"unknown portal",
ID portal klien bukan 1002 dan harus dilaporkan apa adanya.
