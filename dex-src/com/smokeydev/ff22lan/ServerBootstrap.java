package com.smokeydev.ff22lan;

import android.content.Context;
import android.util.Base64;
import android.util.Log;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.DatagramSocket;
import java.net.InetSocketAddress;
import java.net.URL;
import java.security.SecureRandom;

/* JADX INFO: loaded from: /home/hatch/workspace/ff22lan-analysis/extract/classes3.dex */
public final class ServerBootstrap {
    private static final String TAG = "FF22Boot";
    private static final int MATCH_PORT = 10100;
    private static volatile boolean started = false;

    private ServerBootstrap() {
    }

    public static synchronized void start(Context context) {
        if (started) {
            return;
        }
        started = true;
        final Context applicationContext = context.getApplicationContext();
        new Thread(new Runnable() { // from class: com.smokeydev.ff22lan.ServerBootstrap$$ExternalSyntheticLambda1
            @Override // java.lang.Runnable
            public final void run() {
                ServerBootstrap.run(applicationContext);
            }
        }, "ff22-bootstrap").start();
    }

    /* JADX INFO: Access modifiers changed from: private */
    public static void run(Context context) {
        String host = null;
        try {
            try {
                URL urlFindHost = LanDiscovery.findHost(context);
                if (urlFindHost != null) {
                    host = urlFindHost.getHost();
                }
            } catch (Throwable th) {
                Log.w(TAG, "discovery failed: " + th.getMessage());
            }
            boolean z = host != null;
            Log.i(TAG, z ? "guest of " + host : "host (offline)");
            ProxyServer.configure(z, host);
            if (!z) {
                File fileUnpackServer = unpackServer(context);
                PatchOverlay.apply(context, fileUnpackServer);
                String strEncodeToString = persistentSecret(context);
                writeEnv(context, fileUnpackServer, strEncodeToString);
                NodeRunner.start(fileUnpackServer.getAbsolutePath());
                startMatchServer(context, strEncodeToString);
            }
            ProxyServer.start();
        } catch (Throwable th2) {
            // Fail-closed: e.g. PatchOverlay.apply throws on any incomplete
            // overlay merge, so Node/match/proxy above never started on a
            // partially merged server. Allow a later start() to retry.
            Log.e(TAG, "bootstrap FAILED, server NOT started: " + th2.getMessage(), th2);
            synchronized (ServerBootstrap.class) {
                started = false;
            }
        }
    }

    private static File unpackServer(Context context) throws Exception {
        File file = new File(context.getFilesDir(), "ff22server/releases/9f746cbe49310f0ed23f6841");
        File file2 = new File(file, ".unpacked");
        if (file2.exists()) {
            return file;
        }
        file.mkdirs();
        int iUnpackServer = KillGuard.unpackServer(context.getAssets(), "ff22server.bin", context.getPackageName(), "9f746cbe49310f0ed23f6841", file.getAbsolutePath());
        if (iUnpackServer != 0) {
            throw new IOException("Native vault unpack failed rc=" + iUnpackServer);
        }
        new FileOutputStream(file2).close();
        return file;
    }

