# Universal Patcher

Aplikasi Android kecil gaya LSPatch modular, Java murni, tanpa Gradle.
Logo/ikon adaptive terpasang dari `res/`. UI sederhana: pilih APK, tekan Patch — Patch langsung aktif sesudah APK valid, tanpa wajib memilih folder. Hasil default otomatis ditulis via MediaStore ke `Download/UniversalPatcher/ff22lan-patched.apk`, menimpa hasil lama secara atomik memakai berkas sementara `ff22lan-patched-tmp.apk` + cadangan `ff22lan-patched-backup.apk` (nama bernomor dari provider diterima dan dilacak via Uri, lalu dibersihkan). Bila MediaStore ditolak sebelum patch mulai, otomatis jatuh ke folder aplikasi `Android/data/<paket>/files/Download/UniversalPatcher/`. Opsi sekunder **Folder lain (opsional)** memakai SAF `OpenDocumentTree` untuk menulis `ff22lan-patched.apk` ke folder pilihan dengan timpa atomik yang sama (tmp/cadangan bernomor provider dilacak via Uri, sisa dibersihkan, rollback memulihkan hasil lama); pilihan diingat lewat izin persistable dan bisa dikembalikan ke Download otomatis. Root Download tidak dipaksakan (Android 11+ memblokir pemilihannya; pilih subfoldernya bila mau). Folder pilihan yang tidak bisa dipakai dilaporkan, tidak diam-diam dialihkan ke Download.

Fitur hasil patch: auto-login offline, guild + 20 player dummy,
V-Badge/Unlock-All otomatis, bot dummy training (bergerak, menembak,
respawn) dengan pilihan kesulitan **Diam / Santai / Normal / Brutal**.

1. **Identitas + modul** — hash SHA-256 APK utuh, parse package/
   versionName/versionCode dari atribut binary `AndroidManifest.xml`,
   pindai struktur/hash entri inti, lalu pilih tepat satu modul dari
   `core/module/ModuleRegistry`. Modul pertama hanya menerima FF22LAN
   1.70.0 arm64 yang terbukti; package/versi lain ditolak tanpa mengubah
   APK. Format: `../docs/MODULE_FORMAT.md`.
2. **Salin streaming** semua entri (STORED disalin apa adanya, DEFLATED
   di-inflate lalu di-deflate ulang), membuang tanda tangan lama
   `META-INF/MANIFEST.MF`, `*.SF`, `*.RSA`, `*.DSA`, `*.EC`
   (entri `META-INF` lain, mis. `services/`, dipertahankan).
3. **Ganti `classes3.dex`** dengan `assets/patch/classes3.dex` tertanam
   (ditambahkan bila belum ada).
4. **Overlay server** — `server-patch/src/**` disalin ke hasil sebagai
   `assets/ff22patch/<path relatif src>` plus `assets/ff22patch/index.txt`
   berformat `src=dst` (dst relatif folder server, mis.
   `handlers/GetFriend.js=src/handlers/GetFriend.js`), dibaca
   `PatchOverlay` di dex untuk menyalin berkas ke folder server.
5. **Patch byte `lib/arm64-v8a/libmatchserver.so`** — daftar terpusat di
   `core/MatchServerPatches.java` (satu-satunya tempat offset/byte;
   patch final tinggal mengganti daftar itu). Byte asli diverifikasi
   saat validasi (sebelum output dibuka) dan lagi saat menerapkan;
   sudah-terpatch diterima (idempotent), tidak cocok = patch ditolak.
   Entri ditulis STORED sejajar 4096 dengan CRC hasil patch.
6. **Kesulitan bot training** — pilihan UI ditulis ke hasil sebagai
   `assets/ff22patch/training-difficulty.txt` (satu token:
   `diam|santai|normal|brutal`).
7. **Alignment** — entri STORED `.so` sejajar 4096 byte, STORED lain
   sejajar 4 byte (padding extra field `0xd935` seperti zipalign).
