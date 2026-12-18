import java.util.LinkedHashMap;
import java.util.Map;

import id.hozinking.ff22lanpatcher.core.AtomicOutputCommitter;

/** Uji timpa output tetap: sukses, tanpa output lama, dan rollback. */
public final class AtomicOutputCommitterTest {

    private static final String OUTPUT = AtomicOutputCommitter.OUTPUT_NAME;
    private static final String TEMP = AtomicOutputCommitter.TEMP_NAME;
    private static final String BACKUP = AtomicOutputCommitter.BACKUP_NAME;

    private static final class FakeStore implements AtomicOutputCommitter.Store<String> {
        final Map<String, String> files = new LinkedHashMap<String, String>();
        boolean failTemporaryRename;
        /** Provider SAF/MediaStore menomori nama cadangan saat rename. */
        boolean numberBackupRename;

        @Override
        public boolean exists(String item) {
            return files.containsKey(item);
        }

        @Override
        public void delete(String item) {
            files.remove(item);
        }

        @Override
        public String rename(String item, String newName) throws Exception {
            if (failTemporaryRename && TEMP.equals(item) && OUTPUT.equals(newName)) {
                throw new Exception("rename sementara gagal");
            }
            if (!files.containsKey(item)) {
                throw new Exception("tidak ada: " + item);
            }
            String effective = (numberBackupRename && BACKUP.equals(newName))
                    ? "ff22lan-patched-backup (1).apk" : newName;
            if (files.containsKey(effective)) {
                throw new Exception("tujuan sudah ada: " + effective);
            }
            files.put(effective, files.remove(item));
            return effective;
        }
    }

    public static void main(String[] args) throws Exception {
        replacesPreviousAndDeletesBackup();
        createsOutputWhenNoneExists();
        restoresPreviousWhenCommitFails();
        providerNumberedTemporaryStillCommits();
        providerNumberedBackupStillCommitsAndCleans();
        providerNumberedBackupRestoredOnCommitFailure();
        temporaryAndBackupNamesClassified();
        recoveryDecision();
        System.out.println("AtomicOutputCommitterTest: ALL PASS");
    }

    private static void replacesPreviousAndDeletesBackup() throws Exception {
        FakeStore store = new FakeStore();
        store.files.put(OUTPUT, "lama");
        store.files.put(TEMP, "baru");
        store.files.put(BACKUP, "sisa");
        AtomicOutputCommitter.CommitResult<String> result = AtomicOutputCommitter.commit(
                store, TEMP, OUTPUT, BACKUP, OUTPUT, BACKUP);
        check(result.replacedPrevious, "output lama harus ditandai tertimpa");
        check(result.backupDeleted, "cadangan harus terhapus");
        check("baru".equals(store.files.get(OUTPUT)), "isi output harus baru");
        check(store.files.size() == 1, "tidak boleh ada salinan bernomor/sisa: " + store.files);
    }

    private static void createsOutputWhenNoneExists() throws Exception {
        FakeStore store = new FakeStore();
        store.files.put(TEMP, "baru");
        AtomicOutputCommitter.CommitResult<String> result = AtomicOutputCommitter.commit(
                store, TEMP, null, null, OUTPUT, BACKUP);
        check(!result.replacedPrevious, "tidak ada output lama");
        check("baru".equals(store.files.get(OUTPUT)), "output tetap harus dibuat");
        check(store.files.size() == 1, "hanya output tetap yang tersisa");
    }

    private static void restoresPreviousWhenCommitFails() throws Exception {
        FakeStore store = new FakeStore();
        store.files.put(OUTPUT, "lama");
        store.files.put(TEMP, "baru");
        store.failTemporaryRename = true;
        boolean failed = false;
        try {
            AtomicOutputCommitter.commit(store, TEMP, OUTPUT, null, OUTPUT, BACKUP);
        } catch (Exception expected) {
            failed = true;
        }
        check(failed, "commit harus gagal");
        check("lama".equals(store.files.get(OUTPUT)), "output lama harus dipulihkan");
        check("baru".equals(store.files.get(TEMP)), "berkas sementara tetap untuk dibersihkan pemanggil");
        check(!store.files.containsKey(BACKUP), "cadangan tidak boleh tertinggal sesudah rollback");
    }

