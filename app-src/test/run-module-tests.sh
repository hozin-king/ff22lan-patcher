#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
if [ -z "${JAVA_HOME:-}" ]; then
  if [ -x "$HOME/workspace/tools/jdk17/bin/javac" ]; then
    JAVA_HOME="$HOME/workspace/tools/jdk17"
  else
    JAVA_HOME="$(dirname "$(dirname "$(readlink -f "$(command -v javac)")")")"
  fi
fi
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT
# Repo publik tidak membawa keystore.p12 (dari Secret). Tes yang butuh
# keystore memakai KEYSTORE_PATH bila ada; bila tidak, buat keystore uji
# sementara alias/password sama seperti konstanta PatcherCore.
if [ -z "${KEYSTORE_PATH:-}" ] && [ ! -f "$ROOT/app-src/assets/patch/keystore.p12" ]; then
  "$JAVA_HOME/bin/keytool" -genkeypair -alias ff22patch -keyalg RSA \
    -keysize 2048 -validity 365 -storetype PKCS12 \
    -keystore "$OUT/test-keystore.p12" \
    -storepass ff22lan-patch -keypass ff22lan-patch \
    -dname "CN=ff22patch-test" >/dev/null 2>&1
  export KEYSTORE_PATH="$OUT/test-keystore.p12"
  echo "keystore uji sementara dibuat (repo publik tanpa keystore)"
fi
find "$ROOT/app-src/src/id/hozinking/ff22lanpatcher/core" -name '*.java' > "$OUT/sources.txt"
echo "$ROOT/app-src/test/ModuleRegistryTest.java" >> "$OUT/sources.txt"
echo "$ROOT/app-src/test/AtomicOutputCommitterTest.java" >> "$OUT/sources.txt"
echo "$ROOT/app-src/test/ServerPackageTest.java" >> "$OUT/sources.txt"
echo "$ROOT/app-src/test/RootOverlayTest.java" >> "$OUT/sources.txt"
echo "$ROOT/app-src/test/AccountIdChangeTest.java" >> "$OUT/sources.txt"
echo "$ROOT/app-src/test/ApkScanTest.java" >> "$OUT/sources.txt"
echo "$ROOT/app-src/test/MatchServerPatchesInitTest.java" >> "$OUT/sources.txt"
echo "$ROOT/app-src/test/WorkLanesTest.java" >> "$OUT/sources.txt"
echo "$ROOT/app-src/test/RepatchUpdateTest.java" >> "$OUT/sources.txt"
"$JAVA_HOME/bin/javac" -encoding UTF-8 -source 8 -target 8 -d "$OUT/classes" @"$OUT/sources.txt"
"$JAVA_HOME/bin/java" -cp "$OUT/classes" AtomicOutputCommitterTest
"$JAVA_HOME/bin/java" -cp "$OUT/classes" id.hozinking.ff22lanpatcher.core.ServerPackageTest
"$JAVA_HOME/bin/java" -cp "$OUT/classes" MatchServerPatchesInitTest
"$JAVA_HOME/bin/java" -cp "$OUT/classes" WorkLanesTest
(cd "$ROOT" && "$JAVA_HOME/bin/java" -cp "$OUT/classes" RepatchUpdateTest)
"$JAVA_HOME/bin/java" -cp "$OUT/classes" RootOverlayTest
"$JAVA_HOME/bin/java" -cp "$OUT/classes" AccountIdChangeTest
"$JAVA_HOME/bin/java" -cp "$OUT/classes" ApkScanTest
"$JAVA_HOME/bin/java" -cp "$OUT/classes" ModuleRegistryTest "$@"