    private static void writeEnv(Context context, File file, String str) throws Exception {
        File file2 = new File(file, ".env");
        String strM0m = ServerBootstrap$$ExternalSyntheticBackport0.m0m("\n", new CharSequence[]{"FF22_LAN=1", "FF22_DUMMY=1", "FF22_AUTO_REDEEM=1", "FF22_TRAINING_BOT=1", "DB_FILE=" + new File(context.getFilesDir(), "ff22server/data/lan.db").getAbsolutePath(), "FF22_DATA_DIR=" + new File(context.getFilesDir(), "ff22server/data").getAbsolutePath(), "GAME_VERSION=1.70.0", "HOST=0.0.0.0", "LIVE_PORT=3000", "LOGIN_PORT=3001", "MAIN_PORT=3002", "TCP_PORT=10300", "GAME_SERVER_PORT=10100", "CHAT_PORT=10200", "CONNECT_PORT=5000", "SERVER_PUBLIC_HOST=127.0.0.1", "REALTIME_HOST=127.0.0.1", "MATCH_PUBLIC_HOST=127.0.0.1", "MATCH_JWT_SECRET=" + str, "FF22_RESULT_DIR=" + resultDir(context).getAbsolutePath(), "DEFAULT_REGION=US", "LOG_FILE=" + new File(context.getExternalFilesDir(null), "ff22.log").getAbsolutePath(), ""});
        FileOutputStream fileOutputStream = new FileOutputStream(file2);
        try {
            fileOutputStream.write(strM0m.getBytes("UTF-8"));
            fileOutputStream.close();
        } catch (Throwable th) {
            try {
                fileOutputStream.close();
            } catch (Throwable th2) {
                th.addSuppressed(th2);
            }
            throw th;
        }
    }

    /**
     * Secret JWT match persisten di filesDir: dipakai ulang antar-restart
     * aplikasi agar token lama tetap sah dan Node/matchserver selalu
     * sepakat. Nilai secret tidak pernah ditulis ke log.
     */
    private static String persistentSecret(Context context) {
        File file = new File(context.getFilesDir(),
                "ff22server/match-jwt-secret.txt");
        try {
            if (file.isFile()) {
                String saved = readTextFile(file).trim();
                if (saved.length() >= 32
                        && saved.matches("[A-Za-z0-9+/=_-]+")) {
                    Log.i(TAG, "match secret persisten dipakai ulang");
                    return saved;
                }
                Log.w(TAG, "match secret tersimpan tidak valid, dibuat ulang");
            }
        } catch (Throwable th) {
            Log.w(TAG, "gagal membaca match secret persisten: "
                    + th.getMessage());
        }
        byte[] bArr = new byte[32];
        new SecureRandom().nextBytes(bArr);
        String secret = Base64.encodeToString(bArr, 2);
        try {
            File parent = file.getParentFile();
            if (parent != null) {
                parent.mkdirs();
            }
            writeTextFile(file, secret + "\n");
            file.setReadable(true, true);
            file.setWritable(true, true);
            Log.i(TAG, "match secret persisten dibuat");
        } catch (Throwable th) {
            // Degradasi jelas: sesi ini tetap jalan, restart berikutnya
            // akan membuat secret baru lagi.
            Log.e(TAG, "gagal menyimpan match secret persisten, "
                    + "memakai secret sesi ini saja", th);
        }
        return secret;
    }

    private static File matchPidFile(Context context) {
        return new File(context.getFilesDir(), "ff22server/matchserver.pid");
    }

    private static File matchStopFile(Context context) {
        return new File(context.getFilesDir(), "ff22server/matchserver.stop");
    }

    private static String readTextFile(File file) throws IOException {
        FileInputStream in = new FileInputStream(file);
        try {
            byte[] buf = new byte[(int) Math.min(file.length(), 8192)];
            int n = in.read(buf);
            return n <= 0 ? "" : new String(buf, 0, n, "UTF-8");
        } finally {
            in.close();
        }
    }

    private static void writeTextFile(File file, String text)
            throws IOException {
        File parent = file.getParentFile();
        if (parent != null) {
            parent.mkdirs();
        }
        FileOutputStream out = new FileOutputStream(file);
        try {
            out.write(text.getBytes("UTF-8"));
        } finally {
            out.close();
        }
    }

    private static int readPidFile(Context context) {
        try {
            File file = matchPidFile(context);
            if (!file.isFile()) {
                return -1;
            }
            return Integer.parseInt(readTextFile(file).trim());
        } catch (Throwable th) {
            return -1;
        }
    }

