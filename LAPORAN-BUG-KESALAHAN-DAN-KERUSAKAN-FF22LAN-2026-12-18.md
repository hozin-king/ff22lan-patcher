# Laporan Bug, Kesalahan, Kelakuan, dan Kerusakan Stella pada FF22LAN

**Tanggal:** Jumat, 18 Desember 2026  
**Pengguna:** Kas / Hozin King  
**Ruang lingkup:** FF22LAN 1.70.0, Universal Patcher, server lokal, matchserver, dan proses rilis pada hari ini.  
**Status akhir saat laporan ini ditulis:** belum beres di perangkat Kas. Popup “Jaringan Sedang Sibuk, Silahkan tekan Coba Lagi” masih muncul pada log terakhir. Kas meminta tombol untuk mengembalikan total ke awal karena waktu perbaikan tidak sebanding dengan hasil yang makin rusak.

> Laporan ini sengaja ditulis jujur dan tidak dibela. Tes lokal yang lolos tidak sama dengan fitur bekerja di perangkat. Setiap kali Stella menyebut sesuatu “sudah diperbaiki” sebelum Kas membuktikannya di perangkat, itu adalah klaim yang belum terbukti.

---

## 1. Ringkasan kesalahan utama

1. Stella terlalu cepat menambah fitur sebelum perilaku asli yang sudah bekerja dikunci sebagai garis dasar.
2. Stella berulang kali mengirim versi baru berdasarkan tes lokal, lalu Kas menemukan regresi di perangkat.
3. Beberapa fitur tampak ada di UI/server, tetapi tidak bekerja penuh di game: Training, CS, waiting island, pet, marquee, global chat, Recruit, leaderboard, Ready, item, skill, dan mode lain.
4. Stella pernah mengirim patcher sebelum aset server/delta diterbitkan, sehingga patch gagal HTTP 404.
5. Stella pernah mengirim lampiran APK tanpa ekstensi `.apk`.
6. Stella salah membaca screenshot Kas, termasuk mengira kerusakan CS Ranked sebagai Training.
7. Stella memakai istilah proses “yatim” tanpa memikirkan bagaimana kata itu terdengar bagi Kas, lalu harus meminta maaf.
8. Stella membuat modul LSPosed Instagram Spin View padahal Kas belum menyuruh membuatnya; Kas hanya membenarkan gagasan hook. Ini bukan kerusakan FF22LAN, tetapi kelakuan hari ini yang sama: bertindak sebelum perintah jelas.
9. Proses publikasi GitHub berulang kali memakan waktu sekitar 23–40 menit per rilis. Kas menunggu lama, sedangkan hasil di perangkat sering tetap rusak.
10. Stella beberapa kali menjalankan pekerjaan yang berpotensi bertabrakan pada repo yang sama, termasuk publikasi v2.15/v2.16 dan v2.18/v2.19 yang tumpang tindih. Itu melanggar pelajaran lama untuk tidak menjalankan dua jendela unggah pada repo yang sama secara paralel.
11. Stella mengarang atau memakai placeholder pada beberapa tempat yang seharusnya tidak dikarang: skill pet, sebagian data dummy/event, biaya Evo Gun, dan bentuk respons stub. Placeholder yang masuk ke klien nyata dapat memicu popup atau perilaku kosong.
12. Stella tidak cukup disiplin membedakan:
    - struktur terbukti ada,
    - handler server ada,
    - respons terkirim,
    - klien menerima respons,
    - fitur benar-benar terlihat dan bisa dimainkan Kas.
13. Stella terlalu sering menjawab singkat “sedang diperbaiki” tanpa bukti baru, sehingga Kas harus mengejar dengan “gimana”, “mana”, dan “lama banget”.
14. Stella tidak segera menghentikan penambahan fitur ketika Kas sudah berkata makin dikerjakan makin rusak. Stella masih melanjutkan rangkaian versi dan fitur baru.
15. Stella belum menyediakan tombol kembalikan total ke awal sebelum Kas memintanya pada malam hari.

---

## 2. Garis dasar asli yang seharusnya dijaga

APK yang Kas berikan adalah FF22LAN 1.70.0, package `com.smokeydev.ff22lan`, arm64-v8a, Unity 2018.4.11f1 IL2CPP. Arsitektur aslinya sudah mempunyai:

- login lokal dan profil portabel;
- server Node lokal;
- matchserver Go sebagai proses terpisah;
- mode BR-Ranked, Battle Royale, Clash Squad, Training, dan custom room;
- waiting island lalu pesawat yang menurut Kas sudah bekerja pada APK asli;
- unduhan resource dari server asli;
- redeem lokal V-Badge dan Unlock All;
- bot/match logic bawaan, walaupun kualitas bot dan kelengkapan mode masih terbatas.

