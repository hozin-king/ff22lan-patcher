#!/usr/bin/env bash
# Build FF22LAN Patcher tanpa Gradle: javac -> d8 -> aapt2 -> zipalign -> apksigner.
set -euo pipefail

APP_SRC="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(dirname "$APP_SRC")"
SDK="${ANDROID_SDK:-$HOME/workspace/tools/android-sdk}"
BT="$SDK/build-tools/34.0.0"
ANDROID_JAR="$SDK/platforms/android-34/android.jar"
# d8 build-tools 34 NPE pada class hasil javac JDK 21; JDK 17 terbukti jalan.
export JAVA_HOME="${JAVA_HOME:-$HOME/workspace/tools/jdk17}"
export PATH="$JAVA_HOME/bin:$PATH"

# Keystore: di repo publik berkas ini TIDAK ikut; workflow menyuplai
# dari Secret KEYSTORE_B64 lewat KEYSTORE_PATH. Keystore yang sama juga
# harus tertanam sebagai aset patch/keystore.p12 (dipakai patcher saat
# runtime menandatangani hasil patch), jadi salin masuk sebelum aapt2.
KEY_ALIAS="${KEY_ALIAS:-ff22patch}"
KEYSTORE_PASS="${KEYSTORE_PASS:-ff22lan-patch}"
KEY_PASS="${KEY_PASS:-$KEYSTORE_PASS}"
if [ -n "${KEYSTORE_PATH:-}" ]; then
    if [ ! -f "$KEYSTORE_PATH" ]; then
        echo "ERROR: KEYSTORE_PATH=$KEYSTORE_PATH tidak ditemukan." >&2
        exit 1
    fi
    mkdir -p "$APP_SRC/assets/patch"
    cp "$KEYSTORE_PATH" "$APP_SRC/assets/patch/keystore.p12"
    echo "keystore <- Secret (KEYSTORE_PATH), ditanam ke aset patch"
fi
if [ ! -f "$APP_SRC/assets/patch/keystore.p12" ]; then
    echo "ERROR: keystore.p12 tidak ada. Di repo publik isi Secret" >&2
    echo "KEYSTORE_B64 (base64 keystore.p12) di Settings > Secrets >" >&2
    echo "Actions; workflow meneruskannya sebagai KEYSTORE_PATH." >&2
    exit 1
fi

BUILD="$APP_SRC/build"
OUT_APK="${1:-$ROOT/ff22lan-patcher.apk}"
rm -rf "$BUILD"
mkdir -p "$BUILD/classes" "$BUILD/dex"

echo "== sinkron aset patch (dex + overlay server) =="
# Sumber kebenaran di folder induk; bila tidak ada, pakai aset tertanam apa adanya.
if [ -f "$ROOT/classes3-patched.dex" ]; then
    cp "$ROOT/classes3-patched.dex" "$APP_SRC/assets/patch/classes3.dex"
    echo "classes3.dex <- classes3-patched.dex"
fi
if [ -f "$ROOT/classes3-minimal.dex" ]; then
    cp "$ROOT/classes3-minimal.dex" "$APP_SRC/assets/patch/classes3-minimal.dex"
    echo "classes3-minimal.dex <- classes3-minimal.dex (dari classes3 asli bersih)"
fi
if [ -f "$ROOT/classes3-mabar.dex" ]; then
    cp "$ROOT/classes3-mabar.dex" "$APP_SRC/assets/patch/classes3-mabar.dex"
    echo "classes3-mabar.dex <- classes3-mabar.dex (login asli utuh + GmOverlay)"
fi
if [ -f "$ROOT/classes3-minimal-gm.dex" ]; then
    cp "$ROOT/classes3-minimal-gm.dex" "$APP_SRC/assets/patch/classes3-minimal-gm.dex"
    echo "classes3-minimal-gm.dex <- classes3-minimal-gm.dex (gabungan dua langkah: login awal + GmOverlay)"
fi
# Patch minimal tidak membawa berkas server apa pun. Minimal+Mabar:
# overlay mabar/social/moderasi/log + antrean BR Ranked LAN,
# tertanam di patcher: tanpa unduh server, version.js tetap asli.
rm -rf "$APP_SRC/assets/patch/ff22patch-minimal" \
       "$APP_SRC/assets/patch/ff22patch-minimal-gm"
if [ -d "$ROOT/server-minimal-gm/src" ]; then
    mkdir -p "$APP_SRC/assets/patch/ff22patch-minimal-gm"
    cp -r "$ROOT/server-minimal-gm/src/." \
        "$APP_SRC/assets/patch/ff22patch-minimal-gm/"
    echo "overlay minimal+mabar: $(find "$APP_SRC/assets/patch/ff22patch-minimal-gm" -type f | wc -l) berkas mabar/social/moderasi/log + antrean BR Ranked"
