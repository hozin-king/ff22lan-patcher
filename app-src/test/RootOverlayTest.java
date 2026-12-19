import id.hozinking.ff22lanpatcher.core.RootOverlay;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/**
 * Simulasi mode Root di JVM: pohon server palsu + stage palsu,
 * skrip apply/rollback dijalankan sh sungguhan. Profil/state
 * sentinel wajib utuh, backup wajib berisi berkas asli, rollback
 * wajib memulihkan persis (termasuk berkas yang tadinya absent).
 * Catatan: di JVM id -u bukan 0, jadi baris cek root dilonggarkan
 * hanya di salinan skrip uji; skrip perangkat tetap wajib root.
 */
public class RootOverlayTest {

    private static void check(boolean ok, String label) {
        if (!ok) {
            throw new AssertionError("FAIL: " + label);
        }
        System.out.println("PASS: " + label);
    }

    private static String runSh(String script) throws Exception {
        Process p = new ProcessBuilder("sh", "-c", script)
                .redirectErrorStream(true).start();
        String out = new String(p.getInputStream().readAllBytes(),
                StandardCharsets.UTF_8);
        int code = p.waitFor();
        return code + "\n" + out;
    }

    private static String relaxRoot(String script) {
        return script.replace("[ \"$(id -u)\" = \"0\" ] || fail \"bukan root\"",
                "true");
    }

