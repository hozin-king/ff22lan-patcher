# Format modul patch universal

Patcher utama tidak menebak aplikasi dari nama berkas. Setiap APK dipindai
menjadi `ApkIdentity`, lalu semua modul terdaftar dinilai. Patch hanya jalan
bila tepat satu modul diterima dan executor modul itu terdaftar. Nol modul,
modul ambigu, entri duplikat, atau executor hilang berarti APK ditolak dan
tidak diubah.

## Identitas yang dipindai

- `packageName`, `versionName`, `versionCode` dari atribut elemen
  `<manifest>` pada binary `AndroidManifest.xml` (bukan tebakan string pool).
- SHA-256 APK utuh.
- Nama, ukuran, dan jumlah semua entri ZIP.
- SHA-256 entri identitas yang didaftarkan executor.
- Fakta struktural terverifikasi, misalnya byte patch pada library cocok
  atau sudah terpasang.
- Entri duplikat dicatat dan selalu menolak patch.

## Kontrak modul

Modul Java mengimplementasikan
`id.hozinking.ff22lanpatcher.core.module.PatchModule`:

| Bidang | Arti |
|---|---|
| `id()` | ID stabil unik, mis. `ff22lan-1.70.0-arm64` |
| `displayName()` | Nama yang ditampilkan ke pengguna |
| `priority()` | Pemecah seri yang dirancang; seri skor+prioritas tetap ditolak |
| `executorId()` | ID kode executor yang benar-benar mengubah APK |
| `assetRoot()` | Akar aset modul di APK patcher |
| `evaluate(identity)` | Skor, alasan cocok, dan alasan tolak |

Aturan wajib `evaluate`:

1. Package dan versi harus cocok persis, kecuali modul memang membuktikan
   rentang versi aman dari dump/REA.
2. Entri wajib dan ABI harus lengkap.
3. Hash APK utuh yang dikenal boleh jadi bukti kuat. APK hasil patch ulang
   boleh diterima hanya bila hash entri inti yang tidak diubah, struktur,
   dan fakta byte tetap terverifikasi.
4. Salah satu bukti wajib gagal = `reject(...)`, bukan peringatan.
5. Modul tidak boleh mengklaim aplikasi/versi yang belum dibedah.

## Menambah aplikasi atau versi baru

1. Dump full dan REA APK target: package, versi, ABI, struktur entri,
   hash APK, hash entri inti, library/dex/aset yang diubah, dan bukti
   round-trip/idempotent.
2. Buat deskriptor modul baru di `core/module/` dan daftarkan di
   `ModuleRegistry.builtIns()`.
3. Simpan payload di `app-src/assets/modules/<module-id>/` untuk modul baru.
   Modul FF22LAN pertama mempertahankan akar lama `assets/patch/` agar
   payload server/CS yang sudah ada tidak berpindah.
4. Tambahkan executor di `PatcherCore` dan daftarkan ID-nya. Deskriptor
   tanpa executor sengaja ditolak saat validasi.
5. Tambahkan manifest cermin `modules/<module-id>/module.json`.
6. Tambahkan tes: APK cocok, package salah, versi lebih tinggi tanpa modul,
   struktur kurang, hash berubah, dan ambigu.
7. Build lewat GitHub Actions; uji perangkat tetap wajib sebelum mengklaim
   fitur bekerja di game.

## Manifest cermin `module.json`

`module.json` adalah dokumentasi mesin untuk repo/tooling. Sumber kebenaran
runtime saat ini adalah deskriptor Java, karena operasi patch memerlukan
kode executor terverifikasi, bukan perintah bebas dari JSON.

```json
{
  "schema": 1,
  "id": "contoh-1.0.0-arm64",
  "displayName": "Contoh 1.0.0 arm64-v8a",
  "executorId": "contoh-v1",
  "assetRoot": "modules/contoh-1.0.0-arm64",
  "match": {
    "packageName": "com.contoh.app",
    "versionName": "1.0.0",
    "versionCode": 100,
    "knownApkSha256": ["<sha256>"],
    "requiredEntries": ["AndroidManifest.xml", "classes.dex"],
    "unchangedEntrySha256": {
      "AndroidManifest.xml": "<sha256>"
    },
    "requiredFacts": {
      "library.patchBytes": "verified"
    }
  }
}
```

## Modul pertama

`ff22lan-1.70.0-arm64` hanya menerima FF22LAN
`com.smokeydev.ff22lan`, versionName `1.70.0`, versionCode `2019114971`,
struktur arm64 lengkap, hash entri inti cocok, dan byte
`lib/arm64-v8a/libmatchserver.so` terverifikasi. Package Free Fire asli dan
versi FF22LAN lebih tinggi ditolak sampai modulnya dibuat dari dump/REA
versi tersebut.