    /** Provider mengubah nama tmp jadi bernomor: commit tetap jalan. */
    private static void providerNumberedTemporaryStillCommits() throws Exception {
        FakeStore store = new FakeStore();
        String numberedTemp = "ff22lan-patched-tmp (1).apk";
        store.files.put(OUTPUT, "lama");
        store.files.put(numberedTemp, "baru");
        AtomicOutputCommitter.CommitResult<String> result = AtomicOutputCommitter.commit(
                store, numberedTemp, OUTPUT, null, OUTPUT, BACKUP);
        check(result.replacedPrevious, "output lama harus tertimpa");
        check("baru".equals(store.files.get(OUTPUT)), "isi output harus baru");
        check(store.files.size() == 1,
                "tmp bernomor tidak boleh tertinggal: " + store.files);
    }

    /**
     * Folder pilihan SAF: provider menomori cadangan hasil rename
     * output lama. Commit tetap jalan, cadangan bernomor dilacak lewat
     * identitas hasil rename lalu dihapus — tidak ada sisa.
     */
    private static void providerNumberedBackupStillCommitsAndCleans()
            throws Exception {
        FakeStore store = new FakeStore();
        store.numberBackupRename = true;
        store.files.put(OUTPUT, "lama");
        store.files.put("ff22lan-patched-tmp (1).apk", "baru");
        AtomicOutputCommitter.CommitResult<String> result = AtomicOutputCommitter.commit(
                store, "ff22lan-patched-tmp (1).apk", OUTPUT, null, OUTPUT, BACKUP);
        check(result.replacedPrevious, "output lama harus tertimpa");
        check(result.backupDeleted, "cadangan bernomor harus terhapus");
        check("baru".equals(store.files.get(OUTPUT)), "isi output harus baru");
        check(store.files.size() == 1,
                "cadangan/tmp bernomor tidak boleh tertinggal: " + store.files);
    }

    /**
     * Rollback folder pilihan: cadangan bernomor dari provider harus
     * dipulihkan ke nama output tetap bila rename hasil baru gagal.
     */
    private static void providerNumberedBackupRestoredOnCommitFailure()
            throws Exception {
        FakeStore store = new FakeStore();
        store.numberBackupRename = true;
        store.failTemporaryRename = true;
        store.files.put(OUTPUT, "lama");
        store.files.put(TEMP, "baru");
        boolean failed = false;
        try {
            AtomicOutputCommitter.commit(store, TEMP, OUTPUT, null, OUTPUT, BACKUP);
        } catch (Exception expected) {
            failed = true;
        }
        check(failed, "commit harus gagal");
        check("lama".equals(store.files.get(OUTPUT)),
                "cadangan bernomor harus dipulihkan jadi output lama");
        check("baru".equals(store.files.get(TEMP)),
                "berkas sementara tetap untuk dibersihkan pemanggil");
        check(store.files.size() == 2,
                "tidak boleh ada cadangan bernomor tertinggal: " + store.files);
    }