    public static void main(String[] args) throws Exception {
        Path tmp = Files.createTempDirectory("root-overlay-test");
        Path gameFiles = tmp.resolve("game/files");
        Path release = gameFiles.resolve(RootOverlay.RELEASE_REL);
        Path stage = tmp.resolve("stage");
        // Profil + state sentinel di luar pohon server.
        Files.createDirectories(gameFiles.resolve("ff22server/data"));
        Files.writeString(gameFiles.resolve("lan-profile.json"),
                "PROFIL-SENTINEL");
        Files.writeString(gameFiles.resolve("ff22server/data/lan.db"),
                "DB-SENTINEL");

        List<String> hashes = new ArrayList<>();
        List<Long> sizes = new ArrayList<>();
        // Berkas terakhir sengaja absent di pohon lama.
        int absentIdx = RootOverlay.DEST_FILES.length - 1;
        for (int i = 0; i < RootOverlay.DEST_FILES.length; i++) {
            String rel = RootOverlay.DEST_FILES[i];
            byte[] fresh = ("BARU-" + rel).getBytes(StandardCharsets.UTF_8);
            Path staged = stage.resolve(rel);
            Files.createDirectories(staged.getParent());
            Files.write(staged, fresh);
            hashes.add(RootOverlay.sha256Hex(fresh));
            sizes.add((long) fresh.length);
            if (i != absentIdx) {
                Path dest = release.resolve(rel);
                Files.createDirectories(dest.getParent());
                Files.writeString(dest, "ASLI-" + rel);
            }
        }
        Files.createDirectories(release.resolve("src"));

        String backup = gameFiles.resolve(
                "ff22server/root-backup-20261219-184900").toString();
        String apply = relaxRoot(RootOverlay.buildApplyScript(
                gameFiles.toString(), stage.toString(), backup,
                hashes, sizes));
        String out = runSh(apply);
        check(out.startsWith("0\n") && out.contains("ROOT_OK"),
                "apply ROOT_OK: " + out.trim());
        for (int i = 0; i < RootOverlay.DEST_FILES.length; i++) {
            String rel = RootOverlay.DEST_FILES[i];
            String disk = Files.readString(release.resolve(rel));
            check(disk.equals("BARU-" + rel), "terpasang " + rel);
            if (i != absentIdx) {
                String backed = Files.readString(Path.of(backup)
                        .resolve("files").resolve(rel));
                check(backed.equals("ASLI-" + rel), "backup asli " + rel);
            }
        }
        String manifest = Files.readString(
                Path.of(backup).resolve("manifest.txt"));
        check(manifest.contains("|absent|"), "manifest catat absent");
        check(manifest.contains("|present|"), "manifest catat present");
        String marker = Files.readString(
                release.resolve(RootOverlay.MARKER_NAME));
        check(marker.startsWith("version=2.56.0-root"),
                "penanda versi root");
        check(Files.readString(gameFiles.resolve("lan-profile.json"))
                .equals("PROFIL-SENTINEL"), "profil utuh sesudah apply");
        check(Files.readString(gameFiles.resolve("ff22server/data/lan.db"))
                .equals("DB-SENTINEL"), "state utuh sesudah apply");

        // Apply kedua (idempoten, backup baru) lalu rollback dua kali
        // tidak boleh merusak: rollback memulihkan backup terakhir.
        String rollback = relaxRoot(
                RootOverlay.buildRollbackScript(gameFiles.toString()));
        out = runSh(rollback);
        check(out.startsWith("0\n") && out.contains("ROOT_OK"),
                "rollback ROOT_OK: " + out.trim());
        for (int i = 0; i < RootOverlay.DEST_FILES.length; i++) {
            String rel = RootOverlay.DEST_FILES[i];
            if (i == absentIdx) {
                check(!Files.exists(release.resolve(rel)),
                        "absent kembali absent " + rel);
            } else {
                check(Files.readString(release.resolve(rel))
                        .equals("ASLI-" + rel), "pulih asli " + rel);
            }
        }
        check(!Files.exists(release.resolve(RootOverlay.MARKER_NAME)),
                "penanda hilang sesudah rollback");
        // Apply di atas overlay root yang sudah ada, lalu rollback:
        // penanda sebelumnya wajib pulih, bukan terhapus.
        Files.writeString(release.resolve(RootOverlay.MARKER_NAME),
                "version=2.37.0-root\n");
        String backup2 = gameFiles.resolve(
                "ff22server/root-backup-20261219-185000").toString();
        out = runSh(relaxRoot(RootOverlay.buildApplyScript(
                gameFiles.toString(), stage.toString(), backup2,
                hashes, sizes)));
        check(out.contains("ROOT_OK"), "apply kedua ROOT_OK");
        check(Files.readString(release.resolve(RootOverlay.MARKER_NAME))
                .startsWith("version=2.56.0-root"), "penanda baru terpasang");
        out = runSh(relaxRoot(
                RootOverlay.buildRollbackScript(gameFiles.toString())));
        check(out.contains("ROOT_OK"), "rollback kedua ROOT_OK");
        check(Files.readString(release.resolve(RootOverlay.MARKER_NAME))
                .equals("version=2.37.0-root\n"),
                "penanda lama pulih sesudah rollback");
        // Gerbang login-fix memakai aset sejak v2.30, bukan v2.37.
        String checkScript = RootOverlay.buildCheckScript(
                gameFiles.toString());
        check(checkScript.contains(
                "ff22patch-minimal-gm/"),
                "cek root terima Minimal+GM lama");
        check(RootOverlay.DEST_FILES.length == 43
                && RootOverlay.ASSET_FILES.length == 43,
                "overlay root 43 berkas");
        check(Files.readString(gameFiles.resolve("lan-profile.json"))
                .equals("PROFIL-SENTINEL"), "profil utuh sesudah rollback");

        // Pohon server belum ada -> gagal jelas, bukan diam.
        Path empty = tmp.resolve("kosong/files");
        Files.createDirectories(empty);
        out = runSh(relaxRoot(RootOverlay.buildApplyScript(
                empty.toString(), stage.toString(),
                empty.resolve("ff22server/root-backup-x").toString(),
                hashes, sizes)));
        check(out.contains("ROOT_FAIL") && out.contains("tidak terlihat root"),
                "pohon kosong gagal jelas");

        // Hash stage salah -> gagal sebelum menimpa.
        List<String> bad = new ArrayList<>(hashes);
        bad.set(0, "0".repeat(64));
        out = runSh(relaxRoot(RootOverlay.buildApplyScript(
                gameFiles.toString(), stage.toString(),
                gameFiles.resolve("ff22server/root-backup-bad").toString(),
                bad, sizes)));
        check(out.contains("ROOT_FAIL")
                && out.contains("hash stage tidak cocok"),
                "hash stage salah ditolak");
        check(Files.readString(release.resolve(RootOverlay.DEST_FILES[0]))
                .equals("ASLI-" + RootOverlay.DEST_FILES[0]),
                "berkas asli tidak tertimpa saat hash salah");

        // Kas 19 Des 21.13: ff22server ADA, game sudah lobby, tetapi
        // src belum terlihat -> cek lama TREE=0. Deteksi wajib terima
        // ff22server / releases/<hash> apa adanya.
        Path kasFiles = tmp.resolve("kas/files");
        Files.createDirectories(kasFiles.resolve(
                "ff22server/releases/9f746cbe49310f0ed23f6841"));
        out = runSh(relaxRoot(RootOverlay.buildCheckScript(
                kasFiles.toString())));
        check(out.contains("TREE=1") && out.contains("FF22=1"),
                "ff22server ada tanpa src -> TREE=1: " + out.trim());
        // Hanya ff22server, releases pun belum ada.
        Path kas2 = tmp.resolve("kas2/files");
        Files.createDirectories(kas2.resolve("ff22server/data"));
        out = runSh(relaxRoot(RootOverlay.buildCheckScript(
                kas2.toString())));
        check(out.contains("TREE=1")
                && out.contains("ff22server/releases/"
                        + "9f746cbe49310f0ed23f6841"),
                "ff22server saja -> TREE=1 hash bawaan: " + out.trim());
        // Apply ke pohon tanpa src: src dibuat, berkas terpasang.
        out = runSh(relaxRoot(RootOverlay.buildApplyScript(
                kasFiles.toString(), stage.toString(),
                kasFiles.resolve("ff22server/root-backup-kas").toString(),
                hashes, sizes)));
        check(out.contains("ROOT_OK"),
                "apply tanpa src awal ROOT_OK: " + out.trim());
        check(Files.readString(kasFiles.resolve(
                "ff22server/releases/9f746cbe49310f0ed23f6841/"
                        + RootOverlay.DEST_FILES[0]))
                .equals("BARU-" + RootOverlay.DEST_FILES[0]),
                "berkas terpasang di releases/hash/src");
        // Semua lokasi dicari di skrip cek.
        String chk = RootOverlay.buildCheckScript(kasFiles.toString());
        for (String loc : new String[]{"/data/user/*/", "/data/data/",
                "/data/user_de/*/", "/data_mirror/data_ce/null/*/",
                "/data_mirror/data_de/null/*/", "/mnt/user/*/",
                "/mnt/expand/*/user/*/", "/storage/emulated/*/",
                "/sdcard/Android/data/"}) {
            check(chk.contains(loc), "lokasi dicari: " + loc);
        }

        System.out.println("RootOverlayTest ALL PASS");
    }
}