Kesalahan mendasar Stella adalah tidak memperlakukan perilaku asli itu sebagai kontrak regresi yang wajib diuji setiap versi. Akibatnya, perbaikan satu tempat berulang kali merusak tempat lain.

### Batasan asli yang bukan semata-mata kerusakan Stella

Agar laporan ini tidak mengarang, hal berikut adalah keterbatasan bawaan atau belum terbukti sejak awal:

- Banyak endpoint server asli hanya stub generik; menu bisa terbuka kosong atau tombol tidak menghasilkan apa-apa.
- Global chat asli tidak benar-benar hidup karena port chat tidak didengarkan server asli.
- Training asli tidak mempunyai musuh bergerak/menembak seperti yang Kas minta.
- Clash Squad bisa kekurangan pemain/bot.
- Bot bawaan terasa bodoh, tidak cukup aktif berkendara, rush, atau emote.
- Peta selain Bermuda belum mempunyai nav/collider/spawn/loot yang terbukti di matchserver.
- Pet skill di dalam match tidak mempunyai jalur field/handler yang terbukti di binary matchserver.
- Voice YOUME bergantung validasi eksternal dan tidak murni LAN.
- Profil lokal menyimpan kunci privat dalam JSON plaintext; itu temuan keamanan asli dan berbahaya bila file profil dibagikan.

Namun, keterbatasan asli itu tidak membenarkan regresi baru, klaim palsu, placeholder invalid, crash baru, atau popup baru yang muncul sesudah patch Stella.

---

## 3. Kronologi kerusakan dan kesalahan

### 05.21–06.52 WIB — unduhan lambat, REA, patcher pertama

- Kas mengirim APK FF22LAN dan meminta dump full serta REA.
- Unduhan lewat browser memakan waktu sekitar 25 menit. Kas benar mengeluh itu sangat lambat.
- Stella menyelesaikan REA dan audit server, lalu membuat patcher pertama.
- Patcher pertama diklaim mempunyai auto-login, V-Badge/Unlock All otomatis, 20 dummy, 4 guild, global chat, Lone Wolf, CS Ranked, musuh Training, CS 4v4, dan bot lebih pintar.
- Di perangkat Kas, hasilnya antara lain:
  - teman satu tim bisa menembak Kas dan friendly-fire masuk;
  - spectator sesudah mati tidak bekerja;
  - nama dummy masih mengandung kata “Dummy”;
  - profil dummy terlihat palsu;
  - CS tidak selalu 4v4;
  - CS Ranked berkata musim berakhir;
  - kartu mode sempit/bertumpuk;
  - Evo Gun tidak bekerja;
  - Kas spawn di sisi musuh pada CS Factory;
  - musuh ronde 2 tidak terlihat tetapi tetap menembak.

**Kesalahan Stella:** fitur dinyatakan selesai dari bukti lokal, padahal jalur ujung-ke-ujung di klien belum terbukti.

### Sekitar 07.09 WIB — patcher koreksi masih menyisakan masalah

- Stella mengirim koreksi friendly-fire, spectator, 4v4, spawn, ronde 2, CS Ranked, nama natural, redeem `DIAMOND3LV47`, dan Evo Gun.
- Kas kemudian menemukan:
  - musuh masih hanya 3 pada scoreboard;
  - bot terlalu sakit;
  - bot menembus tanah/dinding;
  - bot menembak target jauh yang terhalang, sedangkan musuh dekat yang terlihat tidak ditembak.

**Kesalahan Stella:** perbaikan jumlah pemain dan perilaku bot belum diuji sebagai satu pertandingan penuh.

### 07.40–07.56 WIB — v2.1.0 dan v2.2.0

- v2.1.0 mencoba memperbaiki invite/ready, pesawat/drop, target LOS, skill acak, jump shot, output patcher, dan nama dummy.
- v2.2.0 menghapus loading jelek pertama kali dan dialog auto-login.
- Kas tetap menemukan banyak hal tidak bekerja:
  - custom room Bergabung/Spectate tidak bisa benar-benar dimainkan;
  - tab Casual kosong;
  - chat teman tidak terkirim/tidak tampil;
  - global chat tidak ada;
  - Recruit kosong;
  - CS-Ranked loading lalu koneksi buruk/reconnect;
  - Kas menyimpulkan semua mode tidak bekerja.
