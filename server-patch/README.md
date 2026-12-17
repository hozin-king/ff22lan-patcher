# FF22 LAN — Server Dummy Guild + Dummy Player (overlay)

Overlay untuk server FF22 LAN (`server-unpacked`). Isinya **hanya** file JS
yang diubah/ditambah, dengan struktur direktori yang sama seperti server,
plus `tests/dummy.test.js` (opsional, tidak dibutuhkan runtime) dan README
ini. Sumber asli tidak diubah oleh overlay ini.

## Cara menerapkan

Salin isi `src/` overlay ke root server (menimpa file se-nama), lalu jalankan
server dengan flag:

```sh
cp -r server-patch/src/ <server>/src/     # atau salin per file
FF22_DUMMY=1 node bootstrap.js            # flag harus ada sebelum server start
```

`FF22_DUMMY` menerima `1` (juga `true`/`yes`/`on`). Tanpa flag itu semua
handler kembali ke perilaku asli (stub kosong / daftar asli saja), jadi
overlay aman dipasang permanen dan fitur cukup dinyalakan lewat env.

## Isi dummy

- **4 guild dummy**: Dummy Nusantara, Dummy Booyah Squad, Dummy Jambi Elite,
  Dummy Santai LAN (id `880000001`–`880000004`, level 3–6, honor/race/war
  points berbeda-beda).
- **20 player dummy**: 5 per guild (`DummyRaka`, `DummySinta`, …; id
  `990000001`+, level 45–68, ranking points 2050–3650, statistik musim,
  liked, badge, sebagian elite pass, sebagian online sebagian offline).
- Id dummy berada di ruang cadangan jauh dari id asli (akun asli mulai
  `10000001`, guild asli = unix seconds), jadi tidak mungkin bertabrakan.

## Permukaan yang terisi (bila `FF22_DUMMY=1`)

| Endpoint | Hasil |
|---|---|
| `FuzzySearchClanByName`, `GetRandomClanList` | daftar guild dummy (`CSClanInfoBundleRes`) |
| `GetClanInfoByClanID`, `GetClanInfoByClanName` | info guild dummy (`ClanInfo`) |
| `GetClanMembers` | anggota dummy (captain/vice/member) + pemanggil bila sudah join |
| `RequestJoinClan` | join guild dummy (lihat keamanan di bawah) |
| `Leaderboard` / `MajorGetGlobalLeaderboard` `main_type` 1001–1004 | leaderboard guild (`ClanLeaderboardRes`, guild dummy + guild asli dari akun tersimpan, `self` = guild pemanggil) |
| `Leaderboard` `main_type` 1–6 | player dummy ikut ranking akun asli |
| `GetTopNDailyLeaderboard`, `GetDailyLeaderboardByAccountID` | papan berisi akun asli + dummy (sebelumnya stub kosong) |
| `GetFriend`, `GetFriendIDs`, `GetRecommendedFriend` | player dummy sebagai teman (online/offline) |
| `FuzzySearchAccountByName` | player dummy ikut hasil pencarian (coba cari `dummy`) |
| `GetAccountInfoByAccountID`, `GetPlayerPersonalShow`, `GetPlayerBriefInfo` (+ heroic/battle-tag via `ProfileSocial`) | profil player dummy lengkap, termasuk guild-nya |
| `RemoveFriend` / `RequestAddingFriend` ke dummy | hapus = sembunyikan untuk akun itu; tambah lagi = tampil lagi (auto-accept) |
| Aktivitas berkala (poll sosial HTTP) | dummy memberi 1–3 like per bucket 15 menit, friend request masuk bergiliran, undangan grup/room bergantian (push notifikasi) |
| `GetFriendRequestList` / `ConfirmFriendRequest` / `DeclineFriendRequest` | requester dummy pending tampil; terima = jadi teman, tolak = disembunyikan |
| `SendMatchLikeInfo`, TCP `CHAT/LIKE_MSG` | like ke dummy tercatat (dedupe per match); dummy like balik; like ke pemain asli menambah `liked` penerima |
| `GetClanNews`, `GetClanApplicantListByClanID`, `Approve/DeclineJoinClanApplication`, `InviteToClan`, `ApproveJoinClanInvitation` | berita guild terjadwal, 2–3 applicant bergiliran, approve/invite dummy = duduk sebagai anggota ekstra, terima undangan guild dummy = join |
| `GetMailList` / `ReadMail`, `GetScrollMarquee` | 3 mail dummy harian (tanpa lampiran; status baca/hapus tersimpan di pemanggil) + baris marquee dummy |
| `GetRoomList` (HTTP) + TCP `ROOM/ROOMLIST` | 8 custom room dummy (BR/CS/TDM/Training/Lone Wolf) menyatu dengan room asli, filter `game_modes` |
| TCP `ROOM/JOIN`, `ROOM/ROOMINFO`, `ROOM/INVITE` | masuk room dummy = room termaterialisasi berisi dummy (kepemilikan pindah ke pemain asli pertama agar START bisa); undang dummy ke room-mu = dummy ikut duduk; undang pemain asli = push `RoomInviteNtf` |
| TCP `GROUP/INVITE`, `GROUP/ACCEPT`, `GROUP/JOIN` | undang dummy = dummy menerima masuk grupmu; terima undangan/join dummy = grup dummy (captain+rekan) termaterialisasi dan kamu masuk |

