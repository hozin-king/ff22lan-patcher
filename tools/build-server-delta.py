#!/usr/bin/env python3
"""Bangun paket delta kecil server FF22LAN dari basis full + overlay.

Delta berisi HANYA berkas yang berubah/baru dibanding manifest di
dalam ff22server-full.zip basis (overlay server-patch/src dipetakan ke
src/<rel>), plus manifest delta. Patcher yang sudah punya cache basis
cukup mengunduh delta ini (puluhan KB), bukan full 15 MB lagi.

Contoh (rilis delta pertama dari basis server-v3):
  python3 tools/build-server-delta.py --delta-tag delta-v1
  # -> server-full/ff22server-delta.zip + blok konstanta Java

Lalu: terbitkan ff22server-delta.zip sebagai aset rilis tag delta-vN
SEBELUM patcher dengan konstanta baru disebar, tempel blok konstanta
ke ServerPackage.java (TARGET/BASE/DELTA_*), build patcher seperti
biasa. Paket full tidak perlu diterbitkan ulang kecuali basis berubah
besar atau delta sudah tidak kecil (skrip memperingatkan > 1 MB).

Pilihan tambahan:
  --add lokal=path/server   berkas berubah di luar overlay (bisa ulang)
  --delete path/server      berkas dihapus dari server (bisa ulang)
  --required                delta wajib kompatibilitas (DELTA_REQUIRED)
  --base/--overlay/--out    ganti lokasi bawaan
"""
import argparse
import hashlib
import os
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MANIFEST_NAME = ".ff22server-full-manifest.txt"
DELTA_MANIFEST_NAME = ".ff22server-delta-manifest.txt"
FIXED_TIME = (2026, 12, 18, 0, 0, 0)
REPO = "hozin-king/ff22lan-patcher"


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def parse_manifest(data):
    lines = data.decode("utf-8").split("\n")
    if not lines or not lines[0].startswith("# ff22server-full v2 count="):
        sys.exit("manifest basis tidak dikenal formatnya")
    entries = {}
    for line in lines[1:]:
        line = line.strip()
        if not line:
            continue
        path, size, digest = line.split("|")
        entries[path] = (int(size), digest)
    count = int(lines[0].split("count=", 1)[1])
    if len(entries) != count:
        sys.exit("manifest basis rusak: count=%d isi=%d" % (count, len(entries)))
    return entries


def build_manifest(entries):
    lines = ["# ff22server-full v2 count=%d" % len(entries)]
    for path in sorted(entries):
        size, digest = entries[path]
        lines.append("%s|%d|%s" % (path, size, digest))
    return ("\n".join(lines) + "\n").encode("utf-8")


