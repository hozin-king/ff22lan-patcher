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

- **4 guild dummy**: Garuda Nusantara, Booyah Squad ID, Jambi Elite,
  Santuy Squad LAN (id `880000001`–`880000004`, level 3–6, honor/race/war
  points berbeda-beda).
- **20 player dummy**: 5 per guild (`RakaPratama`, `SintaAulia`, …; id
  `990000001`+, level 45–68, ranking points 2050–3650, statistik musim,
  liked, badge, sebagian elite pass, sebagian online sebagian offline).
- **Kosmetik bot (bot-skin)**: tiap dummy memakai avatar skill aktif/
  pasif katalog `db/avatars` berbeda, outfit bundle bernama exchange
  store (isi persis `bundle_rewards.json`), headpic/banner heroic
  `db/rank.js`, 4 emote, shows lengkap (Evo lv7/named weapon skin,
  backpack, vehicle skin `908031003`, parachute, skyboard, loot box,
  pin, flight, group anim, music), skill slot 0 innate + 3 pasif
  (avatar sumbernya dimiliki di backpack agar tidak dibuang
  normalisasi), pet + pet skin, exp sesuai kurva `db/level.js`,
  rank/CS rank dari tier poin. Semua ID terverifikasi ada di
  `config/items.json` (`tests/bot-skin.test.js`). Bot match
  (BR/CS/Training/Lone Wolf) ditangani patch binary
  `bot-skin-patch/`; vehicle skin belum terbukti diterapkan ke
  kendaraan yang dikendarai (tidak ada field skin di
  `VehicleInitEntry`/`brVehicle`).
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
| `Leaderboard` `main_type` 0–14 | 20 player dummy + akun asli berdampingan di semua papan (BR ranked skor/kill/win, casual kill/win dari match settle, badge, CS kill/win/skor 11–13 dengan statistik CS asli, periodik 14); akun pemanggil selalu ada di `items` pada posisi jujurnya walau di bawah semua dummy (#21) dan di luar halaman pertama, dokumen pemanggil segar menang atas salinan DB basi (update sesudah settlement), tanpa duplikat |
| `GetTopNDailyLeaderboard`, `GetDailyLeaderboardByAccountID` | papan harian nyata: skor akun asli dari match yang settle hari ini (net rank points + kill/win), dummy berstatistik harian deterministik per hari; pemanggil selalu tampil, `self` bisa akun lain yang diminta |
| `GetFriend`, `GetFriendIDs`, `GetRecommendedFriend` | player dummy sebagai teman (online/offline) |
| `FuzzySearchAccountByName` | player dummy ikut hasil pencarian (coba cari `dummy`) |
| `GetAccountInfoByAccountID`, `GetPlayerPersonalShow`, `GetPlayerBriefInfo` (+ heroic/battle-tag via `ProfileSocial`) | profil player dummy lengkap, termasuk guild-nya |
| `RemoveFriend` / `RequestAddingFriend` ke dummy | hapus = sembunyikan untuk akun itu; tambah lagi = tampil lagi (auto-accept) |
| Aktivitas berkala (poll sosial HTTP) | dummy memberi 1–3 like per bucket 15 menit, friend request masuk bergiliran, undangan grup/room bergantian (push notifikasi) |
| `GetFriendRequestList` / `ConfirmFriendRequest` / `DeclineFriendRequest` | requester dummy pending tampil; terima = jadi teman, tolak = disembunyikan |
| `SendMatchLikeInfo`, TCP `CHAT/LIKE_MSG` | like ke dummy tercatat (dedupe per match); dummy like balik; like ke pemain asli menambah `liked` penerima |
| `GetClanNews`, `GetClanApplicantListByClanID`, `Approve/DeclineJoinClanApplication`, `InviteToClan`, `ApproveJoinClanInvitation` | berita guild terjadwal, 2–3 applicant bergiliran, approve/invite dummy = duduk sebagai anggota ekstra, terima undangan guild dummy = join |
| `GetMailList` / `ReadMail`, `GetScrollMarquee` | 3 mail dummy harian (tanpa lampiran; status baca/hapus tersimpan di pemanggil) + baris marquee dummy |
| `GetRoomList` (HTTP) + TCP `ROOM/ROOMLIST` | 16 custom room dummy per tab — Casual (BR/CS/TDM/Training/Lone Wolf, `room_type=1`), League (`2`), Pet Mania (`7`, map8/mode37), Pet Rumble (`9`, map12/mode44) — menyatu dengan room asli; filter `room_type`/`room_tab_type`/`game_modes` dihormati (dulu `room_type=0` = tidak masuk tab mana pun, tab Casual kosong) |
| TCP `ROOM/JOIN`, `ROOM/SPECTATE`, `GROUP/JOINROOM`, `GROUP/SPECTATEROOM`, `ROOM/ROOMINFO`, `ROOM/INVITE` | Bergabung/Spectate dari semua jalur (dulu SPECTATE/JOINROOM/SPECTATEROOM tidak ada handler = tombol mati): masuk room dummy = termaterialisasi berisi dummy + penonton dummy, kepemilikan pindah ke pemain asli pertama, spectator room INGAME langsung di-handoff ke match berjalan, pindah room meninggalkan room lama, masuk ulang idempoten; undang dummy ke room-mu = dummy ikut duduk; undang pemain asli = push `RoomInviteNtf` |
| TCP `ROOM/CREATE`, `ROOM/START`, `ROOM/CREATE_RULE` | buat room saat masih di room lain tidak lagi gagal; room baru selalu punya tab (`room_type` default Casual) + kursi spectator (default rule 2); START oleh pemain asli di room owner dummy bisa (ambil alih kepemilikan), handoff suss ke member + spectator asli; rule buat room: CS/Lone Wolf/BR/TDM/Training × Casual/League (`FF22_ROOM_MODES=0` mematikan BR/TDM/Training) |
| Matchmaking semua mode (`MATCHMAKING/START`, `GROUPSTART`, `GROUP/START`) | retry START tidak menggeser `joinedAt` (timeout solo tidak tertunda selamanya); alamat match di suss = alamat yang sudah dijangkau klien (`ctx.localAddress` pada build embedded), bukan tebakan env/probe UDP; presence kedaluwarsa / akun tak ada di repo tidak lagi menggugurkan handoff; kegagalan token/push sesudah claim mengantrekan ulang pemain (backoff ±1 dtk), bukan menghilangkannya; rekan dummy tidak diantrekan (bot mengisi kursinya); **Training (map 7/mode 23/match_mode 5) masuk instan** — match terbentuk pada tick berikutnya sesudah seluruh party terantre (tidak menunggu `MM_MIN_PLAYERS=2`/`MM_TIMEOUT_MS=10 dtk`, `avg_wait_time_sec=1`), dan triple mode dinormalisasi di semua jalur (solo `map_ids` kosong / record grup basi BR→Training yang masih `map_ids=[1]`/`match_mode=1` diperbaiki jadi 7/23/5 di antrean, `START_NTF`, suss, dan token; custom room Training tetap `match_mode=3`; `group_mode` eksplisit mis. duo 1 dihormati suss+token) |
| Chat global tab Rekrut + tombol Rekrut | kapten dummy posting rekrut berkala (pesan dunia ber-`group_id` kapten, bisa di-join) termasuk backlog saat chat dibuka; posting rekrut pemain asli diteruskan utuh (`group_id`/`extra_info`/`msg_type` tidak lagi dibuang) dan dummy menjawab dengan bergabung ke grup perekrut dalam keadaan ready |
| TCP `GROUP/INVITE`, `GROUP/ACCEPT`, `GROUP/JOIN` | undang dummy = dummy menerima masuk grupmu **dalam keadaan ready**; terima undangan/join dummy = grup dummy (captain+rekan) termaterialisasi dan kamu masuk |
| TCP `GROUP/READY`, `GROUP/START`, `MATCHMAKING/GROUPSTART` | dummy selalu ready (termasuk menyembuhkan record lama yang belum ready); di grup kapten dummy, semua pemain asli ready = matchmaking mulai otomatis, un-ready = batal antre |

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
- `src/tcp/handlers/ZDummySocialTcp.js` — override TCP grup (invite/accept/
  join/ready/start) + matchmaking group-start + invite room + like-msg
  (awalan `Z` agar menang load-order dari `GroupOps.js`/
  `MatchmakingGroupStart.js`; handler aslinya tetap didelegasikan).
- `tests/dummy.test.js`, `tests/dummy-social.test.js`,
  `tests/dummy-lobby.test.js` — tes asap (opsional).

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

## Invite lobby: tombol siap/ready dummy (18 Des 2026)

Akar masalah: `groups.accept()` server asli mendudukkan setiap joiner
dengan `ready=false` — benar untuk pemain asli yang lalu menekan READY,
tetapi dummy tidak punya klien, jadi dummy yang diundang ke grupmu
selamanya belum siap dan tombol mulai kapten tidak pernah aktif.
Sebaliknya, sesudah menerima undangan kapten dummy, pemain asli bisa
ready tetapi tidak ada yang menekan START, jadi match tidak pernah mulai.

Perbaikan di `ZDummySocialTcp.js` (semua ter-gate `FF22_DUMMY`, handler
asli tetap didelegasikan untuk pemain asli/flag mati):

- Undang dummy (`GROUP/INVITE`): dummy duduk langsung `ready=true`
  sebelum `JOIN_NTF` pertama; undang ulang menyembuhkan record dummy
  lama yang masih belum ready. Mengundang saat mode lobby SOLO/DUAL
  memperbesar `group_mode` secukupnya (dulu ditolak `REACHMAXMEMBER`).
- Terima undangan/join dummy (`GROUP/ACCEPT`/`JOIN`): kapten+rekan dummy
  ready, pemain asli menekan READY sendiri; begitu semua pemain asli
  ready, matchmaking mulai otomatis (antre party pemain asli saja,
  `GROUP START_NTF` + `MATCHMAKING START_NTF`; jeda
  `FF22_DUMMY_START_DELAY_MS`, bawaan 800 ms). Un-ready membatalkan antre.
- `GROUP/READY`/`START` dan `MATCHMAKING/GROUPSTART` dengan rekan dummy:
  ready dummy disembuhkan dulu, `group_mode` basi (SOLO padahal ada rekan)
  dikoreksi, START berulang saat sudah antre tidak mengulang antre, dan
  state matchmaking basi (antrean kosong) tidak mengunci ready/start.
- Undang dummy ke custom room (`ROOM/INVITE`): dummy duduk ready di kursi
  bebas terendah tim yang lebih kosong (dulu indeks kursi = jumlah
  anggota, bisa tabrakan sesudah switch-seat/leave); undang ulang
  menyembuhkan dummy room yang belum ready.

Dummy tetap tidak mendapat handoff match (tidak ada baris akun); kursi
mereka di dalam match diisi bot match server, sama seperti sebelumnya.
Belum diuji di perangkat: yang terbukti level handler + antrean
matchmaker + push notifikasi di salinan rakitan.

```text
$ FF22_DUMMY=1 node tests/dummy-lobby.test.js
dummy-lobby.test.js: ALL PASS
  invite-ready=1 solo-grow=1 host-start=1 accept-ready-autostart=1 unready-cancel=1 join-autostart=1 groupstart-heal=1 room-ready-seat=1 flag-off=1
# seluruh suite overlay (8 file tes) lolos bersama di salinan rakitan yang sama
```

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
# JOIN_WORLD_CHAN_NTF, echo "KasReal: RakaPratama mabar yuk",
# balasan "RakaPratama: yuk KasReal, squad santai aja ya",
# ambient "FajarRamadhan: yang belum punya guild, ..." -> E2E-SIM PASS
```

## Kode redeem lokal DIAMOND3LV47 (Diamond III + Level 47)

Satu kode redeem lokal baru: **`DIAMOND3LV47`** menaikkan akun ke minimal
rank BR **Diamond III** dan **Level 47**. Tampil di portal redeem
(tab "Diamond 3 + Lv.47" di `/events/diamond3lv47`, juga disebut di halaman
`/events/redeem`; kode yang sama diterima endpoint generik
`POST /events/redeem`). Berbeda dari V-Badge/Unlock-All, kode ini **tidak**
auto-redeem saat login (`FF22_AUTO_REDEEM` tidak berlaku) — harus dimasukkan
manual di portal.

Mapping (dari server asli, bukan karangan):

- Diamond III = `rank` 17, `ranking_points` 2900–3049
  (`src/db/rank.js` `BR_RANK_TIERS`; rank yang tampil diturunkan dari
  `ranking_points` oleh `normalizeAccountRank`/`GetLoginData`). Redeem
  menaikkan `ranking_points` ke lantai 2900 bila di bawahnya, lalu
  menyelaraskan `rank`, `max_rank`, `max_ranking_points`.
- Level 47 = `exp` minimal 215368 (`src/db/level.js` `LEVEL_MIN_EXP`,
  kurva Config/LevelExp klien 1.70.0). Karena `ensureProgressiveLevel`
  menghitung ulang `level` dari `exp` tiap login, redeem menaikkan `exp`
  ke lantai itu dan menurunkan `level` darinya — mengeset `level` saja
  akan ter-undo. Tidak ada hadiah level-up/rank-up tambahan.
- Musim rank digulirkan dulu (`ensureAccountRankSeason`) sebelum menaikkan,
  agar soft-reset musim baru tidak menghapus hasil redeem di login berikut.

Idempotent & tidak pernah menurunkan: kedua target adalah lantai
(semantik max). Redeem kedua = sukses tanpa perubahan (`changed:false`,
mail hanya sekali); akun yang sudah lebih tinggi (mis. Heroic/Lv.60)
tetap. Bila soft-reset musim berikutnya menurunkan rank, redeem sekali
lagi mengembalikan lantainya.

Sinkron profile/lan.db: redeem menulis lewat `player.save()` ke
`accounts.state` JSON di lan.db (kolom `level` ikut tersinkron).
Snapshot LAN (`src/lan/profiles.js` `currentSnapshot`) meng-hash state;
hash yang berubah menaikkan `lan_profiles.revision` pada `/lan/sync`
berikutnya sehingga ponsel mengambil state baru, dan `admit()` menolak
snapshot ponsel basi yang akan menimpa perubahan host yang belum diambil
(conflict) — hasil redeem tidak bisa di-rollback sync lama.

File: `src/events/index.js` (`redeemDiamond3Lv47Code`/`applyDiamond3Lv47`,
routing di `redeemAnyCode`), `src/routes/eventsWeb.js` (overlay baru:
tab + `POST /events/diamond3lv47`), `tests/redeem-diamond3lv47.test.js`.

Bukti uji (salinan rakitan server asli + overlay, DB SQLite sementara):

```text
$ node --check src/events/index.js src/routes/eventsWeb.js tests/redeem-diamond3lv47.test.js  # OK
$ node tests/redeem-diamond3lv47.test.js
redeem-diamond3lv47.test.js: ALL PASS
  code=DIAMOND3LV47 rank=17(Diamond III,2900RP) level=47(exp=215368) idempotent=1 never-lower=1 lan-sync=conflict+rev6 portal=1
$ node tests/mode.test.js   # regresi: ALL PASS
```

Tes mencakup mapping, persistensi state JSON + kolom level, kode salah
ditolak, redeem kedua idempotent (mail tepat satu), akun lebih tinggi
tidak turun, snapshot ponsel basi conflict, revision naik tepat sekali,
dan portal (tab/kode tampil + POST idempotent). Belum diuji di perangkat:
tampilan rank/level di lobby klien 1.70 sesudah redeem + re-login.

## CS Ranked "season telah berakhir" (18 Des 2026)

Akar masalah: endpoint ladder CS yang dipanggil klien dari
`UIModelCSLadderMatch` (`InitPlayerCSRankingInfo` 0x130,
`GetPlayerCSRankingInfo` 0x131, `GetCurOrRecentCSRankingConfig` 0x133,
`GetPlayerCSRankingInfoByAccountID` 0x135) tidak punya modul handler,
sehingga stub generik menjawab `{}` = `season_info.end_time 0` (season
berakhir di epoch). `cs_ranking_res` statis di login desc (id 1, tanggal
tetap 2024..2029, awards `[{rank:1}]`, tanpa `starting_ranking_point`)
juga tidak selaras dengan season BR yang bergulir bulanan.

Perbaikan overlay: `src/handlers/_csrank.js` (season CS ikut jam season
bulanan `db/rank.js resolveRankSeason`, Des 2026 = Season 7, jendela
selalu mencakup sekarang; state rank pemain diturunkan dari pool
`ranking_points` yang sudah dikredit settlement `match_mode 6` dan
dicerminkan ke `cs_rank`/`cs_ranking_points`/`cs_max_rank`),
`src/handlers/CSRanked.js` (5 endpoint termasuk
`GetPlayerCSRankingSeasonStats`), dan `src/handlers/LoginGetDesc.js`
(menimpa `cs_ranking_res` dengan season bergulir yang sama, seperti
`ranking_res`). Field mengikuti proto (`CSRankingSeasonInfoDesc`,
`CSPlayerCSRankingInfoRes`); `last_season_info` sengaja dihilangkan
(preseden crash popup season lalu), star/protect dilaporkan 0 karena
tidak ada ambang terbukti di server.

```text
$ node tests/cs-ranked.test.js
cs-ranked.test.js: ALL PASS
  season=7 "Season 7" window=2026-12-01..2026-12-31 rank=7 points=1650
```

Belum diuji di perangkat: tampilan kartu CS-Ranked dan panel season di
klien 1.70 sesudah login ulang.

## Evo Gun (weapon skin upgrade)

Akar masalah terbukti ada dua. (1) Tiga endpoint Evo Gun tidak punya
handler sama sekali dan jatuh ke stub generik `{}`:
`GetWeaponSkinOpenTime` (317, tidak ada set yang terbuka),
`GetWeaponSkinUpgrade` (318, tidak ada desc level/biaya; endpoint ini
bahkan tidak ada di `endpoint_map.json`, hanya `cmd_map.json`), dan
`UpgradeWeaponSkin` (319, `next_weapon_skin` selalu 0). (2) Filter
unlock-all di `GetBackpack` membuang item dengan `(id % 100000) > 32000`,
dan semua Evo Gun ber-sub-id 92401–94517 — unlock-all tidak pernah
memberi Evo Gun. Beli dari store (Lv.1) sebenarnya sudah persist, dan
equip lewat `ChooseShow`/`shows` sudah generik; yang mati adalah
pembuka UI upgrader + upgrade + grant unlock-all.

Mapping dari data lokal 1.70, bukan karangan: `protocol/WeaponSkin.csv`
menamai rantainya (907192401–407 `T_24_O_AK47_DRAGON`, 907192501–507
SCAR set 25, 907192601–607 MP40 Cobra set 26, 907192701–707 M1014,
907192801–807 XM8, 907192901–907 FAMAS lv1–lv7, 907193001–007 UMP,
907193101–107 M4A1), jadi id Evo = `907<variant>9<set><level 01–08/11–17>`
dan upgrade = id+1 dalam rantai yang sama. `config/items.json` memuat
semua id itu (set 24–42 dan 45, variant 0/1/2); rantai diturunkan dari
items.json saat runtime (`src/handlers/_evo.js`), bukan hard-code.
Store menjual Lv.1 (907292401/501/601, 907192701 @1299 gems).

Biaya: tabel token/biaya upgrade per-gun TIDAK ada di server (tidak ada
config WeaponSkinUpgrade; token khusus tiap gun tidak terdata), jadi
upgrade memakai material terbukti satu-satunya, Evolution Stone
`808000001`, sebanyak 1 per level — gratis untuk akun
`all_items_unlocked`. `reward_item` per level juga tidak terdata, jadi 0.
Upgrade mengonsumsi skin level sekarang + batu, memberi level berikut,
menggeser equip (`shows`/`slots`/`loadouts`) ke level baru, dan
idempotent terhadap retry (request ulang menemukan skin lama sudah
terkonsumsi + level baru sudah dimiliki, mengembalikan `next` yang sama
tanpa konsumsi lagi). Persistensi mengikuti pola Purchase: lock
per-akun, reload repo di dalam lock, `repo.save()` ke `accounts.state`
JSON lan.db, push delta inventaris + `player.updated` — hash snapshot
LAN ikut berubah sehingga sync ponsel basi conflict, bukan rollback.

File: `src/handlers/_evo.js` (inti rantai/upgrade), `src/handlers/EvoGun.js`
(3 endpoint), `src/handlers/GetBackpack.js` (salinan asli + pengecualian
filter untuk Evo), `tests/evo-gun.test.js`.

Bukti uji (salinan rakitan server asli + overlay, DB SQLite sementara):

```text
$ node --check src/handlers/_evo.js src/handlers/EvoGun.js src/handlers/GetBackpack.js tests/evo-gun.test.js  # OK
$ node tests/evo-gun.test.js
evo-gun.test.js: ALL PASS
  sets=24,25,26,27,28,29,30,31,33,35,36,37,38,39,40,41,42,45 ak=907192401->407 mp40=907292601->603 stone=808000001x1 unlockAllBp=evo-ok
$ node tests/mode.test.js               # regresi: ALL PASS
$ node tests/redeem-diamond3lv47.test.js # regresi: ALL PASS
```

Tes mencakup derivasi rantai, open-time semua set, desc + biaya,
upgrade MP40 Lv.1→2→3 dengan konsumsi batu + skin lama, retry
idempotent, penolakan tidak-punya/level-maks/batu-habis, equip
mengikuti level, unlock-all (backpack memuat Evo + upgrade gratis +
retry no-op), persistensi state JSON, dan round-trip protobuf ketiga
respons. Belum diuji di perangkat: apakah klien 1.70 menerima
`weapon_set` = nomor set (24–45) sebagai set terbuka, apakah UI
upgrader memakai biaya dari desc server atau token lokal klien, dan
tampilan koleksi Evo sesudah unlock-all (semua level tampil).

## Skill karakter aktif/pasif + pet (18 Des 2026)

Akar masalah: loadout skill tidak konsisten antara profil, lobby, dan
token match. `GetBackpack` menyalin avatar/skin/clothes dari profil
terpilih tetapi tidak menyalin `equiped_skills`, sehingga
`selected_items.slots` tetap nol atau milik karakter sebelumnya sesudah
login/unlock-all. `EquipSkill` bawaan juga menerima skill `0`, pasif,
tidak dimiliki, atau duplikat di slot mana pun; slot 0 bisa kehilangan
skill aktif karakter. Token match lalu membawa daftar skill tidak kosong
yang tidak memuat skill aktif, dan matchserver Go menolak cmd 244
(`handleUseActiveSkill`) diam-diam lewat gate kepemilikan skill. Routing
matchserver sendiri terbukti utuh dari disassembly `final.so`: cmd 244
ke `handleUseActiveSkill`, cmd 245 ke `handleStopActiveSkill`, broadcast
state cmd 246; 107 `BytePatch` yang ada tidak ada yang jatuh di fungsi
skill, jadi tidak ada patch biner baru.

Perbaikan overlay: helper bersama `src/handlers/_skillLoadout.js`
menormalkan profil/slot/pet di semua titik masuk. Slot 0 selalu skill
katalog karakter terpilih, slot pasif 1–3 hanya skill katalog yang
dimiliki dan tidak duplikat, pasangan awakened tetap sinkron,
`selected_items.slots[0..3]` dibangun ulang dari profil terpilih
(indeks koleksi >=4 dipertahankan), dan skill starter Eva/Adam (ID
avatar) tidak lagi dikirim sebagai skill match. Handler baru/diperbaiki:
`EquipSkill`, `UnlockSkillSlot`, `GetSkills` (semua skill dimiliki,
bukan hanya yang terpasang), `GetProfiles`, `SelectProfile`,
`UnlockProfile`, `LoginGetProfile`, `ChooseSlots`, `GetBackpack`,
`GetPlayerPersonalShow`, serta unlock-all di `src/events/index.js`.
Token `buildPrepareToken` untuk BR/BR-Ranked/CS/CS-Ranked/Training/
TDM/Lone Wolf/custom room sekarang selalu membawa `show.skills` dan
`show.slots` yang sama. Snapshot antrean matchmaker dan record member
group/room menyimpan profil terpilih + pet, sehingga fallback repo-miss
tidak lagi membuang loadout.

Pet: state persisten disatukan di `pet_state` dan dicerminkan ke
`selected_pet_id` + `account.pet`. `GetPetList`, `SelectPet`,
`RenamePet`, `SelectPetSkill`, dan `SelectPetSkin` sekarang menyimpan
pilihan pet/nama/skill/skin; `LoginGetProfile.pet_info` dan
`GroupMemberInfo.pet_info` membaca pet terpilih yang sama. ID skill pet
tidak dikarang: server hanya menyimpan ID yang dipilih klien. Token
match ikut membawa `pet_id`/`pet_skin_id`/`pet_skill_id` dan record pet,
tetapi matchserver Go saat ini belum membaca field pet tersebut, jadi
efek skill pet di dalam match belum terbukti dan tidak diklaim bekerja.

Pet tidak muncul di lobby (perbaikan lanjutan 18 Des 2026): empat akar
ditemukan dan diperbaiki di overlay. (1) Bentuk wire `PetInfo` ganda —
proto hasil ekstrak memuat `tcp.PetInfo` (`skin_id`=5, tanpa
`is_selected`/`selected_skill_id`) dan `proto.PetInfo`
(`is_selected`=5, `skin_id`=6, `selected_skill_id`=9); encode lama
membuang `is_selected` + skill terpilih diam-diam dan menaruh skin di
field 5, sehingga pet terpilih tanpa skin terbaca tidak terpilih.
`wirePetInfo` kini mengirim kedua layout sekaligus (field 5 = skin pet
terpilih atau penanda 1, field 6 = skin asli, field 9 = skill terpilih;
field 6/9 ditambahkan ke tipe `tcp.PetInfo` saat runtime karena berkas
`.proto` bukan bagian overlay). (2) Snapshot member grup membeku sejak
create/join: pet yang dipasang sesudahnya tidak pernah sampai ke
`GroupMemberInfo.pet_info` lobby. Handler pet kini menyegarkan member
grup (`groups.refreshMemberPet`) dan menyiarkan `CHANGE_NTF` GroupInfo.
(3) `AccountPersonalShowInfo.pet_info` (field 8) tidak pernah diisi.
(4) Deselect pet bangkit lagi dari field legacy `selected_pet_id`;
`pet_state` yang sudah ada kini otoritatif termasuk pilihan kosong.
Log pet teredaksi (id saja, tanpa nama/token): equip
(`SelectPet`/`SelectPetSkin`/`SelectPetSkill`/`RenamePet` +
`group_sync`), `GetPetList`, `LoginGetProfile`,
`GetPlayerPersonalShow`, dan handoff antrean/custom
(`MatchmakingStart`/`MatchmakingGroupStart`/`RoomStart`). Batas jujur:
binary matchserver tidak punya field pet sama sekali (DWARF
`token.Claims`/`token.Show`/`message.PlayerInfo` tanpa pet, tidak ada
handler pet selain Training pet-racer, tidak ada pengirim cmd 240
`RUDP_PET_CREATE_BATCH`), jadi tampilan pet di dalam match bergantung
pet lokal klien dari state lobby di atas; pet pemain lain dan efek
skill pet di match belum bisa diklaim tanpa patch binary baru.

Bukti uji (rakitan server asli + overlay, DB SQLite sementara):

```text
$ node tests/skill-loadout.test.js
skill-loadout.test.js: ALL PASS
  alok=[2206,106,206,1406] modes=BR,BR-Ranked,CS,CS-Ranked,Training,TDM,LoneWolf,Room snapshotFallback=1 paidSlots=1 awakenedSync=1 pet=1300000001/12345
$ node tests/match-handoff.test.js   # ALL PASS
$ node tests/mode.test.js            # ALL PASS
$ node tests/training-entry.test.js  # ALL PASS
$ node tests/evo-gun.test.js         # ALL PASS
$ node tests/dummy-lobby.test.js     # ALL PASS
$ node tests/room-recruit.test.js    # ALL PASS
```

Belum diuji di perangkat: tombol/efek skill aktif dan pasif di klien
1.70 untuk tiap mode, serta apakah klien mengirim ID skill pet yang
diharapkan `SelectPetSkill`. APK tidak di-build untuk perbaikan ini.

## Katalog map BR terunduh (18 Des 2026)

Klien melaporkan map yang sudah terunduh lewat `available_maps`
(`GroupCreateReq`/`GroupChangeAvailableMapsReq`/`GroupAcceptJoinReq`,
sudah disimpan + di-broadcast `GroupOps`/`groups.js`), dan pemilih
"Pilih Map" BR menampilkan Bermuda (terpilih) + Paradise. Server
sebelumnya hanya mengenal Bermuda, jadi katalognya kini diselaraskan
dengan data klien 1.70 lokal — tidak ada ID karangan:

- `protocol/gamemode_and_map_config.txt`: map BR = baris `mode_id=1`
  dengan `is_open=true` → map 1 (config 1001, `PVP_Paradise`),
  3 (3001, `PVP_Azores`), 4 (4001, `PVP_Sonoran`),
  5 (5001, `PVP_NeoParadise`), 14 (14001, `PVP_Shangrila`),
  21 (21001, `PVP_NeoParadise_MAX`, `optionalmap_max_res`).
- `COW.proto` `EMapName` memberi nama internal per map; `MapType`
  memberi nama tampil hanya untuk Bermuda=1001, Paradise=3001,
  Sonoran=4001. Nama tampil map 5/14/21 tidak terbukti dari berkas
  lokal, jadi katalog memakai nama internalnya (bukan tebakan
  Purgatory/Kalahari/Alpine). Map 2 (Hyakki) hanya ada di `EMapName`
  tanpa baris mode-1 → bukan map BR; 99 = Random semu.
- Dukungan jujur: hanya Bermuda (map 1) terbukti ujung-ke-ujung
  (dunia/nav/collider match server hanya Bermuda). Map BR lain
  berstatus `experimental` (`is_new` di katalog): scene klien dikenal
  dan hanya ditawarkan klien sesudah terunduh, tetapi nav bot/loot/
  zona aman server untuk scene itu belum terbukti.

Perubahan: helper bersama baru `src/tcp/_mapcatalog.js` (katalog BR +
map dikenal lain, `normalizeMapIds`, `commonBrMaps` untuk irisan
`available_maps` grup, `advertisedBrMaps`) dan
`src/tcp/handlers/GameOpeningInfo.js` kini mengiklankan entri BR per
map untuk BR-Ranked (`match_mode 2`) dan BR klasik (`match_mode 1`),
Bermuda pertama, label map di field proto `name`, `tips` tetap label
mode. Sakelar: `FF22_BR_MAPS=0` = Bermuda saja (katalog lama),
`FF22_BR_MAPS=1,3` = hanya map itu (Bermuda selalu dipertahankan).
`matchmaker.js` tidak disentuh paket ini; helper siap dipakai jalur
antrean untuk memilih map dari irisan `available_maps`.

```text
$ node tests/map-catalog.test.js
map-catalog.test.js: ALL PASS
  brMaps=1:Bermuda/proven 3:Paradise/experimental 4:Sonoran/experimental 5:NeoParadise/experimental 14:Shangrila/experimental 21:NeoParadise_MAX/experimental catalogue=16 off=6
$ node tests/mode.test.js   # regresi: ALL PASS (katalog 16 entri)
```

Belum diuji di perangkat: apakah klien mengelompokkan entri per map
menjadi satu kartu BR/BR-Ranked dengan pemilih map (bukan 16 kartu
sempit), apakah pilihan Paradise bertahan sampai antrean/token, dan
apakah match di map selain Bermuda berjalan layak. Bila tampilan
kartu rusak, `FF22_BR_MAPS=0` mengembalikan katalog lama tanpa build
ulang. Berkas baru ini juga harus masuk manifest overlay aplikasi
(`index.txt` count/hash) saat integrasi.

**Koreksi 18 Des 2026 (screenshot perangkat Kas, v2.12):** klien
TIDAK mengelompokkan entri per map — 16 entri membuat kartu mode
(BR-Ranked, Battle Royale, Clash Squad, Lone Wolf, CS-Ranked,
Craftland, Training, Custom) sempit/terpotong/tumpang tindih.
Default katalog kini kembali **satu kartu per mode**: BR-Ranked
(1/1/2), BR (1/1/1), CS-Ranked (1/15/6), CS (1/15/1), Lone Wolf
(11/43/1), Training (7/23/5) — 6 entri server; Craftland/Custom
adalah kartu sisi klien. Pilihan map tidak hilang: pemilih
"Pilih Map" bekerja sisi klien dari map terunduh (sudah menampilkan
Bermuda + Paradise saat katalog server hanya Bermuda) dan pilihan
itu sampai ke matchmaker sebagai `map_ids`/`available_maps` untuk
undian random. Entri per map kini opt-in eksplisit saja
(`FF22_BR_MAPS=all` atau daftar mis. `1,3`; diketahui merusak grid
kartu). Tes `mode`/`map-catalog`/`purgatory-map` mengunci invariant
satu kartu per mode; render akhir tetap harus dibuktikan di
perangkat Kas.

## Audit map Purgatory (18 Des 2026)

Kas melaporkan Purgatory belum bisa dipilih/dimainkan. Hasil audit
berkas lokal — **nav tidak terbukti, jadi Purgatory tidak dipaksakan
playable**:

- ID/label tidak terbukti: `gamemode_and_map_config.txt` dan
  `COW.proto` tidak memuat kata "Purgatory" sama sekali (`EMapName`
  tanpa entri itu; `MapType` hanya Bermuda=1001, Paradise=3001,
  Sonoran=4001). Satu-satunya kemunculan lokal adalah komentar di
  server asli `src/db/manual.js` ("Bermuda/Purgatory/Kalahari map
  shards") di sebelah kode map 3 → config 3001 dan map 4 → 4001,
  jadi kandidatnya map 3 (Azores, `SCENE_PVP_AZORES`, nav klien
  `PVP_Azores`, baris mode-1 `is_open=true`). Urutan komentar bukan
  bukti label tampil dan `MapType_Paradise=3001` berlawanan arah,
  jadi katalog tetap memakai label terbukti "Paradise".
- Aset OBB tidak bisa diputuskan dari `obb-list.txt`: 33.963 entri
  berupa berkas Data bernama hash + ±35 bundel bernama, tidak ada
  yang bernama map/scene apa pun (Purgatory/Azores/Bermuda/scene/
  optionalmap semuanya 0) — daftar itu tidak membuktikan scene ada
  maupun tidak ada. Map 3 hanya ditawarkan klien sesudah terunduh
  (dilaporkan lewat `available_maps`).
- Match server hanya punya dunia Bermuda: simbol dunia satu-satunya
  di `matchserver-symbols.txt` adalah `mustLoadWorldBermuda`,
  `mustLoadBermudaColliders`, `bermudaNav`, `worldBermudaRaw`,
  `worldBermudaCollidersRaw`, `bermudaGroundCM` (Azores/Sonoran/
  Paradise/Shangrila/Purgatory/Kalahari = 0 di simbol dan string;
  berkas dunia satu-satunya `world_bermuda.go`, kunci JSON
  `bermuda`/`bermuda_ramps`/`bermuda_floors`). Spawn/loot/airline/
  hotspot BR adalah data dunia Bermuda itu; tidak ada set
  nav/collider/spawn/loot map 3.

Jalur aman yang berlaku (dan kini dikunci tes): map 3 tampil di
katalog BR/BR-Ranked berstatus `experimental` (`is_new`), tetapi
dikeluarkan dari undian random dan dilaporkan `unsupported`
(di-log `formMatch`), pilihan map-3-saja fallback ke Bermuda, dan
tidak ada rule buat custom room BR map 3. Mengaktifkan sungguhan
butuh data nav/collider/spawn/loot map 3 di match server + uji
perangkat; sesudah itu cukup `FF22_SUPPORTED_MAPS=3` (mekanisme
opt-in-nya sendiri teruji, bukan klaim map 3 bisa dimainkan).

```text
$ node tests/purgatory-map.test.js
purgatory-map.test.js: ALL PASS
  candidate=map3/Azores/3001 label=Paradise(proven) support=experimental catalogue=visible draw=excluded+unsupported fallback=1 roomRule=none optIn=FF22_SUPPORTED_MAPS=3
```

## Waiting island BR (18 Des 2026)

Gejala: waiting island kosong, countdown `00:30` diam, `ALIVE 0`.
Akar sisi match server ada di `waiting-island-patch/README.md`
(HELLO cmd=5 membuat match fallback non-BR sebelum cmd=440, dan
BRGRI alive tidak dikirim selama `brPhase=0`). Sisi overlay:

- `normalizeMode` men-default `match_mode` kosong menjadi 1 di satu
  choke point, jadi antrean/suss/token selalu sepakat (sebelumnya
  suss 1 melawan token 0); custom room 3, Training 5, dan CS Ranked
  6 tidak berubah.
- Setiap handoff BR matchmaker mencatat
  `[mm] waiting-island handoff phase=waiting-join match=.. uid=..
  map=.. game=.. match_mode=.. group=.. team=.. party=.. players=..
  addr=.. countdownSec=30 alive=pending-join`; custom room/spectator
  BR mencatat baris `waiting-island room-handoff` yang setara.
  Token/secret tidak pernah dicatat. Baris ini di-join ke log match
  server `waiting-island join/countdown` lewat match+uid.
- Tes: `tests/waiting-island.test.js` (rakitan server+overlay).
  Penerimaan perangkat belum terbukti; lihat batas di README patch.

## Optimasi startup/RAM/jalur panas (18 Des 2026)

Terukur di VM (rakitan full server-v3 + overlay, `FF22_DUMMY=1`, median
3 run; CPU VM bersama jadi angka absolut kasar, rasio yang berarti):

- Bootstrap Node sampai semua port listening: **1.773 -> ±1.050 ms**
  (-41%); RSS idle **205 -> ±140 MB** (-32%). Penyebab utama RSS lama:
  parse .proto menaikkan heapTotal V8 ke 206 MB padahal heapUsed hanya
  48 MB, dan halaman kosong itu tidak dikembalikan ke OS.
- `src/protocol/protos.js` + `protos.json.gz` (177 KB): descriptor
  `Root.fromJSON` menggantikan parse 4 .proto (3.307 tipe/enum).
  `tests/proto-descriptor.test.js` membuktikan descriptor persis sama
  dengan regenerasi dari .proto basis — **wajib regenerasi descriptor
  bila .proto basis berubah** (cara di kepala protos.js);
  `FF22_PROTO_DESCRIPTOR=0` memaksa parse .proto lama, dan descriptor
  rusak otomatis fallback ke parse .proto. lookup/lookupEnum dimemoisasi
  (1,0-5,6 us -> 0,04-0,33 us per panggilan).
- `src/bus.js` (shim lazy `require('../bus')`) + `src/bus/instance.js`:
  ioredis tidak lagi dimuat di mode embedded. `src/tcp/fleet.js`: timer
  refresh fleet mati di embedded (selalu []).
- `src/handlers/_items.js`: items.json 6,6 MB tidak lagi di-require saat
  bootstrap; katalog kompak lazy (id + cnt menyimpang saja), isi respons
  GetBackpack/GetPetList/evo persis sama (`tests/items-catalog.test.js`).
- Log jalur panas: per request HTTP appendFileSync 7-8 -> 3
  (http.start, baris [http], http.finish yang kini juga memuat
  resType/uid/resBytes; req/res tidak lagi di-stringify 2x); per pesan
  TCP 3 -> 1 (tcp.dispatch.response memuat req+res); debug per-handler/
  per-route saat bootstrap (±135 baris) dibuang; log poll
  GetScrollMarquee/GetBackpack dibuang. Baris warn/error dan peristiwa
  state (account.saved, auth rejected, dst.) tidak berubah.
- Timer idle embedded: bangun CPU ±140 -> ±27/menit. Matchmaker poll
  antrean kosong 1 dtk -> pengaman 10 dtk (enqueue semua mode kini
  kickTick seketika, match terbentuk tanpa menunggu poll; antrean
  terisi tetap 1 dtk; hosted/Redis tidak berubah). Settlement
  mkdir+readdir tiap 1,5 dtk -> fs.watch debounce 750 ms + fallback
  15 dtk. Dummy chat polling 5 dtk -> bangun tepat saat slot ambient
  jatuh tempo (kadens 45 dtk sama). Presence heartbeat 20 dtk dan
  process heartbeat 60 dtk tidak berubah.
- Handler lobby umum tetap sub-ms (GetScrollMarquee p50 0,44 ms,
  GetFriend 0,40 ms, Leaderboard 0,62 ms, GetBackpack 0,07 ms,
  termasuk encode respons).
## v2.20.0 — regresi log perangkat 18 Des 2026

- `LoginGetBroadcast` kini punya overlay: marquee lobby yang benar-benar
  dipanggil klien (di log, `GetScrollMarquee` tidak pernah dipanggil)
  tidak lagi baris stok `SMOKEY DEV WELCOMES YOU ALL` en/ME 97 B,
  melainkan liveops + marquee random + nama blink berwarna-warni yang
  sama dengan `GetScrollMarquee`, bahasa `ind`/`id`/`en`, region akun
  (default `ID`), dan `broadcast_messages` cermin baris yang sama.
  Tanpa akun (pre-auth) pool generik bergilir tetap mengganti SMOKEY.
- `ClanInfo.misc` dummy guild: `''` → `'{}'` (JSON valid). String kosong
  membuat LitJson klien melempar `InvalidOperationException` di
  `ClanInfo.GetExtendTimeFromMiscellaneous` sesudah `GetRandomClanList`.
  Default region dummy `ME` → `ID`.
- Pet terpilih tanpa skin/skill (`1300000119`, `pet_skin_id=0`,
  `pet_skill_id=0` di semua jalur; klien tidak pernah mengirim
  `SelectPetSkin`/`SelectPetSkill` karena `GetPetList` mengirim semua
  skin `pet_id=0`/`is_selected=false` dan `skills` kosong):
  `normalizePetState` kini memberi default skin pet terpilih dari
  pasangan pet→skin yang dikenal (tabel dummy yang sama,
  `1300000119 → 1310000121`; fallback struktural blok skin pertama
  untuk pet gaya lama) kecuali pemain eksplisit melepas skin
  (`skin_deselected`), dan skill terpilih default per-pet. Batas jujur:
  katalog skill pet tidak ada di data server, jadi ID skill default
  adalah placeholder stabil = id pet itu sendiri, tertimpa permanen
  begitu klien memilih skill asli via `SelectPetSkill` — penerimaan
  klien atas placeholder ini wajib diverifikasi di perangkat.
  `GetPetList` kini mengisi kepemilikan skin (`pet_id` dari record
  terpasang / pasangan dikenal, `is_selected` untuk skin terpilih)
  dan daftar `skills` terisi.
- Unknown reqType tercatat: 25 endpoint di log
  (`GetFriendRequestList`, `GetUnlockedFittingSlots`,
  `GetMysteryShopInfoList`, `GetAvatarAwakenTaskInfo`,
  `GetEPSubscriptionBonusStatus`, `GetInstallmentItems`,
  `GetAccountFreshInfo`, `GetChummyState`, `GetLimitedEventOpenInfo`,
  `GetGachaInfo`, `GetLimitedChestInfo`, `GetBingoRewardsInfo`,
  `GetDiscountStore`, `GetPayBundleWindowDesc`, `GetLuckyWheelDesc`,
  `GetVipCardDescs`, `GetPetList`, `GetManualCollectInfo`,
  `GetFestivalAttendanceInfo`, `GetAccountSubscriptions`,
  `GetVipCardInfo`, `GetVipCardStoreInfo`,
  `GetManualAllWeaponRewardStates`, `GetManualAllMapRewardStates`,
  `GetRandomClanList`). Yang dimiliki overlay reqType-nya diperbaiki
  `null` → `'Empty'`; yang dimiliki handler basis/generik dengan data
  tetap tercatat di sini (overlay tidak menimpanya agar data tidak
  hilang). 10 stub kosong (`resBytes=0`:
  `GetAvatarAwakenTaskInfo`, `GetEPSubscriptionBonusStatus`,
  `GetInstallmentItems`, `GetChummyState`, `GetLimitedChestInfo`,
  `GetPayBundleWindowDesc`, `GetVipCardDescs`,
  `GetAccountSubscriptions`, `GetVipCardInfo`, `GetVipCardStoreInfo`)
  kini handler eksplisit `handlers/LobbyStubs.js` berbentuk proto yang
  benar + reqType `Empty`; katalog VIP/subscription/chummy/
  installment/limited-chest/pay-bundle/awaken tidak ada di data
  server, jadi isinya kosong berbentuk benar, tidak dikarang.
- Bukti: `FF22_DUMMY=1 node tests/v220-regressions.test.js` ALL PASS
  (rakitan server asli + overlay), plus `skill-loadout`,
  `dummy-social`, `dummy-lobby-tabs`, `bot-skin`, `proto-descriptor`.



## v2.21.0 — popup jaringan sibuk log perangkat 20:17 WIB

- Log membuktikan bukan jaringan lambat: 75/75 HTTP 200, median
  endpoint 8,38 ms, TCP/chat sehat, dummy-chat masih mengirim sesaat
  sebelum screenshot popup. Yang berubah di v2.20 dan langsung
  mendahului popup adalah payload semantik baru.
- `LoginGetBroadcast`/`GetScrollMarquee`: marquee random + nama blink
  tetap, tetapi hanya bahasa yang diminta klien (`ind` di perangkat),
  urutan unik berurutan, dan `broadcast_res` kembali bentuk stok satu
  pesan. v2.20 mengirim 21 marquee (7 isi x ind/id/en, urutan berulang)
  + 6 broadcast message.
- Pet: placeholder skill v2.20 (`selected_skill_id` = id pet
  `1300000119`) dibuang dan dibersihkan dari state tersimpan; skin
  `1310000121` tetap. Skill pet tidak dikarang lagi — tetap 0 sampai
  klien memilih skill katalog asli via `SelectPetSkill`.
- Avatar terblokir `102000008`: itemnya tidak lagi dikirim di
  `GetBackpack` (unlock-all, persisted, maupun extra), dan klien basi
  yang tetap meminta `UnlockProfile` menerima profil terpilih saat ini,
  bukan `affected_profiles=[]`/`resBytes=0` yang diikuti tap profil
  berulang + popup.
- Bukti: `tests/v221-network-busy.test.js` ALL PASS di rakitan server
  asli + overlay, plus `v220-regressions`, `skill-loadout`,
  `dummy-lobby-tabs`, `dummy-social`, `mode`, `proto-descriptor`,
  `bot-skin`. Penerimaan perangkat tetap penentu akhir.