Catatan: `GetClanWeekLeaderboardInfo` tidak diubah karena responsnya
(`CSGetClanWeekLeaderboardInfoRes`) hanya berisi `main_key` +
`next_refresh_time`, tidak ada daftar guild; daftar mingguan diambil klien
lewat `Leaderboard` `main_type=1002`, yang sudah terisi dummy.

Leaderboard guild: klien mendekode `main_type` 1001–1004 sebagai
`ClanLeaderboardRes`, sedangkan router meng-encode dengan `resType` tetap
modul (`AccountLeaderboardRes`). Karena itu handler guild meng-encode
`ClanLeaderboardRes` sendiri dan menulis respons langsung lewat `ctx.res`
(jalur yang sama seperti `MajorLogin`). Hanya aktif bila flag menyala;
tanpa flag perilaku lama persis dipertahankan.

## Keamanan / idempotensi

- **Tanpa tulis DB untuk dummy**: player/guild dummy tidak pernah masuk
  tabel `accounts`, tidak punya token/sesi, tidak bisa login. Mereka dibuat
  ulang sebagai objek segar di lapisan respons setiap request, jadi
  pemanggilan berulang selalu menghasilkan id/nama yang sama tanpa duplikat
  (idempotent), dan mematikan flag membuat mereka hilang tanpa cleanup.
- Satu-satunya state yang disimpan adalah di akun pemanggil sendiri, hanya
  dari aksi eksplisit pengguna:
  - `ff22_dummy_hidden_friends` — daftar dummy yang dihapus dari teman.
  - `ff22_dummy_social` + counter `liked` pemanggil — jadwal aktivitas
    simulasi (bucket like terakhir, friend request pending, undangan
    terakhir, status mail dummy, keputusan applicant, like terkirim).
    Aktivitas dimaterialisasi malas saat pemanggil poll endpoint sosial
    HTTP (tidak ada scheduler; bucket yang terlewat tidak dirapel, jadi
    like tidak bisa difarming dengan offline). Bucket bawaan 15 menit
    (`FF22_DUMMY_PERIOD_MIN`): like tiap bucket, friend request pending
    kedaluwarsa sesudah 4 bucket, undangan tiap 2 bucket bergantian
    grup/room. Requester pending tidak tampil sebagai teman sampai
    diterima/ditolak/kedaluwarsa (jadi teman dummy biasanya 19, bukan 20).
  - Grup/room yang dimasuki dummy adalah record asli di bus (hash
    `groups`/`rooms` + pemetaan anggota), bukan baris DB akun; dummy bisa
    di-kick/ditinggal seperti anggota biasa dan record basi tanpa pemain
    asli direset ke template deterministik saat dimasuki lagi.
  - Join guild dummy menulis field `clan` pemanggil, **hanya** bila ia belum
    berada di guild asli (keanggotaan guild asli tidak pernah ditimpa;
    permintaan join ditolak diam-diam). Join ulang guild yang sama = no-op.
    Keluar lewat `QuitClan` bawaan. Bila flag dimatikan saat masih bergabung
    guild dummy, nama guild tetap tampil dari dokumen akun tetapi anggota
    dummy tidak lagi muncul — keluar dulu sebelum mematikan flag.
- Akun asli selalu menang: hasil pencarian/teman/leaderboard di-dedupe per
  id dan baris asli didahulukan.
- Region dummy mengikuti region pemanggil agar gerbang "satu region" klien
  (tambah teman) lolos, sama seperti handler pencarian asli.

## Batasan jujur