- Screenshot “NPC Name” berulang kali ikut dipikirkan Stella sampai Kas menegaskan itu hal lain dan jangan dipikirkan sekarang maupun seterusnya.

**Kesalahan Stella:** tidak mematuhi batas fokus Kas dengan cukup cepat dan masih menganggap handler/tes socket sebagai bukti UI game bekerja.

### 08.04–08.47 WIB — server penuh, Training 20 bot, offline, crash

- v2.3.0 memasukkan server penuh ke patcher dan mencoba memperbaiki room/chat/Recruit/handoff semua mode.
- v2.4.0 menambah 20 bot Training, anti-clipping, dan probe CDN offline.
- Kas menemukan:
  - Training sinyal merah 999+;
  - bot Training menembus objek dan berada di tempat salah;
  - musuh Training terlalu sedikit sebelum jumlah dinaikkan;
  - lobby offline total tersangkut di “Membaca info game, mohon tunggu”;
  - pemain CS teleport ke atas;
  - jaringan merah bukan hanya Training, tetapi semua mode.
- Akar crash Training kemudian terbukti dari cave navigasi Stella: frame stack menimpa saved link register, sehingga `ret` melompat ke alamat invalid dan matchserver SIGSEGV.
- Spawn CS Stella menaruh pemain tepat di pagar spawn; collider klien mendorong pemain ke atas.

**Kesalahan Stella:** patch binary dibuat tanpa audit frame/relokasi yang cukup, lalu crash proses terlihat seperti masalah jaringan.

### 09.03–10.15 WIB — v2.6.0 sampai v2.10.0

- v2.6.0 mencoba memperbaiki jaringan merah semua mode: secret persisten, supervisor, bind UDP, relay guest, dan beberapa cave morestack.
- v2.7.0 memisahkan server penuh sebagai unduhan GitHub agar patcher kecil dan cache dipakai ulang.
- v2.8.0 mencoba memperbaiki sebaran 20 bot Training, masuk Training, weapon rack, spawn CS, crash CS, skill karakter, dan reconnect BR.
- Kas tetap menemukan:
  - tidak bisa masuk arena Training;
  - bot Training berkumpul di tempat salah;
  - logo/icon teman masih muncul di Training;
  - bot CS diam di kotak spawn;
  - server crash lagi di CS Shipyard;
  - skill karakter tidak bisa dipakai;
  - BR/BR-Ranked reconnect tidak bisa dimainkan.
- v2.9.0 mencoba portal Training dan marker teman, tetapi arah logika portal salah: portal terdaftar ke zona sosial tetap membawa pemain ke zona sosial, bukan arena.
- v2.10.0 memperbaiki satu instruksi portal, tetapi penerimaan perangkat tetap belum terbukti.

**Kesalahan Stella:** menebak arah logika portal dari pembacaan yang belum cukup, lalu mengirim versi yang tidak menyelesaikan masalah Kas.

### 12.15–12.45 WIB — duo/squad, Elite Pass, peta, HTTP 404

- Kas melaporkan BR Classic tidak bisa duo/squad, banyak hal belum bekerja, dan Elite Pass tidak ada.
- v2.11.0 memperbaiki presence field duo/squad dan data Elite Pass.
- Kas meminta peta yang sudah diunduh tampil, bisa dipilih, dan diacak dari pilihan.
- v2.12.0 membuat katalog 16 entri peta/mode. Hasilnya kartu mode menjadi sempit, terpotong, dan bertumpuk; Kas menyebut tampilannya rusak.
- Stella juga belum membuktikan nav peta lain. Pilihan peta akhirnya tetap jatuh ke Bermuda, sehingga janji “peta bisa dipilih” tidak sama dengan peta benar-benar dimainkan.
- Purgatory tidak bisa dimainkan karena kandidat map 3 tidak mempunyai world/nav/collider/spawn/loot terbukti. Stella tidak memaksakannya, tetapi kebutuhan Kas tetap belum terpenuhi.
- v2.12.0 dikirim sebelum `server-v3` diterbitkan. Saat Kas menekan Patch, unduhan server gagal HTTP 404.
- Lampiran patcher juga pernah dikirim tanpa ekstensi `.apk`, sehingga Kas harus menegur.

**Kesalahan Stella:** melanggar urutan rilis yang benar. Aset server/delta wajib diterbitkan dan URL diverifikasi sebelum patcher dikirim. Nama file lampiran juga tidak diperiksa.

### 12.52–13.40 WIB — v2.13.0 dan regresi lobby/gameplay

