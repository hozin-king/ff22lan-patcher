# Plane/drop follow BR — audit + patch (18 Des 2026)

Permintaan Kas: pesawat mengikuti pemimpin/pengundang, turun mengikuti
pemegang kendali atau permintaan tanda map anggota, berlaku bot
dummy/teammate.

## Temuan audit (disassembly DWARF libmatchserver.so + server Node)

### Jump leader/follow/map marker: tidak ada di match server
- Simbol, DWARF, dan struct `Match`/`session`/`brBot`/`PlayerInfo`
  tidak punya field leader/follow/marker/controller.
- Cmd klien dari `protocol/udp_cmds.txt`: 148 `MAPMARK_CHANGED`,
  395 `TeamParachuteInfo`, 396 `C2S_TransferParachuteLeader`,
  397 `C2S_ParachuteBecomeFree`, 398 `S2C_TransferParachuteLeaderFail`,
  488 `C2S_FollowParachuteLeader`, 489 `S2C_FollowParachuteLeaderFail`.
- Di `routeMatch` hanya 397 yang ditangani (`handleBREject`, eject bila
  physx==3 onboard). 148/395/396/488 tidak ada di switch -> jatuh ke
  `handleUnknown` (handlers.go:427): log cmd+payload lalu dibuang.
  Format payload marker/follow/transfer **belum terbukti** dan tidak
  ditebak. Untuk membukanya: tandai map / tekan follow / transfer
  leader di perangkat, lalu kirim log `handleUnknown` (cmd + payload
  ikut ter-log) untuk di-decode.
- Kapten/pengundang ada di lobby Node (`groups.js`: kapten =
  `members[0]`, `group_id` = account kapten), tetapi
  `matchmaker.js buildPrepareToken` hanya memasukkan `team` ke JWT.
  Match server Go tidak tahu siapa kapten/pengundang; proksi yang
  terbukti ada hanyalah urutan session dalam `Match.players` dan nomor
  team yang sama.

### Plane path: tetap, acak dari data airline
- `startBattleRoyaleLifecycle` (battleroyale.go:303-304): seed acak,
  airline dipilih dari daftar tetap Bermuda (JSON tertanam:
  name/start/end/start_jump/end_jump/end_jump_min/end_jump_max/
  duration) ke `Match.brAirline` +0x430.
- `launchBattleRoyalePlane`: semua manusia physx=3 onboard, posisi =
  pesawat, payload airtransport (seed, durasi, Start, End,
  StartJump/EndJump) dikirim ke klien saat launch. Tidak ada input
  pemain/leader yang mengubah Start/End, dan mengubahnya sesudah
  payload terkirim tidak menggerakkan pesawat di klien. Jadi
  "pesawat mengikuti pemimpin" tidak punya mekanisme yang terbukti
  aman; yang bisa diikuti adalah titik/timing turunnya.
- `stepBattleRoyaleFlight`: eject paksa manusia onboard saat
  elapsed >= Duration x EndJump (clamp). `onBRClientPos`: selama
  onboard posisi dipaksa = posisi pesawat; physx 4/2/1/15 diterima
  dari klien, dekat tanah -> 0.

### Drop bot: mandiri per bot, tanpa tim
- `spawnBRBots`: bot pertama mengisi tim `Match.s` sampai teamSize
  (groupMode 1/2/3 -> 2/3/4), sisanya tim sendiri mulai 15. Jadi bot
  teammate/dummy satu tim dengan manusia memang ada di duo/squad.
- `prepareBRBotsForPlane`: tiap bot physx=3, `jumpFrac` dihitung
  sendiri-sendiri menyebar di [StartJump, EndJump], `dropTarget` dari
  hotspot Bermuda dekat jalur (`pickBRDropTarget`, `brArmedDrop`,
  `spaceBRBotDrop`). Tidak ada pertimbangan tim/leader.
- `stepBRBots` cabang onboard (br_bots.go:1941-1960): posisi bot =
  pesawat; bila `jumpFrac > planeFrac` tetap onboard, selain itu
  physx=4 skydive menuju `dropTarget`. `stepBRBotDrop` hanya memakai
  dropTarget.x/z.

## Yang diimplementasikan: `patch_plane_drop_follow.py`

Cave VA 0x595000 (file offset 0x585000, alokasi 0x800, LOAD R E
filesz/memsz -> 0x585800), sesudah cave training 0x590600, CS
0x592600, behavior 0x594600. Terintegrasi ke `MatchServerPatches.java`
(root + repo; phdr 0x108/0x110 `0050` -> `0058`).

1. **Bot teammate mengikuti pemegang kendali.** Hook `stepBRBots`
   0x4f5898 (perbandingan jumpFrac cabang onboard): cari manusia
   pertama satu tim dengan bot (proksi leader/kendali). Masih onboard
   -> jumpFrac efektif 2.0, bot ditahan di pesawat tidak turun
   sendiri. Sudah turun (eject 397 atau eject paksa) -> dropTarget
   bot = posisi manusia + offset kecil per slot, jumpFrac efektif 0,
   bot turun tick itu juga menuju titik turun pemegang kendali.
   Hanya groupMode>0; bot tim lain dan solo tidak berubah.
