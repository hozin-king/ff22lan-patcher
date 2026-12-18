package com.smokeydev.ff22lan;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Process;
import android.provider.MediaStore;
import android.util.Log;
import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.TimeZone;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Full client log for the dex handoff chain (prep -> bootstrap -> overlay
 * -> node/match/proxy -> login -> Unity callback).
 *
 * <ul>
 *   <li>Primary file: {@code getExternalFilesDir(null)/ff22-full.log}
 *       (falls back to {@code filesDir} only when external files dir is
 *       unavailable). Mirror, bila bisa: {@code Download/FF22LAN/ff22-full.log}
 *       via MediaStore on API 29+, direct public-Download file before that.
 *       Mirror failure never breaks the primary log; it is retried from the
 *       heartbeat.</li>
 *   <li>Every line: {@code #seq timestamp +elapsedMs pid= tid= thread=
 *       LEVEL/TAG: message}. Lines logged before {@link #init} are buffered
 *       (bounded) and flushed first, in order.</li>
 *   <li>Rotation: primary rotates at 8 MiB keeping {@code .1/.2/.3}; the
 *       mirror is truncated on rotation (history lives in the primary).</li>
 *   <li>Redaction is applied to EVERY line (direct calls, throwables and
 *       captured logcat): secret/token/password/nonce/openId/authorization/
 *       cookie/jwt/signature-style key values, Bearer tokens, JWTs,
 *       {@code lan:<uuid>} ids, long hex blobs and e-mail addresses never
 *       reach the file or logcat. Callers must still never pass profile
 *       contents or credentials in the first place.</li>
 *   <li>Direct FullLog lines are also emitted to logcat under tag
 *       {@code FF22Full}. A capture thread tails logcat for this process
 *       only (own pid, {@code --pid} when supported, manual pid filter
 *       otherwise) and skips tag {@code FF22Full}, so there is no echo
 *       loop; existing {@code Log.*} lines (FF22Boot/FF22Match/Unity/...)
 *       land in the file exactly once, redacted.</li>
 *   <li>Heartbeat every 10 s: listening/bound state of the known ports
 *       (from /proc/net, no probing connections), match/node process pids
 *       found by cmdline marker (cmdlines themselves are never logged),
 *       RSS, thread count, log sizes and mirror state.</li>
 * </ul>
 *
 * All entry points are fail-soft: logging must never crash the game.
 */
public final class FullLog {
    private static final String TAG = "FF22Full";
    private static final String FILE_NAME = "ff22-full.log";
    private static final String MIRROR_RELATIVE_PATH = "Download/FF22LAN";
    private static final long MAX_BYTES = 8L * 1024 * 1024;
    private static final int KEEP_ROTATED = 3;
    private static final int PRE_INIT_CAP = 1000;
    private static final int MAX_LINE_CHARS = 8000;
    private static final long HEARTBEAT_MS = 10000;
    private static final long FLUSH_INTERVAL_MS = 500;
    private static final int[] TCP_PORTS = {3000, 3001, 3002, 5000, 10200, 10300};
    private static final int[] UDP_PORTS = {10100};

    private static final Object LOCK = new Object();
    private static final AtomicLong SEQ = new AtomicLong(0);
    private static final long START_NANO = System.nanoTime();
    private static final int PID = Process.myPid();
    private static final List<String> PRE_INIT = new ArrayList<String>();
    private static int preInitDropped = 0;

    private static volatile boolean initialized = false;
    private static Context appContext;
    private static File primaryFile;
    private static BufferedWriter primaryWriter;
    private static long primaryBytes = 0;
    private static Uri mirrorUri;
    private static File mirrorFile; // pre-API29 direct file mirror
    private static BufferedWriter mirrorWriter;
    private static String mirrorState = "not-tried";
    private static long lastMirrorAttemptMs = 0;
    private static long lastFlushMs = 0;
    private static long mirrorOffset = 0;
    private static boolean threadsStarted = false;

    private FullLog() {}

    // ------------------------------------------------------------------ API

    /** Idempotent, fail-soft. Safe to call from every entry point. */
    public static void init(Context context) {
        if (context == null) return;
        synchronized (LOCK) {
            if (initialized) return;
            try {
                appContext = context.getApplicationContext();
                if (appContext == null) appContext = context;
                primaryFile = primaryPath(appContext);
                File parent = primaryFile.getParentFile();
                if (parent != null && !parent.isDirectory()) parent.mkdirs();
                rotateIfOversizedLocked();
                primaryWriter = openAppend(primaryFile);
                primaryBytes = primaryFile.length();
                initialized = true;
                openMirrorLocked(true);
                mirrorOffset = 0;
                // Buffered pre-init lines first, in seq order.
                for (String line : PRE_INIT) writeLineLocked(line, false);
                PRE_INIT.clear();
                writeLineLocked(format("I", TAG,
                        "full log init primary=" + primaryFile.getAbsolutePath()
                                + " mirror=" + mirrorState
                                + " sdk=" + Build.VERSION.SDK_INT
                                + " pkg=" + safePackage(appContext)
                                + (preInitDropped > 0
                                        ? " preInitDropped=" + preInitDropped : "")),
                        true);
                flushLocked();
            } catch (Throwable th) {
                // Never crash the game for logging; logcat still has FF22*.
                initialized = false;
                try { Log.w(TAG, "full log init failed: " + th); } catch (Throwable ignored) {}
                return;
            }
        }
        startThreadsOnce();
        installCrashHandlerOnce();
    }

    public static void d(String tag, String msg) { write("D", tag, msg, null); }
    public static void i(String tag, String msg) { write("I", tag, msg, null); }
    public static void w(String tag, String msg) { write("W", tag, msg, null); }
    public static void e(String tag, String msg) { write("E", tag, msg, null); }
    public static void w(String tag, String msg, Throwable th) { write("W", tag, msg, th); }
    public static void e(String tag, String msg, Throwable th) { write("E", tag, msg, th); }

    /** Handoff stage marker: {@code stage=<stage> <detail>}. Detail must
     *  contain only non-private facts (counts, ports, pids, booleans). */
    public static void stage(String tag, String stage, String detail) {
        i(tag, "stage=" + stage + (detail == null || detail.isEmpty() ? "" : " " + detail));
        // Handoff markers must survive a crash right after the handoff.
        flush();
    }

    /** Absolute path of the primary log (for FF22_FULL_LOG_FILE env). */
    public static String filePath() {
        File f = primaryFile;
        return f == null ? "" : f.getAbsolutePath();
    }

    /** Where the primary log lives/will live for this context:
     *  externalFiles/ff22-full.log, filesDir only as fallback. */
    public static File primaryPath(Context context) {
        File dir = null;
        try { dir = context.getExternalFilesDir(null); } catch (Throwable ignored) {}
        if (dir == null) {
            try { dir = context.getFilesDir(); } catch (Throwable ignored) {}
        }
        if (dir == null) dir = new File("/data/local/tmp");
        return new File(dir, FILE_NAME);
    }

    public static void flush() {
        synchronized (LOCK) { flushLocked(); }
    }

    // ------------------------------------------------------------- writing

    private static void write(String level, String tag, String msg, Throwable th) {
        try {
            String text = msg == null ? "" : msg;
            if (th != null) text = text + "\n" + stackTrace(th);
            synchronized (LOCK) {
                // Format (and assign seq) under LOCK: file order == seq order.
                String line = format(level, tag == null ? TAG : tag, text);
                if (!initialized) {
                    if (PRE_INIT.size() >= PRE_INIT_CAP) {
                        PRE_INIT.remove(0);
                        preInitDropped++;
                    }
                    PRE_INIT.add(line);
                } else {
                    writeLineLocked(line, true);
                    if ("E".equals(level) || "W".equals(level)) flushLocked();
                }
            }
        } catch (Throwable ignored) {
            // Logging must never break the caller.
        }
    }

    /** Caller holds LOCK and initialized==true (except pre-init flush). */
    private static void writeLineLocked(String line, boolean emitLogcat) {
        try {
            long bytes = line.length() + 1L; // approx UTF-8, good enough
            if (primaryBytes + bytes > MAX_BYTES) rotateLocked();
            if (primaryWriter != null) {
                primaryWriter.write(line);
                primaryWriter.write('\n');
                primaryBytes += bytes;
            }
            long now = System.currentTimeMillis();
            if (now - lastFlushMs >= FLUSH_INTERVAL_MS) flushLocked();
        } catch (Throwable th) {
            try { Log.w(TAG, "full log write failed: " + th); } catch (Throwable ignored) {}
        }
        if (emitLogcat) {
            // Own tag: the capture thread skips FF22Full, so no echo loop.
            try {
                String shortLine = line.length() > 3500 ? line.substring(0, 3500) : line;
                Log.i(TAG, shortLine);
            } catch (Throwable ignored) {}
        }
    }

    private static void flushLocked() {
        lastFlushMs = System.currentTimeMillis();
        try { if (primaryWriter != null) primaryWriter.flush(); } catch (Throwable ignored) {}
        syncMirrorLocked();
        try { if (mirrorWriter != null) mirrorWriter.flush(); } catch (Throwable ignored) {}
    }

    /**
     * Mirror = salinan berkas primer utuh, disinkronkan dari offset
     * terakhir. Node dan matchserver menempel langsung ke primer;
     * menulis mirror hanya dari baris dex (cara lama) membuat log
     * Node/match hilang dari Download yang dikirim Kas.
     */
    private static void syncMirrorLocked() {
        if (mirrorWriter == null || primaryFile == null) return;
        try {
            long len = primaryFile.length();
            if (len < mirrorOffset) mirrorOffset = 0;
            if (len == mirrorOffset) return;
            java.io.FileInputStream in = new java.io.FileInputStream(primaryFile);
            try {
                long skipped = 0;
                while (skipped < mirrorOffset) {
                    long n = in.skip(mirrorOffset - skipped);
                    if (n <= 0) break;
                    skipped += n;
                }
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) > 0) {
                    mirrorWriter.write(new String(buf, 0, n, "UTF-8"));
                    mirrorOffset += n;
                }
            } finally { in.close(); }
        } catch (Throwable th) {
            closeMirrorLocked();
            mirrorState = "write-failed:" + th.getClass().getSimpleName();
        }
    }

    private static String format(String level, String tag, String msg) {
        String clean = redact(msg == null ? "" : msg);
        if (clean.length() > MAX_LINE_CHARS) {
            clean = clean.substring(0, MAX_LINE_CHARS) + "...<truncated>";
        }
        // Multi-line messages (stack traces) stay one record: continuation
        // lines are indented so seq parsing remains unambiguous.
        clean = clean.replace("\n", "\n    ");
        return "#" + SEQ.incrementAndGet()
                + " " + timestamp()
                + " +" + elapsedMs() + "ms"
                + " pid=" + PID
                + " tid=" + Process.myTid()
                + " thread=" + Thread.currentThread().getName()
                + " " + level + "/" + tag + ": " + clean;
    }

    private static String timestamp() {
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSZ", Locale.US);
        f.setTimeZone(TimeZone.getDefault());
        return f.format(new Date());
    }

    private static long elapsedMs() {
        return (System.nanoTime() - START_NANO) / 1000000L;
    }

    private static String stackTrace(Throwable th) {
        try {
            StringWriter sw = new StringWriter();
            th.printStackTrace(new PrintWriter(sw));
            return sw.toString().trim();
        } catch (Throwable ignored) {
            return String.valueOf(th);
        }
    }

    private static String safePackage(Context context) {
        try { return String.valueOf(context.getPackageName()); }
        catch (Throwable ignored) { return "?"; }
    }

    // ------------------------------------------------------------ rotation

    private static BufferedWriter openAppend(File file) throws Exception {
        return new BufferedWriter(new OutputStreamWriter(
                new FileOutputStream(file, true), "UTF-8"), 32768);
    }

    private static void rotateIfOversizedLocked() {
        try {
            if (primaryFile.isFile() && primaryFile.length() > MAX_BYTES) {
                shiftRotatedLocked();
            }
        } catch (Throwable ignored) {}
    }

    /** Caller holds LOCK. Primary history shifts to .1/.2/.3, mirror truncates. */
    private static void rotateLocked() {
        try {
            flushLocked();
            if (primaryWriter != null) {
                try { primaryWriter.close(); } catch (Throwable ignored) {}
                primaryWriter = null;
            }
            shiftRotatedLocked();
            primaryWriter = openAppend(primaryFile);
            primaryBytes = primaryFile.length();
            truncateMirrorLocked();
            writeLineLocked(format("I", TAG,
                    "full log rotated maxBytes=" + MAX_BYTES
                            + " keep=" + KEEP_ROTATED
                            + " mirror=" + mirrorState), true);
            flushLocked();
        } catch (Throwable th) {
            try { Log.w(TAG, "full log rotate failed: " + th); } catch (Throwable ignored) {}
            // Try to keep logging to the (oversized) file rather than stop.
            if (primaryWriter == null && primaryFile != null) {
                try {
                    primaryWriter = openAppend(primaryFile);
                    primaryBytes = primaryFile.length();
                } catch (Throwable ignored) {}
            }
        }
    }

    private static void shiftRotatedLocked() {
        File oldest = new File(primaryFile.getPath() + "." + KEEP_ROTATED);
        if (oldest.exists()) oldest.delete();
        for (int i = KEEP_ROTATED - 1; i >= 1; i--) {
            File from = new File(primaryFile.getPath() + "." + i);
            if (from.exists()) from.renameTo(new File(primaryFile.getPath() + "." + (i + 1)));
        }
        if (primaryFile.exists()) {
            primaryFile.renameTo(new File(primaryFile.getPath() + ".1"));
        }
    }

    // -------------------------------------------------------------- mirror

    /** Caller holds LOCK. Bila bisa: failure only sets mirrorState. */
    private static void openMirrorLocked(boolean truncate) {
        lastMirrorAttemptMs = System.currentTimeMillis();
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                openMirrorMediaStoreLocked(truncate);
            } else {
                openMirrorDirectLocked(truncate);
            }
        } catch (Throwable th) {
            closeMirrorLocked();
            mirrorState = "unavailable:" + th.getClass().getSimpleName()
                    + ":" + String.valueOf(th.getMessage());
        }
    }

    private static void openMirrorMediaStoreLocked(boolean truncate) throws Exception {
        ContentResolver resolver = appContext.getContentResolver();
        Uri uri = truncate ? mirrorUri : findMirrorUri(resolver);
        if (uri == null) {
            createMirrorEntryLocked(resolver);
            return;
        }
        mirrorUri = uri;
        boolean overSized = !truncate && sizeOf(resolver, uri) > MAX_BYTES;
        OutputStream out;
        try {
            out = resolver.openOutputStream(uri, (truncate || overSized) ? "wt" : "wa");
        } catch (Throwable th) {
            if (truncate) throw th;
            // Existing entry we cannot append to (e.g. owned by a previous
            // install): create our own entry instead of retrying the same
            // uri (which would loop).
            mirrorUri = null;
            createMirrorEntryLocked(resolver);
            return;
        }
        if (out == null) throw new IllegalStateException("MediaStore open returned null");
        mirrorWriter = new BufferedWriter(new OutputStreamWriter(out, "UTF-8"), 32768);
        mirrorState = "mediastore:" + MIRROR_RELATIVE_PATH + "/" + displayName(resolver, uri)
                + ((truncate || overSized) ? " (truncated)" : " (append)");
    }

    private static void createMirrorEntryLocked(ContentResolver resolver) throws Exception {
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, FILE_NAME);
        values.put(MediaStore.MediaColumns.MIME_TYPE, "text/plain");
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, MIRROR_RELATIVE_PATH);
        values.put(MediaStore.MediaColumns.IS_PENDING, Integer.valueOf(1));
        Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (uri == null) throw new IllegalStateException("MediaStore insert returned null");
        mirrorUri = uri;
        OutputStream out = resolver.openOutputStream(uri, "wt");
        if (out == null) throw new IllegalStateException("MediaStore open returned null");
        mirrorWriter = new BufferedWriter(new OutputStreamWriter(out, "UTF-8"), 32768);
        // Publish immediately; the open stream stays valid.
        try {
            ContentValues done = new ContentValues();
            done.put(MediaStore.MediaColumns.IS_PENDING, Integer.valueOf(0));
            resolver.update(uri, done, null, null);
        } catch (Throwable ignored) {}
        mirrorState = "mediastore:" + MIRROR_RELATIVE_PATH + "/" + displayName(resolver, uri);
    }

    private static Uri findMirrorUri(ContentResolver resolver) {
        Cursor cursor = null;
        try {
            String[] projection = {
                    MediaStore.MediaColumns._ID,
                    MediaStore.MediaColumns.DISPLAY_NAME,
                    MediaStore.MediaColumns.RELATIVE_PATH,
                    MediaStore.MediaColumns.OWNER_PACKAGE_NAME};
            cursor = resolver.query(MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                    projection, MediaStore.MediaColumns.DISPLAY_NAME + "=?",
                    new String[]{FILE_NAME}, null);
            if (cursor == null) return null;
            String pkg = safePackage(appContext);
            Uri fallback = null;
            while (cursor.moveToNext()) {
                String rel = getString(cursor, MediaStore.MediaColumns.RELATIVE_PATH);
                if (rel == null || !rel.startsWith(MIRROR_RELATIVE_PATH)) continue;
                long id = cursor.getLong(
                        cursor.getColumnIndexOrThrow(MediaStore.MediaColumns._ID));
                Uri uri = Uri.withAppendedPath(
                        MediaStore.Downloads.EXTERNAL_CONTENT_URI, String.valueOf(id));
                String owner = getString(cursor, MediaStore.MediaColumns.OWNER_PACKAGE_NAME);
                if (pkg.equals(owner)) return uri; // ours: appendable
                if (fallback == null) fallback = uri;
            }
            return fallback;
        } catch (Throwable ignored) {
            return null;
        } finally {
            if (cursor != null) {
                try { cursor.close(); } catch (Throwable ignored) {}
            }
        }
    }

    private static String getString(Cursor cursor, String column) {
        try {
            int idx = cursor.getColumnIndex(column);
            return idx < 0 ? null : cursor.getString(idx);
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static String displayName(ContentResolver resolver, Uri uri) {
        Cursor cursor = null;
        try {
            cursor = resolver.query(uri,
                    new String[]{MediaStore.MediaColumns.DISPLAY_NAME}, null, null, null);
            if (cursor != null && cursor.moveToFirst()) {
                String name = cursor.getString(0);
                if (name != null) return name;
            }
        } catch (Throwable ignored) {
        } finally {
            if (cursor != null) {
                try { cursor.close(); } catch (Throwable ignored) {}
            }
        }
        return FILE_NAME;
    }

    private static long sizeOf(ContentResolver resolver, Uri uri) {
        Cursor cursor = null;
        try {
            cursor = resolver.query(uri,
                    new String[]{MediaStore.MediaColumns.SIZE}, null, null, null);
            if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) {
                return cursor.getLong(0);
            }
        } catch (Throwable ignored) {
        } finally {
            if (cursor != null) {
                try { cursor.close(); } catch (Throwable ignored) {}
            }
        }
        return -1;
    }

    private static void openMirrorDirectLocked(boolean truncate) throws Exception {
        File downloads = Environment.getExternalStoragePublicDirectory(
                Environment.DIRECTORY_DOWNLOADS);
        File dir = new File(downloads, "FF22LAN");
        if (!dir.isDirectory() && !dir.mkdirs() && !dir.isDirectory()) {
            throw new IllegalStateException("cannot create " + dir);
        }
        mirrorFile = new File(dir, FILE_NAME);
        boolean overSized = !truncate && mirrorFile.length() > MAX_BYTES;
        mirrorWriter = new BufferedWriter(new OutputStreamWriter(
                new FileOutputStream(mirrorFile, !(truncate || overSized)), "UTF-8"), 32768);
        mirrorState = "file:" + mirrorFile.getAbsolutePath()
                + ((truncate || overSized) ? " (truncated)" : " (append)");
    }

    private static void truncateMirrorLocked() {
        if (mirrorWriter == null && mirrorUri == null && mirrorFile == null) return;
        closeMirrorLocked();
        openMirrorLocked(true);
    }

    private static void closeMirrorLocked() {
        if (mirrorWriter != null) {
            try { mirrorWriter.flush(); } catch (Throwable ignored) {}
            try { mirrorWriter.close(); } catch (Throwable ignored) {}
            mirrorWriter = null;
        }
    }

    // ------------------------------------------------------------ redaction

    private static final String SENSITIVE_KEYS =
            "match_jwt_secret|access_token|accessToken|refresh_token|id_token"
            + "|api_key|apikey|private_key|client_secret|open_id|openId|openID"
            + "|secret|token|password|passwd|nonce|authorization|cookie"
            + "|session_id|session|credential|credentials|jwt|signature|proof"
            + "|loginSalt|loginVerifier|privateKey|publicKey|profileId"
            + "|profile_id|payload|nickname|loginName";
    private static final Pattern QUOTED_VALUE = Pattern.compile(
            "(?i)(\"?\\b(?:" + SENSITIVE_KEYS + ")\"?\\s*[:=]\\s*\")([^\"]*)(\")");
    private static final Pattern BARE_VALUE = Pattern.compile(
            "(?i)(\\b(?:" + SENSITIVE_KEYS + ")\\b\\s*[:=]\\s*)([^\\s,;\"'}\\]]+)");
    private static final Pattern BEARER = Pattern.compile(
            "(?i)\\bBearer\\s+[^\\s\"']+");
    private static final Pattern JWT = Pattern.compile(
            "\\beyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\b");
    private static final Pattern LAN_ID = Pattern.compile(
            "(?i)\\blan:[a-f0-9]{8}-[a-f0-9-]{27,}\\b");
    private static final Pattern LONG_HEX = Pattern.compile(
            "\\b[0-9a-fA-F]{32,}\\b");
    private static final Pattern EMAIL = Pattern.compile(
            "\\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}\\b");

    /** Redacts credentials/ids from any text before it is stored/emitted.
     *  Package-private for desktop tests. Note: long hex (incl. SHA-256)
     *  is redacted too - safety over hash visibility in the full log. */
    static String redact(String text) {
        if (text == null || text.isEmpty()) return text == null ? "" : text;
        // Bearer first: otherwise BARE_VALUE would eat the word "Bearer"
        // as the authorization value and leave the token itself behind.
        String out = BEARER.matcher(text).replaceAll("Bearer <redacted>");
        out = QUOTED_VALUE.matcher(out).replaceAll("$1<redacted>$3");
        out = BARE_VALUE.matcher(out).replaceAll("$1<redacted>");
        out = JWT.matcher(out).replaceAll("<redacted-jwt>");
        out = LAN_ID.matcher(out).replaceAll("lan:<redacted>");
        out = LONG_HEX.matcher(out).replaceAll("<redacted-hex>");
        out = EMAIL.matcher(out).replaceAll("<redacted-email>");
        return out;
    }

    // ------------------------------------------------- logcat + heartbeat

    private static void startThreadsOnce() {
        synchronized (LOCK) {
            if (threadsStarted) return;
            threadsStarted = true;
        }
        Thread capture = new Thread(new Runnable() {
            @Override public void run() { captureLogcatLoop(); }
        }, "ff22-fulllog-logcat");
        capture.setDaemon(true);
        capture.start();
        Thread heartbeat = new Thread(new Runnable() {
            @Override public void run() { heartbeatLoop(); }
        }, "ff22-fulllog-heartbeat");
        heartbeat.setDaemon(true);
        heartbeat.start();
    }

    private static final Pattern THREADTIME = Pattern.compile(
            "^\\d\\d-\\d\\d (\\d\\d:\\d\\d:\\d\\d\\.\\d+)\\s+(\\d+)\\s+(\\d+)\\s+"
                    + "([VDIWEF])\\s+([^:]+):\\s?(.*)$");

    /**
     * Tails logcat for own pid only. First run dumps the existing buffer
     * (full history of this process); restarts use -T 1 to avoid replaying
     * the whole buffer into duplicates. Tag FF22Full is skipped (our own
     * emitted lines), as is any line whose pid is not ours (fallback mode
     * without --pid support).
     */
    private static void captureLogcatLoop() {
        boolean first = true;
        boolean pidFlagWorks = true;
        int fastFailures = 0;
        while (true) {
            java.lang.Process proc = null;
            long startedAt = System.currentTimeMillis();
            try {
                List<String> cmd = new ArrayList<String>();
                cmd.add("/system/bin/logcat");
                cmd.add("-v");
                cmd.add("threadtime");
                if (pidFlagWorks) {
                    cmd.add("--pid=" + PID);
                }
                if (!first) {
                    cmd.add("-T");
                    cmd.add("1");
                }
                proc = new ProcessBuilder(cmd).redirectErrorStream(true).start();
                BufferedReader reader = new BufferedReader(
                        new InputStreamReader(proc.getInputStream(), "UTF-8"));
                String line;
                while ((line = reader.readLine()) != null) {
                    handleLogcatLine(line);
                }
                proc.waitFor();
            } catch (Throwable th) {
                write("W", TAG, "logcat capture interrupted: " + th, null);
            } finally {
                if (proc != null) {
                    try { proc.destroy(); } catch (Throwable ignored) {}
                }
            }
            long livedMs = System.currentTimeMillis() - startedAt;
            if (pidFlagWorks && livedMs < 2000) {
                // --pid unsupported on this build: retry with manual filter.
                pidFlagWorks = false;
                write("W", TAG, "logcat --pid unsupported, manual pid filter", null);
            } else if (livedMs < 2000) {
                // logcat itself is broken here: do not spin writing warnings
                // into the log forever.
                if (++fastFailures >= 5) {
                    write("E", TAG, "logcat capture giving up after "
                            + fastFailures + " fast failures", null);
                    return;
                }
            } else {
                fastFailures = 0;
            }
            first = false;
            try { Thread.sleep(2000); } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
        }
    }

    private static void handleLogcatLine(String line) {
        Matcher m = THREADTIME.matcher(line);
        if (!m.matches()) return;
        int pid;
        int tid;
        try {
            pid = Integer.parseInt(m.group(2));
            tid = Integer.parseInt(m.group(3));
        } catch (NumberFormatException e) {
            return;
        }
        if (pid != PID) return; // own process only
        String tag = m.group(5).trim();
        if (TAG.equals(tag)) return; // skip FF22Full: no echo loop
        String level = m.group(4);
        // Write directly (not via write()) so the original logcat
        // time/tid survive and nothing is re-emitted to logcat.
        synchronized (LOCK) {
            if (!initialized) return;
            String formatted = "#" + SEQ.incrementAndGet()
                + " " + timestamp()
                + " +" + elapsedMs() + "ms"
                + " pid=" + pid
                + " tid=" + tid
                + " thread=logcat"
                + " " + level + "/" + tag + ": [logcat " + m.group(1) + "] "
                + truncate(redact(m.group(6)));
            writeLineLocked(formatted, false);
        }
    }

    private static String truncate(String s) {
        return s.length() > MAX_LINE_CHARS
                ? s.substring(0, MAX_LINE_CHARS) + "...<truncated>" : s;
    }

    private static void heartbeatLoop() {
        while (true) {
            try {
                heartbeatOnce();
            } catch (Throwable ignored) {}
            try { Thread.sleep(HEARTBEAT_MS); } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
        }
    }

    private static void heartbeatOnce() {
        // Retry a failed mirror at most once a minute.
        synchronized (LOCK) {
            if (initialized && mirrorWriter == null
                    && System.currentTimeMillis() - lastMirrorAttemptMs >= 60000) {
                openMirrorLocked(true);
                mirrorOffset = 0;
                writeLineLocked(format("I", TAG, "mirror retry state=" + mirrorState), true);
            }
        }
        StringBuilder sb = new StringBuilder();
        sb.append("heartbeat ports");
        Set<Integer> tcpListen = listeningPorts("/proc/net/tcp", true);
        tcpListen.addAll(listeningPorts("/proc/net/tcp6", true));
        Set<Integer> udpBound = listeningPorts("/proc/net/udp", false);
        udpBound.addAll(listeningPorts("/proc/net/udp6", false));
        for (int port : TCP_PORTS) {
            boolean up = tcpListen.contains(Integer.valueOf(port))
                    || tcpConnectable(port);
            sb.append(" tcp").append(port).append('=')
              .append(up ? "LISTEN" : "-");
        }
        for (int port : UDP_PORTS) {
            boolean up = udpBound.contains(Integer.valueOf(port))
                    || udpBoundProbe(port);
            sb.append(" udp").append(port).append('=')
              .append(up ? "BOUND" : "-");
        }
        String[] procs = markerPids();
        sb.append(" procs match=").append(procs[0])
          .append(" node=").append(procs[1])
          .append(" rssKb=").append(selfRssKb())
          .append(" threads=").append(Thread.activeCount())
          .append(" primaryBytes=").append(primaryBytes)
          .append(" mirror=").append(mirrorState);
        write("I", TAG, sb.toString(), null);
        flush();
    }

    /** /proc/net ditolak SELinux di perangkat Kas: probe soket nyata. */
    private static boolean tcpConnectable(int port) {
        java.net.Socket sock = null;
        try {
            sock = new java.net.Socket();
            sock.connect(new java.net.InetSocketAddress("127.0.0.1", port), 250);
            return true;
        } catch (Throwable th) {
            return false;
        } finally {
            if (sock != null) try { sock.close(); } catch (Throwable ignored) {}
        }
    }

    private static boolean udpBoundProbe(int port) {
        java.net.DatagramSocket sock = null;
        try {
            sock = new java.net.DatagramSocket(null);
            sock.setReuseAddress(false);
            sock.bind(new java.net.InetSocketAddress(port));
            return false;
        } catch (Throwable th) {
            return true;
        } finally {
            if (sock != null) sock.close();
        }
    }

    /** Local ports in LISTEN (tcp) / bound (udp) from /proc/net. */
    private static Set<Integer> listeningPorts(String path, boolean tcp) {
        Set<Integer> ports = new HashSet<Integer>();
        BufferedReader reader = null;
        try {
            reader = new BufferedReader(new InputStreamReader(
                    new FileInputStream(path), "UTF-8"));
            String line;
            while ((line = reader.readLine()) != null) {
                String[] f = line.trim().split("\\s+");
                // f[1]=local IP:PORT(hex) f[3]=state (0A=LISTEN)
                if (f.length <= 3) continue;
                int colon = f[1].lastIndexOf(':');
                if (colon < 0) continue;
                if (tcp && !"0A".equalsIgnoreCase(f[3])) continue;
                try {
                    ports.add(Integer.valueOf(
                            Integer.parseInt(f[1].substring(colon + 1), 16)));
                } catch (NumberFormatException ignored) {}
            }
        } catch (Throwable ignored) {
        } finally {
            if (reader != null) {
                try { reader.close(); } catch (Throwable ignored) {}
            }
        }
        return ports;
    }

    /** [matchPids, nodePids] by cmdline marker, one /proc pass.
     *  Cmdlines themselves are never logged. */
    private static String[] markerPids() {
        StringBuilder match = new StringBuilder("[");
        StringBuilder node = new StringBuilder("[");
        try {
            File[] procs = new File("/proc").listFiles();
            if (procs != null) {
                for (File proc : procs) {
                    String name = proc.getName();
                    if (name.isEmpty() || !Character.isDigit(name.charAt(0))) continue;
                    int pid;
                    try { pid = Integer.parseInt(name); }
                    catch (NumberFormatException e) { continue; }
                    if (pid == PID) continue;
                    String cmdline = readCmdline(new File(proc, "cmdline"));
                    if (cmdline == null) continue;
                    if (cmdline.contains("libmatchserver.so")) {
                        appendPid(match, pid);
                    } else if (cmdline.contains("ff22server")) {
                        appendPid(node, pid);
                    }
                }
            }
        } catch (Throwable ignored) {}
        return new String[]{match.append(']').toString(),
                node.append(']').toString()};
    }

    private static void appendPid(StringBuilder sb, int pid) {
        if (sb.length() > 1) sb.append(',');
        sb.append(pid);
    }

    private static String readCmdline(File cmdline) {
        FileInputStream in = null;
        try {
            in = new FileInputStream(cmdline);
            byte[] buf = new byte[1024];
            int n = in.read(buf);
            return n <= 0 ? null : new String(buf, 0, n, "UTF-8");
        } catch (Throwable ignored) {
            return null;
        } finally {
            if (in != null) {
                try { in.close(); } catch (Throwable ignored) {}
            }
        }
    }

    private static long selfRssKb() {
        BufferedReader reader = null;
        try {
            reader = new BufferedReader(new InputStreamReader(
                    new FileInputStream("/proc/self/status"), "UTF-8"));
            String line;
            while ((line = reader.readLine()) != null) {
                if (line.startsWith("VmRSS:")) {
                    String num = line.replaceAll("[^0-9]", "");
                    return num.isEmpty() ? -1 : Long.parseLong(num);
                }
            }
        } catch (Throwable ignored) {
        } finally {
            if (reader != null) {
                try { reader.close(); } catch (Throwable ignored) {}
            }
        }
        return -1;
    }

    // --------------------------------------------------------------- crash

    private static boolean crashHandlerInstalled = false;

    private static void installCrashHandlerOnce() {
        synchronized (LOCK) {
            if (crashHandlerInstalled) return;
            crashHandlerInstalled = true;
        }
        try {
            final Thread.UncaughtExceptionHandler previous =
                    Thread.getDefaultUncaughtExceptionHandler();
            Thread.setDefaultUncaughtExceptionHandler(
                    new Thread.UncaughtExceptionHandler() {
                        @Override
                        public void uncaughtException(Thread thread, Throwable th) {
                            try {
                                write("E", TAG, "uncaught exception thread="
                                        + thread.getName(), th);
                                flush();
                            } catch (Throwable ignored) {}
                            if (previous != null) {
                                previous.uncaughtException(thread, th);
                            } else {
                                Process.killProcess(PID);
                                System.exit(10);
                            }
                        }
                    });
        } catch (Throwable ignored) {}
    }
}
