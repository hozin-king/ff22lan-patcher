# Server lengkap (aset rilis terpisah)

`ff22server-full.zip` (15.161.671 byte, SHA-256
`7afacfa526d4fc5391857089bd16cba35b44f352539361526e3d517983b6ef37`)
tidak disimpan di repo dan tidak tertanam di APK patcher.

Paket ini diterbitkan sebagai aset rilis GitHub dengan tag tetap
`server-v2`:

https://github.com/hozin-king/ff22lan-patcher/releases/download/server-v2/ff22server-full.zip

Patcher mengunduhnya sekali saat Patch pertama, memverifikasi ukuran +
SHA-256 (konstanta di `ServerPackage.java`), lalu menyimpannya sebagai
cache di aplikasi. Bila server diperbarui: terbitkan tag `server-vN`
baru dan naikkan URL/ukuran/hash di `ServerPackage.java` bersamaan.
