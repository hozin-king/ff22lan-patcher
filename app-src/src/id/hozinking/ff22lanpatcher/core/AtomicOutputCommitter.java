package id.hozinking.ff22lanpatcher.core;

/**
 * Menukar berkas hasil sementara menjadi nama output tetap tanpa membuat
 * salinan bernomor. Urutannya: output lama (bila ada) dipindah menjadi
 * cadangan sementara, berkas baru dipindah ke nama tetap, lalu cadangan
 * dihapus. Bila pemindahan berkas baru gagal, cadangan dipulihkan ke nama
 * tetap. Abstraksi ini membuat logika yang sama bisa diuji di JVM dan
 * dipakai dengan MediaStore Downloads maupun berkas biasa di Android.
 *
 * Nama sementara/cadangan sengaja TANPA titik awal dan TANPA ekstensi
 * ganda (bukan ".ff22lan-patched.apk.tmp"): provider penyimpanan Android
 * terbukti mengubah nama tersembunyi berekstensi ganda menjadi nama
 * bernomor dan patch lama membatalkan diri karenanya. Nama apa pun yang
 * diberikan provider untuk berkas sementara/cadangan (termasuk bernomor,
 * mis. "ff22lan-patched-tmp (1).apk") diterima dan dilacak lewat
 * identitasnya (Uri/File), bukan namanya; hanya nama akhir
 * {@link #OUTPUT_NAME} yang wajib persis. Logika yang sama dipakai untuk
 * folder pilihan pengguna lewat SAF (OpenDocumentTree): provider folder
 * itu boleh menomori nama sementara/cadangan, dan sisa keduanya dikenali
 * dari pola nama di bawah untuk dibersihkan.
 */
public final class AtomicOutputCommitter {

    /** Nama akhir yang selalu tetap dan ditimpa. */
    public static final String OUTPUT_NAME = "ff22lan-patched.apk";
    /** Nama sementara yang diminta ke provider (boleh diubah provider). */
    public static final String TEMP_NAME = "ff22lan-patched-tmp.apk";
    /** Nama cadangan sementara yang diminta ke provider (boleh diubah). */
    public static final String BACKUP_NAME = "ff22lan-patched-backup.apk";
    /** Folder hasil default di penyimpanan publik (MediaStore Downloads). */
    public static final String DEFAULT_RELATIVE_PATH = "Download/UniversalPatcher";

    private static final String TEMP_BASE = "ff22lan-patched-tmp";
    private static final String BACKUP_BASE = "ff22lan-patched-backup";
    private static final String LEGACY_TEMP_NAME = ".ff22lan-patched.apk.tmp";
    private static final String LEGACY_BACKUP_NAME = ".ff22lan-patched.apk.bak";

    public interface Store<T> {
        boolean exists(T item) throws Exception;

        void delete(T item) throws Exception;

        /**
         * Ganti nama. Untuk nama sementara/cadangan, hasil bernomor dari
         * provider diterima apa adanya; untuk {@link #OUTPUT_NAME}
         * implementasi wajib menolak bila nama akhir tidak persis.
         */
        T rename(T item, String newName) throws Exception;
    }

    public static final class CommitResult<T> {
        public final T output;
        public final boolean replacedPrevious;
        public final boolean backupDeleted;

        CommitResult(T output, boolean replacedPrevious, boolean backupDeleted) {
            this.output = output;
            this.replacedPrevious = replacedPrevious;
            this.backupDeleted = backupDeleted;
        }
    }

    /** Keputusan pemulihan sisa proses terputus sebelum patch baru. */
    public enum Recovery {
        /** Tidak ada cadangan: tidak ada yang dipulihkan. */
        NONE,
        /** Ada cadangan tetapi output tetap hilang: pulihkan cadangan. */
        RESTORE_BACKUP,
        /** Output tetap ada: cadangan hanya sisa, hapus. */
        DELETE_BACKUP
    }

    private AtomicOutputCommitter() {
    }

    public static boolean isOutputName(String name) {
        return OUTPUT_NAME.equals(name);
    }

    /**
     * Berkas sementara kita, termasuk nama bernomor dari provider
     * ("ff22lan-patched-tmp (1).apk") dan nama lama tersembunyi
     * (".ff22lan-patched.apk.tmp", juga varian bernomornya). Provider SAF
     * folder pilihan kadang menomori sesudah ekstensi
     * ("ff22lan-patched-tmp.apk (1)") atau membuang ekstensi; varian itu
     * juga dikenali agar sisanya tetap bisa dibersihkan.
     */
    public static boolean isTemporaryName(String name) {
        return matchesProviderVariants(name, TEMP_BASE, TEMP_NAME)
                || matchesLegacy(name, LEGACY_TEMP_NAME);
    }

    /** Berkas cadangan sementara kita; pola sama seperti nama sementara. */
    public static boolean isBackupName(String name) {
        return matchesProviderVariants(name, BACKUP_BASE, BACKUP_NAME)
                || matchesLegacy(name, LEGACY_BACKUP_NAME);
    }