- Dummy tidak punya sesi/presence TCP sendiri: "menerima" undangan
  disimulasikan dengan mendudukkan dummy di record grup/room asli.
  Mereka tampil di `GROUPINFO`/`RoomInfo`, tetapi lapisan match tetap
  tidak bisa memberi mereka handoff pertandingan (tidak ada baris akun)
  — pengisian bot di dalam match adalah domain agen match. Mode pada
  room dummy adalah label daftar + mode yang diteruskan ke `ROOM/START`;
  apakah match server menjalankan tiap mode (BR/TDM/Training dari custom
  room) belum terbukti.
- Applicant yang di-approve tampil sebagai anggota ekstra hanya di
  tampilan pemanggil; profil dummy tetap menunjukkan guild asalnya.
- Chat guild/whisper/grup/room tidak dirutekan (chat global saja, lihat
  di bawah); aktivitas guild terjadwal tampil lewat berita guild,
  applicant, mail, dan marquee.
- Fitur guild lanjutan (clan war, race, sign-in reward per guild dummy)
  tetap stub/perilaku lama.
- Belum diuji di klien game asli; yang terbukti baru di level handler +
  encode/decode protobuf (lihat bukti uji).

## File overlay

Baru:

- `src/handlers/_dummy.js` — roster dummy, flag, builder akun/guild,
  hidden-friends. (Awalan `_` = dilewati loader router, seperti `_shared.js`.)
- `src/handlers/DummySocial.js` — endpoint guild/rekomendasi yang sebelumnya
  stub generik.
- `src/handlers/_dummy_activity.js` — inti simulasi sosial deterministik
  (like/friend request/undangan/berita/applicant/mail/marquee/room dummy).
- `src/tcp/handlers/ZDummySocialTcp.js` — override TCP grup + invite room +
  like-msg (awalan `Z` agar menang load-order dari `GroupOps.js`).
- `tests/dummy.test.js`, `tests/dummy-social.test.js` — tes asap (opsional).

Diubah (diff kecil, semua ter-gate `FF22_DUMMY` kecuali perbaikan field
`clan_basic_info` di `GetPlayerPersonalShow` yang mundur-kompatibel):

- `src/handlers/GetClanInfoByClanName.js`
- `src/handlers/GetClanMembers.js`
- `src/handlers/GetFriend.js`
- `src/handlers/GetFriendIDs.js`
- `src/handlers/FuzzySearchAccountByName.js`
- `src/handlers/GetAccountInfoByAccountID.js`
- `src/handlers/GetPlayerPersonalShow.js`
- `src/handlers/ProfileSocial.js`
- `src/handlers/Leaderboard.js` (terbesar: leaderboard guild + dummy di
  leaderboard player)
- `src/handlers/GetTopNDailyLeaderboard.js`
- `src/handlers/GetDailyLeaderboardByAccountID.js`
- `src/handlers/RemoveFriend.js`
- `src/handlers/RequestAddingFriend.js`
- `src/handlers/GetFriendRequestList.js`, `ConfirmFriendRequest.js`,
  `DeclineFriendRequest.js`, `GetRoomList.js`, `GetScrollMarquee.js`,
  `GetMailList.js`, `ReadMail.js`, `ApproveJoinClanApplication.js`,
  `DeclineJoinClanApplication.js`
- `src/tcp/handlers/RoomList.js`, `RoomJoin.js`, `RoomInfo.js`

## Bukti uji

Dijalankan di salinan rakitan `/tmp` (server asli + overlay, DB SQLite
sementara, ctx mock, tanpa akun asli):

```text
$ node --check <semua file overlay>        # OK, 16 file
$ FF22_DUMMY=1 node tests/dummy.test.js
dummy.test.js: ALL PASS
  players=20 guilds=4 friends=20 board=21 clanBoard=4
```

Tes mencakup: pencarian/daftar/info/anggota guild, join idempotent +
penolakan menimpa guild asli, teman/ID/rekomendasi, hapus-tambah teman
dummy, pencarian player, info/profil player, leaderboard player
(20 dummy + pemanggil), leaderboard guild termasuk byte
`ClanLeaderboardRes` dari handler yang di-decode balik, papan harian,
encode→decode protobuf untuk semua tipe respons yang disentuh, dan
perilaku flag mati (kembali kosong/asli).

```text
$ FF22_DUMMY=1 node tests/dummy-social.test.js
dummy-social.test.js: ALL PASS
  likes=+2/bucket friendReq=990000033 rooms=8 applicants=3 news=6 mails=3
```

