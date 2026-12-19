package id.hozinking.ff22lanpatcher.core;

/**
 * Ganti ID akun FF22LAN yang tampil (mis. 12345678) via root,
 * tanpa membuat game tidak bisa jalan.
 *
 * Akar masalah lama: UID permanen di lan-profile.json selalu
 * 9 digit dan server menolak UID di bawah 100000000, jadi
 * mengganti uid profil ke 12345678 (8 digit) membuat admit
 * ditolak dan game macet. Yang diganti di sini BUKAN uid
 * permanen profil, melainkan ID lokal yang tampil di game:
 * accounts.account_id + lan_profiles.local_uid + state JSON +
 * match_results, plus kunci identitas social-cloud. Profil
 * (profileId, kunci, uid permanen, revision, state) tidak
 * disentuh sama sekali, jadi APK FF22LAN ori tetap menerima
 * profil yang sama dan menampilkan ID baru dari database.
 *
 * Alur aman: skrip prepare memaksa game berhenti, membackup
 * profil/database/identitas/cache, lalu menyalin database +
 * profil + identitas ke folder stage milik patcher. Patcher
 * mengedit salinan itu (SQLite + JSON), memverifikasi hasil
 * baca balik, baru skrip install memasangnya atomik dengan
 * kepemilikan game dan pemulihan otomatis dari backup bila
 * gagal di tengah. Kelas ini murni pembangun skrip + validasi
 * (tanpa Android) supaya bisa diuji simulasi di JVM.
 */
public final class AccountIdChange {

    public static final long UID_MIN = 10000000L;
    public static final long UID_MAX = 999999999L;
    public static final long DEFAULT_UID = 12345678L;

    private AccountIdChange() {
    }

    public static boolean validNewUid(long uid) {
        return uid >= UID_MIN && uid <= UID_MAX;
    }

    /** Parse masukan pengguna; -1 bila bukan ID 8-9 digit. */
    public static long parseNewUid(String text) {
        if (text == null) {
            return -1;
        }
        String t = text.trim();
        if (t.length() < 8 || t.length() > 9) {
            return -1;
        }
        for (int i = 0; i < t.length(); i++) {
            if (!Character.isDigit(t.charAt(i))) {
                return -1;
            }
        }
        long uid = Long.parseLong(t);
        return validNewUid(uid) ? uid : -1;
    }

    private static String quote(String path) {
        if (path == null || path.indexOf('\'') >= 0
                || path.indexOf('\n') >= 0) {
            throw new IllegalArgumentException("jalur tidak aman: " + path);
        }
        return "'" + path + "'";
    }

    private static String paths(String gameFilesDir, String stageDir) {
        return RootOverlay.header(gameFilesDir)
                + "STAGE=" + quote(stageDir) + "\n"
                + "PROFILE=\"$GAME_FILES/lan-profile.json\"\n"
                + "DATA=\"$GAME_FILES/ff22server/data\"\n"
                + "DB=\"$DATA/lan.db\"\n"
                + "IDENTITY=\"$DATA/social-cloud-identity.json\"\n"
                + "CACHE=\"$DATA/social-cloud-cache.json\"\n";
    }

    /**
     * Backup + salin profil/database/identitas ke stage patcher.
     * backupDir dibuat baru di ff22server game; patcherUid adalah
     * uid aplikasi patcher supaya salinan stage bisa dibaca/diedit
     * patcher tanpa root. Keluaran: ID_PREPARED backup=<path>
     */
    public static String buildPrepareScript(String gameFilesDir,
            String stageDir, String backupDir, int patcherUid) {
        return paths(gameFilesDir, stageDir)
                + "BACKUP=" + quote(backupDir) + "\n"
                + "BACKUP=\"$GAME_FILES/ff22server/$(basename \"$BACKUP\")\"\n"
                + "[ \"$(id -u)\" = \"0\" ] || fail \"bukan root\"\n"
                + "[ -f \"$PROFILE\" ] || fail \"lan-profile.json tidak"
                + " ada di $PROFILE; buka game sekali sampai lobby"
                + " dulu\"\n"
                + "[ -f \"$DB\" ] || fail \"database lan.db tidak ada"
                + " di $DB; buka game sekali sampai lobby dulu\"\n"
                // Game dimatikan supaya database tidak berubah di
                // tengah penyalinan (WAL ikut disalin apa adanya).
                + "am force-stop " + RootOverlay.GAME_PACKAGE
                + " 2>/dev/null || true\n"
                + "mkdir -p \"$BACKUP\" \"$STAGE\""
                + " || fail \"gagal membuat folder backup/stage\"\n"
                + "cp -p \"$PROFILE\" \"$BACKUP/lan-profile.json\""
                + " || fail \"gagal backup profil\"\n"
                + "cp -p \"$DB\" \"$BACKUP/lan.db\""
                + " || fail \"gagal backup database\"\n"
                + "for suf in -wal -shm; do"
                + " [ -f \"$DB$suf\" ] && cp -p \"$DB$suf\""
                + " \"$BACKUP/lan.db$suf\"; done\n"
                + "[ -f \"$IDENTITY\" ] && cp -p \"$IDENTITY\""
                + " \"$BACKUP/social-cloud-identity.json\"\n"
                + "[ -f \"$CACHE\" ] && cp -p \"$CACHE\""
                + " \"$BACKUP/social-cloud-cache.json\"\n"
                + "cp \"$PROFILE\" \"$STAGE/lan-profile.json\""
                + " || fail \"gagal menyalin profil ke stage\"\n"
                + "cp \"$DB\" \"$STAGE/lan.db\""
                + " || fail \"gagal menyalin database ke stage\"\n"
                + "for suf in -wal -shm; do"
                + " [ -f \"$DB$suf\" ] && cp \"$DB$suf\""
                + " \"$STAGE/lan.db$suf\"; done\n"
                + "if [ -f \"$IDENTITY\" ]; then"
                + " cp \"$IDENTITY\" \"$STAGE/social-cloud-identity.json\""
                + " || fail \"gagal menyalin identitas social\";"
                + " else rm -f \"$STAGE/social-cloud-identity.json\"; fi\n"
                + "chown " + patcherUid + " \"$STAGE\"/* 2>/dev/null"
                + " || true\n"
                + "chmod 600 \"$STAGE\"/* 2>/dev/null || true\n"
                + "echo \"ID_PREPARED backup=$BACKUP\"\n";
    }

