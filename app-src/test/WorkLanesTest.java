import id.hozinking.ff22lanpatcher.core.WorkLanes;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Tes runtime jalur kerja (Kas 19 Des 2026: hapus total kunci tombol).
 * Kelas kesalahan lama: validasi APK mengunci semua tombol dan root
 * antre di executor yang sama. Tes ini merah bila jalur kembali
 * saling menunggu atau eksklusivitas sejalur hilang.
 */
public class WorkLanesTest {

    private static void check(String name, boolean ok) {
        System.out.println((ok ? "PASS " : "FAIL ") + name);
        if (!ok) {
            throw new AssertionError(name);
        }
    }

    public static void main(String[] args) throws Exception {
        WorkLanes lanes = new WorkLanes();
        try {
            // Validasi "macet" memegang jalurnya.
            CountDownLatch validateStarted = new CountDownLatch(1);
            CountDownLatch releaseValidate = new CountDownLatch(1);
            lanes.submitQueued(WorkLanes.Lane.VALIDATE, new Runnable() {
                @Override
                public void run() {
                    validateStarted.countDown();
                    try {
                        releaseValidate.await(10, TimeUnit.SECONDS);
                    } catch (InterruptedException ignored) {
                    }
                }
            });
            check("validasi mulai", validateStarted.await(5, TimeUnit.SECONDS));
            check("jalur validasi sibuk",
                    lanes.isRunning(WorkLanes.Lane.VALIDATE));

            // Root tetap jalan walau validasi belum selesai.
            CountDownLatch rootDone = new CountDownLatch(1);
            check("root diterima saat validasi jalan",
                    lanes.submitExclusive(WorkLanes.Lane.ROOT, new Runnable() {
                        @Override
                        public void run() {
                            rootDone.countDown();
                        }
                    }));
            check("root selesai tanpa menunggu validasi",
                    rootDone.await(5, TimeUnit.SECONDS));

            // Patch dan scan juga tidak menunggu validasi.
            CountDownLatch patchDone = new CountDownLatch(1);
            check("patch diterima saat validasi jalan",
                    lanes.submitExclusive(WorkLanes.Lane.PATCH, new Runnable() {
                        @Override
                        public void run() {
                            patchDone.countDown();
                        }
                    }));
            check("patch selesai tanpa menunggu validasi",
                    patchDone.await(5, TimeUnit.SECONDS));
            CountDownLatch scanDone = new CountDownLatch(1);
            lanes.submitQueued(WorkLanes.Lane.SCAN, new Runnable() {
                @Override
                public void run() {
                    scanDone.countDown();
                }
            });
            check("scan selesai tanpa menunggu validasi",
                    scanDone.await(5, TimeUnit.SECONDS));

            // Eksklusif sejalur: root kedua ditolak selagi root pertama
            // jalan (handler memberi pesan; tombol tidak dimatikan).
            CountDownLatch rootStarted = new CountDownLatch(1);
            CountDownLatch releaseRoot = new CountDownLatch(1);
            check("root pertama diterima",
                    lanes.submitExclusive(WorkLanes.Lane.ROOT, new Runnable() {
                        @Override
                        public void run() {
                            rootStarted.countDown();
                            try {
                                releaseRoot.await(10, TimeUnit.SECONDS);
                            } catch (InterruptedException ignored) {
                            }
                        }
                    }));
            check("root pertama mulai", rootStarted.await(5, TimeUnit.SECONDS));
            AtomicBoolean secondRan = new AtomicBoolean(false);
            check("root kedua ditolak selagi root jalan",
                    !lanes.submitExclusive(WorkLanes.Lane.ROOT, new Runnable() {
                        @Override
                        public void run() {
                            secondRan.set(true);
                        }
                    }));
            check("root kedua tidak jalan", !secondRan.get());
            releaseRoot.countDown();
            long deadline = System.currentTimeMillis() + 5000;
            while (lanes.isRunning(WorkLanes.Lane.ROOT)
                    && System.currentTimeMillis() < deadline) {
                Thread.sleep(10);
            }
            check("jalur root kosong sesudah selesai",
                    !lanes.isRunning(WorkLanes.Lane.ROOT));
            CountDownLatch rootAgain = new CountDownLatch(1);
            check("root diterima lagi sesudah selesai",
                    lanes.submitExclusive(WorkLanes.Lane.ROOT, new Runnable() {
                        @Override
                        public void run() {
                            rootAgain.countDown();
                        }
                    }));
            check("root lagi selesai", rootAgain.await(5, TimeUnit.SECONDS));

            // Validasi antre berurutan di jalurnya sendiri.
            AtomicInteger order = new AtomicInteger(0);
            CountDownLatch secondValidate = new CountDownLatch(1);
            lanes.submitQueued(WorkLanes.Lane.VALIDATE, new Runnable() {
                @Override
                public void run() {
                    order.set(1);
                    secondValidate.countDown();
                }
            });
            check("validasi kedua belum jalan sebelum pertama lepas",
                    !secondValidate.await(300, TimeUnit.MILLISECONDS));
            releaseValidate.countDown();
            check("validasi kedua jalan sesudah pertama selesai",
                    secondValidate.await(5, TimeUnit.SECONDS));
            check("urutan validasi benar", order.get() == 1);

            // Jalur ganda (kembalikan total): memegang PATCH+ROOT,
            // patch dan root sama-sama ditolak selagi jalan.
            CountDownLatch dualStarted = new CountDownLatch(1);
            CountDownLatch releaseDual = new CountDownLatch(1);
            check("jalur ganda diterima", lanes.submitExclusive(
                    WorkLanes.Lane.PATCH, WorkLanes.Lane.ROOT,
                    new Runnable() {
                        @Override
                        public void run() {
                            dualStarted.countDown();
                            try {
                                releaseDual.await(10, TimeUnit.SECONDS);
                            } catch (InterruptedException ignored) {
                            }
                        }
                    }));
            check("jalur ganda mulai", dualStarted.await(5, TimeUnit.SECONDS));
            check("patch ditolak selagi jalur ganda jalan",
                    !lanes.submitExclusive(WorkLanes.Lane.PATCH,
                            new Runnable() {
                                @Override
                                public void run() {
                                }
                            }));
            check("root ditolak selagi jalur ganda jalan",
                    !lanes.submitExclusive(WorkLanes.Lane.ROOT,
                            new Runnable() {
                                @Override
                                public void run() {
                                }
                            }));
            releaseDual.countDown();
            long dualDeadline = System.currentTimeMillis() + 5000;
            while ((lanes.isRunning(WorkLanes.Lane.PATCH)
                    || lanes.isRunning(WorkLanes.Lane.ROOT))
                    && System.currentTimeMillis() < dualDeadline) {
                Thread.sleep(10);
            }
            check("kedua jalur kosong sesudah jalur ganda selesai",
                    !lanes.isRunning(WorkLanes.Lane.PATCH)
                            && !lanes.isRunning(WorkLanes.Lane.ROOT));
        } finally {
            lanes.shutdownNow();
        }
        System.out.println("WorkLanesTest PASS");
    }
}