Tes sosial mencakup: like berkala idempotent per bucket + tanpa rapel,
friend request bergiliran (terima/tolak/kedaluwarsa), undangan grup/room
bergantian, `SendMatchLikeInfo` dedupe, berita/applicant guild +
approve/invite duduk sebagai anggota, mail dummy baca/hapus, marquee,
daftar room HTTP+TCP (8 room, mode BR/CS/Training/TDM/Lone Wolf, filter
mode), join room dummy (materialisasi + pindah kepemilikan + rejoin
idempotent + undang dummy), grup undang/terima/join dummy, like-msg
dibalas, registrasi router (override grup menang dari `GroupOps`), dan
perilaku flag mati. Seluruh suite overlay (dummy + dummy-social +
dummy-chat + mode) lolos bersama di salinan rakitan yang sama.

Router juga diverifikasi memuat handler baru (447 handler terdaftar;
`FuzzySearchClanByName`, `GetRandomClanList`, `GetClanInfoByClanID`,
`RequestJoinClan`, `GetRecommendedFriend` terdaftar dengan tipe yang benar,
mengalahkan stub generik). ESLint tidak dijalankan: repo server tidak punya
file konfigurasi ESLint.

## Mode Lone Wolf (audit mode 18 Des 2026)

Lone Wolf ternyata sudah terimplementasi penuh di `libmatchserver.so`
(`setupMatch` 0x51bb20: flag LoneWolf `Match+0x422` tepat untuk
`map_id 11 + game_mode 43` FightClub; `advanceLoneWolf`/
`startLoneWolfFight`/`loneWolfSpawn`, env spawn `MATCH_LONEWOLF_A/B`),
tetapi tidak pernah ditawarkan server: katalog `GameOpeningInfo` hanya
BR-Ranked/BR/CS/Training dan `RoomCreateRule` hanya CS. Matchmaker dan
room meneruskan map/mode tanpa whitelist, jadi overlay cukup menambah:

- `src/tcp/handlers/GameOpeningInfo.js` — entri kelima Lone Wolf
  (map 11, mode 43, match_mode 1, `player_count_limit '1'`, poster CS)
  dan keenam CS-Ranked (map 1, mode 15, match_mode 6 — settlement pool
  ranked CS sudah ada di server, hanya belum ditawarkan; sakelar mati
  `FF22_CSRANKED=0`).
- `src/tcp/handlers/RoomCreateRule.js` — aturan buat room Lone Wolf
  casual+league (1v1 default, 2v2 pilihan, group_mode 0).
- `src/tcp/roomsettings.js` + `src/tcp/handlers/RoomStart.js` — ronde
  Fight Club (`room_setting2` bit 6–7 → 9/11/13) kini diteruskan sebagai
  `round_count` untuk mode 43 (sebelumnya terdecode lalu dibuang).

Solo queue/room 1 orang: matchmaker membentuk match sesudah
`MM_TIMEOUT_MS`, sisi lawan diisi bot fallback jalur non-BR bila
`MATCH_CS_BOT=1` (sudah dipasang dex patcher). Sakelar mati:
`FF22_LONEWOLF=0` mengembalikan katalog/aturan asli persis. Belum teruji
di perangkat: rendering kartu menu, nama mode dari CSV klien
(mapConfigId 11043), dan penerimaan scene map 11 oleh klien 1.70 masih
harus dibuktikan di game.

```text
$ node tests/mode.test.js
mode.test.js: ALL PASS
  catalogue=1/1/2 1/1/1 1/15/1 7/23/5 11/43/1 1/15/6 rules=4 lwRules=2
$ FF22_DUMMY=1 node tests/dummy.test.js   # regresi
dummy.test.js: ALL PASS
```

## Chat global dummy (world chat ramai)

Audit: `GetLoginData` mengiklankan `chat_addr=host:10200` (`CHAT_PORT`) dan
`notification_channel=host:10300`, tetapi server asli hanya mendengarkan
10300 dan **tidak punya handler `EProtocol.CHANNEL` (18)** — frame chat
global jatuh "unrouted" dan dibuang, jadi chat global mati bahkan antar
pemain asli. Marquee/notice HTTP (`GetScrollMarquee`, `GetBroadcastList`,
`LoginGetBroadcast`) adalah pengumuman satu arah, bukan chat.

Yang ditambah overlay ini:

