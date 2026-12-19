import id.hozinking.ff22lanpatcher.core.ApkScan;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

/**
 * Pindai APK rekursif: skrip dijalankan sh sungguhan di pohon
 * storage palsu (Download bersarang, SD card, berkas bukan APK,
 * APK huruf besar, nama berspasi). Parser wajib hanya .apk,
 * dedup alias /sdcard, urut terbaru dulu.
 */
public class ApkScanTest {

    private static void check(boolean ok, String label) {
        if (!ok) {
            throw new AssertionError("FAIL: " + label);
        }
        System.out.println("PASS: " + label);
    }

    public static void main(String[] args) throws Exception {
        Path tmp = Files.createTempDirectory("apk-scan-test");
        Path download = tmp.resolve("storage/emulated/0/Download");
        Path nested = download.resolve("sub folder");
        Path sd = tmp.resolve("storage/1234-ABCD");
        Files.createDirectories(nested);
        Files.createDirectories(sd.resolve("Game"));
        Files.write(download.resolve("Free Fire_1.70.0.apk"),
                new byte[2048]);
        Files.write(nested.resolve("lain.APK"), new byte[1024]);
        Files.write(download.resolve("catatan.txt"), new byte[10]);
        Files.write(sd.resolve("Game/sdcard-game.apk"), new byte[4096]);
        Files.write(sd.resolve("bukan-apk.zip"), new byte[10]);

        String script = ApkScan.buildScanScript(
                tmp.resolve("storage/emulated/0").toString(),
                tmp.resolve("storage").toString());
        Process p = new ProcessBuilder("sh", "-c", script)
                .redirectErrorStream(true).start();
        String out = new String(p.getInputStream().readAllBytes(),
                StandardCharsets.UTF_8);
        check(p.waitFor() == 0 && out.contains("SCAN_OK"),
                "skrip pindai jalan: " + out.trim().replace("\n", " / "));
        List<ApkScan.Entry> found = ApkScan.parseScanOutput(out);
        check(found.size() == 3,
                "tiga APK rekursif semua storage: " + found.size());
        boolean hasDownload = false, hasNested = false, hasSd = false;
        for (ApkScan.Entry e : found) {
            check(e.path.toLowerCase().endsWith(".apk"),
                    "hanya apk: " + e.path);
            if (e.name.equals("Free Fire_1.70.0.apk")) {
                hasDownload = e.size == 2048;
            }
            if (e.name.equals("lain.APK")) {
                hasNested = true;
            }
            if (e.name.equals("sdcard-game.apk")) {
                hasSd = e.size == 4096;
            }
        }
        check(hasDownload, "APK di Download tampil + ukuran");
        check(hasNested, "APK bersarang huruf besar tampil");
        check(hasSd, "APK SD card tampil + ukuran");

        // Parser: alias /sdcard dedup, bukan-apk dibuang, urut mtime.
        List<ApkScan.Entry> parsed = ApkScan.parseScanOutput(
                "100|200|/sdcard/Download/a.apk\n"
                        + "100|200|/storage/emulated/0/Download/a.apk\n"
                        + "50|300|/storage/emulated/0/Download/b.apk\n"
                        + "9|400|/storage/emulated/0/Download/c.txt\n"
                        + "SCAN_OK ROOT_OK\n");
        check(parsed.size() == 2, "alias dedup + bukan apk dibuang");
        check(parsed.get(0).name.equals("b.apk"),
                "terbaru dulu");
        check(ApkScan.parseScanOutput(null).isEmpty(),
                "keluaran null kosong");
        check(ApkScan.parseScanOutput("SCAN_FAIL x").isEmpty(),
                "SCAN_FAIL kosong");

        System.out.println("ApkScanTest ALL PASS");
    }
}
