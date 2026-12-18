# Bot ber-skin (match BR/CS/Training/Lone Wolf)

Patch `libmatchserver.so` tahap sesudah spawn-ground
(`patch_bot_skin.py`, cave file offset `0x586000`/VA `0x596000`,
alokasi `0x800`, LOAD R E filesz/memsz `0x586000` → `0x586800`).
Portal, plane-drop, dan spawn-ground tidak disentuh. Idempotent:
input harus persis keadaan pra-tahap atau pasca-tahap; campuran/
korup ditolak tanpa menulis.

## Akar masalah

- `brBotCosmetics` (VA `0x118d350`, dipakai `spawnBRBots` untuk
  BR + Training AI BR + CS hasil patch) hanya 2 dari 8 set yang
  ber-outfit; 6 set memakai clothes default dan skill 0.
- `spawnBRBots` membangun Head `900000001+(idx%8)` dan Banner
  `901000001+(idx%8)` (ID polos), template `PlayerInfo`
  (VA `0x5c8cf8`) Level/Rank 0 dan Emotes/Shows kosong.
- `equipBRBotWeapon` membuat map kepemilikan skin KOSONG lalu
  `SkinForWeapon` mencarinya di map itu, jadi bot selalu jatuh ke
  `weaponDefaultSkin`. Flip `tbz`→`tbnz` di VA `0x4edf54` membuat
  bot mengambil skin pertama `weaponSkins[weapon]` (dibangun dari
  `skinToWeaponStatic`; urutan iterasi map Go, jadi skin persisnya
  berganti tiap server start) dan hanya memakai default bila
  senjata itu tidak punya skin sama sekali.
- `botPlayer` (bot fallback / lawan Lone Wolf) membangun
  `PlayerInfo` polos (nama BOT, sisanya nol). Hook ke cave mengisi
  avatar/clothes/skill/slots/emote/shows/head/banner/level/rank/
  battle-flag sebelum store akun/nama asli berjalan.

## Isi patch

- 8 set kosmetik: avatar skill aktif katalog `db/avatars`
  (Alok/Chrono/Wukong/A124/K/Skyler/Dimitri/Sverr) + skill innate,
  clothes bundle bernama exchange store (Hiphop Gaze, Iced Glare,
  Toxic-Lime Python, Vampire Malevolence, Silent Scrutiny, Deadly
  Glares, Vampire Mischief, Rapper Overlord; isi persis
  `bundle_rewards.json`, panjang array clothes dipertahankan
  4,4,4,3,4,3,3,4).
- Basis Head `902000326`, Banner `901000300`: `idx%8` mendarat di
  rentang heroic (`901000307`/`902000333` = pasangan heroic S18 di
  `db/rank.js`); semua ID +0..+7 ada di `items.json`.
- Template: Level 60, Rank 19 (Heroic). Emotes
  (Dragon Fist/Evil Dragon/Thunder/LOL) + Shows 17 ID (Evo level 7
  untuk 8 senjata + backpack/vehicle/parachute/skyboard/loot box/
  pin/flight/group anim/music, semua ada di `items.json`) TIDAK lagi
  ditulis sebagai slice header absolut di template statis: slot
  template+136/+200 tidak punya relokasi `R_AARCH64_RELATIVE`
  (terbukti 52.121 relokasi, tidak satu pun di kedua slot; pointer
  clothes `brBotCosmetics` punya), jadi VA cave tidak pernah
  di-rebase loader — crash perangkat 18 Des 2026
  `PlayerJoin -> Writer.U32List` fault addr `0x5960dc` persis VA
  array Shows, pada join bot BR pertama (`sendBRBotJoinsTo`).
  Perbaikan v2.20.0: template Emotes/Shows tetap nil, hook di
  `0x4ebf74` (sesudah `spawnBRBots` menyalin template ke
  `sp+0x1b0`) ke rutin cave `spawn_fill` (`0x596200`) yang mengisi
  slice header dengan alamat ADR (ter-rebase runtime), menjalankan
  instruksi tergeser `ldr x3,[sp,#0x180]`, lalu resume `0x4ebf78`.
- Terintegrasi ke `MatchServerPatches.java` (20 entri baru + PHDR
  `0x586800`; tiga salinan byte-identik).

## Tes (`test_bot_skin.py`, lolos)

- Patch dari `integration-work/final.so` →
  SHA-256 `eced4abec1e74c675e1e5b63f6d96a602f191974ef3e9aa3b200b90477ff62f0`
  (rantai penuh + waiting-island:
  `3605d2b865bf3a41be5ef4df6365e41bed86ce4aa562147806cc34a4469adfd0`),
  idempotent byte-per-byte, diff 398 byte hanya di situs yang
  dideklarasikan, cave training/CS/behavior/plane-drop/spawn-ground
  tidak berubah, flip 1 byte di tiap situs (pra & pasca) ditolak.
  Tes juga membuktikan slot slice template tidak terelokasi, template
  tidak memuat VA cave absolut, dan target ADR `spawn_fill` persis
  array emotes/shows.
- 74 ID kosmetik tertanam semua ada di `items.json` server.
- 147 entri Java diterapkan ke binary asli; semua situs bot-skin
  sama dengan hasil rantai Python (hash rantai penuh Java == skrip).

## Batas jujur

- Belum uji perangkat.
- Level/rank/emote/shows dari template seragam untuk semua bot
  BR/Training/CS (outfit/avatar/skill bervariasi 8 set,
  head/banner bervariasi `idx%8`).
- Skin senjata bot match dipilih dari tabel skin server, tetapi
  payload equip (cmd 121/108) tidak membawa field skin; tampilan
  visual di klien bergantung jalur Shows/PRI yang belum terbukti
  di perangkat. CS manual (`equip_bot` cave) tetap
  `primarySkin=0`; skin CS mengandalkan Shows (Evo M4A1 ada di
  daftar).
- Vehicle skin `908031003` (Monster Truck - Imprinted Trap) masuk
  Shows; `VehicleInitEntry`/`brVehicle` tidak punya field skin,
  jadi belum terbukti skin diterapkan ke kendaraan yang
  dikendarai bot.
