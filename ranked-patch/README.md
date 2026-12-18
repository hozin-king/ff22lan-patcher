# FF22LAN BR/ranked bot — kenapa plenger & patch preset pintar/brutal

Analisis disassembly `libmatchserver.so` (Go arm64, simbol utuh,
sha256 `a7c0fd50093723d647ce43d346c9ab1a661e424cf7186f384d86890de137e567`).
VA = file offset + 0x10000. AI-nya sebenarnya sudah lengkap (loot, gloo,
cover, rescue, zone, kendaraan, skill); yang membuatnya terasa bodoh
adalah difficulty tidak pernah dinaikkan + beberapa konstanta lambat.

## Akar masalah: difficulty default 1, tidak pernah dipasang

- `main.loadConfig` (0x500b70): `MATCH_BR_BOT_DIFFICULTY` dibaca via
  `clampIntEnv` (0x500cf0) dengan **default=1, min=0, max=2** → cfg+0x70
  (global 0x1195fb0). `MATCH_BOT=1` → cfg+0x66 + target bot 42
  (`defaultBRBotTarget` 0x501560; `MATCH_BR_BOTS` menimpa, clamp 0..60,
  cfg+0x68). `MATCH_CS_BOT` → cfg+0x78.
- `ServerBootstrap.java` hanya memasang `MATCH_BOT=1` (+ `MATCH_CS_BOT=1`
  dan `MATCH_TRAINING_BOT_DIFFICULTY` di versi patcher — env terakhir
  **tidak dibaca** binary ini). Jadi BR jalan di difficulty 1 dari 0..2.
- **Satu-satunya pembaca cfg+0x70 di seluruh binary** adalah
  `stepBRBots+0x3bcc` (0x4f871c, hasil grep adrp/ldr atas disassembly
  penuh). Difficulty hanya mengatur:
  - peluang kena dasar: diff0=**0,22**, diff1=**0,34**, diff2=**0,48**
    (0x4f8754/0x4f8774/0x4f8768);
  - penyebut headshot: `Intn(6)`, diff2 `Intn(10)` (0x4f894c) — makin
    tinggi difficulty makin *jarang* headshot (damage ×1,6, 0x4f89b4);
  - ranked (match+0xf8==2) dengan ≥3 hidup: difficulty +1 (cap 2)
    per tembakan (0x4f872c–0x4f8748).
  - Nilai >2 tidak berguna: cabang hanya 0 / 2 / selainnya(=1).
- **Perbaikan env saja (tanpa patch):** tambahkan
  `MATCH_BR_BOT_DIFFICULTY=2` di env proses match server di samping
  `MATCH_BOT=1`. Itu menaikkan peluang kena 0,34→0,48.

## Parameter AI terpetakan (bukti per situs)

- **Reaksi target baru** (stepBRBots 0x4f632c): delay =
  `(bot+0x2d8 × 230 + Intn(170)) ms × faktor armor target`
  (1 − 0,28×(0,65·helmNorm + 0,35·vestNorm)); bot+0x2d8 = 0,85–1,20
  per bot (spawnBRBots 0x4ec0d8) → **195–445 ms** sebelum boleh
  menembak target manusia baru. Target bot tidak kena delay ini.
- **Akurasi** (0x4f87f8): peluang = base + (0,57−base)×0,65×armorNorm
  target, lalu × max(0,25; 1,15 − 0,65×jarak/75), scope ≤48 ×0,86.
  Damage roll `12+Intn(8)` → `brBotWeaponDamage`. Gerbang bidik:
  dot(facing, ke target) ≥ 0,88 (0x4f80f0), langkah putar aim
  0,25 rad/tick (`aimTowards` 0x4f3380, argumen dari 0x4f8628 dkk).
- **Tembakan**: interval antar-tembakan **190 ms** (0x4f818c), burst
  3+Intn(4)=3–6 (`startBurst` 0x4eaa70; sniper/shotgun/scope≤48 = 1),
  jeda antar-burst dari stat senjata, ammo awal 30, reload **2,0 dtk**
  (0x4f8354) isi ulang ratusan.
- **Target** (`findBRBotTarget.func1` 0x53f250): jarak ≤85, |Δy|≤20;
  jangkauan lihat 60 (72 bila target ditandai), ×0,65 bila target
  jongkok; dengar ≤52 bila ada suara <2,5 dtk; ingatan penyerang 6 dtk;
  skor = jarak +14 bila di luar kerucut pandang (dot≤0,4), +18 target
  manusia, −22 penyerang terakhir, −12 style5; terhalang segmen +35.
- **Gerak tempur** (`brBotCombatMovement` 0x4eadf0): jarak ideal
  8/11,5/15/32/24 per senjata/style, kecepatan 5,2–5,8; strafe balik
  arah tiap 1900+Intn(1300) ms (jumper 1350+Intn(850) + lompat,
  cooldown 220 ms); style2 sidestep tekanan regu (radius 40,
  `brBotSquadPressure`), cooldown 1,55/0,8 dtk.
- **Cover/gloo** (`tryPlaceBotGloo` 0x4f2890): musuh ≤55, LOS bersih,
  belum ada dinding; cooldown **12+Intn(6) dtk**, stok gloo awal
  = indeks regu+1. Cover point via `brFindCoverPoint`, paparan via
  `brBotExposedToEnemy`.
