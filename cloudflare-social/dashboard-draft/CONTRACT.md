# Kontrak Endpoint Agregat Publik — FF22LAN Social

Dokumen ini adalah kontrak endpoint agregat publik. **Terintegrasi
v2.41.0**: Worker menyajikan halaman di `GET /status` (+
`/status/dashboard.css`, `/status/dashboard.js`, dibangkitkan dari
`public/` oleh `scripts/build-dashboard-assets.mjs`) dan agregat di
`GET /v1/public/stats` (`src/public-stats.js`, migrasi
`0004_public_stats.sql`). Belum deploy — menunggu kredensial Kas;
sesudah deploy URL-nya `https://ff22-social.<akun>.workers.dev/status`.

## Prinsip

Dashboard publik menampilkan **angka agregat kasar** plus, sejak v2.49
atas permintaan eksplisit Kas, **daftar akun terdaftar terbatas**:
`accounts_total` (jumlah profil di D1) dan `accounts` maks 100 akun
terbaru berisi hanya `nickname`, `uid`, guild (`guild` {name, tag} atau
null, plus `guild_name`/`guild_tag`), `online` boolean, dan sejak
v2.49.2 jumlah cloud sync per akun (`replay_count`, `maps_downloaded`,
`backsound_owned` — hitungan saja, tanpa isi/id replay/map/item). Di luar itu
tetap tidak ada isi chat, alamat jaringan, email, profile_id, public
key, bio, token, atau rincian per kanal/per wilayah dalam bentuk apa pun.

Pertahanan berlapis:

1. Server hanya menghitung agregat dengan jendela tetap (lihat di bawah).
2. Nilai kecil disembunyikan (supresi ambang minimum), nilai lain dibulatkan.
3. Data ditunda dan dirata-rata, bukan real-time per detik.
4. Klien dashboard memvalidasi dengan daftar-izin (allowlist) dan membuang
   semua field tak dikenal sebelum ditampilkan, serta menyembunyikan ulang
   nilai di bawah ambang dan membulatkan ulang — jadi kesalahan server pun
   tidak langsung bocor ke tampilan.

## Endpoint

```
GET /v1/public/stats
```

- Publik, tanpa auth, tanpa cookie. Klien wajib memakai
  `credentials: "omit"`; server tidak boleh membaca sesi untuk endpoint ini.
- **Tanpa parameter query.** Jendela waktu, kanal, dan potongan data bersifat
  tetap. Parameter apa pun (mis. rentang waktu bebas, kanal, wilayah) harus
  diabaikan atau ditolak `400` — parameter bebas memungkinkan serangan
  selisih (differencing) untuk mengisolasi aktivitas satu orang.
- Hanya `GET` (dan `HEAD`). Method lain `405`.
- Respons di-cache di edge: agregat dihitung paling sering sekali per
  60 detik, bukan per permintaan.

Header respons yang wajib:

```
Content-Type: application/json; charset=utf-8
Cache-Control: public, max-age=30, s-maxage=60, stale-while-revalidate=120
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
```

- ETag/304 dianjurkan (pola yang sama seperti manifest event).
- CORS: utamakan same-origin (dashboard disajikan dari origin yang sama).
  Bila memang harus lintas origin, `Access-Control-Allow-Origin: *` boleh
  **hanya** untuk endpoint ini dan **tanpa**
  `Access-Control-Allow-Credentials`.
- Rate limit per alamat jaringan di edge tetap berlaku seperti endpoint
  publik lain, tetapi alamat itu tidak pernah masuk respons/log dashboard.
- Jangan sertakan versi build, hostname, region/colo, nama tabel, atau
  rincian infrastruktur lain.

## Bentuk respons

Skema mesin: [`public-stats.schema.json`](./public-stats.schema.json)
(`additionalProperties: false` di semua tingkat). Contoh:
[`example-response.json`](./example-response.json).