2. **Manusia setim mengikuti pemegang kendali.** Hook bl
   `ejectBRPlayer` di `handleBREject` 0x4e4864: bila ejector manusia
   pertama timnya, semua manusia setim yang masih onboard di-eject
   server lewat jalur ForceTeleportFull yang sama dengan eject paksa
   akhir penerbangan. Anggota bukan-pertama yang eject hanya turun
   sendiri (BecomeFree), tidak menyeret tim.

Batas jujur:
- "Pemegang kendali" = manusia pertama tim dalam urutan session,
  bukan kapten/pengundang sebenarnya (tidak sampai ke match server).
  Bila Kas diundang dummy, dummy tidak punya session match sehingga
  Kas manusia pertama = kendali. Bila leader manusia masuk match
  belakangan dari anggota, proksi ini bisa meleset.
- Permintaan tanda map anggota (148) dan transfer/follow eksplisit
  (396/488) belum bisa: payload dibuang server dan formatnya belum
  terbukti. Perlu tangkapan log perangkat (lihat di atas).
- Jalur pesawat tidak berubah (alasan di atas).
- Bot teammate hanya mengisi tim manusia pertama (`Match.s`) dari
  spawn aslinya; party manusia lain tidak dapat bot teammate.
- **Belum uji perangkat.** Verifikasi statis saja (di bawah).

## Verifikasi statis (18 Des 2026)

- Patch dari binary asli (SHA-256 a7c0fd50...e567): hanya phdr
  0x108/0x110, 2 hook, dan cave 0x585000..0x5851a8 yang berubah.
- Idempotent byte-identik pada hasil sendiri; komposisi sesudah
  training/CS/behavior (libmatchserver-final.so,
  libmatchserver-training-cs.so, combined-behavior2.so) lolos +
  idempotent.
- Cave di-disassembly ulang (capstone): 106 instruksi, semua encoding
  sesuai maksud (termasuk fmov 2.0/4.0/6.0, and/scvtf 32-bit).
- Binary korup (hook/cave/phdr diubah 1 byte) ditolak, tidak ada
  output ditulis.
- APK final tidak di-build (sesuai perintah).

Pemakaian: `patch_plane_drop_follow.py <input.so> <output.so>`
(input tidak diubah), `--emit-java` mencetak entri BytePatch.

v2.6.0: leader_eject frame 0xf0, lokal +0x48 (morestack aman).

## Perbaikan "bot langsung turun dari langit" (18 Des 2026)

Akar: bot memang naik pesawat di server (prepare physx=3 pos=pesawat,
step onboard pos mengikuti jalur, eject physx=4 di jumpFrac dari
posisi pesawat, parasut physx=2 pada <=72 m, mendarat physx=0),
tetapi `relayBRBots` (br_bots.go:2628) melewati bot physx==3.
Klien tidak pernah menerima bot selama di pesawat; pertama kali lagi
saat sudah skydive di titik eject, jadi tampak jatuh dari langit.
Manusia physx=3 diteruskan `streamMovement` apa adanya.

Perbaikan di `patch_plane_drop_follow.py` yang sama:

0. NOP cabang skip physx==3 di relay 0x4fa0e4: bot onboard disiarkan
   tiap relay ~42 ms (pos=pesawat, facing=arah pesawat), seperti
   manusia onboard. Bot mati/kendaraan tetap dilewati; throttle
   jarak jauh hanya physx=0, bot udara selalu disiarkan.
   Vel onboard diisi kecepatan pesawat `(end-start)/duration`
   airline di hook bot (semua bot termasuk solo) agar klien
   mengekstrapolasi sepanjang jalur di antara relay; fase
   muat-scene vel nol + pos titik awal dari prepare.
   Eject/drop/parasut/mendarat memakai jalur asli yang sudah benar
   (ForceTeleportFull physx=4 dari pesawat, skydive -26,5 m/s,
   parasut -8,5 m/s pada <=72 m, mendarat physx=0), ditambah follow
   pemegang kendali untuk bot setim di bawah.

Verifikasi: `test_plane_drop.py` (byte situs, idempotent, hanya
phdr+3 hook+cave berubah, simulasi urutan physx terlihat klien
[3,4,2,0] dan eject tepat di jalur); cave 504 byte/126 instruksi
di-disassembly ulang; patch dari binary asli dan upgrade dari
binary terpatch plane-drop lama (cave lama dikenali via SHA-256)
idempotent; binary korup ditolak. `MatchServerPatches.java`
(app-src + repo) diperbarui bedah: entri relay, cave baru, branch
leader baru; diterapkan ke binary asli hasilnya byte-identik dengan
hasil upgrade `integration-work/final.so` lewat patch Python, dan
idempotent pada hasil itu. Catatan: patcher Java pada APK yang
sudah terpatch plane-drop versi lama akan menolak (cave lama tidak
sama dengan original nol maupun cave baru) -- patch dari APK asli;
jalur upgrade hanya ada di patch Python. Belum uji perangkat:
apakah klien menggambar badan physx=3 di dalam pesawat atau hanya
penanda, dan kehalusan ekstrapolasi vel, perlu dilihat di perangkat.