- **Loot** (`brBotLootTarget` 0x4e9d00): radius cari 110 (belum
  bersenjata) / 48 (bersenjata), skor nilai − 0,8×jarak-ish, cek ulang
  700+90×(i mod 7) ms; `brBotReadyToFight`: belum siap loot <12 dtk
  (senjata di tangan mengabaikan), <24 dtk bila tanpa senjata.
  `wantsBRBotFight`: style4/5 solo hanya lawan bila jarak ≤21/24
  atau regu ≥3/4.
- **Heal** (`brBotNeedsMedkit` 0x4e9730): HP ≤55%, medkit awal 3,
  cooldown 3 dtk.
- **Zone** (`brBotZoneGoal` 0x4f04e0): coba titik di 0,54 / 0,30 / 0
  radius zona × 7 sudut, cek tanah + terhalang. Sudah pintar, tidak
  dipatch (risiko semantics).
- **Revive/kerja sama**: rescuer dipilih terdekat (`brBotIsSquadRescuer`
  0x4eb620, hanya HP>70, jarak revive ≤2,3, |Δy|≤0,82), `startRescue`
  saat sampai; style5 menyemprot musuh knock; fokus penyerang sama
  lewat ingatan 6 dtk di atas.
- **Style per bot** (`brBotStyles` 0xd040e0, 8 entri {style, scope,
  jumper}): style 0–5; regu memaksa style dari tabel [3,2,1,0].

## Patch (patch_ranked_bot.py)

Konstanta float rodata ter-dedup/dipakai bersama (mis. 0,48 dipakai 5
situs termasuk `brPointBlockedExceptWall`), jadi **tidak ada byte
rodata yang diubah**: situs instruksi ditulis ulang jadi `fmov`
immediate atau `ldr` ke konstanta lain yang sudah ada di halaman
rodata yang sama (0x5c7000). Encoding diverifikasi llvm-mc +
disassembly ulang hasil patch.

**Balance pintar manusiawi (18 Des 2026).** Di build final, dua situs
difficulty/hit (0x4f871c paksa difficulty, 0x4f8768 hit diff2) direvert
demi pemilih difficulty UI, jadi balance pintar **tidak bergantung**
pada keduanya: ia hidup di situs independen yang berlaku di difficulty
UI berapa pun. Bot terlalu sakit terutama headshot M4A1 karena oneTap
(aim kepala ≤48 m, penyebut headshot dibelah dua) + reaksi 136–226 ms
+ damage roll 12–19; ketiganya dilembutkan di bawah, ditambah distribusi
oneTap/freestyle campuran di patch perilaku.

| parameter | asli | pintar (38 situs) | brutal (38 situs) |
|---|---|---|---|
| difficulty | env, default 1 | paksa 2* | paksa 2 |
| peluang kena dasar | 0,48 (diff2) | 0,42* | 0,75 |
| reaksi | jitter×230+Intn(170) | jitter×260+Intn(200) ≈187–558 ms† | ~82–122 ms |
| cap peluang vs armor | 0,57 | 0,52 | 0,57 (asli) |
| pengali hit oneTap | ×0,86 | ×0,78 | ×0,86 (asli) |
| damage roll | 12–19 | 10–15 | 12–19 (asli) |
| penyebut headshot | 6 / diff2 10 | 10 / diff2 14 (oneTap 5/7) | 6 / diff2 5 |
| langkah aim | 0,25 | 0,1875 (4 situs) | 0,5 (4 situs) |
| interval tembakan | 190 ms | 230 ms | 120 ms |
| burst | 3–6 | 2–4 | 6–11 |
| jeda antar-burst | 480+Intn(620) | 650+Intn(750) | asli |
| jeda oneTap | 490+Intn(350) | 650+Intn(500) | asli |
| reload | 2,0 dtk | 2,4 dtk | 1,0 dtk |
| heal | HP≤55% | ≤65% | ≤75% |
| cooldown gloo | 12–18 dtk | 8–12 dtk | 4–6 dtk |
| strafe flip | 1,9–3,2 dtk | 1,4–2,3 dtk | 0,8–1,3 dtk (+freestyle 0,7–1,1) |
| jangkauan lihat | 60/72 | 72/80 | 80/96, cap 85→110 |
| wantsFight style4/5 | 21/24 | 26/30 | 28/31 |
| radius loot | 110/48 | asli | 130/64 |

\* boleh direvert integrator demi UI tanpa kehilangan balance.
† jitter 0,72–1,38 sesudah patch perilaku; tanpa patch perilaku
jitter asli 0,85–1,15 memberi ≈221–498 ms. Faktor armor target tetap
mengalikan sesudahnya.

Pakai: `patch_ranked_bot.py pintar|brutal <libmatchserver.so> [out.so]`.
Setiap situs mendefinisikan kedua preset, jadi pintar↔brutal bersih dua
arah dan idempotent; byte lama pintar (reaksi/hit versi sebelumnya)
diterima untuk upgrade. Byte tak dikenal = tolak seluruhnya, tidak ada
yang ditulis. Env `MATCH_BOT=1` tetap wajib.

## Status bukti

Terverifikasi statis (18 Des 2026): byte asli + mnemonic per situs,
encoding llvm-mc, disassembly ulang situs LOS/balance/cave hasil patch,
rantai training+CS → perilaku → pintar, idempotent byte-identik,
pintar→brutal dan brutal→pintar bersih (identik dengan preset langsung),
upgrade dari final lama, penolakan byte korup/terpotong (exit 1, output
tidak dibuat), diff hanya situs/cave/style/phdr terencana.
**Belum teruji di perangkat** — rasa balance pintar (reaksi, headshot,
damage) dan animasi jump shot harus dinilai Kas di game.