    /**
     * Pasang database + identitas hasil edit dari stage. Cache
     * social lama dibuang (dibuat ulang server; isinya masih
     * memuat ID lama). Bila gagal di tengah, database/identitas/
     * cache dipulihkan dari backup sebelum keluar.
     * Keluaran: ID_OK backup=<path>
     */
    public static String buildInstallScript(String gameFilesDir,
            String stageDir, String backupDir) {
        return paths(gameFilesDir, stageDir)
                + "BACKUP=" + quote(backupDir) + "\n"
                + "BACKUP=\"$GAME_FILES/ff22server/$(basename \"$BACKUP\")\"\n"
                + "[ \"$(id -u)\" = \"0\" ] || fail \"bukan root\"\n"
                + "[ -f \"$STAGE/lan.db\" ]"
                + " || fail \"database hasil edit tidak ada di stage\"\n"
                + "[ -f \"$BACKUP/lan.db\" ]"
                + " || fail \"backup database tidak ada di $BACKUP\"\n"
                + "am force-stop " + RootOverlay.GAME_PACKAGE
                + " 2>/dev/null || true\n"
                + "OWNER=$(stat -c %u:%g \"$GAME_FILES\" 2>/dev/null"
                + " || echo \"\")\n"
                + "restore() { cp -p \"$BACKUP/lan.db\" \"$DB\""
                + " 2>/dev/null; for suf in -wal -shm; do"
                + " if [ -f \"$BACKUP/lan.db$suf\" ]; then"
                + " cp -p \"$BACKUP/lan.db$suf\" \"$DB$suf\";"
                + " else rm -f \"$DB$suf\"; fi; done;"
                + " [ -f \"$BACKUP/social-cloud-identity.json\" ] &&"
                + " cp -p \"$BACKUP/social-cloud-identity.json\""
                + " \"$IDENTITY\";"
                + " [ -f \"$BACKUP/social-cloud-cache.json\" ] &&"
                + " cp -p \"$BACKUP/social-cloud-cache.json\""
                + " \"$CACHE\"; }\n"
                + "install_one() { cp \"$1\" \"$2.id-tmp\" || return 1;"
                + " chmod 600 \"$2.id-tmp\" 2>/dev/null || true;"
                + " [ -n \"$OWNER\" ] && chown \"$OWNER\" \"$2.id-tmp\""
                + " 2>/dev/null || true;"
                + " fix_ctx \"$2.id-tmp\";"
                + " mv \"$2.id-tmp\" \"$2\" || return 1; }\n"
                // Database hasil edit sudah di-checkpoint patcher:
                // WAL/SHM lama wajib dibuang supaya tidak menimpa.
                + "if ! install_one \"$STAGE/lan.db\" \"$DB\"; then"
                + " restore; fail \"gagal memasang database; backup"
                + " dipulihkan\"; fi\n"
                + "rm -f \"$DB-wal\" \"$DB-shm\"\n"
                + "if [ -f \"$STAGE/social-cloud-identity.json\" ]; then"
                + " if ! install_one"
                + " \"$STAGE/social-cloud-identity.json\" \"$IDENTITY\";"
                + " then restore; fail \"gagal memasang identitas"
                + " social; backup dipulihkan\"; fi; fi\n"
                + "rm -f \"$CACHE\"\n"
                + "[ -n \"$OWNER\" ] && chown \"$OWNER\" \"$DB\""
                + " 2>/dev/null || true\n"
                + "fix_ctx \"$DB\"\n"
                + "echo \"ID_OK backup=$BACKUP\"\n";
    }
}
