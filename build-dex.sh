#!/bin/sh
set -e
cd "$(dirname "$0")"
rm -rf classes dex-out && mkdir classes dex-out
~/workspace/tools/jdk17/bin/javac -encoding UTF-8 -source 8 -target 8 -cp ~/workspace/tools/android-sdk/platforms/android-34/android.jar -d classes $(find dex-src stubs -name '*.java')
export JAVA_HOME=/home/hatch/workspace/tools/jdk17
export PATH="$JAVA_HOME/bin:$PATH"
~/workspace/tools/android-sdk/build-tools/34.0.0/d8 --lib ~/workspace/tools/android-sdk/platforms/android-34/android.jar --output dex-out $(find classes -name '*.class' ! -name 'LanDiscovery.class' ! -name 'ProxyServer.class' ! -name 'NodeRunner.class' ! -name 'KillGuard.class')
python3 -c "import zipfile;z=zipfile.ZipFile('mini2.apk','w');z.write('/home/hatch/workspace/ff22lan-analysis/extract/AndroidManifest.xml','AndroidManifest.xml');z.write('dex-out/classes.dex','classes.dex');z.close()"
~/workspace/tools/jdk17/bin/java -jar tools/apktool.jar d -f -r mini2.apk -o dex-smali >/dev/null
cp dex-smali/smali/com/smokeydev/ff22lan/*.smali mini-out/smali/com/smokeydev/ff22lan/
# ProxyServer hanya ada sebagai smali (kelas asli classes3); versi terpatch
# (catch di dalam loop relay UDP guest) adalah sumber kebenaran di dex-patch/.
cp dex-patch/ProxyServer.smali mini-out/smali/com/smokeydev/ff22lan/ProxyServer.smali
~/workspace/tools/jdk17/bin/java -jar tools/apktool.jar b mini-out -o patched-mini.apk >/dev/null 2>&1
unzip -p patched-mini.apk classes.dex > classes3-patched.dex
ls -lh classes3-patched.dex