    /** Sisa sementara/cadangan kita yang wajib dibersihkan, bukan output. */
    public static boolean isLeftoverName(String name) {
        return isTemporaryName(name) || isBackupName(name);
    }

    /**
     * "base.apk", "base (n).apk", "base", "base (n)", "base.apk (n)",
     * dan "base.apk.apk"/"base.apk (n).apk" dari provider yang menambah
     * ekstensi MIME di belakang nama yang sudah berekstensi.
     */
    private static boolean matchesProviderVariants(String name, String base,
            String fullName) {
        return matchesNumbered(name, base, ".apk")
                || matchesNumbered(name, base, "")
                || matchesNumbered(name, fullName, "")
                || matchesNumbered(name, fullName, ".apk");
    }

    /** "base.apk" atau "base (n).apk" dengan n angka. */
    private static boolean matchesNumbered(String name, String base, String ext) {
        if (name == null || !name.endsWith(ext)) {
            return false;
        }
        String stem = name.substring(0, name.length() - ext.length());
        if (base.equals(stem)) {
            return true;
        }
        return matchesNumberedStem(stem, base);
    }

    /** Nama lama persis, atau ".ff22lan-patched (n).apk.tmp" dsb. */
    private static boolean matchesLegacy(String name, String legacy) {
        if (name == null) {
            return false;
        }
        if (legacy.equals(name)) {
            return true;
        }
        // Provider menyisipkan " (n)" sebelum ekstensi terakhir atau
        // sebelum ".apk": terima keduanya agar sisa lama tetap dibersihkan.
        int lastDot = legacy.lastIndexOf('.');
        String stem = legacy.substring(0, lastDot);
        String ext = legacy.substring(lastDot);
        if (matchesNumbered(name, stem, ext)) {
            return true;
        }
        int apkDot = legacy.indexOf(".apk");
        if (apkDot > 0) {
            String head = legacy.substring(0, apkDot);
            String tail = legacy.substring(apkDot);
            if (name.endsWith(tail)) {
                return matchesNumberedStem(
                        name.substring(0, name.length() - tail.length()), head);
            }
        }
        return false;
    }

    /** "base (n)" dengan n satu angka atau lebih, tanpa tanda lain. */
    private static boolean matchesNumberedStem(String stem, String base) {
        String prefix = base + " (";
        if (!stem.startsWith(prefix) || !stem.endsWith(")")) {
            return false;
        }
        String digits = stem.substring(prefix.length(), stem.length() - 1);
        if (digits.length() == 0) {
            return false;
        }
        for (int i = 0; i < digits.length(); i++) {
            char c = digits.charAt(i);
            if (c < '0' || c > '9') {
                return false;
            }
        }
        return true;
    }

    public static Recovery recoveryFor(boolean hasOutput, boolean hasBackup) {
        if (!hasBackup) {
            return Recovery.NONE;
        }
        return hasOutput ? Recovery.DELETE_BACKUP : Recovery.RESTORE_BACKUP;
    }

    /**
     * @param temporary berkas hasil patch yang sudah selesai ditulis;
     *                  namanya boleh nama bernomor dari provider
     * @param previous output lama dengan nama tetap, atau null bila belum ada
     * @param staleBackup cadangan sisa proses sebelumnya, atau null
     */
    public static <T> CommitResult<T> commit(Store<T> store, T temporary,
            T previous, T staleBackup, String outputName, String backupName)
            throws Exception {
        if (store == null || temporary == null) {
            throw new IllegalArgumentException("Store dan berkas sementara wajib ada.");
        }
        if (!store.exists(temporary)) {
            throw new IllegalStateException("Berkas hasil sementara tidak ditemukan.");
        }

        // Cadangan lama hanya sisa proses yang sudah punya output tetap;
        // pemulihan keadaan tanpa output tetap dilakukan pemanggil sebelum
        // patch dimulai. Hapus di sini agar nama cadangan selalu bebas.
        if (staleBackup != null && store.exists(staleBackup)) {
            store.delete(staleBackup);
        }

        T backup = null;
        if (previous != null && store.exists(previous)) {
            // Nama cadangan hasil provider boleh bernomor; identitasnya
            // yang dilacak untuk rollback/penghapusan.
            backup = store.rename(previous, backupName);
        }

        T output;
        try {
            output = store.rename(temporary, outputName);
        } catch (Exception commitFailure) {
            if (backup != null) {
                try {
                    store.rename(backup, outputName);
                } catch (Exception restoreFailure) {
                    throw new IllegalStateException(
                            "Gagal memasang hasil baru dan gagal memulihkan hasil lama: "
                                    + restoreFailure.getMessage(), commitFailure);
                }
            }
            throw commitFailure;
        }

        boolean backupDeleted = true;
        if (backup != null && store.exists(backup)) {
            try {
                store.delete(backup);
            } catch (Exception ignored) {
                // Hasil baru sudah terpasang; kegagalan menghapus cadangan
                // dilaporkan ke pemanggil, bukan menggagalkan patch.
                backupDeleted = false;
            }
        }
        return new CommitResult<T>(output, backup != null, backupDeleted);
    }
}
