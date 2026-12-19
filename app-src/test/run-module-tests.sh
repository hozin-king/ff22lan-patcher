#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
JAVA_HOME="${JAVA_HOME:-$HOME/workspace/tools/jdk17}"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT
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
