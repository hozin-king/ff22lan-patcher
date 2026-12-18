#!/bin/sh
# Desktop unit tests for dex PatchOverlay + FullLog redaction (no Android runtime).
set -e
cd "$(dirname "$0")"
ROOT="$(dirname "$(pwd)")"
JAVAC="${JAVAC:-$HOME/workspace/tools/jdk17/bin/javac}"
JAVA="${JAVA:-$HOME/workspace/tools/jdk17/bin/java}"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT
"$JAVAC" -encoding UTF-8 -d "$OUT" \
  $(find stubs -name '*.java') \
  "$ROOT/dex-src/com/smokeydev/ff22lan/FullLog.java" \
  "$ROOT/dex-src/com/smokeydev/ff22lan/PatchOverlay.java" \
  com/smokeydev/ff22lan/FullLogTest.java \
  com/smokeydev/ff22lan/PatchOverlayTest.java
"$JAVA" -cp "$OUT" com.smokeydev.ff22lan.FullLogTest
"$JAVA" -cp "$OUT" com.smokeydev.ff22lan.PatchOverlayTest \
  "$ROOT/app-src/assets/patch/ff22patch"