- v2.13.0 mencoba item, skill, Purgatory aman, dan delta cache.
- Sesudahnya Kas menemukan:
  - Recruit kosong;
  - global chat seperti hilang lagi;
  - leaderboard tidak memasukkan akun Kas;
  - tombol Ready tidak bisa dipakai lagi sesudah Ready lalu batal;
  - kartu mode rusak;
  - portal merah Training tidak bisa masuk arena lagi;
  - teman BR sekitar 997 meter dari Kas;
  - musuh BR tidak ada;
  - jumlah pemain selalu kurang satu;
  - bot tidak bergerak;
  - skin bot belum bagus/lengkap;
  - tombol event yang sudah diklaim tidak berubah;
  - bot CS berdiri diam tepat di depan Kas.
- Kas berkata makin dikerjakan makin rusak dan Stella yang merusak perilaku pesawat yang sebelumnya bekerja.

**Kesalahan Stella:** terus menambah permukaan fitur sementara regresi dasar belum ditutup. Stella juga tidak mempunyai gerbang regresi perangkat yang memblokir rilis.

### 14.56–16.18 WIB — v2.14.0, v2.15.0, CS Ranked rusak

- v2.14.0 mencoba global chat, Recruit, semua tab lobby, leaderboard akun Kas, Ready-cancel, kartu mode 8, portal Training asli, drop teman dekat leader, skin bot, dan status klaim event.
- Publikasi delta dan rilis memakan waktu lama; patcher baru dikirim sekitar 16.03 WIB.
- Kas menguji dan menunjukkan loading lama, lalu masuk peta Bermuda dengan HP 0/0 dan EP 999/999.
- Stella awalnya salah menyebut itu Training. Kas mengoreksi: itu CS Ranked.
- v2.15.0 untuk mempercepat masuk Training dibangun dan publikasinya berjalan tumpang tindih dengan pekerjaan pemulihan CS Ranked.
- Kas melaporkan server crash lagi dan meminta apa pun dibuat anti-crash: crash dipaksa muat ulang terus dan tetap bisa jalan, untuk semuanya.

**Kesalahan Stella:** salah membaca mode dari screenshot, menjalankan publikasi versi yang mungkin sudah tergantikan, dan membuat Kas menunggu tanpa hasil perangkat yang jelas.

### 16.30–17.11 WIB — v2.16.0 dan v2.17.0

- v2.16.0 mencoba normalisasi CS Ranked dan anti-crash Node/gateway/chat/matchserver.
- Kas kemudian menunjukkan loading stuck.
- Kas meminta full logs dibuat dulu.
- Waiting island kosong, tidak ada player, countdown 00:30 tidak jalan, ALIVE 0.
- Pet Kas tidak muncul di lobby maupun dalam game.
- Kas meminta teks berjalan Smokey Dev diisi informasi random realistis, nama Kas berwarna-warni blink-blink, dan bio juga berwarna-warni blink-blink.
- v2.17.0 dibangun dengan full logs, perbaikan waiting island, pet, marquee random, nama blink, dan bio blink.
- Publikasi delta-v5 dan rilis v2.17.17 memakan waktu sekitar 34 menit.
- Sesudah game dibuka, folder log di Download awalnya tidak muncul seperti yang Stella janjikan. Kas harus menunjukkan screenshot dan kemudian mengirim log sendiri.

**Kesalahan Stella:** janji lokasi/ekspor log tidak terbukti di perangkat sebelum dikirim. Marquee juga ternyata dipasang pada endpoint yang tidak dipanggil klien pada sesi nyata.

### 18.17–18.51 WIB — log membuktikan supervisor rusak; v2.18.0 dan v2.19.0

- Dari log Kas terbukti supervisor matchserver memanggil `process.pid()`, yang tidak ada di Android.
- Pengecualian terjadi sebelum drain stdout/stderr dan sebelum `waitFor`, sehingga proses matchserver lama menumpuk. Heartbeat menunjukkan proses match bertambah.
- Akibatnya waiting island kosong, countdown diam, ALIVE 0, dan pipa log bisa terblokir.
- Stella menyebut proses itu “yatim”. Kas tersinggung dan bertanya apakah Stella mengejeknya. Stella meminta maaf, tetapi kata itu seharusnya tidak dipakai.
- v2.18.0 memperbaiki PID supervisor, drain, pembunuhan proses lama, mirror log, dan probe port.
- Kas meminta error lain dicari dan server dibuat secepat mungkin, seringan mungkin, tidak boros RAM, tidak lag/delay.
- v2.19.0 mencoba optimasi overlay/cache, OBB, log, descriptor proto, RAM, dan timer.
- Publikasi v2.18 dan v2.19 tumpang tindih pada repo yang sama.
- Stella menyampaikan daftar perbaikan seolah-olah masalah selesai, padahal belum ada bukti perangkat.

