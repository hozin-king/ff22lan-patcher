# Server lengkap (aset rilis terpisah)

`ff22server-full.zip` (15.149.798 byte, SHA-256
`be52df318f737a2569fcaf61e7ebcaa5552457a4f363e21885ff60d3f6c3b9c4`)
tidak disimpan di repo dan tidak tertanam di APK patcher.

Paket ini diterbitkan sebagai aset rilis GitHub dengan tag tetap
`server-v1`:

https://github.com/hozin-king/ff22lan-patcher/releases/download/server-v1/ff22server-full.zip

Patcher mengunduhnya sekali saat Patch pertama, memverifikasi ukuran +
SHA-256 (konstanta di `ServerPackage.java`), lalu menyimpannya sebagai
cache di aplikasi. Bila server diperbarui: terbitkan tag `server-vN`
baru dan naikkan URL/ukuran/hash di `ServerPackage.java` bersamaan.