    private static void temporaryAndBackupNamesClassified() {
        // Nama baru: tanpa titik awal, tanpa ekstensi ganda.
        check(!TEMP.startsWith("."), "nama tmp tidak boleh tersembunyi");
        check(TEMP.endsWith(".apk") && TEMP.indexOf(".apk") == TEMP.length() - 4,
                "nama tmp satu ekstensi .apk saja: " + TEMP);
        check(!BACKUP.startsWith("."), "nama cadangan tidak boleh tersembunyi");
        check("Download/UniversalPatcher".equals(
                AtomicOutputCommitter.DEFAULT_RELATIVE_PATH),
                "default subfolder Download/UniversalPatcher");
        // Nama sementara: persis, bernomor provider, dan nama lama.
        check(AtomicOutputCommitter.isTemporaryName(TEMP), "tmp persis");
        check(AtomicOutputCommitter.isTemporaryName("ff22lan-patched-tmp (1).apk"),
                "tmp bernomor provider");
        check(AtomicOutputCommitter.isTemporaryName("ff22lan-patched-tmp (12).apk"),
                "tmp bernomor dua digit");
        check(AtomicOutputCommitter.isTemporaryName(".ff22lan-patched.apk.tmp"),
                "tmp lama tersembunyi");
        check(AtomicOutputCommitter.isTemporaryName(".ff22lan-patched (1).apk.tmp"),
                "tmp lama bernomor sebelum .apk");
        check(AtomicOutputCommitter.isTemporaryName(".ff22lan-patched.apk (1).tmp"),
                "tmp lama bernomor sebelum .tmp");
        // Nama cadangan.
        check(AtomicOutputCommitter.isBackupName(BACKUP), "cadangan persis");
        check(AtomicOutputCommitter.isBackupName("ff22lan-patched-backup (2).apk"),
                "cadangan bernomor provider");
        check(AtomicOutputCommitter.isBackupName(".ff22lan-patched.apk.bak"),
                "cadangan lama tersembunyi");
        // Yang bukan milik kita tidak boleh ikut terhapus.
        check(!AtomicOutputCommitter.isTemporaryName(OUTPUT), "output bukan tmp");
        check(!AtomicOutputCommitter.isBackupName(OUTPUT), "output bukan cadangan");
        check(!AtomicOutputCommitter.isTemporaryName("ff22lan-patched (1).apk"),
                "output bernomor bukan tmp");
        check(!AtomicOutputCommitter.isTemporaryName("ff22lan-patched-tmp.apk.bak"),
                "ekstensi ganda lain bukan tmp");
        check(!AtomicOutputCommitter.isTemporaryName("ff22lan-patched-tmp (x).apk"),
                "penomor bukan angka bukan tmp");
        check(!AtomicOutputCommitter.isTemporaryName(null), "null bukan tmp");
        // Varian provider SAF: nomor sesudah ekstensi / tanpa ekstensi.
        check(AtomicOutputCommitter.isTemporaryName("ff22lan-patched-tmp.apk (1)"),
                "tmp bernomor sesudah ekstensi");
        check(AtomicOutputCommitter.isTemporaryName("ff22lan-patched-tmp (3)"),
                "tmp bernomor tanpa ekstensi");
        check(AtomicOutputCommitter.isTemporaryName("ff22lan-patched-tmp"),
                "tmp tanpa ekstensi");
        check(AtomicOutputCommitter.isBackupName("ff22lan-patched-backup.apk (2)"),
                "cadangan bernomor sesudah ekstensi");
        check(AtomicOutputCommitter.isBackupName("ff22lan-patched-backup (1)"),
                "cadangan bernomor tanpa ekstensi");
        check(AtomicOutputCommitter.isTemporaryName("ff22lan-patched-tmp.apk.apk"),
                "tmp ekstensi digandakan provider");
        check(AtomicOutputCommitter.isBackupName("ff22lan-patched-backup.apk (1).apk"),
                "cadangan bernomor + ekstensi digandakan provider");
        check(!AtomicOutputCommitter.isTemporaryName("ff22lan-patched-tmp2.apk"),
                "nama mirip bukan tmp");
        check(!AtomicOutputCommitter.isTemporaryName("ff22lan-patched-tmp (1).zip"),
                "ekstensi lain bukan tmp");
        check(AtomicOutputCommitter.isLeftoverName(TEMP), "tmp adalah sisa");
        check(AtomicOutputCommitter.isLeftoverName("ff22lan-patched-backup (1).apk"),
                "cadangan bernomor adalah sisa");
        check(!AtomicOutputCommitter.isLeftoverName(OUTPUT), "output bukan sisa");
        check(!AtomicOutputCommitter.isLeftoverName("ff22lan-patched (1).apk"),
                "output bernomor bukan sisa yang boleh dihapus membabi buta");
        check(AtomicOutputCommitter.isOutputName(OUTPUT), "nama output persis");
        check(!AtomicOutputCommitter.isOutputName("ff22lan-patched (1).apk"),
                "output bernomor bukan nama akhir");
    }

    private static void recoveryDecision() {
        check(AtomicOutputCommitter.recoveryFor(true, true)
                == AtomicOutputCommitter.Recovery.DELETE_BACKUP, "output+cadangan");
        check(AtomicOutputCommitter.recoveryFor(false, true)
                == AtomicOutputCommitter.Recovery.RESTORE_BACKUP, "cadangan saja");
        check(AtomicOutputCommitter.recoveryFor(true, false)
                == AtomicOutputCommitter.Recovery.NONE, "output saja");
        check(AtomicOutputCommitter.recoveryFor(false, false)
                == AtomicOutputCommitter.Recovery.NONE, "kosong");
    }

    private static void check(boolean condition, String message) {
        if (!condition) {
            throw new AssertionError(message);
        }
    }
}
