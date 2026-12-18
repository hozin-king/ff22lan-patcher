# Spawn kendaraan/senjata/item menempel permukaan

Audit + patch `libmatchserver.so` agar spawn kendaraan, senjata, dan
item tidak melayang/terkubur/salah tempat di semua map/mode.
`server-patch` JS tidak mengatur posisi spawn kendaraan/loot (hanya
flag/display), jadi akar masalah dan perbaikannya di binary
matchserver. `GameOpeningInfo`/matchmaker tidak disentuh.

## Akar masalah

BR Bermuda:

- `seedBattleRoyaleWorld`: container dengan `loot_y` prahitung
  dipakai buta tanpa validasi permukaan — 24 dari 1.374 titik akhir
  terkubur >0,15 m di bawah lantai collider server (6 di antaranya
  >0,5 m). `poi_loot` (287 titik) tanpa ground snap sama sekali;
  3 titik (indeks 73, 137, 146) terkubur 0,62–0,73 m, sementara
  284 titik lain persis `surface+0,08`. Mushroom sudah di-snap
  server dan tidak diubah (final maks +0,95, tidak terbukti salah).
- `initBRVehicles` hanya membaca `groundY` heightmap, bukan
  `surfaceY` lantai. Satu titik dermaga (1288,83, 0,83, −83,54;
  heightmap −9,07 air, lantai collider 0,04) dilewati seed lama.
  Kendaraan atap/jembatan tidak diturunkan ke heightmap: Y mereka
  terbukti cocok dengan struktur/container terdekat, dan origin
  kendaraan memang ~0,5–0,8 m di atas permukaan (median +0,78).
- `spawnSupplyCrateLoot` menaruh cincin loot crate di
  `groundY` heightmap: crate di atap/lantai → loot di terrain di
  bawah bangunan. `pickBRDropPoint` sama: titik airdrop di atas
  bangunan berakhir di dalam bangunan.
- `dropToGround` memakai posisi pemain apa adanya di semua mode:
  drop senjata/item sambil lompat/jatuh = item melayang di Y pemain.

CS arena / Training / Lone Wolf:

- Tidak ada spawn kendaraan/loot dunia di mode ini (kendaraan hanya
  BR, bergerbang flag BR di `initBRVehicles`/`streamBRVehiclesTo`;
  senjata CS dari shop, Training dari rack/shop, Lone Wolf equip
  bawaan; death loot hanya BR). Yang bisa melayang adalah item
  yang di-drop pemain lewat `dropToGround` yang sama.

## Patch (`patch_spawn_ground.py`)

Cave VA `0x595800` (file offset `0x585800`, alokasi `0x800`,
LOAD R E filesz/memsz → `0x586000`), 8 situs hook terverifikasi
byte asli, idempotent, binary tidak cocok/terpatch sebagian
ditolak tanpa menulis:

1. `poi_loot` + container `loot_y`: hanya angkat yang terkubur
   (`y < surfaceY−0,15`) ke `surfaceY+0,08`. Y di atas permukaan
   tidak diturunkan (data klien; sebagian terbukti di
   atap/struktur yang tidak ada di collider lantai server).
2. Kendaraan, loot crate, titik airdrop: `groundY` heightmap
   diganti `surfaceY` lantai Bermuda yang sudah ada di server
   (fromY = Y tersimpan kendaraan / Y crate / langit untuk
   airdrop sehingga mendarat di lantai tertinggi = atap).
   Logika lama sesudahnya tidak berubah.
3. Item drop (`dropToGround` entry): ground snap per mode dari
   data arena/respawn yang sudah terbukti, tanpa mengarang
   collider — BR fase waiting `waitingGroundY`, fase battle
   `surfaceY`, fase pesawat tidak diubah; CS interpolasi Y
   spawnA→spawnB arena aktif; Training Y titik respawn
   `battleZoneSpawns` terdekat; Lone Wolf Y spawn 6,0; sosial
   8,0. Mode non-BR dibatasi jendela lompat (−1,6..+1,6 m, hanya
   selisih >+0,55/<−0,35) agar item di platform bertingkat tidak
   diteleport ke lantai acuan.

Terintegrasi ke `MatchServerPatches.java` (11 entri baru +
PHDR filesz/memsz `0x586000`).

## Tes (`test_spawn_ground.py`, lolos)

- Container ter-seed 1.374: terkubur >0,15 m sebelum 24 → sesudah 0.
- `poi_loot` 287: terkubur 3 → 0, yang diubah tepat indeks
  73/137/146.
- Kendaraan ter-seed 62 → 63 (titik dermaga diselamatkan), Y 62
  kendaraan lama tidak berubah.
- Drop CS/Training/Lone Wolf: contoh lompat ter-snap ke
  lantai+0,08, berdiri dan platform bertingkat tidak berubah.
- Patch dari binary asli dan dari rantai gabungan
  `integration-work/final.so` (SHA-256 hasil
  `b5e40d112c5f626e96856b765d16f653d28a6eb7bbf4a3ce1d1335ba378727a0`),
  idempotent byte-per-byte, diff hanya 8 situs + cave + PHDR,
  flip 1 byte di situs/cave/PHDR ditolak.
- `MatchServerPatches.java` lolos `javac` JDK 17; menerapkan
  seluruh 118 entri Java ke binary asli berhasil (hasilnya beda
  dari rantai `final.so` di 3 rentang lama yang memang sudah beda
  sebelum patch ini: `0x4d4864`, `0x4ea0e4`, cave plane-drop).

## Batas jujur

- Belum uji perangkat; bukti level byte/disassembly + simulasi
  numerik data tertanam.
- Simulasi `surfaceY` di tes mereplikasi lantai polos; ramp
  runtime (`floorHeights`) tidak direplikasi persis, jadi angka
  yang melibatkan ramp adalah pendekatan. Patch runtime memakai
  `surfaceY` server asli, termasuk ramp-nya.
- Collider lantai server bukan collider klien lengkap: loot/
  kendaraan di atas meja/struktur yang tidak ada di
  `bermuda_floors` sengaja tidak diturunkan, dan item drop BR di
  struktur seperti itu bisa ter-snap ke lantai di bawahnya.
- Y arena CS adalah interpolasi spawnA→spawnB dan Y Training dari
  respawn terdekat (bukan permukaan arena sebenarnya); jendela
  lompat membatasi dampaknya ke drop sambil lompat/jatuh pendek.
- APK yang sudah terpatch versi lama tetap harus di-patch ulang
  dari APK asli (PHDR lama bukan byte asli maupun hasil baru).
