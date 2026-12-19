import id.hozinking.ff22lanpatcher.core.AccountIdChange;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

/**
 * Simulasi ganti ID akun di JVM: pohon game palsu + stage palsu,
 * skrip prepare/install dijalankan sh sungguhan. Profil permanen
 * wajib utuh byte-per-byte, backup wajib berisi aslinya, database
 * hasil edit wajib terpasang, cache lama wajib dibuang, dan
 * kegagalan install wajib memulihkan backup.
 * Catatan: di JVM id -u bukan 0, jadi baris cek root dilonggarkan
 * hanya di salinan skrip uji; skrip perangkat tetap wajib root.
 */
public class AccountIdChangeTest {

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
        check(AccountIdChange.parseNewUid("12345678") == 12345678L,
                "parse 12345678");
        check(AccountIdChange.parseNewUid(" 123456789 ") == 123456789L,
                "parse 9 digit");
        check(AccountIdChange.parseNewUid("1234567") == -1,
                "tolak 7 digit");
        check(AccountIdChange.parseNewUid("1234567890") == -1,
                "tolak 10 digit");
        check(AccountIdChange.parseNewUid("12ab5678") == -1,
                "tolak bukan angka");
        check(AccountIdChange.parseNewUid("") == -1, "tolak kosong");
        check(AccountIdChange.parseNewUid(null) == -1, "tolak null");

        Path tmp = Files.createTempDirectory("account-id-test");
        Path gameFiles = tmp.resolve("game/files");
        Path data = gameFiles.resolve("ff22server/data");
        Files.createDirectories(data);
        Files.createDirectories(gameFiles.resolve(
                "ff22server/releases/9f746cbe49310f0ed23f6841/src"));
        String profile = "{\"profileId\":\"x\",\"uid\":123456789}";
        Files.writeString(gameFiles.resolve("lan-profile.json"), profile);
        Files.writeString(data.resolve("lan.db"), "DB-ASLI");
        Files.writeString(data.resolve("lan.db-wal"), "WAL-ASLI");
        Files.writeString(data.resolve("social-cloud-identity.json"),
                "IDENTITAS-ASLI");
        Files.writeString(data.resolve("social-cloud-cache.json"),
                "CACHE-ASLI");
        Path stage = tmp.resolve("stage");
        String backup = gameFiles.resolve(
                "ff22server/root-backup-id-20261219-213500").toString();

        String prep = relaxRoot(AccountIdChange.buildPrepareScript(
                gameFiles.toString(), stage.toString(), backup, 10001));
        String out = runSh(prep);
        check(out.startsWith("0\n") && out.contains("ID_PREPARED"),
                "prepare ID_PREPARED: " + out.trim());
        check(Files.readString(stage.resolve("lan.db")).equals("DB-ASLI"),
                "stage database salinan asli");
        check(Files.readString(stage.resolve("lan-profile.json"))
                .equals(profile), "stage profil salinan asli");
        check(Files.readString(Path.of(backup).resolve("lan.db"))
                .equals("DB-ASLI"), "backup database asli");
        check(Files.readString(Path.of(backup)
                .resolve("social-cloud-cache.json")).equals("CACHE-ASLI"),
                "backup cache asli");

        // Patcher mengedit salinan stage (di sini disimulasikan).
        Files.writeString(stage.resolve("lan.db"), "DB-BARU-ID-12345678");
        Files.deleteIfExists(stage.resolve("lan.db-wal"));
        Files.deleteIfExists(stage.resolve("lan.db-shm"));
        Files.writeString(stage.resolve("social-cloud-identity.json"),
                "IDENTITAS-BARU");

        String install = relaxRoot(AccountIdChange.buildInstallScript(
                gameFiles.toString(), stage.toString(), backup));
        out = runSh(install);
        check(out.startsWith("0\n") && out.contains("ID_OK"),
                "install ID_OK: " + out.trim());
        check(Files.readString(data.resolve("lan.db"))
                .equals("DB-BARU-ID-12345678"), "database baru terpasang");
        check(!Files.exists(data.resolve("lan.db-wal")),
                "WAL lama dibuang");
        check(Files.readString(data.resolve(
                "social-cloud-identity.json")).equals("IDENTITAS-BARU"),
                "identitas baru terpasang");
        check(!Files.exists(data.resolve("social-cloud-cache.json")),
                "cache lama dibuang");
        check(Files.readString(gameFiles.resolve("lan-profile.json"))
                .equals(profile), "profil permanen utuh byte-per-byte");

        // Kegagalan install (stage hilang) tidak mengubah apa pun.
        Files.delete(stage.resolve("lan.db"));
        out = runSh(install);
        check(!out.startsWith("0\n") && out.contains("ROOT_FAIL"),
                "install tanpa stage gagal jelas: " + out.trim());
        check(Files.readString(data.resolve("lan.db"))
                .equals("DB-BARU-ID-12345678"),
                "database utuh sesudah install gagal");

        // Prepare tanpa profil gagal jelas, bukan diam-diam.
        Files.delete(gameFiles.resolve("lan-profile.json"));
        out = runSh(prep);
        check(!out.startsWith("0\n")
                && out.contains("lan-profile.json tidak ada"),
                "prepare tanpa profil gagal jelas: " + out.trim());

        System.out.println("AccountIdChangeTest ALL PASS");
    }
}
