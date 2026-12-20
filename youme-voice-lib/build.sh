#!/usr/bin/env bash
# Build lib voice YouMe terpisah: javac -> jar -> dex (d8). Tanpa Gradle.
set -euo pipefail
cd "$(dirname "$0")"
SDK="${ANDROID_SDK:-$HOME/workspace/tools/android-sdk}"
BT="$SDK/build-tools/34.0.0"
ANDROID_JAR="$SDK/platforms/android-34/android.jar"
export JAVA_HOME="${JAVA_HOME:-$HOME/workspace/tools/jdk17}"
export PATH="$JAVA_HOME/bin:$PATH"

rm -rf build && mkdir -p build/classes build/test-classes dist
find src -name '*.java' > build/sources.txt
javac -encoding UTF-8 -source 8 -target 8 -cp "$ANDROID_JAR" -d build/classes @build/sources.txt
jar --create --file dist/youme-voice-lib.jar -C build/classes .

# Tes runtime dengan fake native (tanpa .so, tanpa kredensial asli).
find test -name '*.java' > build/test-sources.txt
javac -encoding UTF-8 -source 8 -target 8 -cp build/classes -d build/test-classes @build/test-sources.txt
java -cp build/classes:build/test-classes id.hozinking.youmevoice.VoiceClientTest

# Dex siap tempel ke APK/dex pemanggil.
"$BT/d8" --release --min-api 26 --lib "$ANDROID_JAR" --output dist \
  $(find build/classes -name '*.class')
mv -f dist/classes.dex dist/youme-voice-lib.dex
sha256sum dist/youme-voice-lib.jar dist/youme-voice-lib.dex
ls -l dist
