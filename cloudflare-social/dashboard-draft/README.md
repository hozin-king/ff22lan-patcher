# Dashboard Publik Agregat — Draf

Draf halaman status publik FF22LAN Social: beban server, pengguna online,
jumlah chat, latensi, status layanan, grafik ringan 6 jam, dan panel
Akun Terdaftar (v2.49: total akun + maks 100 terbaru berisi nama, ID,
guild, status online, atas permintaan Kas; v2.49.2: + kolom Cloud
berisi jumlah replay/map terunduh/backsound dimiliki per akun).
Tanpa isi chat, IP, email,
profile_id, public key, atau alamat jaringan.

**Terintegrasi v2.41.0** mengikuti [`CONTRACT.md`](./CONTRACT.md):
Worker menyajikan halaman ini di `GET /status` dan agregat di
`GET /v1/public/stats` (`../src/public-stats.js`). Aset di `public/`
tetap sumber kebenaran; `../src/dashboard-assets.js` dibangkitkan dari
sini oleh `../scripts/build-dashboard-assets.mjs` (jalankan ulang
sesudah mengubah `public/`). Belum deploy — sesudah deploy URL-nya
`https://ff22-social.<akun>.workers.dev/status`.

## Isi

| Berkas | Fungsi |
|---|---|
| `CONTRACT.md` | Kontrak endpoint agregat `GET /v1/public/stats`, aturan privasi, header, checklist integrasi |
| `public-stats.schema.json` | JSON Schema respons (`additionalProperties: false`) |
| `example-response.json` | Contoh respons yang sesuai kontrak |
| `public/index.html` | Halaman dashboard (semantik, aksesibel, CSP ketat) |
| `public/dashboard.css` | Gaya tanpa sumber daya eksternal; terang/gelap mengikuti sistem |
| `public/dashboard.js` | Ambil data, validasi daftar-izin, grafik SVG tanpa pustaka |
| `test/dashboard-static.test.mjs` | Tes statis + tes logika sanitasi |

## Pratinjau

Sajikan folder ini dengan server statis apa pun, lalu buka mode demo
(data contoh berlabel jelas, tanpa memanggil endpoint):

```sh
cd cloudflare-social/dashboard-draft
python3 -m http.server 8000
# buka http://localhost:8000/public/?demo=1
```

Tanpa `?demo=1`, halaman memanggil `GET /v1/public/stats` pada origin yang
sama (ada sejak v2.41.0 di Worker; pada pratinjau statis lokal endpoint
itu tidak ada, jadi halaman menampilkan keadaan "belum tersedia" — itu
perilaku yang benar, bukan bug). Data contoh tidak pernah dipakai
sebagai pengganti data nyata yang gagal dimuat.

## Jaminan privasi & keamanan (ringkas)

- Jendela tetap, tanpa parameter query: tidak ada potongan data per
  pengguna/kanal/wilayah yang bisa diminta.
- Nilai < 5 disembunyikan (`null`), beban dibulatkan kelipatan 5%,
  latensi kelipatan 10 ms, data ditunda dan dirata-rata 5 menit.
- Klien membuang semua field di luar kontrak, menyembunyikan ulang nilai
  kecil, dan membulatkan ulang sebelum menampilkan.
- Semua teks server ditampilkan lewat `textContent`; grafik dibangun
  dengan `createElementNS`. Tidak ada skrip/gaya inline, sumber daya
  eksternal, cookie, penyimpanan lokal, atau analitik.
- Permintaan data memakai `credentials: "omit"` dan timeout 5 detik;
  pembaruan otomatis 60 detik, berhenti saat tab tersembunyi.
- Kegagalan muat mempertahankan data baik terakhir dengan label basi,
  tidak mengarang angka.

## Tes

```sh
node --test dashboard-draft/test/*.test.mjs
```

Tes memeriksa: tidak ada field terlarang/sumber daya eksternal/`innerHTML`
di aset publik, CSP dan mode demo berlabel, kontrak memuat aturan
supresi/pembulatan/cache, skema menolak field ekstra, contoh respons hanya
memakai field kontrak, dan logika sanitasi membuang field pribadi,
menyembunyikan nilai kecil, membulatkan, serta membatasi deret riwayat.

## Integrasi (selesai v2.41.0)

1. `GET /v1/public/stats` di Worker sesuai `CONTRACT.md`
   (agregasi di server, supresi + pembulatan + cache edge + ETag).
2. `public/` disajikan Worker di `/status` dari aset tertanam
   `../src/dashboard-assets.js`, header keamanan dari kontrak.
3. Checklist penerimaan di akhir `CONTRACT.md` tercentang; tes
   `../test/public-stats.test.mjs` + tes statis folder ini hijau.
   Deploy tetap menunggu kredensial Kas (migrasi dulu, baru deploy).