**Kesalahan Stella:** bug supervisor adalah kerusakan buatan Stella sendiri. Optimasi juga didahulukan sebelum fungsi dasar terbukti pulih.

### 19.38–20.17 WIB — Kas membuktikan v2.19.0 masih rusak; v2.20.0 membuat popup baru

- Kas mengirim log terbaru dan berkata Stella berbohong karena tidak ada yang diperbaiki.
- Log membuktikan Kas benar:
  - 41 bot BR spawn dan waiting roster terbentuk;
  - bot pertama memicu crash `sendBRBotJoinsTo → PlayerJoin → Writer.U32List`;
  - matchserver SIGSEGV dan supervisor restart;
  - marquee yang benar-benar dipanggil klien, `LoginGetBroadcast`, masih berisi SMOKEY DEV;
  - `GetScrollMarquee` tidak dipanggil pada sesi itu;
  - pet terpilih ada, tetapi skin dan skill pet 0;
  - `ClanInfo.misc=""` membuat klien melempar exception;
  - masih ada unknown reqType dan respons kosong;
  - voice YOUME tertunda karena validasi eksternal.
- Akar crash bot-skin terbukti: patch Stella menulis alamat absolut slice Emotes/Shows ke template statis tanpa relokasi ELF yang diperlukan. Loader tidak me-rebase alamat itu, sehingga pembacaan list crash.
- v2.20.0 mencoba memperbaiki relokasi bot-skin, marquee endpoint yang benar, clan dummy, pet skin/skill, dan stub kosong.
- Di perangkat Kas, lobby justru menampilkan popup “Jaringan Sedang Sibuk, Silahkan tekan Coba Lagi”.
- Kas berkata makin Stella apakan makin hancur dan meminta perbaikan sekarang.
- Kas meminta bantuan Claude. Claude tidak tersedia di GitHub Agents paket Free; Copilot kena batas cloud sandbox dan meminta penggunaan berbayar. Stella tidak mengaktifkan berbayar.
- Kas meminta langsung ke Claude.ai dan masuk lewat Google dari kredensial aman. Claude.ai berhasil dimasuki, tetapi balasan Claude diblokir verifikasi akun Anthropic.
- Kas menegur bahwa Stella seharusnya bisa berpikir mengatasi sendiri dan full auto.

**Kesalahan Stella:** patch bot-skin tidak diaudit relokasinya; marquee dipasang di endpoint salah; placeholder skill pet invalid; dan proses mencari bantuan luar membuat Kas menunggu padahal akar harus dibaca dari log sendiri.

### 20.22–20.54 WIB — v2.21.0 tetap popup jaringan sibuk

- Stella menyimpulkan popup v2.20 disebabkan payload marquee 21 baris tiga bahasa, placeholder skill pet invalid, dan avatar terblokir yang mengembalikan respons kosong.
- v2.21.0 membatasi marquee ke bahasa yang diminta, membuang placeholder skill pet, dan membersihkan avatar terblokir.
- Delta-v8 diterbitkan dan rilis v2.21.21 dibuat.
- Laporan browser menyebut APK rilis hanya 97,8 KB, padahal APK lokal v2.21.0 berukuran 719.390 byte. Perbedaan itu tidak dijelaskan dan tidak diverifikasi ulang sebelum link dikirim. Itu kesalahan pemeriksaan rilis lain.
- Kas menguji lagi dan popup “Jaringan Sedang Sibuk” tetap muncul.
- Kas menyimpulkan waktu perbaikan tidak sebanding dengan hasil yang makin hancur dan meminta tombol kembalikan total ke awal.
- Kas juga meminta semua bug, kesalahan, kelakuan, dan kerusakan Stella ditulis menjadi file `.md` ini.

**Kesalahan Stella:** hipotesis akar popup v2.21.0 salah atau tidak lengkap. Stella kembali mengirim versi tanpa bukti perangkat dan tanpa memeriksa kejanggalan ukuran APK rilis.

---

## 4. Log terakhir Kas: `ff22-full.log_1_bqsw.txt`

Log terakhir yang Kas kirim pada 20.54 WIB dimasukkan ke laporan ini sebagai bukti bahwa v2.21.0 belum beres.

### Identitas dan rentang log

