# Waiting-island patch (18 Des 2026)

Gejala Kas: waiting island BR tidak ada player, countdown `00:30`
tidak jalan, `ALIVE 0`.

## Akar (terbukti statis dari disassembly `libmatchserver.so`)

1. **HELLO cmd=5 membuat match fallback non-BR sebelum join.**
   `handleHello` (VA `0x5113b0`) selalu mengirim S2C_Hello_Res, lalu
   khusus cmd=5 pada session tanpa match ia memanggil
   `resolvePlayer(nil, nil)` — player fallback aid `10000001` dengan
   mid/map/game/match/group semua 0 — membuat + mendaftarkan Match,
   `setupMatch` (session masuk roster), dan `startMatchLoop`.
   Karena `game_mode=0`, flag BR mati: tidak ada admit burst
   (cmd 100/101/130), tidak ada bot BR, tidak ada lifecycle waiting,
   tidak ada cmd 150 countdown, tidak ada BRGRI. Klien tetap
   menampilkan waiting island dari suss, jadi gejalanya persis:
   kosong, `00:30` diam, `ALIVE 0`. Lebih buruk: cmd=440 valid
   sesudahnya pada session yang sama diantrekan `dispatch` ke mailbox
   match fallback itu, player session ditimpa token BR, lalu
   `canAdmit` membandingkan session dengan host-nya sendiri sehingga
   pemain bisa ter-admit kembali ke match non-BR yang sama — burst
   sebagian mungkin tampil, tetapi countdown/alive/plane tetap macet
   karena flag Match tidak pernah di-setup ulang sebagai BR.

   Perbaikan: hook di VA `0x51156c` ke cave. Solo-resume hanya jalan
   bila session sudah membawa player valid (`aid != 0`, `mid != 0`,
   `game_mode != 0`); selain itu handler kembali sesudah HelloRes dan
   menunggu cmd=440, yang kemudian admit normal
   (`admitFirst -> setupMatch BR -> startBattleRoyaleLifecycle`).
   Reconnect sah yang sudah punya match tidak berubah (jalur itu
   sudah kembali sebelum hook); reconnect dengan player valid tetapi
   match hilang tetap solo-resume seperti sebelumnya.

2. **BRGRI alive tidak pernah dikirim selama waiting.**
   `Match.stream` (VA `0x51dfb0`) mengirim PRI lalu `return` sebelum
   BRGRI bila `brPhase == 0` (`cbz` di VA `0x51e2d8`);
   `broadcastBRGRI` juga mengecualikan waiting dan hanya mengirim ke
   host. Jadi `ALIVE` tetap 0 sepanjang waiting island bahkan pada
   match sehat. `cbz` itu di-NOP: stream berkala kini menghitung
   roster+bot yang hidup dan `sendVarAll` BRGRI (cmd 901) juga pada
   `brPhase=0`. Fase lain tidak berubah.

3. **Log eksplisit waiting-island** (cave, raw `write(2)` — tujuan
   sama dengan stderr logger Go, tanpa ABI/interface/GC Go):
   - `waiting-island HELLO cmd=5 guard aid=.. mid=.. map=.. game=..
     match=.. group=.. phase=waiting-join
     action=hello-only-wait-cmd440`
   - `waiting-island join kind=first|later aid=.. mid=.. map=..
     game=.. match=.. group=.. team=.. slot=.. roster=.. bots=..
     alive=.. phase=.. brPhase=..` (admitFirst sesudah setupMatch,
     admitLater sesudah addPlayer; hanya mode BR)
   - `waiting-island countdown sec=.. remaining_ms=.. phase=..
     brPhase=.. roster=.. bots=.. alive=..` sekali per detik tampil
     (dedupe bawaan timer).

   Sisi Node (`server-patch/`): `normalizeMode` kini men-default
   `match_mode` kosong menjadi 1 di satu choke point (sebelumnya suss
   1 melawan token 0), dan setiap handoff BR matchmaker/custom-room
   mencatat satu baris `[waiting-island] handoff/room-handoff
   phase=waiting-join ... countdownSec=30 alive=pending-join` tanpa
   token/secret, bisa di-join ke log match server lewat match+uid.

## Cave & rantai

- Tahap sesudah bot-skin. Cave file `0x586800` (VA `0x596800`),
  `0x800` byte; LOAD R E filesz/memsz `0x586800 -> 0x587000`.
  Gap sampai LOAD berikutnya (file `0x590000`) nol di binary asli dan
  semua tahap sebelumnya.
- Situs: hook HELLO `0x51156c`, hook join `0x51ad8c`/`0x51c2fc`,
  hook countdown `0x4e84a0`, NOP GRI `0x51e2d8`, cave, PHDR.
- Cave portal/CS/training/plane/spawn/bot-skin tidak disentuh;
  idempoten, campuran/korup ditolak tanpa menulis.
- `integration-work/final.so` tetap pra-bot-skin (konvensi tes
  bot-skin); tahap ini hidup di script + `MatchServerPatches.java`
  (3 salinan byte-identik, entri PHDR diperbarui ke `0x587000`).

## Tes

```text
$ python3 waiting-island-patch/test_waiting_island.py
$ FF22_DUMMY=1 node tests/waiting-island.test.js   # di rakitan server+overlay
```

## Batas kejujuran

Akar di atas terbukti dari disassembly + tes statis/rakitan, **belum
terbukti di perangkat**: belum ada full log perangkat yang menunjukkan
urutan cmd 5 sebelum cmd 440 pada kejadian Kas, dan penerimaan
BRGRI selama waiting oleh klien belum teruji. Uji perangkat yang
menentukan: masuk BR, pastikan log menunjukkan guard/join/countdown
di atas, player+bot tampil, countdown berjalan, ALIVE = roster+bot,
lalu plane/BattleStart sesudah 30 detik. Regresi yang harus ikut
dicek: CS, Training (termasuk portal), custom room BR/CS, reconnect
mid-match.
