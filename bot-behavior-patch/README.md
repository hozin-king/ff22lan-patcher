# FF22LAN bot behavior patch — mobil, gaya campuran, LOS, jump shot, emote

Analisis statis `libmatchserver.so` (Go arm64, simbol utuh, SHA-256
`a7c0fd50093723d647ce43d346c9ab1a661e424cf7186f384d86890de137e567`,
file offset = VA − 0x10000). **Belum uji perangkat.**

## Kesimpulan per mode

- **BR**: AI lengkap sudah ada — kendaraan, rush/flank, strafe, crouch-peek,
  gloo, skill aktif, medkit. Jarang terlihat karena gerbang keputusan ketat
  (di bawah). Emote bot **tidak ada**: field `waitingEmoteAt` (brBot+0x5e8)
  hanya memicu fake firing di waiting room. Grenade bot **tidak ada**
  (hanya jalur manusia `grenade.go`).
- **CS**: bot fallback statis (`spawnFallbackBot` 0x51fd50), tanpa step AI.
  `MATCH_CS_BOT=1` hanya memunculkan bot diam. Patch konstanta BR tidak
  membuat CS bergerak/rush/mobil/emote — perlu AI baru.
- **Training**: asli tanpa bot. Hasil patch training memakai AI BR, tetapi
  kendaraan tidak diinisialisasi (`initBRVehicles` hanya dari
  `markBRSceneReady`/`streamBattleRoyaleLootTo`) dan cabang waiting emote
  tidak dilewati (brPhase dipaksa 2). Patch ini tetap bermanfaat untuk
  rush/combat training, bukan mobil/emote training.

## Bukti gerbang kendaraan BR

Dua situs keputusan di `stepBRBots` (0x4f4b30), satu-satunya caller
`findNearbyFreeVehicle` (0x4f0b60) dan `enterBRBotVehicle` (0x4f13c0):

| Gerbang | Asli | Patch |
|---|---|---|
| Jarak ke zone goal (0x4f6be4) | > 95 | > 42 |
| Jarak ke nav goal (0x4f74d0) | > 75 | > 42 |
| Radius cari kendaraan zone (0x4f6c10) | 65 | 130 |
| Radius cari kendaraan roam (0x4f74fc) | 55 | 100 |
| Jarak masuk kendaraan (0x4f6c9c, 0x4f7594) | ≤ 3,3 | ≤ 4,5 |
| Pengecualian `idx%3==2` roam (0x4f74a0) | 1/3 bot dilarang | dimatikan |
| Larangan `zoneStage>=3` (0x4f6b50, 0x4f742c) | stage 3–4 dilarang | `>=6` (stage maks 4) |
| HP kendaraan (0x4f0c40) | > 120 | > 40 |

Tetap berlaku (sengaja): `brPhase==2`, kendaraan hidup, kursi kosong,
`botReuseAt` lewat, ground Y > −0,45 (bukan di air), cooldown
`vehNextAt` 14 detik sesudah keluar (`exitBRBotVehicle` 0x4f0d60),
flag lokal `[sp,#0x5f]` di situs zone (arti belum dipastikan).

## Gaya campuran + variasi skill per bot

`brBotCombatMovement` (0x4eadf0): jarak tempur diinginkan shotgun 8,
senjata close 11,5, Rusher 15, Anchor/camp 32, lain 24 — bot berhenti
mendekat dan strafe di jarak itu. Tabel `main.brBotStyles` (0xd040e0,
8 entri {role, oneTap, freestyle}, dipilih `idx%8` saat spawn; arch
squad competitive dapat menimpa role, oneTap/freestyle tetap) asli:
role `[0,1,2,3,4,5,4,0]`, oneTap 3/8, freestyle 2/8. oneTap = aim
kepala ≤48 m + burst 1 + penyebut headshot dibelah dua — sumber utama
headshot sakit.

Patch: jarak Rusher 15→11, lain 24→16, camp 32→26 (tetap terasa camp),
speed approach/flank 5,5→6,0, jitter reaksi spawn
0,85+0,05·(idx%7) → 0,72+0,11·(idx%7) (0,72–1,38), dan tabel style:

| slot | role | oneTap | freestyle | rasa |
|---|---|---|---|---|
| 0 | 0 rush | – | – | pemula rush |
| 1 | 1 rifler | – | – | pemula/normal |
| 2 | 2 flank | – | ✓ | normal flank |
| 3 | 4 camp | – | – | normal camp |
| 4 | 0 rush | – | ✓ | pintar rush |
| 5 | 2 flank | ✓ | – | pintar flank |
| 6 | 3 camp | – | ✓ | pintar camp |
| 7 | 5 clutch | ✓ | ✓ | brutal |

