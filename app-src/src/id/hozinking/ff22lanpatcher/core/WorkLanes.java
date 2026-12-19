package id.hozinking.ff22lanpatcher.core;

import java.util.EnumMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Jalur kerja terpisah per jenis pekerjaan.
 *
 * Kas 19 Des 2026: hapus total sistem kunci tombol. Dulu satu flag
 * busy mematikan semua tombol dan satu executor tunggal membuat Mode
 * Root antre di belakang validasi APK 913 MB, jadi saat "Memeriksa
 * APK…" tidak ada tombol yang bisa dipencet.
 *
 * Sekarang tiap jalur punya executor sendiri:
 * - VALIDATE: memeriksa APK terpilih (antre, hasil lama diabaikan
 *   pemanggil lewat nomor urut).
 * - PATCH: patch APK dan kembalikan total (eksklusif: dua-duanya
 *   menulis/menghapus hasil yang sama).
 * - ROOT: overlay root, rollback root, ganti ID (eksklusif:
 *   semuanya mematikan game dan mengubah pohon server/database).
 * - SCAN: memindai APK untuk picker internal (antre).
 *
 * Eksklusif bukan kunci tombol: tombol tetap selalu bisa dipencet,
 * handler yang menolak pekerjaan bentrok dengan pesan jelas.
 * Jalur berbeda tidak pernah saling menunggu.
 */
public final class WorkLanes {

    public enum Lane {
        VALIDATE, PATCH, ROOT, SCAN
    }

    private final Map<Lane, ExecutorService> executors =
            new EnumMap<Lane, ExecutorService>(Lane.class);
    private final Map<Lane, AtomicInteger> active =
            new EnumMap<Lane, AtomicInteger>(Lane.class);

    public WorkLanes() {
        for (Lane lane : Lane.values()) {
            executors.put(lane, Executors.newSingleThreadExecutor());
            active.put(lane, new AtomicInteger(0));
        }
    }

    /**
     * Jalankan tugas di jalurnya; tugas sejalur antre berurutan,
     * tugas jalur lain jalan bersamaan.
     */
    public void submitQueued(final Lane lane, final Runnable task) {
        active.get(lane).incrementAndGet();
        try {
            executors.get(lane).execute(new Runnable() {
                @Override
                public void run() {
                    try {
                        task.run();
                    } finally {
                        active.get(lane).decrementAndGet();
                    }
                }
            });
        } catch (RejectedExecutionException e) {
            active.get(lane).decrementAndGet();
            throw e;
        }
    }

    /**
     * Jalankan tugas hanya bila jalurnya sedang kosong.
     *
     * @return false bila jalur itu sedang bekerja (pemanggil memberi
     *         pesan ke pengguna; tombol tidak dimatikan)
     */
    public boolean submitExclusive(final Lane lane, final Runnable task) {
        synchronized (active) {
            if (active.get(lane).get() != 0) {
                return false;
            }
            active.get(lane).set(1);
        }
        try {
            executors.get(lane).execute(new Runnable() {
                @Override
                public void run() {
                    try {
                        task.run();
                    } finally {
                        active.get(lane).set(0);
                    }
                }
            });
            return true;
        } catch (RejectedExecutionException e) {
            active.get(lane).set(0);
            throw e;
        }
    }

    /**
     * Seperti submitExclusive, tetapi memegang dua jalur sekaligus
     * (kembalikan total menyentuh hasil patch DAN game terpasang,
     * jadi tidak boleh jalan bareng patch maupun Mode Root).
     * Tugas jalan di executor jalur pertama.
     */
    public boolean submitExclusive(final Lane first, final Lane second,
            final Runnable task) {
        synchronized (active) {
            if (active.get(first).get() != 0
                    || active.get(second).get() != 0) {
                return false;
            }
            active.get(first).set(1);
            active.get(second).set(1);
        }
        try {
            executors.get(first).execute(new Runnable() {
                @Override
                public void run() {
                    try {
                        task.run();
                    } finally {
                        active.get(first).set(0);
                        active.get(second).set(0);
                    }
                }
            });
            return true;
        } catch (RejectedExecutionException e) {
            active.get(first).set(0);
            active.get(second).set(0);
            throw e;
        }
    }

    /** Ada tugas berjalan/antre di jalur ini? */
    public boolean isRunning(Lane lane) {
        return active.get(lane).get() > 0;
    }

    public void shutdownNow() {
        for (ExecutorService executor : executors.values()) {
            executor.shutdownNow();
        }
    }
}