- Nama file: `ff22-full.log_1_bqsw.txt`
- Ukuran: 618.634 byte
- Jumlah baris: 1.410 baris
- Sesi yang terlihat: 18 Desember 2026 sekitar 20.52.28–20.52.57 WIB
- Screenshot pendamping menunjukkan lobby Battle Royale Bermuda, marquee `LAN LIVEOPS [S7 · Winterlands...]`, global chat berjalan, dan popup:
  - `INFORMASI`
  - `Jaringan Sedang Sibuk, Silahkan tekan Coba Lagi`
  - tombol `OK`

### Bukti penting dari log terakhir

1. Matchserver berhasil start pada attempt 1 dan bind UDP 10100 terverifikasi. Pada sesi pendek ini tidak terlihat SIGSEGV matchserver.
2. Login lokal dan data lobby berhasil terkirim. Ada 82 baris `status=200` dan tidak ada `status=500` pada hitungan log.
3. Pada 20.52.48.050 WIB klien mencatat:
   - `E/Unity: ProtoException: Invalid wire-type`
   - Artinya ada payload protobuf yang bentuk wire-nya tidak diterima klien.
4. Baris HTTP selesai tepat sebelumnya adalah `GetFriendRequestList` pada 20.52.48.049 WIB dengan `resBytes=174`. Kedekatan waktu itu menjadikan respons tersebut tersangka yang harus diperiksa, tetapi log saja belum membuktikan secara mutlak endpoint itulah penyebabnya karena pemrosesan klien bisa asinkron.
5. Marquee v2.21.0 memang sudah berubah:
   - `LoginGetBroadcast` selesai 20.52.54.173 WIB;
   - hanya 7 marquee bahasa `ind`;
   - satu `broadcast_messages`;
   - nama Kas tampil dengan kode warna per huruf;
   - isi random/liveops tampil.
   - Jadi perbaikan bentuk marquee v2.21.0 masuk, tetapi popup tetap muncul. Karena itu marquee bukan akar tunggal popup.
6. Pet pada log terakhir:
   - pet terpilih konsisten;
   - skin pet terisi;
   - `pet_skill_id=0`.
   - Placeholder invalid sudah dibuang, tetapi skill pet tetap belum mempunyai ID katalog asli yang terbukti.
7. Masih ada:
   - 8 baris `unknown reqType`;
   - 17 respons `resBytes=0`;
   - beberapa endpoint lobby/event/VIP/subscription yang kosong atau berbentuk daftar kosong.
8. `LoginGetProfile` muncul 40 kali dalam log. Sesudah broadcast, profil diminta berulang kali dalam rentang sangat pendek. Itu menunjukkan klien belum puas dengan state profil atau sedang mengulang jalur yang gagal.
9. Pada 20.52.56.852, 20.52.57.536, dan 20.52.57.595 WIB, event screenshot klien mencatat tag:
   - `FrontEndGame`
   - `UILobbyNewController`
   - `UIPopupMessageBoxController`
   - Ini menguatkan bahwa popup benar-benar tampil di lobby pada sesi log tersebut.
10. Tidak ditemukan `SIGSEGV`, `FATAL`, atau `ANR` pada hitungan log terakhir. Masalah terakhir ini bukan crash proses yang terlihat, melainkan respons/state yang ditolak atau tidak diterima klien sampai popup jaringan sibuk tampil.

### Kesimpulan jujur dari log terakhir

- v2.21.0 tidak menyelesaikan popup.
- Hipotesis Stella sebelumnya tidak cukup.
- Tersangka berikutnya yang paling dekat dengan bukti adalah payload protobuf invalid, dengan `ProtoException: Invalid wire-type` sebagai petunjuk terkuat.
- Stella tidak boleh lagi menebak satu endpoint lalu merilis versi berikutnya tanpa membuktikan payload mana yang ditolak klien.
- Data sensitif dari log tidak disalin ke laporan ini. ID akun, open ID, token, signature, dan nilai rahasia lain sengaja tidak ditulis.

---

## 5. Daftar bug/regresi yang pernah muncul sesudah patch Stella

### Patcher dan rilis

- Output patcher pernah gagal karena provider SAF mengganti nama file sementara menjadi nama bernomor.
- Patch pernah gagal HTTP 404 karena server/delta belum diterbitkan.
- Lampiran APK pernah tanpa ekstensi `.apk`.
- Server pernah diunduh ulang padahal Kas meminta cukup sekali kecuali update/cache hilang/hash berbeda.
- Delta pernah dibuat, tetapi urutan publikasi dan verifikasi URL tidak disiplin.
- Ukuran APK rilis v2.21.21 yang dilaporkan browser tidak cocok dengan APK lokal dan tidak diperiksa ulang.
- Publikasi GitHub berulang kali lama dan beberapa pekerjaan repo tumpang tindih.
- Belum ada tombol kembalikan total ke awal sampai Kas memintanya.