| Field | Tipe | Arti | Aturan privasi/presisi |
|---|---|---|---|
| `schema_version` | integer | Versi kontrak | Selalu `1` untuk kontrak ini |
| `generated_at` | string ISO-8601 UTC | Waktu agregat dibuat | Dibulatkan ke menit; data tertunda ≥ 1 menit dari kejadian |
| `status` | enum | `operational` / `degraded` / `maintenance` / `down` | Diturunkan dari error rate + latensi, bukan dari pengguna tertentu |
| `online_5m_avg` | integer \| null | Rata-rata pengguna aktif 5 menit terakhir | `null` bila < 5 (supresi); bukan hitungan sesaat |
| `chat_last_1h` | integer \| null | Total pesan 1 jam terakhir, semua kanal digabung | `null` bila < 5; **tidak** dipecah global vs DM |
| `chat_last_24h` | integer \| null | Total pesan 24 jam terakhir, semua kanal digabung | `null` bila < 5 |
| `load_percent` | integer 0–100 | Beban server (definisi internal integrator: mis. gabungan CPU/permintaan terhadap kapasitas) | Kelipatan 5 |
| `latency_p50_ms` | integer \| null | Latensi median 5 menit terakhir | Kelipatan 10 ms; `null` bila sampel < 20 |
| `latency_p95_ms` | integer \| null | Latensi persentil-95 5 menit terakhir | Kelipatan 10 ms; `null` bila sampel < 20 |
| `error_rate_percent_1h` | number \| null | Persentase respons 5xx 1 jam terakhir | 1 angka desimal; `null` bila sampel < 20 |
| `requests_per_minute_5m_avg` | integer \| null | Rata-rata permintaan/menit 5 menit terakhir | Kelipatan 10; `null` bila < 10 |
| `uptime_percent_30d` | number \| null | Uptime 30 hari | 1 angka desimal; `null` bila belum ada data |
| `history` | array ≤ 72 titik | Deret 6 jam terakhir, interval 5 menit | Kronologis, selaras batas 5 menit; titik kosong = `null`, bukan 0 palsu |
| `accounts_total` | integer \| null | Jumlah profil terbaca di D1 (v2.49) | Hitungan persis; `null` bila gagal dihitung |
| `accounts` | array ≤ 100 | Akun terbaru: `nickname`, `uid`, `guild` {name, tag} \| null, `guild_name`, `guild_tag`, `online`, `replay_count`, `maps_downloaded`, `backsound_owned` | Hanya sembilan field itu; tanpa IP/email/profile_id/public key/bio/isi cloud sync |

Titik `history[]`:

| Field | Tipe | Aturan |
|---|---|---|
| `t` | string ISO-8601 UTC | Awal bucket 5 menit |
| `online` | integer \| null | Rata-rata bucket; `null` bila < 5 |
| `chat_count` | integer \| null | Pesan dalam bucket, semua kanal digabung; `null` bila < 5 |
| `load_percent` | integer \| null | Kelipatan 5 |
| `latency_p95_ms` | integer \| null | Kelipatan 10 ms; `null` bila sampel bucket < 20 |

Semantik `null`: "disembunyikan karena terlalu kecil" **atau** "belum ada
data". Klien menampilkannya sebagai `—` / celah pada grafik, tidak pernah
sebagai 0 dan tidak pernah menebak nilai aslinya.

### Yang dilarang keras di respons

Isi/teks pesan; judul/nama kanal; bio, avatar; alamat jaringan; email;
profile_id; public key; user-agent; token/sesi; hitungan per pengguna,
per kanal, per wilayah, atau per jam yang lebih halus dari bucket di
atas; waktu kejadian persis per detik; pesan error mentah dari database.
Pengecualian v2.49 hanya `accounts` di atas (nickname, uid, guild,
online, + jumlah cloud sync v2.49.2) sesuai permintaan Kas.

## Cara menghitung (panduan integrator, bukan skema final)

Nama tabel di bawah adalah placeholder — sesuaikan dengan skema nyata saat
integrasi, tanpa mengubah bentuk respons:

```sql
-- Online: hitung sesi aktif unik, kembalikan HANYA hitungannya.
SELECT COUNT(DISTINCT <kunci_sesi>) AS n
FROM <tabel_sesi>
WHERE <terakhir_aktif> >= :now - 300;

-- Chat: hitung baris saja, jangan pernah SELECT isi/pengirimnya.
SELECT COUNT(*) AS n
FROM <tabel_pesan>
WHERE <dibuat_pada> >= :now - 3600;
```

Aturan hitung:

- Agregasi dilakukan di SQL/server; baris mentah tidak pernah meninggalkan
  server untuk endpoint ini.
- Terapkan supresi (< 5 → `null`), pembulatan, dan penundaan **di server**
  sebelum serialisasi; klien mengulanginya sebagai pertahanan kedua.