    private static boolean isMatchServerPid(int pid) {
        try {
            String cmdline = readTextFile(new File("/proc/" + pid + "/cmdline"));
            return cmdline.contains("libmatchserver.so");
        } catch (Throwable th) {
            return false;
        }
    }

    private static boolean waitPidGone(int pid, long timeoutMs) {
        long deadline = System.currentTimeMillis() + timeoutMs;
        while (System.currentTimeMillis() < deadline) {
            if (!new File("/proc/" + pid).exists()) {
                return true;
            }
            try {
                Thread.sleep(100);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return false;
            }
        }
        return !new File("/proc/" + pid).exists();
    }

    private static void signalPid(int pid, String signal) {
        try {
            Runtime.getRuntime().exec(
                    new String[]{"/system/bin/kill", signal, String.valueOf(pid)})
                    .waitFor();
        } catch (Throwable th) {
            Log.w(TAG, "kill " + signal + " pid=" + pid + " gagal: "
                    + th.getMessage());
            if ("-KILL".equals(signal)) {
                android.os.Process.killProcess(pid);
            }
        }
    }

    /**
     * Bunuh instance matchserver lama sebelum start: sentuh MATCH_STOP_FILE
     * (watchStopFile di binary), lalu SIGTERM, lalu SIGKILL. Pid dari
     * pidfile hanya dibunuh bila /proc/<pid>/cmdline benar libmatchserver
     * (anti pid-reuse). Instance lama tanpa pidfile tidak bisa diidentifikasi
     * aman; itu dilog jelas lewat cek bind port di supervisor.
     */
    private static void killOldMatchServer(Context context) {
        int pid = readPidFile(context);
        if (pid <= 0) {
            Log.i(TAG, "tidak ada pidfile matchserver lama");
            return;
        }
        if (pid == android.os.Process.myPid()) {
            Log.w(TAG, "pidfile matchserver menunjuk proses sendiri, diabaikan");
            return;
        }
        if (!new File("/proc/" + pid).exists()) {
            Log.i(TAG, "pidfile matchserver basi pid=" + pid + " (sudah mati)");
            return;
        }
        if (!isMatchServerPid(pid)) {
            Log.w(TAG, "pidfile pid=" + pid + " bukan libmatchserver "
                    + "(pid dipakai ulang?), tidak dibunuh");
            return;
        }
        Log.i(TAG, "menghentikan matchserver lama pid=" + pid);
        try {
            // Isi stop file = pid sasaran: supervisor lama membacanya dan
            // tidak me-restart instance yang sengaja dihentikan ini.
            writeTextFile(matchStopFile(context), pid + "\n");
        } catch (Throwable th) {
            Log.w(TAG, "gagal menulis MATCH_STOP_FILE: " + th.getMessage());
        }
        if (waitPidGone(pid, 2000)) {
            Log.i(TAG, "matchserver lama berhenti via MATCH_STOP_FILE pid=" + pid);
        } else {
            signalPid(pid, "-TERM");
            if (waitPidGone(pid, 2000)) {
                Log.i(TAG, "matchserver lama berhenti via SIGTERM pid=" + pid);
            } else {
                signalPid(pid, "-KILL");
                if (waitPidGone(pid, 2000)) {
                    Log.i(TAG, "matchserver lama berhenti via SIGKILL pid=" + pid);
                } else {
                    Log.e(TAG, "matchserver lama pid=" + pid
                            + " TIDAK bisa dihentikan; bind port "
                            + MATCH_PORT + " mungkin gagal");
                }
            }
        }
        // Beri supervisor lama kesempatan membaca stop file, lalu hapus
        // agar instance baru tidak langsung berhenti karenanya.
        try {
            Thread.sleep(700);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        File stop = matchStopFile(context);
        if (stop.exists() && !stop.delete()) {
            Log.w(TAG, "gagal menghapus MATCH_STOP_FILE lama");
        }
    }

    private static boolean stopRequestedFor(Context context, int pid) {
        try {
            File stop = matchStopFile(context);
            return stop.isFile()
                    && readTextFile(stop).trim().equals(String.valueOf(pid));
        } catch (Throwable th) {
            return false;
        }
    }

    /** true bila UDP MATCH_PORT sudah terikat proses lain. */
    private static boolean matchPortBound() {
        DatagramSocket socket = null;
        try {
            socket = new DatagramSocket(null);
            socket.setReuseAddress(false);
            socket.bind(new InetSocketAddress(MATCH_PORT));
            return false;
        } catch (Throwable th) {
            return true;
        } finally {
            if (socket != null) {
                socket.close();
            }
        }
    }

    private static Integer exitCodeOrNull(Process process) {
        try {
            return Integer.valueOf(process.exitValue());
        } catch (IllegalThreadStateException e) {
            return null;
        }
    }

    /**
     * Verifikasi bind: proses harus hidup DAN port UDP terikat dalam 5 dtk.
     * Mengembalikan false bila proses mati duluan atau port tak terikat.
     */
    private static boolean verifyMatchBind(Process process, int pid) {
        long deadline = System.currentTimeMillis() + 5000;
        while (System.currentTimeMillis() < deadline) {
            Integer code = exitCodeOrNull(process);
            if (code != null) {
                Log.e(TAG, "matchserver pid=" + pid + " mati sebelum bind, "
                        + "exit=" + code);
                return false;
            }
            if (matchPortBound()) {
                Log.i(TAG, "matchserver bind terverifikasi UDP "
                        + MATCH_PORT + " pid=" + pid);
                return true;
            }
            try {
                Thread.sleep(100);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return false;
            }
        }
        Log.e(TAG, "matchserver pid=" + pid + " hidup tetapi UDP "
                + MATCH_PORT + " tidak terikat dalam 5 dtk");
        return false;
    }

    private static void startMatchServer(final Context context,
                                         final String str) {
        Thread thread = new Thread(new Runnable() {
            @Override
            public void run() {
                superviseMatchServer(context, str);
            }
        }, "ff22-match-supervisor");
        thread.setDaemon(true);
        thread.start();
    }

    /**
     * Supervisor matchserver: bunuh instance lama, start, verifikasi bind,
     * waitFor, dan restart dengan backoff 1..30 dtk bila mati. Berhenti
     * me-restart hanya bila MATCH_STOP_FILE menyasar pid-nya (dihentikan
     * bootstrap baru) atau pidfile sudah diambil alih instance lain.
     */
    private static void superviseMatchServer(Context context, String str) {
        File file = new File(context.getApplicationInfo().nativeLibraryDir,
                "libmatchserver.so");
        if (!file.exists()) {
            Log.e(TAG, "match server binary missing: " + file.getAbsolutePath());
            return;
        }
        killOldMatchServer(context);
        if (matchPortBound()) {
            Log.w(TAG, "UDP " + MATCH_PORT + " sudah terikat sebelum start "
                    + "(instance lama tanpa pidfile?); matchserver baru "
                    + "mungkin gagal bind dan akan di-restart supervisor");
        }
        int attempt = 0;
        long backoffMs = 1000;
        while (true) {
            attempt++;
            Process process = null;
            int pid = -1;
            long startedAt = System.currentTimeMillis();
            try {
                File stop = matchStopFile(context);
                if (stop.exists()) {
                    stop.delete();
                }
                process = Runtime.getRuntime().exec(
                        new String[]{file.getAbsolutePath(), "-addr",
                                ":" + MATCH_PORT},
                        new String[]{"MATCH_JWT_SECRET=" + str,
                                "MATCH_BOT=1", "MATCH_CS_BOT=1",
                                "MATCH_TRAINING_BOT_DIFFICULTY="
                                        + PatchOverlay.difficulty(context),
                                "MATCH_BR_BOT_DIFFICULTY="
                                        + PatchOverlay.difficultyValue(context),
                                "MATCH_TRAINING_BOTS=1", "FF22_TRAINING_BOT=1",
                                "TRAINING_BOT=1",
                                "MATCH_STOP_FILE="
                                        + matchStopFile(context).getAbsolutePath(),
                                "FF22_RESULT_DIR="
                                        + resultDir(context).getAbsolutePath(),
                                "PATH=/system/bin",
                                "HOME=" + context.getFilesDir().getAbsolutePath()},
                        context.getFilesDir());
                pid = (int) process.pid();
                drainStream(process.getInputStream(), "FF22Match");
                drainStream(process.getErrorStream(), "FF22Match");
                try {
                    writeTextFile(matchPidFile(context), pid + "\n");
                } catch (Throwable th) {
                    Log.w(TAG, "gagal menulis pidfile matchserver: "
                            + th.getMessage());
                }
                Log.i(TAG, "matchserver started pid=" + pid
                        + " attempt=" + attempt);
                if (!verifyMatchBind(process, pid)
                        && exitCodeOrNull(process) == null) {
                    Log.e(TAG, "matchserver pid=" + pid
                            + " dibunuh supervisor karena bind gagal");
                    signalPid(pid, "-KILL");
                }
                int code = process.waitFor();
                long uptimeMs = System.currentTimeMillis() - startedAt;
                Log.e(TAG, "matchserver pid=" + pid + " mati exit=" + code
                        + " uptimeMs=" + uptimeMs + " attempt=" + attempt);
                if (stopRequestedFor(context, pid)) {
                    Log.i(TAG, "matchserver pid=" + pid + " berhenti karena "
                            + "MATCH_STOP_FILE; supervisor tidak restart");
                    return;
                }
                int pidfilePid = readPidFile(context);
                if (pidfilePid > 0 && pidfilePid != pid
                        && isMatchServerPid(pidfilePid)) {
                    Log.i(TAG, "pidfile diambil alih matchserver pid="
                            + pidfilePid + "; supervisor lama berhenti");
                    return;
                }
                if (uptimeMs > 60000) {
                    attempt = 0;
                    backoffMs = 1000;
                }
            } catch (Throwable th) {
                Log.e(TAG, "matchserver supervisor gagal attempt=" + attempt, th);
                if (pid > 0 && stopRequestedFor(context, pid)) {
                    Log.i(TAG, "matchserver pid=" + pid + " berhenti karena "
                            + "MATCH_STOP_FILE; supervisor tidak restart");
                    return;
                }
            }
            Log.i(TAG, "matchserver restart dalam " + backoffMs + " ms");
            try {
                Thread.sleep(backoffMs);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                Log.w(TAG, "supervisor matchserver terinterupsi, berhenti");
                return;
            }
            backoffMs = Math.min(backoffMs * 2, 30000);
        }
    }

    private static void drainStream(final InputStream inputStream, final String str) {
        if (inputStream == null) {
            return;
        }
        Thread thread = new Thread(new Runnable() { // from class: com.smokeydev.ff22lan.ServerBootstrap.1
            @Override // java.lang.Runnable
            public void run() {
                try {
                    BufferedReader bufferedReader = new BufferedReader(new InputStreamReader(inputStream));
                    while (true) {
                        try {
                            String line = bufferedReader.readLine();
                            if (line != null) {
                                Log.i(str, line);
                            } else {
                                bufferedReader.close();
                                return;
                            }
                        } catch (Throwable th) {
                            try {
                                bufferedReader.close();
                            } catch (Throwable th2) {
                                th.addSuppressed(th2);
                            }
                            throw th;
                        }
                    }
                } catch (Throwable th3) {
                }
            }
        }, "ff22-match-log");
        thread.setDaemon(true);
        thread.start();
    }

    private static File resultDir(Context context) {
        return new File(context.getFilesDir(), "ff22server/data/results");
    }
}