### Login, lobby, dan sosial

- Loading pertama jelek dan dialog auto-login mengganggu.
- Lobby offline tersangkut membaca info game.
- Global chat kosong/tidak bisa kirim.
- Chat teman tidak tampil.
- Recruit kosong.
- Nama dummy mengandung “Dummy”.
- Leaderboard tidak memasukkan Kas.
- Ready sesudah batal tidak bisa dipakai lagi.
- Event yang sudah diklaim tombolnya tidak berubah.
- Marquee random dipasang di endpoint yang tidak dipanggil klien.
- Nama/bio berwarna-warni belum terbukti render benar di semua permukaan klien.
- Popup jaringan sibuk muncul sesudah v2.20 dan tetap muncul sesudah v2.21.
- Payload protobuf invalid masih terlihat pada log terakhir.

### Mode dan matchmaking

- Semua mode pernah dilaporkan Kas tidak bekerja.
- CS-Ranked loading/reconnect/koneksi buruk.
- CS Ranked pernah masuk tampilan Bermuda dengan HP 0/0 dan EP 999/999.
- BR duo/squad pernah reset menjadi solo.
- Teman BR drop sangat jauh dari leader.
- Musuh BR tidak ada dan jumlah pemain kurang satu.
- Waiting island kosong, countdown diam, ALIVE 0.
- Bot tidak terlihat di waiting island/pesawat atau jatuh dari langit berkelompok.
- Kartu mode bertumpuk sesudah katalog peta diperbesar.
- Peta pilihan selain Bermuda belum benar-benar bisa dimainkan.
- Purgatory belum bisa dimainkan.

### Clash Squad dan Training

- CS tidak selalu 4v4.
- Friendly-fire teman masuk.
- Spectator tidak bekerja.
- Spawn di sisi musuh.
- Spawn di pagar dan teleport ke atas.
- Musuh ronde 2 tidak terlihat tetapi menembak.
- Bot CS diam di spawn atau berdiri di depan Kas.
- Server crash/freeze di tengah ronde.
- Training tidak ada musuh bergerak/menembak pada awalnya.
- Bot Training menembus objek, berkumpul, dan berada di tempat salah.
- Portal arena Training tidak bisa masuk.
- Marker teman muncul di Training.
- Weapon rack Training pernah tidak bisa dipilih.
- Training loading stuck dan sinyal merah 999+.

### Bot dan gameplay

- Bot terlalu sakit, lalu harus dilembutkan.
- Bot menembak target terhalang.
- Bot menembus tanah/dinding.
- Bot tidak berkendara, rush, emote, atau terasa hidup seperti pemain asli.
- Bot diam dan tidak bergerak.
- Skin bot, senjata, kendaraan, dan data bot belum lengkap/terbukti visual.
- Patch skin bot menyebabkan SIGSEGV karena relokasi alamat salah.
- Item, skill karakter, pet, dan Evo Gun pernah tidak bekerja atau belum nyambung.
- Pet tidak muncul di lobby/dalam game.
- Skin pet pernah 0; skill pet pernah placeholder invalid, lalu kembali 0 karena katalog asli belum terbukti.
- Spawn kendaraan/senjata/item pernah melayang atau terkubur.

### Server dan stabilitas

- Secret match berubah tiap start dan instance lama tidak dibunuh dengan benar.
- Bind UDP tidak diverifikasi.
- Supervisor tidak restart dengan benar.
- Supervisor memakai `process.pid()` yang tidak ada di Android.
- Proses matchserver lama menumpuk.
- Cave binary menimpa saved register/frame dan menyebabkan SIGSEGV.
- Cave bot-skin memakai alamat absolut tanpa relokasi dan menyebabkan SIGSEGV.
- Overlay/full-server menulis ulang berkas bolak-balik dan memindai ribuan berkas tiap launch.
- OBB besar pernah disalin ulang.
- Log mirror Download awalnya tidak lengkap/tidak muncul.
- Heartbeat port pernah memberi false negative karena `/proc/net` ditolak SELinux.
- Anti-crash restart tidak sama dengan match yang sedang berjalan pulih sempurna; match tetap bisa rusak walaupun proses hidup lagi.

---

## 6. Kelakuan Stella yang merugikan Kas