def safe_path(path):
    parts = path.split("/")
    return (path and not path.startswith("/") and "\\" not in path
            and ":" not in path and all(p not in ("", ".", "..") for p in parts)
            and path not in (MANIFEST_NAME, DELTA_MANIFEST_NAME))


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--base", default=os.path.join(ROOT, "server-full/ff22server-full.zip"))
    ap.add_argument("--overlay", default=os.path.join(ROOT, "server-patch/src"))
    ap.add_argument("--out", default=os.path.join(ROOT, "server-full/ff22server-delta.zip"))
    ap.add_argument("--delta-tag", default="delta-v1")
    ap.add_argument("--add", action="append", default=[], metavar="LOKAL=PATH/SERVER")
    ap.add_argument("--delete", action="append", default=[], metavar="PATH/SERVER")
    ap.add_argument("--also-base", action="append", default=[],
                    metavar="SHA256",
                    help="manifest generasi cache lain yang delta kumulatif ini juga bisa diterapkan padanya (bisa ulang)")
    ap.add_argument("--required", action="store_true",
                    help="server basis tidak kompatibel dengan patcher baru")
    args = ap.parse_args()

    with zipfile.ZipFile(args.base) as z:
        base_manifest = z.read(MANIFEST_NAME)
    base_entries = parse_manifest(base_manifest)
    base_sha = sha256(base_manifest)

    # Kumpulkan berkas calon: overlay src/<rel> + --add eksplisit.
    candidates = {}
    for root, dirs, names in os.walk(args.overlay):
        dirs.sort()
        for name in sorted(names):
            local = os.path.join(root, name)
            rel = os.path.relpath(local, args.overlay).replace(os.sep, "/")
            candidates["src/" + rel] = local
    for spec in args.add:
        local, sep, server_path = spec.partition("=")
        if not sep or not safe_path(server_path):
            sys.exit("--add tidak valid: %r (format lokal=path/server)" % spec)
        candidates[server_path] = local

    changes = {}   # path -> (data, size, sha)
    unchanged = 0
    for path in sorted(candidates):
        if not safe_path(path):
            sys.exit("path server tidak aman: %r" % path)
        with open(candidates[path], "rb") as f:
            data = f.read()
        digest = sha256(data)
        if base_entries.get(path) == (len(data), digest):
            unchanged += 1
        else:
            changes[path] = (data, len(data), digest)

    deletes = []
    for path in args.delete:
        if not safe_path(path) or path not in base_entries:
            sys.exit("--delete tidak ada di basis / tidak aman: %r" % path)
        if path in changes:
            sys.exit("--delete bentrok dengan berkas berubah: %r" % path)
        deletes.append(path)

    if not changes and not deletes:
        print("Tidak ada perubahan dari basis; delta tidak diperlukan "
              "(target == basis %s)." % base_sha)
        return 2

    target_entries = dict(base_entries)
    for path in deletes:
        del target_entries[path]
    for path, (_, size, digest) in changes.items():
        target_entries[path] = (size, digest)
    target_sha = sha256(build_manifest(target_entries))

    delta_lines = ["# ff22server-delta v1",
                   "base-manifest-sha256=" + base_sha]
    for extra in args.also_base:
        if len(extra) != 64 or any(c not in "0123456789abcdef" for c in extra):
            sys.exit("--also-base tidak valid: %r" % extra)
        if extra != base_sha:
            delta_lines.append("base-manifest-sha256=" + extra)
    delta_lines.append("target-manifest-sha256=" + target_sha)
    for path in sorted(changes):
        _, size, digest = changes[path]
        delta_lines.append("%s|%d|%s" % (path, size, digest))
    for path in sorted(deletes):
        delta_lines.append("-" + path)
    delta_manifest = ("\n".join(delta_lines) + "\n").encode("utf-8")

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with zipfile.ZipFile(args.out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        zi = zipfile.ZipInfo(DELTA_MANIFEST_NAME, FIXED_TIME)
        zi.compress_type = zipfile.ZIP_DEFLATED
        z.writestr(zi, delta_manifest)
        for path in sorted(changes):
            zi = zipfile.ZipInfo(path, FIXED_TIME)
            zi.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(zi, changes[path][0])

    # Periksa diri: baca ulang delta, rekonstruksi manifest target.
    with zipfile.ZipFile(args.out) as z:
        names = set(z.namelist())
        assert names == set(changes) | {DELTA_MANIFEST_NAME}, names
        for path, (_, size, digest) in changes.items():
            data = z.read(path)
            assert len(data) == size and sha256(data) == digest, path
    assert sha256(build_manifest(target_entries)) == target_sha

    with open(args.out, "rb") as f:
        delta_bytes = f.read()
    delta_size = len(delta_bytes)
    delta_sha = sha256(delta_bytes)
    new_count = sum(1 for p in changes if p not in base_entries)
    print("basis manifest : %s" % base_sha)
    print("target manifest: %s" % target_sha)
    print("berubah=%d baru=%d dihapus=%d overlay-sama=%d"
          % (len(changes) - new_count, new_count, len(deletes), unchanged))
    print("delta          : %s (%d byte, %.1f KB) sha256=%s"
          % (args.out, delta_size, delta_size / 1024.0, delta_sha))
    if delta_size > 1024 * 1024:
        print("PERINGATAN: delta > 1 MB, sudah tidak kecil; pertimbangkan "
              "menerbitkan paket full basis baru (server-vN).")
    print()
    print("// --- tempel ke ServerPackage.java sesudah delta diterbitkan "
          "sebagai tag %s ---" % args.delta_tag)
    print('public static final String BASE_MANIFEST_SHA256 =')
    print('        "%s";' % base_sha)
    print('public static final String TARGET_MANIFEST_SHA256 =')
    print('        "%s";' % target_sha)
    print('public static final String DELTA_DOWNLOAD_URL =')
    print('        "https://github.com/%s/releases/download/"' % REPO)
    print('                + "%s/ff22server-delta.zip";' % args.delta_tag)
    print("public static final long DELTA_EXPECTED_SIZE = %dL;" % delta_size)
    print('public static final String DELTA_EXPECTED_SHA256 =')
    print('        "%s";' % delta_sha)
    print("public static final boolean DELTA_REQUIRED = %s;"
          % ("true" if args.required else "false"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