8. **Tanda tangan APK Signature Scheme v2 murni Java**
   (`core/ApkSignerV2.java`) dengan keystore PKCS12 tertanam
   `assets/patch/keystore.p12`, alias `ff22patch`, password
   `ff22lan-patch` (memang diketahui patcher, gaya LSPatch — siapa pun
   yang mengekstrak APK patcher bisa memakai kunci ini).

Karena kunci tanda tangan berubah, APK lama harus di-uninstall sebelum
memasang hasil patch.

## Struktur

```
app-src/
  AndroidManifest.xml
  build.sh                 # javac -> d8 -> aapt2 -> zipalign -> apksigner
  src/id/hozinking/ff22lanpatcher/
    MainActivity.java      # UI sederhana: pilih APK + Patch; folder lain opsional (SAF)
    core/AtomicOutputCommitter.java # timpa output + rollback cadangan
    core/PatcherCore.java        # validasi + salin ZIP streaming + alignment
    core/MatchServerPatches.java # DAFTAR PATCH BYTE terpusat (ganti di sini)
    core/ApkSignerV2.java        # signer v2 murni Java
    core/module/                 # registry + deskriptor modul per app/versi
  res/                           # logo adaptive icon Universal Patcher
  assets/patch/
    classes3.dex           # payload = ../classes3-patched.dex (sinkron saat build)
    keystore.p12           # RSA 2048, alias ff22patch, pass ff22lan-patch
    ff22patch/**           # overlay server = ../server-patch/src/** + index.txt
  test/
    TestMain.java          # uji logika di JVM desktop
    ModuleRegistryTest.java # cocok/tolak/ambigu + AXML nyata opsional
    AtomicOutputCommitterTest.java # timpa output tetap + rollback + nama bernomor provider
    run-module-tests.sh     # jalankan tes registry modular
    make_synthetic_mini.py # APK mini lama; kini sengaja ditolak modul strict
```

Inti (`core/`) tidak bergantung pada Android sehingga logika zip/sign
yang sama persis diuji di desktop dan dipakai di perangkat.

## Build

```bash
bash build.sh            # hasil: ../ff22lan-patcher.apk
```

Membutuhkan JDK 17 (`~/workspace/tools/jdk17`; d8 build-tools 34 NPE pada class hasil javac JDK 21) dan Android SDK
build-tools 34.0.0 (`~/workspace/tools/android-sdk`); bisa dioverride
lewat `JAVA_HOME` / `ANDROID_SDK`.

## Desain env kesulitan bot training (untuk dex)

Dex saat ini memasang env tetap `MATCH_CS_BOT=1` saat menyalakan match
server. Mekanisme pilihan yang disiapkan patcher:

- Patcher menulis `assets/ff22patch/training-difficulty.txt` di APK
  hasil berisi komentar + satu token (`diam|santai|normal|brutal`,
  bawaan `normal`).
- `PatchOverlay` (dex) membaca berkas itu dari assets (bukan lewat
  index.txt; berkas ini tidak disalin ke folder server), memvalidasi
  token, dan menyimpannya untuk jalur penyalaan match server.
- Saat match server dinyalakan, dex memasang env:
  `MATCH_CS_BOT=1` dan `MATCH_CS_BOT_DIFFICULTY=<token>`.
  Berkas hilang/token tidak dikenal = pakai `normal`.
- Patch byte final libmatchserver membaca env itu untuk mengatur
  perilaku bot (diam / santai / normal / brutal).

Sisi patcher selesai; sisi dex (baca berkas + teruskan env) dan patch
byte final menyusul dari analisis.

## Batasan jujur

- APK hasil harus < 4 GiB dan < 65535 entri (ZIP64 tidak ditulis;
  ditolak dengan pesan jelas). FF22LAN (~913 MB, 738 entri) aman.
- Hanya tanda tangan v2 (minSdk patcher 26; APK hasil untuk perangkat
  Android 7.0+). Tidak ada v1/JAR signing.
- Entri ZIP terenkripsi atau metode kompresi selain STORED/DEFLATED
  ditolak.
- Belum diuji di perangkat fisik; logika zip/sign diuji di desktop
  terhadap APK mini + `apksigner verify` + `zipalign -c`.
