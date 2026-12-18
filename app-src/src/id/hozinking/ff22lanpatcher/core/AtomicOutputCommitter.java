package id.hozinking.ff22lanpatcher.core;

/**
 * Menukar berkas hasil sementara menjadi nama output tetap tanpa membuat
 * salinan bernomor. Urutannya: output lama (bila ada) dipindah menjadi
 * cadangan sementara, berkas baru dipindah ke nama tetap, lalu cadangan
 * dihapus. Bila pemindahan berkas baru gagal, cadangan dipulihkan ke nama
 * tetap. Abstraksi ini membuat logika yang sama bisa diuji di JVM dan
 * dipakai dengan dokumen SAF di Android.
 */
public final class AtomicOutputCommitter {

    public interface Store<T> {
        boolean exists(T item) throws Exception;

        void delete(T item) throws Exception;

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

    private AtomicOutputCommitter() {
    }

    /**
     * @param temporary berkas hasil patch yang sudah selesai ditulis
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