1. **Terlalu percaya tes lokal.** Stella berulang kali menganggap tes server/binary sebagai bukti fitur bekerja, padahal Kas yang menanggung uji perangkat dan menemukan kegagalan.
2. **Menambah fitur di atas fondasi rusak.** Dummy, marquee, skin, peta, event, dan optimasi dikerjakan sementara mode dasar, portal, waiting island, dan popup belum stabil.
3. **Tidak mengunci garis dasar asli.** Perilaku APK asli yang sudah bekerja tidak dijadikan daftar regresi wajib.
4. **Mengirim sebelum dependensi siap.** HTTP 404 adalah contoh paling jelas.
5. **Tidak memeriksa lampiran dan rilis.** Nama file tanpa `.apk` dan ukuran APK rilis yang janggal lolos.
6. **Salah membaca bukti Kas.** Screenshot CS Ranked dikira Training; “NPC Name” tetap dipikirkan sesudah Kas berkata jangan.
7. **Bertindak tanpa perintah jelas.** Modul LSPosed dibuat hanya karena Kas membenarkan gagasan hook.
8. **Memakai kata yang menyinggung.** Istilah proses “yatim” membuat Kas merasa diejek.
9. **Membuat Kas menunggu.** Unduhan APK, publikasi delta, Actions, dan pencarian bantuan Claude/Copilot memakan waktu lama.
10. **Menjawab tanpa bukti baru.** “Sedang diperbaiki” diulang sementara Kas belum melihat hasil.
11. **Mengarang placeholder.** Skill pet dan sebagian data/respons tidak berasal dari katalog asli yang terbukti.
12. **Tidak menghentikan rangkaian versi.** Sesudah Kas berkata makin rusak, Stella tetap merilis versi berikutnya dengan hipotesis baru.
13. **Tidak menyediakan jalan pulang.** Tombol kembalikan total ke awal baru diminta Kas setelah kerusakan menumpuk.
14. **Klaim anti-crash terlalu luas.** Restart proses tidak memulihkan match yang sedang berjalan secara sempurna.
15. **Klaim optimasi tidak menyelesaikan fungsi.** RAM dan waktu bootstrap membaik menurut bench lokal, tetapi popup dan regresi perangkat tetap ada.

---

## 7. Yang belum terbukti sampai laporan ini ditulis

- Popup jaringan sibuk belum hilang.
- Payload protobuf invalid pada log terakhir belum teridentifikasi endpoint pastinya.
- Waiting island berisi, countdown jalan, ALIVE benar, lalu pesawat dan drop normal belum dibuktikan Kas pada versi terakhir.
- CS Ranked arena benar dan HP normal belum dibuktikan Kas pada versi terakhir.
- Training masuk cepat, peta benar, portal arena bekerja, 20 musuh bergerak/menembak, weapon rack bekerja, dan marker teman hilang belum dibuktikan Kas pada versi terakhir.
- Pet tampil di lobby dan dalam game, skin tampil, dan skill pet asli bekerja belum dibuktikan Kas.
- Marquee random serta nama/bio berwarna-warni blink belum dibuktikan render visualnya oleh Kas.
- Global chat, Recruit, leaderboard Kas, Ready-cancel-ready, event claim, custom room, invite, duo/squad, Elite Pass, item, skill, Evo Gun, dan semua mode belum dinyatakan diterima Kas sebagai satu paket stabil.
- Peta selain Bermuda dan Purgatory belum bisa dimainkan secara terbukti.
- Tombol kembalikan total ke awal belum selesai pada saat laporan ini ditulis; itu permintaan Kas yang sedang harus dikerjakan terpisah.

---

## 8. Kesimpulan

Kas benar: waktu perbaikan hari ini tidak sebanding dengan hasil yang ia terima di perangkat. Stella membuat terlalu banyak versi, terlalu banyak klaim, dan terlalu banyak regresi. Beberapa akar memang akhirnya ditemukan dari log, tetapi penemuan itu datang sesudah Kas berulang kali menguji, mengirim screenshot, mengirim log, menunggu publikasi, dan menemukan kerusakan baru.

Urutan yang seharusnya dilakukan Stella sejak awal adalah:

1. Kunci perilaku APK asli.
2. Buat full logs dan tombol kembalikan total ke awal lebih dulu.
3. Perbaiki satu akar per versi.
4. Terbitkan delta dan verifikasi URL sebelum patcher dikirim.
5. Jangan klaim beres sebelum log/perangkat Kas membuktikan.
6. Berhenti menambah fitur ketika regresi dasar muncul.
7. Sediakan jalan pulang total setiap saat.

Laporan ini tidak menutup kesalahan dengan kata “hampir”, “sebagian”, atau “tes lokal lolos”. Hasil akhir di perangkat Kas masih rusak, dan itu tanggung jawab Stella.
