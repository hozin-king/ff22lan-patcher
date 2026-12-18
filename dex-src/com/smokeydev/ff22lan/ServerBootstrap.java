package com.smokeydev.ff22lan;

import android.content.Context;
import android.util.Base64;
import android.util.Log;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.URL;
import java.security.SecureRandom;

/* JADX INFO: loaded from: /home/hatch/workspace/ff22lan-analysis/extract/classes3.dex */
public final class ServerBootstrap {
    private static final String TAG = "FF22Boot";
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
                byte[] bArr = new byte[32];
                new SecureRandom().nextBytes(bArr);
                String strEncodeToString = Base64.encodeToString(bArr, 2);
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

    private static void startMatchServer(Context context, String str) {
        try {
            File file = new File(context.getApplicationInfo().nativeLibraryDir, "libmatchserver.so");
            if (!file.exists()) {
                Log.w(TAG, "match server binary missing");
                return;
            }
            Process processExec = Runtime.getRuntime().exec(new String[]{file.getAbsolutePath(), "-addr", ":10100"}, new String[]{"MATCH_JWT_SECRET=" + str, "MATCH_BOT=1", "MATCH_CS_BOT=1", "MATCH_TRAINING_BOT_DIFFICULTY=" + PatchOverlay.difficulty(context), "MATCH_BR_BOT_DIFFICULTY=" + PatchOverlay.difficultyValue(context), "MATCH_TRAINING_BOTS=1", "FF22_TRAINING_BOT=1", "TRAINING_BOT=1", "FF22_RESULT_DIR=" + resultDir(context).getAbsolutePath(), "PATH=/system/bin", "HOME=" + context.getFilesDir().getAbsolutePath()}, context.getFilesDir());
            drainStream(processExec.getInputStream(), "FF22Match");
            drainStream(processExec.getErrorStream(), "FF22Match");
            Log.i(TAG, "match server started pid=" + processExec.pid());
        } catch (Throwable th) {
            Log.e(TAG, "match server failed", th);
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