Distribusi: rush 2/8, flank 2/8, camp 2/8, rifler 1/8, clutch 1/8;
oneTap turun 3/8→2/8, freestyle naik 2/8→4/8. Siklus idx%8 (style),
idx%7 (jitter), idx%5 (aggression) membuat kombinasi per bot bervariasi
pseudo-random: campuran pemula/normal/pintar/brutal dalam satu match.

## LOS pemilihan target

`findBRBotTarget.func1` (0x53f250): skor = jarak +14 luar kerucut
pandang +18 manusia −22 penyerang terakhir −12 style5 +35 terhalang
segmen. Penalti 35 terlalu kecil: target jauh terhalang bisa menang
atas target dekat jelas. Patch (byte diverifikasi disassembly):

| situs | asli | patch |
|---|---|---|
| 0x53f600 penalti terhalang | 35 | **1000** (ldr pool 0x5c7a18) |
| 0x53f3f4 aware dekat | 13,5 | 28 |
| 0x53f3ec aware jongkok | 6,5 | 12 |
| 0x53f56c bonus penyerang terakhir | 22 | 8 |
| 0x53f584 bonus style5 | 12 | 6 |

Target jelas mana pun kini selalu menang atas target terhalang; target
terhalang tunggal tetap boleh dikejar (skor awal +Inf). Aware 28 m
membuat bot menyadari musuh dekat di segala arah (bukan hanya kerucut
pandang), jongkok tetap lebih sulit disadari (12 m).

## Jump shot

Tidak ada jump tempur bawaan. Cave wrapper membungkus 4 situs
`bl stepBRBotLocomotion` di stepBRBots (0x4f5d14 waiting, 0x4f6474
rescue, 0x4f77c8 reset, 0x4f7e88 combat) — bukan entry hook, agar
jalur morestack Go tidak masuk wrapper dua kali. Mekanik aman:

- Offset Y parabola `amp·4·u·(1−u)`, amp 0,9–1,3 m, durasi
  0,55–0,75 dtk, ditambah **sesudah** locomotion dan dikurangi lagi
  **sebelum** locomotion berikutnya. Wajib begitu: trace tanah
  (`brWalkSurface`) hanya menerima permukaan −0,82..+0,64 m dari
  pos.y; offset >0,82 m yang terbawa masuk locomotion membuat gerak
  XZ gagal dan bot membeku melayang.
- `vel.y` = turunan parabola `amp·4000·(1−2u)/durMs`; `physx` tetap 0,
  jadi relay mengirim pos terangkat + vel.y apa adanya.
- Trigger sesudah locomotion: `firing` + ada target + tidak jongkok/
  kendaraan/physx; peluang per tick 3% rusher/freestyle, 1% lain
  (burst menembak ±0,6–1,1 dtk ⇒ kira-kira 30–49% / 11–20% per burst),
  cooldown 2,4–4,0 dtk sesudah mendarat.
- Khusus CS (predikat sama patch CS: `MATCH_CS_BOT` + mode host 15
  + flag training/social/BR/LoneWolf mati): bot yang sedang lari
  rush (`moveFlag=2`, `curSpeed>1`) juga bisa loncat tanpa
  menembak, peluang 2% rusher/freestyle, 1% lain per tick,
  cooldown sama. BR/training tidak berubah. Cave versi sebelum
  jump rush CS dikenali dan ditingkatkan.
- State per bot dikemas di `jumpFrac` (+0x1b8, hanya dipakai drop
  pesawat; CS meresetnya tiap ronde, prepare-plane menimpanya):
  magic|cooldown|durasi|elapsed|baseY. Abort tanpa menggeser pos bila
  physx/kendaraan berubah atau pos.y berpindah eksternal >0,35 m dari
  baseY+offset (respawn/teleport/keluar kendaraan terdeteksi).
- Tick tanpa locomotion (heal/gloo/skill) membekukan offset sesaat;
  locomotion berikutnya melanjutkan/mengakhiri parabola dan pos.y
  kembali ke tanah — glitch visual terbatas, bukan crash/stuck.

**Belum uji perangkat**: apakah animasi klien menampilkan lompatan
mulus dari pos/vel relay belum terbukti.

## Emote

`handleEmote` manusia (0x50aed0), satu-satunya caller `routeMatch`:
cmd 369, payload 10 byte `[ent u32][emoteID u32][EffIdx u8][IsLooping u8]`,
broadcast ke session manusia lain. Bot tidak punya session dan
`bot.pl.Emotes` kosong (cosmetics spawn hanya skill/clothes/banner).

