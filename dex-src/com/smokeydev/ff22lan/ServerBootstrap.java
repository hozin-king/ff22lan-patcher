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
        FullLog.init(context);
        FullLog.stage(TAG, "bootstrap.start.called", "alreadyStarted=" + started);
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
        long bootstrapStartedAt = System.currentTimeMillis();
        String host = null;
        FullLog.stage(TAG, "bootstrap.run.begin", "");
        try {
            try {
                FullLog.stage(TAG, "bootstrap.discovery.begin", "");
                URL urlFindHost = LanDiscovery.findHost(context);
                if (urlFindHost != null) {
                    host = urlFindHost.getHost();
                }
            } catch (Throwable th) {
                Log.w(TAG, "discovery failed: " + th.getMessage());
                FullLog.w(TAG, "stage=bootstrap.discovery.failed", th);
            }
            boolean z = host != null;
            Log.i(TAG, z ? "guest of " + host : "host (offline)");
            FullLog.stage(TAG, "bootstrap.discovery.done",
                    "role=" + (z ? "guest" : "host") + (z ? " host=" + host : ""));
            ProxyServer.configure(z, host);
            FullLog.stage(TAG, "bootstrap.proxy.configured", "guest=" + z);
            if (!z) {
                FullLog.stage(TAG, "bootstrap.unpack.begin", "");
                File fileUnpackServer = unpackServer(context);
                FullLog.stage(TAG, "bootstrap.unpack.done",
                        "dir=" + fileUnpackServer.getName());
                FullLog.stage(TAG, "bootstrap.overlay.begin", "");
                PatchOverlay.apply(context, fileUnpackServer);
                FullLog.stage(TAG, "bootstrap.overlay.done", "");
                // Nilai secret tidak pernah dilog; hanya tahapnya.
                String strEncodeToString = persistentSecret(context);
                FullLog.stage(TAG, "bootstrap.env.begin", "");
                writeEnv(context, fileUnpackServer, strEncodeToString);
                FullLog.stage(TAG, "bootstrap.env.done",
                        "logLevel=debug fullLogFile=" + FullLog.filePath());
                FullLog.stage(TAG, "bootstrap.node.handoff", "");
                NodeRunner.start(fileUnpackServer.getAbsolutePath());
                FullLog.stage(TAG, "bootstrap.node.started", "");
                FullLog.stage(TAG, "bootstrap.match.handoff",
                        "udpPort=" + MATCH_PORT);
                startMatchServer(context, strEncodeToString);
                FullLog.stage(TAG, "bootstrap.match.supervisor.started", "");
            }
            FullLog.stage(TAG, "bootstrap.proxy.start.begin", "guest=" + z);
            ProxyServer.start();
            FullLog.stage(TAG, "bootstrap.done",
                    "role=" + (z ? "guest" : "host")
                            + " elapsedMs="
                            + (System.currentTimeMillis() - bootstrapStartedAt));
            FullLog.flush();
        } catch (Throwable th2) {
            // Fail-closed: e.g. PatchOverlay.apply throws on any incomplete
            // overlay merge, so Node/match/proxy above never started on a
            // partially merged server. Allow a later start() to retry.
            Log.e(TAG, "bootstrap FAILED, server NOT started: " + th2.getMessage(), th2);
            FullLog.e(TAG, "stage=bootstrap.failed serverStarted=false", th2);
            FullLog.flush();
            synchronized (ServerBootstrap.class) {
                started = false;
            }
        }
    }

    private static File unpackServer(Context context) throws Exception {
        File file = new File(context.getFilesDir(), "ff22server/releases/9f746cbe49310f0ed23f6841");
        File file2 = new File(file, ".unpacked");
        if (file2.exists()) {
            FullLog.stage(TAG, "bootstrap.unpack.cached",
                    "release=" + file.getName());
            return file;
        }
        file.mkdirs();
        int iUnpackServer = KillGuard.unpackServer(context.getAssets(), "ff22server.bin", context.getPackageName(), "9f746cbe49310f0ed23f6841", file.getAbsolutePath());
        FullLog.stage(TAG, "bootstrap.unpack.native.done", "rc=" + iUnpackServer);
        if (iUnpackServer != 0) {
            throw new IOException("Native vault unpack failed rc=" + iUnpackServer);
        }
        new FileOutputStream(file2).close();
        return file;
    }

    private static void writeEnv(Context context, File file, String str) throws Exception {
        File file2 = new File(file, ".env");
        String strM0m = ServerBootstrap$$ExternalSyntheticBackport0.m0m("\n", new CharSequence[]{"FF22_LAN=1", "FF22_DUMMY=1", "FF22_AUTO_REDEEM=1", "FF22_TRAINING_BOT=1", "DB_FILE=" + new File(context.getFilesDir(), "ff22server/data/lan.db").getAbsolutePath(), "FF22_DATA_DIR=" + new File(context.getFilesDir(), "ff22server/data").getAbsolutePath(), "GAME_VERSION=1.70.0", "HOST=0.0.0.0", "LIVE_PORT=3000", "LOGIN_PORT=3001", "MAIN_PORT=3002", "TCP_PORT=10300", "GAME_SERVER_PORT=10100", "CHAT_PORT=10200", "CONNECT_PORT=5000", "SERVER_PUBLIC_HOST=127.0.0.1", "REALTIME_HOST=127.0.0.1", "MATCH_PUBLIC_HOST=127.0.0.1", "MATCH_JWT_SECRET=" + str, "MATCH_JWT_TTL_SEC=14400", "FF22_RESULT_DIR=" + resultDir(context).getAbsolutePath(), "DEFAULT_REGION=US", "LOG_FILE=" + new File(context.getExternalFilesDir(null), "ff22.log").getAbsolutePath(), "LOG_LEVEL=debug", "FF22_FULL_LOG_FILE=" + FullLog.primaryPath(context).getAbsolutePath(), ""});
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
                    FullLog.stage(TAG, "bootstrap.matchSecret.reused", "");
                    return saved;
                }
                Log.w(TAG, "match secret tersimpan tidak valid, dibuat ulang");
                FullLog.stage(TAG, "bootstrap.matchSecret.invalid.regenerate", "");
            }
        } catch (Throwable th) {
            Log.w(TAG, "gagal membaca match secret persisten: "
                    + th.getMessage());
            FullLog.w(TAG, "stage=bootstrap.matchSecret.read.failed", th);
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
            FullLog.stage(TAG, "bootstrap.matchSecret.created.saved", "");
        } catch (Throwable th) {
            // Degradasi jelas: sesi ini tetap jalan, restart berikutnya
            // akan membuat secret baru lagi.
            Log.e(TAG, "gagal menyimpan match secret persisten, "
                    + "memakai secret sesi ini saja", th);
            FullLog.e(TAG, "stage=bootstrap.matchSecret.save.failed sessionOnly=true", th);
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

    /** Baca berkas /proc (length() = 0) sampai habis, maks 256 KiB. */
    private static String readProcFile(File file) throws IOException {
        FileInputStream in = new FileInputStream(file);
        try {
            byte[] buf = new byte[8192];
            StringBuilder sb = new StringBuilder();
            int n;
            while ((n = in.read(buf)) > 0 && sb.length() < 262144) {
                sb.append(new String(buf, 0, n, "UTF-8"));
            }
            return sb.toString();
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
            // /proc/<pid>/cmdline length() == 0: readTextFile (berbasis
            // length) selalu mengembalikan "" sehingga cek ini SELALU
            // false — instance lama tidak pernah dibunuh, instance baru
            // gagal bind UDP 10100 dan supervisor restart-loop sementara
            // instance lama (secret/binary basi) tetap melayani join/
            // reconnect dengan token yang ditolaknya.
            String cmdline = readProcFile(new File("/proc/" + pid + "/cmdline"));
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
            Process kill = Runtime.getRuntime().exec(
                    new String[]{"/system/bin/kill", signal, String.valueOf(pid)});
            if (!kill.waitFor(2, java.util.concurrent.TimeUnit.SECONDS)) {
                kill.destroyForcibly();
            }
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
        FullLog.stage(TAG, "match.old.check", "pidfilePid=" + pid);
        if (pid <= 0) {
            Log.i(TAG, "tidak ada pidfile matchserver lama");
            killPortHolder(context);
            return;
        }
        if (pid == android.os.Process.myPid()) {
            Log.w(TAG, "pidfile matchserver menunjuk proses sendiri, diabaikan");
            return;
        }
        if (!new File("/proc/" + pid).exists()) {
            Log.i(TAG, "pidfile matchserver basi pid=" + pid + " (sudah mati)");
            killPortHolder(context);
            return;
        }
        if (!isMatchServerPid(pid)) {
            Log.w(TAG, "pidfile pid=" + pid + " bukan libmatchserver "
                    + "(pid dipakai ulang?), tidak dibunuh");
            killPortHolder(context);
            return;
        }
        Log.i(TAG, "menghentikan matchserver lama pid=" + pid);
        FullLog.stage(TAG, "match.old.stop.begin", "pid=" + pid);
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
                    FullLog.stage(TAG, "match.old.stop.failed",
                            "pid=" + pid + " udpPort=" + MATCH_PORT);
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
        killPortHolder(context);
    }

    /**
     * Instance lama tanpa pidfile yang sah (pidfile hilang/basi/sudah
     * ditimpa attempt yang gagal bind) tetap memegang UDP MATCH_PORT:
     * identifikasi pemiliknya lewat /proc dan bunuh hanya bila benar
     * libmatchserver dan bukan proses sendiri. Tanpa ini instance baru
     * gagal bind selamanya dan yang melayani join/reconnect adalah
     * instance lama dengan secret/binary basi.
     */
    private static void killPortHolder(Context context) {
        int holder = udpHolderPid();
        if (holder <= 0 || holder == android.os.Process.myPid()) {
            return;
        }
        if (!isMatchServerPid(holder)) {
            Log.w(TAG, "UDP " + MATCH_PORT + " dipegang pid=" + holder
                    + " bukan libmatchserver, tidak dibunuh");
            return;
        }
        Log.i(TAG, "menghentikan pemegang UDP " + MATCH_PORT
                + " pid=" + holder + " (instance lama tanpa pidfile sah)");
        FullLog.stage(TAG, "match.portHolder.stop.begin",
                "pid=" + holder + " udpPort=" + MATCH_PORT);
        try {
            writeTextFile(matchStopFile(context), holder + "\n");
        } catch (Throwable th) {
            Log.w(TAG, "gagal menulis MATCH_STOP_FILE: " + th.getMessage());
        }
        if (!waitPidGone(holder, 2000)) {
            signalPid(holder, "-TERM");
            if (!waitPidGone(holder, 2000)) {
                signalPid(holder, "-KILL");
                waitPidGone(holder, 2000);
            }
        }
        try {
            Thread.sleep(700);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        File stop = matchStopFile(context);
        if (stop.exists() && !stop.delete()) {
            Log.w(TAG, "gagal menghapus MATCH_STOP_FILE lama");
        }
        if (udpHolderPid() == holder) {
            Log.e(TAG, "pemegang UDP " + MATCH_PORT + " pid=" + holder
                    + " TIDAK bisa dihentikan; bind mungkin gagal");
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

    /**
     * Inode socket UDP yang terikat MATCH_PORT dari /proc/net/udp{,6},
     * atau null bila port bebas / /proc tidak terbaca. Membaca /proc
     * menggantikan bind-probe lama: bind-probe supervisor sendiri bisa
     * memenangkan race melawan bind matchserver yang baru start
     * (matchserver gagal bind sekali lalu mati), dan "port terikat"
     * tidak membuktikan pid BARU yang mengikatnya.
     */
    private static String udpPortInode() {
        String hexPort = String.format("%04X", MATCH_PORT);
        for (String name : new String[]{"/proc/net/udp", "/proc/net/udp6"}) {
            try {
                String[] lines = readProcFile(new File(name)).split("\n");
                for (String line : lines) {
                    String[] f = line.trim().split("\\s+");
                    // f[1]=local_address IP:PORT(hex) f[3]=state f[9]=inode
                    if (f.length > 9 && f[1].endsWith(":" + hexPort)
                            && !"0".equals(f[9])) {
                        return f[9];
                    }
                }
            } catch (Throwable th) {
                // coba berkas berikutnya / fallback bind-probe
            }
        }
        return null;
    }

    /** Pid pemilik socket UDP MATCH_PORT (scan /proc/<pid>/fd), -1 bila tak ketemu. */
    private static int udpHolderPid() {
        String inode = udpPortInode();
        if (inode == null) {
            return -1;
        }
        String target = "socket:[" + inode + "]";
        File[] procs = new File("/proc").listFiles();
        if (procs == null) {
            return -1;
        }
        for (File proc : procs) {
            String name = proc.getName();
            if (name.isEmpty() || !Character.isDigit(name.charAt(0))) {
                continue;
            }
            File[] fds = new File(proc, "fd").listFiles();
            if (fds == null) {
                continue;
            }
            for (File fd : fds) {
                try {
                    String link = android.system.Os.readlink(fd.getAbsolutePath());
                    if (target.equals(link)) {
                        return Integer.parseInt(name);
                    }
                } catch (Throwable th) {
                    // fd hilang di tengah scan / bukan milik kita
                }
            }
        }
        return -1;
    }

    /** true bila UDP MATCH_PORT sudah terikat proses lain. */
    private static boolean matchPortBound() {
        if (udpPortInode() != null) {
            return true;
        }
        // /proc tidak memberi jawaban (port bebas ATAU tak terbaca):
        // bind-probe sebagai fallback terakhir.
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
            int holder = udpHolderPid();
            if (pid <= 0 && matchPortBound()) {
                Log.i(TAG, "matchserver bind terverifikasi UDP "
                        + MATCH_PORT + " (pid tidak terbaca)");
                FullLog.stage(TAG, "match.bind.verified",
                        "pid=-1 udpPort=" + MATCH_PORT);
                return true;
            }
            if (holder == pid) {
                Log.i(TAG, "matchserver bind terverifikasi UDP "
                        + MATCH_PORT + " pid=" + pid);
                FullLog.stage(TAG, "match.bind.verified",
                        "pid=" + pid + " udpPort=" + MATCH_PORT + " holder=self");
                return true;
            }
            if (holder > 0) {
                // Port dipegang instance LAIN: pid baru tidak akan
                // pernah bind. Dulu ini terhitung "terverifikasi"
                // (port terikat = sukses) padahal yang melayani adalah
                // instance lama dengan secret/binary basi.
                Log.e(TAG, "UDP " + MATCH_PORT + " dipegang pid=" + holder
                        + ", bukan matchserver baru pid=" + pid);
                FullLog.stage(TAG, "match.bind.heldByOther",
                        "pid=" + pid + " holderPid=" + holder
                                + " udpPort=" + MATCH_PORT);
                return false;
            }
            if (holder < 0 && matchPortBound()) {
                // Pemilik tak teridentifikasi (scan /proc gagal) tetapi
                // port terikat dan proses kita hidup: terima seperti dulu.
                Log.i(TAG, "matchserver bind terverifikasi UDP "
                        + MATCH_PORT + " pid=" + pid + " (holder tak teridentifikasi)");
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
        FullLog.stage(TAG, "match.bind.timeout",
                "pid=" + pid + " udpPort=" + MATCH_PORT);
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
    /**
     * PID proses anak tanpa Process.pid() (tidak ada di Android —
     * NoSuchMethodError di perangkat Kas): refleksi field pid
     * UNIXProcess, fallback -1. Supervisor tetap jalan walau -1:
     * drain + waitFor tidak butuh pid.
     */
    private static int processPid(Process process) {
        try {
            java.lang.reflect.Field f =
                    process.getClass().getDeclaredField("pid");
            f.setAccessible(true);
            return f.getInt(process);
        } catch (Throwable th) {
            Log.w(TAG, "pid matchserver tidak terbaca: " + th.getMessage());
            FullLog.stage(TAG, "match.pid.unreadable", "");
            return -1;
        }
    }

    /** Semua pid libmatchserver selain proses sendiri (scan cmdline). */
    private static java.util.List<Integer> matchServerPids() {
        java.util.List<Integer> out = new java.util.ArrayList<Integer>();
        File[] procs = new File("/proc").listFiles();
        if (procs == null) return out;
        for (File proc : procs) {
            String name = proc.getName();
            if (name.isEmpty() || !Character.isDigit(name.charAt(0))) continue;
            try {
                int pid = Integer.parseInt(name);
                if (pid != android.os.Process.myPid()
                        && isMatchServerPid(pid)) {
                    out.add(Integer.valueOf(pid));
                }
            } catch (Throwable ignored) {}
        }
        return out;
    }

    /**
     * Bunuh SEMUA matchserver lama/yatim (pidfile bisa hilang dan
     * /proc/net/udp bisa ditolak SELinux sehingga killPortHolder buta;
     * scan cmdline terbukti jalan di log Kas). Dipanggil sebelum start
     * dan tiap restart supervisor.
     */
    private static void killAllMatchServers(Context context) {
        java.util.List<Integer> pids = matchServerPids();
        if (pids.isEmpty()) return;
        Log.i(TAG, "menghentikan " + pids.size()
                + " matchserver lama/yatim: " + pids);
        FullLog.stage(TAG, "match.orphans.stop.begin",
                "count=" + pids.size() + " pids=" + pids);
        for (Integer pid : pids) {
            try {
                writeTextFile(matchStopFile(context), pid + "\n");
            } catch (Throwable ignored) {}
            signalPid(pid.intValue(), "-TERM");
        }
        long deadline = System.currentTimeMillis() + 2000;
        while (System.currentTimeMillis() < deadline
                && !matchServerPids().isEmpty()) {
            try { Thread.sleep(100); }
            catch (InterruptedException e) {
                Thread.currentThread().interrupt(); break;
            }
        }
        for (Integer pid : matchServerPids()) {
            signalPid(pid.intValue(), "-KILL");
        }
        File stop = matchStopFile(context);
        if (stop.exists()) stop.delete();
        FullLog.stage(TAG, "match.orphans.stop.done",
                "remaining=" + matchServerPids().size());
    }

    private static void superviseMatchServer(Context context, String str) {
        File file = new File(context.getApplicationInfo().nativeLibraryDir,
                "libmatchserver.so");
        FullLog.stage(TAG, "match.supervisor.begin", "udpPort=" + MATCH_PORT);
        if (!file.exists()) {
            Log.e(TAG, "match server binary missing: " + file.getAbsolutePath());
            FullLog.stage(TAG, "match.supervisor.binaryMissing", "");
            return;
        }
        killOldMatchServer(context);
        killAllMatchServers(context);
        if (matchPortBound()) {
            Log.w(TAG, "UDP " + MATCH_PORT + " sudah terikat sebelum start "
                    + "(instance lama tanpa pidfile?); matchserver baru "
                    + "mungkin gagal bind dan akan di-restart supervisor");
            FullLog.stage(TAG, "match.port.preBound", "udpPort=" + MATCH_PORT);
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
                                "LOG_LEVEL=debug",
                                "FF22_FULL_LOG_FILE="
                                        + FullLog.primaryPath(context).getAbsolutePath(),
                                "PATH=/system/bin",
                                "HOME=" + context.getFilesDir().getAbsolutePath()},
                        context.getFilesDir());
                // Drain SEBELUM apa pun: pipa stdout/stderr yang tidak
                // dibaca terisi dan memblokir matchserver (log Kas
                // 18 Des: pid() melempar sebelum drain, 7 instance yatim
                // menumpuk, waiting island diam).
                drainStream(process.getInputStream(), "FF22Match");
                drainStream(process.getErrorStream(), "FF22Match");
                pid = processPid(process);
                try {
                    writeTextFile(matchPidFile(context), pid + "\n");
                } catch (Throwable th) {
                    Log.w(TAG, "gagal menulis pidfile matchserver: "
                            + th.getMessage());
                }
                Log.i(TAG, "matchserver started pid=" + pid
                        + " attempt=" + attempt);
                FullLog.stage(TAG, "match.process.started",
                        "pid=" + pid + " attempt=" + attempt
                                + " udpPort=" + MATCH_PORT
                                + " difficulty=" + PatchOverlay.difficulty(context));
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
                FullLog.stage(TAG, "match.process.exited",
                        "pid=" + pid + " exit=" + code + " uptimeMs=" + uptimeMs
                                + " attempt=" + attempt);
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
                // Jangan tinggalkan instance yatim: bunuh proses attempt
                // ini sebelum restart, apa pun penyebab gagalnya.
                if (process != null) {
                    try { process.destroy(); } catch (Throwable ignored) {}
                }
                Log.e(TAG, "matchserver supervisor gagal attempt=" + attempt, th);
                FullLog.e(TAG, "stage=match.supervisor.failed attempt=" + attempt, th);
                if (pid > 0 && stopRequestedFor(context, pid)) {
                    Log.i(TAG, "matchserver pid=" + pid + " berhenti karena "
                            + "MATCH_STOP_FILE; supervisor tidak restart");
                    return;
                }
            }
            Log.i(TAG, "matchserver restart dalam " + backoffMs + " ms");
            FullLog.stage(TAG, "match.supervisor.restart.scheduled",
                    "backoffMs=" + backoffMs + " attempt=" + attempt);
            // Anti-crash: tidur terpotong, cek stop/takeover, lalu bunuh
            // pemegang port lama sebelum muat ulang berikutnya.
            long slept = 0;
            while (slept < backoffMs) {
                try { Thread.sleep(Math.min(250, backoffMs - slept)); }
                catch (InterruptedException e) { Thread.currentThread().interrupt(); }
                slept += 250;
                if (pid > 0 && stopRequestedFor(context, pid)) return;
                int pf = readPidFile(context);
                if (pf > 0 && pf != pid && isMatchServerPid(pf)) return;
            }
            killPortHolder(context);
            killAllMatchServers(context);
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
                                FullLog.i(str, line);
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