- `src/servers/tcp.js` — ikut mendengarkan port chat yang diiklankan
  (10200; `FF22_CHAT_LISTEN=0` mematikan listener tambahan; gagal bind
  tidak menjatuhkan gateway notifikasi).
- `src/tcp/gateway.js` — sesi port chat (`chatSessions`, per soket)
  terpisah dari sesi notifikasi: auth di port chat tidak menendang soket
  notifikasi, tidak menerbitkan presence, dan putusnya tidak mengeluarkan
  pemain dari room/group. Scheduler dummy hanya hidup di proses gateway
  (host), tidak pernah di tier HTTP; deployment multi-gateway:
  `FF22_DUMMY_CHAT_HOST=0` di node non-host.
- `src/tcp/handlers/ChannelChat.js` — `JOIN_CHANNEL` →
  `JOIN_WORLD_CHAN_NTF`, `LEAVE_CHANNEL`, dan `TEXT_MSG` dunia
  (`channel_type=5`) diteruskan sebagai `TEXT_MSG_NTF` (`tcp.TextMsgReq`)
  ke semua pemain asli terhubung (termasuk pengirim sebagai echo; soket
  chat didahulukan, tepat satu salinan per akun). Tipe non-dunia
  (group/clan/whisper/room) sengaja dibuang seperti sebelumnya agar chat
  pribadi tidak bocor ke global. `sender_id`/profil selalu dibangun ulang
  dari sesi terautentikasi — klaim pengirim dari klien tidak dipercaya.
- `src/tcp/_dummyChat.js` — 20 dummy bergiliran chat global bahasa
  Indonesia (ajakan mabar/guild/room, reaksi hasil match, sapaan, umum;
  48 baris ambient). Tanpa sesi/token/DB dummy: pesan dummy adalah
  `TextMsgReq` dari roster statis yang dipancarkan proses host lewat jalur
  push gateway yang sama dengan broadcast room/group. Jadwal
  deterministik per slot waktu (rotasi pembicara per blok 20, offset
  acak-semu di dalam slot): bawaan **1 pesan / 45 detik**
  (`FF22_DUMMY_CHAT_INTERVAL_MS`, dijepit 20–300 detik), hanya bila ada
  pemain asli terhubung, tidak pernah mengejar slot yang terlewat.
  Pembicara dipilih dari rotasi dengan preferensi dummy yang presence
  simulasinya sedang online.
- Balasan: pemain asli yang menyebut nama dummy (penuh atau nama depan,
  mis. "raka") atau kata kunci (mabar/guild/room/booyah/halo/kalah/dll)
  dibalas dummy terkait/kontekstual sesudah jeda 2,5–6 detik, dengan
  cooldown per pengirim (8 detik bila menyebut nama, 20 detik kata kunci)
  dan cooldown global 15 detik untuk kata kunci. Pesan dummy tidak pernah
  memicu balasan (tidak ada rantai). Matikan hanya chat dummy dengan
  `FF22_DUMMY_CHAT=0` (chat antar pemain asli tetap jalan; tanpa
  `FF22_DUMMY=1` dummy chat juga mati).

Batasan jujur chat: belum diuji di klien game asli — yang terbukti adalah
framing/auth/router/broadcast di level server (simulasi soket asli dua
port + decode protobuf). Bila klien ternyata memakai framing chat yang
berbeda dari gateway notifikasi, soket chat akan gagal parse dan chat
global tetap tidak tampil (perilaku lama: port tidak ada yang
mendengarkan); pesan dummy juga tetap dikirim ke soket notifikasi bila
soket chat tidak ada. `send_at` memakai detik unix. Balasan hanya untuk
chat global, bukan whisper/undangan.

Bukti uji chat (salinan rakitan `/tmp`, server asli + overlay):

```text
$ node --check <semua file overlay>          # OK, 28 file
$ FF22_DUMMY=1 node tests/dummy-chat.test.js
dummy-chat.test.js: ALL PASS
  speakers=20/20 categories=guild,room,match,general,greeting,mabar interval=45s recipients=1
$ FF22_DUMMY=1 node tests/dummy.test.js      # regresi roster: ALL PASS
# simulasi soket asli: auth 10300+10200 bersamaan (sesi notifikasi utuh),
# JOIN_WORLD_CHAN_NTF, echo "KasReal: DummyRaka mabar yuk",
# balasan "DummyRaka: yuk KasReal, squad santai aja ya",
# ambient "DummyFajar: yang belum punya guild, ..." -> E2E-SIM PASS
```