Patch: hook 0x4f5dd4 (awal fake-fire waiting) → cave VA 0x594600 yang
mengirim payload cmd 369 yang sama via `sendVarAll(m,369,payload,10,10,1)`
ke semua session manusia, emote ID bergilir per `idx%5` dari ID item
terbukti server Node: 909000002, 909000014, 909000063, 909000085,
909000094. Frekuensi mengikuti timer asli: peluang 1/3 tiap 4,5–10,5
detik per bot di waiting room BR. **ID valid di klien belum uji perangkat.**
Emote CS ditambah di cave patch CS (awal fight), bukan di sini;
emote match BR/training tidak ditambah.
Perbaikan encoding emote (18 Des 2026): modulo `idx%5` lama memakai
encoding sdiv/madd (bukan udiv/msub) dan ldr tabel tanpa skala x4,
jadi indeks/ID emote lama salah baca di luar tabel. Kini udiv/msub
+ `ldr w10,[x12,x10,lsl #2]`; cave lama tetap dikenali untuk
ditingkatkan.

## Skill/gloo/medkit (sudah ada, tidak dipatch)

- Skill: `startBRBotSkill` 0x4f3970, dipicu HP ≤ 72% saat gloo gagal;
  skillID dari cosmetics (101000006–102000024).
- Gloo: `tryPlaceBotGloo` 0x4f2890, antara lain HP ≤ 60%;
  `glooLeft` awal = idx+1 dari spawn.
- Medkit: `brBotNeedsMedkit` 0x4e9730 — medkits>0 (awal 3 dari spawn),
  HP ≤ 55%, ≥3 detik sejak kena hit terakhir.
- Grenade: tidak ada untuk bot.

## Cara pakai

```sh
# urutan bila training bot juga dipakai:
python3 ../training-patch/patch_training_br_bot.py libmatchserver.so tahap1.so
python3 patch_bot_behavior.py tahap1.so libmatchserver-patched.so
# tanpa training: langsung dari binary asli juga bisa
```

Env runtime: `MATCH_BOT=1` wajib; opsional `MATCH_BR_BOTS=<n>` (0..60),
`MATCH_BR_BOT_DIFFICULTY=2` (Brutal). Tidak ada env vehicle/rush/emote.

Script tidak mengubah input, memverifikasi byte asli tiap situs + phdr +
cave kosong, menolak binary tidak cocok/terpatch sebagian, dan membuktikan
idempotent secara internal sebelum menulis output.

## Verifikasi yang sudah dijalankan (statis)

- Rantai training+CS (`cs-patch/libmatchserver-training-cs.so`) →
  perilaku → ranked pintar OK; dari binary asli juga OK; upgrade dari
  final lama (cave emote saja + style lama) OK dan cave hasil identik.
- Idempotent byte-identik (termasuk perilaku diterapkan lagi sesudah
  ranked); pintar↔brutal bersih dua arah.
- Disassembly hasil patch diperiksa: situs LOS (fmov 28/12/8/6, ldr
  pool 1000), jitter, style table, 4 hook locomotion → wrapper, dan
  seluruh wrapper jump (bl locomotion 0x4f3520, bl rand.Intn 0x1b2a10,
  nol instruksi invalid di rentang kode cave).
- Diff vs tahap CS hanya situs terencana + cave 0x594600 + style +
  phdr filesz/memsz 0x584600→0x585000.
- Penolakan: byte situs/cave dirusak dan binary terpotong → exit 1,
  output tidak dibuat.
- **Tidak ada klaim uji perangkat.** Yang perlu diuji Kas: emote
  waiting room, bot lebih sering naik mobil, campuran gaya terasa,
  target dekat jelas diprioritaskan, jump shot terlihat wajar dan bot
  tidak membeku/melayang sesudahnya.

v2.6.0: frame emote 0x80 (payload sp+0x48, m sp+0x58) dan jump
wrapper slot +0x50/frame 0xf0 (stpd/ldpd 0xa0/0xb0). Cave lama
dikenali terpisah (build_cave(legacy=True)) dan ditingkatkan.

Jump rush CS + perbaikan encoding emote (18 Des 2026): cave 1656
byte; rantai asli->training->CS->behavior SHA-256
a67d274305475b4e8e71b8d0ea45b293a1f170c7781b32756c97390b2e9e91e9
(output `../.chain-tmp/csfix-training-cs-behavior.so`), idempotent,
upgrade dari cave sebelum jump-rush identik dengan hasil baru,
disassembly emote + `jw_cs_rush` terverifikasi (udiv/msub, ldr
lsl #2, predikat CS, moveFlag/curSpeed). Belum uji perangkat.
