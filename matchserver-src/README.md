# matchserver-src — rebuild source match server (clean-room)

Tujuan Kas: source match server sendiri yang kompatibel, lengkap semua
mode/sistem, bisa diedit/ditambah — berhenti patch binary terus.

## Penilaian jujur: decompile vs tulis ulang bersih

Fakta binary `libmatchserver.so` (24.221.971 B, PIE arm64, interpreter
`/system/bin/linker64`):

- Go 1.27.0, modul `libmadoka/match-server`, `-trimpath=true`,
  `CGO_ENABLED=0`, `GOOS=android GOARCH=arm64`, tidak di-strip, DWARF utuh
  (.debug_info/.debug_line/.debug_loclists dll), .gopclntab 4,8 MB,
  20.067 simbol, deps: go-redis v9.21.0, protobuf v1.36.11, xxhash, atomic.
- Kode sendiri: **642 fungsi, 475.328 B kode mesin**, 101 berkas sumber
  (daftar lengkap `INVENTORY.md`), termasuk ~4,5 MB data tertanam
  (`main..gobytes.*`: dunia/collider/nav Bermuda, tabel senjata, dll).
  Fungsi terbesar `stepBRBots` 21 KB. DWARF menyebut 996 nama `main.*`
  (termasuk yang ter-inline) vs 520 di symtab.

**Decompile otomatis (goreconstruct/GoReSym/Ghidra): tidak menghasilkan
source yang bisa di-build.** GoReSym/goreconstruct hanya memulihkan
nama fungsi/tipe/berkas — yang di sini sudah utuh dari symtab+DWARF, jadi
nilai tambahnya kecil. Ghidra menghasilkan pseudo-C per fungsi: berguna
sebagai *spesifikasi* per fungsi (konstanta, urutan field, rumus), tapi
hasilnya bukan Go, tidak mengembalikan goroutine/channel/map idiom, dan
642 fungsi pseudo-C tetap harus ditulis ulang manual agar bisa diedit.
Tidak ada tool yang mengubah binary Go arm64 menjadi source Go yang
kompilabel dan setara perilaku. Mengklaim sebaliknya = bohong.

**Jalur yang benar: tulis ulang bersih (clean-room) dengan binary sebagai
spesifikasi.** Keuntungannya besar di sini karena spesifikasinya kaya:
(1) protokol UDP sudah terdokumentasi terverifikasi di
`server-unpacked/protocol/UDP_MATCH_PROTOCOL.md` + enum 649 cmd;
(2) simbol+DWARF memberi nama fungsi/tipe/berkas/baris persis;
(3) string log `cmd=NNN ...` memberi semantik handler;
(4) sisi Node (matchmaker/JWT/settlement) source-nya terbuka penuh.
Per sistem: baca disassembly/DWARF fungsi asli → tulis Go bersih →
verifikasi lawan klien asli di perangkat. Itu tetap kerja besar
(bot BR + nav Bermuda adalah bagian terberat; data dunia 4,5 MB harus
diekstrak/di-rebuild), tapi setiap sistem selesai = permanen bisa diedit,
tidak seperti patch binary yang rapuh tiap rilis.

Estimasi jujur urutan: fondasi protokol+join (scaffold ini) → CS penuh
(paling kecil, tanpa nav) → Training + dummy → BR tanpa bot (zona/loot/
kendaraan) → bot BR + nav (terberat) → Lone Wolf/deathmatch/spectator/
reconnect/chat. Settlement mengikuti format `.result-<id>.json` Node.

## Yang sudah dibangun (scaffold)

- `crypto/` — CRC7 (poly 0x09) + TEA termodifikasi CBC varian QQ
  (header pad, 2 salt, 7 nol). **Belum terverifikasi byte-identik** lawan
  binary/klien: tabel CRC7 asli dibuat saat init (BSS), jadi tidak bisa
  di-diff dari berkas; wajib verifikasi dari paket tangkapan/disassembly
  `crypto.init.0`+`teaEncryptECB` sebelum dipercaya di wire.
- `packet/` — framing UDP persis dokumen: msg_key 0x6C, header 8/12 B,
  reliable seq/order, flags TEA/gzip, ACK cmd=2. Ada tes round-trip.
- `token/` — verifikasi JWT HS256 prepare_token + claims persis
  `buildPrepareToken` Node. Ada tes.
- `message/` — Writer LE, HelloRes, ExtractJWT (scan marker, seperti asli),
  JoinMatchRes cmd=100 (kerangka terverifikasi), replication block
  PRI/GRI/BindPRI, CS GRI, BattleStart cmd=110.
- `cmd/` — enum lengkap 649 cmd + tabel routeMatch 58 pasangan
  cmd→handler hasil ekstraksi mekanis dari switch di 0x510950
  (9 handler lain terjangkau tapi cmd-nya belum terpulihkan; dicatat).
- `match/` — inti Match/Manager/Session, dispatch routeMatch, stub
  handler semua sistem + stepper BR/CS/Training/LoneWolf/Deathmatch,
  `inventory.go` = 642 fungsi asli + 101 berkas asli sebagai daftar kerja.
- `main.go` — UDP :10100, HELLO/ACK/PING/join 439-440, env asli
  (MATCH_JWT_SECRET, MATCH_BOT, MATCH_CS_BOT, MATCH_BR_BOTS, RESULT_DIR…).
- `INVENTORY.md` — inventaris lengkap per sistem.

Belum: PlayerJoin cmd=101 builder penuh, reliabilitas retransmit Writer,
semua logika mode, bot, data dunia, bus/Redis fleet, settlement writer.
Scaffold ini **belum bisa menggantikan binary di APK** — klien akan
berhenti di loading sampai cmd=101/130/110+PRI/GRI lengkap dan CRC/TEA
terverifikasi.

## Build

Toolchain: Go 1.27.5 di `~/workspace/tools/go1.27.5/bin/go`
(SHA-256 tarball cocok dengan go.dev; binary asli Go 1.27.0).

```sh
export PATH=~/workspace/tools/go1.27.5/bin:$PATH
go vet ./... && go test ./...
go build -o /tmp/matchserver .                                   # linux/amd64 tes
GOOS=linux   GOARCH=arm64 CGO_ENABLED=0 go build -o /tmp/matchserver-arm64 .
GOOS=android GOARCH=arm64 CGO_ENABLED=0 go build -o /tmp/libmatchserver.so .
```

Hasil android = PIE executable arm64 seperti asli (nama .so hanya konvensi
kemasan APK; dijalankan sebagai proses terpisah oleh ServerBootstrap).

## Langkah berikutnya (berurutan)

1. Verifikasi CRC7+TEA byte-identik: tangkap paket klien asli / disassembly
   `crypto.init.0`, `teaEncryptECB`, `packet.Decode/Encode`; kunci dengan
   vektor tes dari paket nyata.
2. Pulihkan sisa pasangan cmd routeMatch + tipe DWARF `Match`/`session`/
   `Player` (field+offset) sebagai cetak biru struct.
3. PlayerJoin 101 + JoinMatchFinished 130 + BattleStart + BindPRI/PRI/GRI
   sampai klien masuk match Training kosong dengan server rebuild.
4. CS penuh (fase/shop/round/bot fill) — mode pertama yang utuh.
5. Training dummy session (fitur baru yang memang diminta Kas).
6. BR bertahap; ekstrak data dunia/collider/nav dari gobytes.
7. Settlement, spectator, reconnect, chat, Lone Wolf, deathmatch, bus.
