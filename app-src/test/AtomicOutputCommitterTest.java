import java.util.LinkedHashMap;
import java.util.Map;

import id.hozinking.ff22lanpatcher.core.AtomicOutputCommitter;

/** Uji timpa output tetap: sukses, tanpa output lama, dan rollback. */
public final class AtomicOutputCommitterTest {

    private static final String OUTPUT = "ff22lan-patched.apk";
    private static final String TEMP = ".ff22lan-patched.apk.tmp";
    private static final String BACKUP = ".ff22lan-patched.apk.bak";

    private static final class FakeStore implements AtomicOutputCommitter.Store<String> {
        final Map<String, String> files = new LinkedHashMap<String, String>();
        boolean failTemporaryRename;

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
            if (files.containsKey(newName)) {
                throw new Exception("tujuan sudah ada: " + newName);
            }
            files.put(newName, files.remove(item));
            return newName;
        }
    }

    public static void main(String[] args) throws Exception {
        replacesPreviousAndDeletesBackup();
        createsOutputWhenNoneExists();
        restoresPreviousWhenCommitFails();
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

    private static void check(boolean condition, String message) {
        if (!condition) {
            throw new AssertionError(message);
        }
    }
}