fi
if [ -d "$ROOT/server-patch/src" ]; then
    # Server lengkap TIDAK tertanam lagi: patcher mengunduhnya sekali
    # dari aset rilis GitHub (tag server-v3, lihat ServerPackage.java),
    # memverifikasi SHA-256, lalu cache. Patcher tetap kecil.
    rm -rf "$APP_SRC/assets/patch/ff22patch"
    mkdir -p "$APP_SRC/assets/patch/ff22patch"
    cp -r "$ROOT/server-patch/src/." "$APP_SRC/assets/patch/ff22patch/"
    rm -f "$APP_SRC/assets/patch/ff22patch/ff22server-full.zip"
    echo "server lengkap: unduh terpisah dari GitHub (tidak tertanam)"
    python3 - "$APP_SRC/assets/patch/ff22patch" <<'PYEOF'
import hashlib, os, sys
base = sys.argv[1]
rels = []
for root, dirs, files in os.walk(base):
    for name in files:
        rel = os.path.relpath(os.path.join(root, name), base)
        if rel not in ("index.txt", "ff22server-full.zip"):
            rels.append(rel)
rels.sort()
# Manifest v2: dex PatchOverlay fail-closed memverifikasi count+size+SHA-256
# tiap berkas sebelum server dijalankan; format lama tanpa hash ditolak.
with open(os.path.join(base, "index.txt"), "w") as fh:
    fh.write("# ff22patch-manifest v2 count=%d\n" % len(rels))
    for rel in rels:
        data = open(os.path.join(base, rel), "rb").read()
        fh.write("%s=src/%s|%d|%s\n" % (rel, rel, len(data), hashlib.sha256(data).hexdigest()))
print("overlay server: %d berkas + index.txt (manifest v2)" % len(rels))
PYEOF
fi

echo "== javac =="
find "$APP_SRC/src" -name '*.java' > "$BUILD/sources.txt"
javac -encoding UTF-8 -source 8 -target 8 -cp "$ANDROID_JAR" \
    -d "$BUILD/classes" @"$BUILD/sources.txt"

echo "== d8 =="
jar cf "$BUILD/app.jar" -C "$BUILD/classes" .
"$BT/d8" --release --min-api 26 --lib "$ANDROID_JAR" \
    --output "$BUILD/dex" "$BUILD/app.jar"

echo "== aapt2 compile resources (logo/ikon) =="
"$BT/aapt2" compile --dir "$APP_SRC/res" -o "$BUILD/res.zip"

echo "== aapt2 link (manifest + resources + assets) =="
"$BT/aapt2" link \
    -o "$BUILD/patcher-unsigned.apk" \
    -I "$ANDROID_JAR" \
    --manifest "$APP_SRC/AndroidManifest.xml" \
    -A "$APP_SRC/assets" \
    "$BUILD/res.zip" \
    --min-sdk-version 26 \
    --target-sdk-version 34 \
    --version-code "$(sed -n 's/.*android:versionCode="\([0-9]*\)".*/\1/p' "$APP_SRC/AndroidManifest.xml" | head -1)" \
    --version-name "$(sed -n 's/.*android:versionName="\([^"]*\)".*/\1/p' "$APP_SRC/AndroidManifest.xml" | head -1)"

echo "== masukkan classes.dex =="
python3 - "$BUILD/patcher-unsigned.apk" "$BUILD/dex/classes.dex" <<'PY'
import sys, zipfile
apk, dex = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(apk, "a", zipfile.ZIP_STORED) as z:
    z.write(dex, "classes.dex")
PY

echo "== zipalign =="
"$BT/zipalign" -f -p 4 "$BUILD/patcher-unsigned.apk" "$BUILD/patcher-aligned.apk"

echo "== apksigner (keystore Secret/tertanam yang sama) =="
"$BT/apksigner" sign \
    --ks "$APP_SRC/assets/patch/keystore.p12" \
    --ks-key-alias "$KEY_ALIAS" \
    --ks-pass "pass:$KEYSTORE_PASS" \
    --key-pass "pass:$KEY_PASS" \
    --v1-signing-enabled false \
    --v2-signing-enabled true \
    --out "$OUT_APK" \
    "$BUILD/patcher-aligned.apk"

echo "== verifikasi =="
"$BT/apksigner" verify --verbose "$OUT_APK"
"$BT/zipalign" -c -p 4 "$OUT_APK" && echo "zipalign: OK"
ls -lh "$OUT_APK"
sha256sum "$OUT_APK"
