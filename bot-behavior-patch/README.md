# FF22LAN bot behavior patch — mobil, rush, emote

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

## Bukti rush/flank

`brBotCombatMovement` (0x4eadf0): jarak tempur diinginkan shotgun 8,
senjata close 11,5, Rusher 15, Anchor/RankPusher 32, lain 24 — bot
berhenti mendekat dan strafe di jarak itu. Tabel `main.brBotStyles`
(0xd040e0) asli role `[0,1,2,3,4,5,4,0]`: hanya 2/8 Rusher, 1/8 Flanker.
`wantsBRBotFight` (0x4ea3d0) membatasi RankPusher/Clutch saat tim kecil.

Patch: Rusher 15→11, lain 24→16, Anchor/RankPusher 32→20, speed
approach/flank 5,5→6,0, role style menjadi `[0,2,2,3,0,5,4,0]`
(Rusher 3/8, Flanker 2/8). Strafe/flank/crouch-peek/gloo-crouch sudah
ada; jump tempur sukarela tidak ditemukan (`jumpFrac` terkait drop).

## Emote

`handleEmote` manusia (0x50aed0), satu-satunya caller `routeMatch`:
cmd 369, payload 10 byte `[ent u32][emoteID u32][EffIdx u8][IsLooping u8]`,
broadcast ke session manusia lain. Bot tidak punya session dan
`bot.pl.Emotes` kosong (cosmetics spawn hanya skill/clothes/banner).

Patch: hook 0x4f5dd4 (awal fake-fire waiting) → cave VA 0x592800 yang
mengirim payload cmd 369 yang sama via `sendVarAll(m,369,payload,10,10,1)`
ke semua session manusia, emote ID bergilir per `idx%5` dari ID item
terbukti server Node: 909000002, 909000014, 909000063, 909000085,
909000094. Frekuensi mengikuti timer asli: peluang 1/3 tiap 4,5–10,5
detik per bot di waiting room BR. **ID valid di klien belum uji perangkat.**
Emote dalam match/training/CS tidak ditambah.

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

- Patch binary asli dan `libmatchserver-combined.so` (training+lain):
  keduanya OK, penerapan kedua byte-identik (`cmp`).
- Diff vs asli: 155 byte dalam 21 grup — hanya situs terencana, cave
  0x592800, 2 role style, dan phdr filesz/memsz 0x580580→0x583000.
- Disassembly hasil patch (`llvm-objdump-23`) diperiksa di situs kendaraan,
  desired-range, hook emote, dan syarat HP kendaraan; cave diverifikasi
  kata per kata (bl → `sendVarAll` 0x51dc90, b balik → 0x4f5e28,
  tabel ID benar).
- Penolakan: byte situs dirusak → exit 1 dengan pesan situs; binary
  terpotong → exit 1.
- **Tidak ada klaim uji perangkat.** Yang perlu diuji Kas: bot waiting
  room emote terlihat, bot BR lebih sering naik mobil dan rush, tidak
  crash saat zone stage akhir / kendaraan rusak.
