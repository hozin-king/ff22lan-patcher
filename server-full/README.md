# Server lengkap + delta kecil (aset rilis terpisah)

`ff22server-full.zip` (15.171.042 byte, SHA-256
`ac9a10a5b671722cefcc2f6ee25dcde84ea2220009552254ccfe4964536be645`)
tidak disimpan di repo dan tidak tertanam di APK patcher. Diterbitkan
sebagai aset rilis GitHub tag `server-v3`:

https://github.com/hozin-king/ff22lan-patcher/releases/download/server-v3/ff22server-full.zip

## Unduh sekali, update delta kecil

Identitas generasi server = SHA-256 manifest di dalam zip
(`.ff22server-full-manifest.txt`, daftar `path|ukuran|sha256` semua
berkas; basis server-v3 =
`42c673dc8bc98d672dbf7ecb3eecd86e97ab2ca13090b0ed95de57d8db0aa2c8`),
bukan hash byte zip. Alur di `ServerPackage.java`:

1. Cache manifest == target + semua berkas terverifikasi → pakai
   cache, nol unduhan.
2. Cache manifest == basis + ada delta → unduh `ff22server-delta.zip`
   kecil saja (hanya berkas overlay `server-patch/src` yang berubah;
   contoh snapshot 18 Des 2026: 16 berkas = 27.284 byte, ±556× lebih
   kecil dari full), terapkan atomik ke salinan cache, verifikasi hash
   tiap berkas + manifest hasil == target, baru tukar jadi cache baru.
3. Tidak ada cache valid → unduh full sekali (lalu delta bila full
   masih basis).

Delta gagal + tidak wajib (`DELTA_REQUIRED=false`): cache lama yang
masih valid tetap dipakai dengan peringatan log, delta dicoba lagi
Patch berikutnya — tidak unduh 15 MB. Delta wajib (server lama tidak
kompatibel dengan patcher): cache lama tidak dipakai; unduh full
generasi target bila tersedia, selain itu Patch berhenti dengan pesan
jelas. Cache lama tidak pernah dihapus sebelum pengganti terbukti
valid.

## Rilis update server (delta)

```sh
python3 tools/build-server-delta.py --delta-tag delta-v2 --also-base <target-manifest delta sebelumnya>
# menghasilkan server-full/ff22server-delta.zip + blok konstanta Java
```

Urutan rilis, jangan dibalik:

1. Jalankan skrip di atas dari overlay final (`server-patch/src`).
   Bila tidak ada perubahan, skrip berhenti — delta tidak diperlukan.
2. Terbitkan `ff22server-delta.zip` sebagai aset rilis tag `delta-vN`
   di GitHub **sebelum** patcher baru disebar.
3. Tempel blok konstanta keluaran skrip ke `ServerPackage.java`
   (`BASE/TARGET_MANIFEST_SHA256`, `DELTA_*`), naikkan versi patcher,
   build + rilis patcher seperti biasa.

Paket full hanya diterbitkan ulang (`server-vN` baru + konstanta
`DOWNLOAD_URL/EXPECTED_*/FULL_MANIFEST_SHA256`) bila basis berubah
besar (mis. `node_modules`) atau delta sudah > 1 MB (skrip
memperingatkan). Pengguna lama tetap bisa delta dari basis lama
selama `BASE_MANIFEST_SHA256` menunjuk generasi cache mereka; delta
hanya menerima basis yang tercantum di manifest deltanya.

Catatan: manifest aset patcher (`app-src/assets/.../index.txt`) dan
overlay adalah urusan rilis patcher, bukan delta server ini.