- Beban/latensi/error rate diambil dari metrik platform atau counter
  internal agregat, bukan dari log per permintaan yang memuat identitas.
- Bila D1/platform tidak menyediakan metrik beban yang jujur, kirim
  `load_percent` dari proksi yang terdefinisi (mis. permintaan/menit
  terhadap kapasitas terukur) dan catat definisinya di README integrasi —
  jangan mengarang angka CPU.
- Kegagalan menghitung sebagian metrik → field itu `null` dan `status`
  menjadi `degraded`; kegagalan total → `503` dengan badan JSON minimal
  `{"error":"unavailable"}` tanpa rincian internal. Dashboard menampilkan
  keadaan "tidak tersedia" dan mempertahankan data baik terakhir dengan
  label basi (stale).

## Keamanan halaman dashboard

Saat halaman disajikan Worker (mis. `GET /status`), kirim header:

```
Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
Cache-Control: public, max-age=300
```

Halaman draf ini sudah mematuhinya: tanpa sumber daya eksternal, tanpa
skrip/gaya inline, tanpa cookie/localStorage/analitik, tanpa `innerHTML`
untuk data server (semua teks lewat `textContent`, grafik SVG dibangun
dengan `createElementNS`).

## Checklist penerimaan integrasi

- [x] `GET /v1/public/stats` tanpa auth mengembalikan persis skema di atas.
- [x] Respons lolos validasi `public-stats.schema.json`; tidak ada field ekstra.
- [x] Dengan < 5 pengguna/pesan, field terkait `null`, bukan angka kecil.
- [x] Parameter query tidak mengubah potongan data yang dikembalikan.
- [x] Header cache + keamanan sesuai kontrak; ETag/304 bekerja.
- [x] `accounts_total` + `accounts` (maks 100) hanya berisi nickname,
      uid, guild, online, jumlah cloud sync; panel Akun Terdaftar
      menampilkannya (kolom Cloud: Replay/Map/Suara).
- [x] Dashboard menampilkan data nyata; mode `?demo=1` hanya untuk pratinjau
      dan berlabel jelas sebagai data contoh.
- [x] Tes statis draf ini tetap hijau:
      `node --test dashboard-draft/test/*.test.mjs`

## Definisi metrik terintegrasi (v2.41.0, jujur)

- `online_5m_avg`: `COUNT(DISTINCT uid)` sesi dengan aktivitas
  terautentikasi (`sessions.last_seen_at`, maks 1 tulis/menit/sesi)
  dalam jendela 5 menit tertunda >= 1 menit; supresi < 5.
- `chat_last_1h` / `chat_last_24h` / `history[].chat_count`:
  `COUNT(*)` `chat_messages` semua kanal digabung, jendela tertunda;
  isi/pengirim tidak pernah dibaca untuk endpoint ini.
- Permintaan/latensi/error: counter agregat per bucket 5 menit
  (`public_stats_buckets`, tanpa identitas/alamat) untuk API `/v1/*`
  selain stats itu sendiri; latensi histogram kasar waktu handler
  (bin atas 10–6400 ms), p50/p95 dari bucket lengkap terakhir,
  `null` bila sampel < 20. Error rate dari bucket 1 jam terakhir.
- `load_percent`: **proksi terdefinisi, bukan CPU** —
  permintaan/menit bucket lengkap terakhir dibagi kapasitas proksi
  `FF22_PUBLIC_STATS_CAPACITY_RPM` (bawaan 1000/menit, var di
  `wrangler.toml`) x 100, kelipatan 5, jepit 0–100.
- `history[].online`: snapshot maksimum `online_5m` yang tercatat
  saat agregat dihitung dalam bucket itu; belum pernah dihitung =
  `null`. Retensi bucket 31 hari.
- `uptime_percent_30d`: `null` — belum ada monitor uptime eksternal,
  angka tidak dikarang.
- `status`: `degraded` bila error rate 1 jam >= 5% atau p95 >= 2000 ms
  (sampel cukup) atau sebagian metrik gagal dihitung; selain itu
  `operational`. Kegagalan total `503 {"error":"unavailable"}`.
- Cache: header edge sesuai kontrak + cache in-isolate 60 detik +
  ETag/304. Query apa pun ditolak `400`; method selain GET/HEAD `405`.
  Rate limit penonton dashboard tidak disimpan di D1 (tanpa alamat
  jaringan); perlindungan beban dari cache.
