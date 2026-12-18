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
import java.io.BufferedOutputStream;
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
import java.util.List;
import java.util.Locale;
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
 *   <li>Heartbeat every 10 s, kept light: known ports by loopback socket
 *       probe (cached 60 s once all up; /proc/net is SELinux-denied on
 *       device and only floods avc noise), embedded Node reported as
 *       {@code node=[embedded:<own pid>]} once bootstrap logged
 *       {@code bootstrap.node.started} (it runs in this process, so a
 *       /proc cmdline scan can never find it), match pid from its pidfile
 *       only, RSS, thread count, log sizes, logcat filter counters and
 *       mirror state. No full /proc scan.</li>
 *   <li>Device logcat noise (Gralloc/TurboSched/libc property/avc
 *       proc_net/chromium seed) is dropped before redaction/formatting/
 *       locking; FF22*, YOUME and E/Unity lines are always kept.</li>
 *   <li>Light by design: 8 KiB buffers, flush batched at 2 s (stage and
 *       W/E flush immediately), mirror synced as raw bytes with a reused
 *       buffer and a per-flush cap, one shared date formatter.</li>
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
    private static final int PRE_INIT_CAP = 512;
    private static final int MAX_LINE_CHARS = 8000;
    private static final long HEARTBEAT_MS = 10000;
    /** Batch flushes: stage/W/E still flush at once via flush()/write(). */
    private static final long FLUSH_INTERVAL_MS = 2000;
    private static final int IO_BUFFER_BYTES = 8192;
    /** Bound LOCK hold time when the mirror has a big backlog to copy. */
    private static final long MIRROR_SYNC_CAP_BYTES = 256L * 1024;
    /** Once every port is up, re-probe at most once a minute. */
    private static final long PORT_PROBE_CACHE_MS = 60000;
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
    private static BufferedOutputStream mirrorOut;
    private static String mirrorState = "not-tried";
    private static long lastMirrorAttemptMs = 0;
    private static long lastFlushMs = 0;
    private static long mirrorOffset = 0;
    private static boolean threadsStarted = false;
    /** Reused mirror-copy buffer; only touched under LOCK. */
    private static final byte[] SYNC_BUFFER = new byte[IO_BUFFER_BYTES];
    /** Shared formatter; only used under LOCK (format/timestamp callers). */
    private static final SimpleDateFormat DATE_FORMAT =
            new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSZ", Locale.US);
    static { DATE_FORMAT.setTimeZone(TimeZone.getDefault()); }
    /** Node is embedded in this process: true once bootstrap says so. */
    private static volatile boolean embeddedNodeStarted = false;
    // Logcat filter accounting (capture thread writes, heartbeat reads):
    // raw bytes in vs bytes kept after the noise filter.
    private static final AtomicLong LOGCAT_IN_BYTES = new AtomicLong(0);
    private static final AtomicLong LOGCAT_KEPT_BYTES = new AtomicLong(0);
    private static final AtomicLong LOGCAT_DROPPED_COUNT = new AtomicLong(0);
    private static final AtomicLong LOGCAT_DROPPED_BYTES = new AtomicLong(0);
    private static String portProbeCache = null;
    private static long lastPortProbeMs = 0;
    private static boolean portsAllUp = false;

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
                // Mirror = this session only, under the same fixed name.
                // Copying the whole primary history (up to 8 MiB) into a
                // freshly truncated mirror every start was pure IO/lag;
                // history stays in the primary + rotations.
                mirrorOffset = primaryBytes;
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

    /**
     * Node runs embedded in this very process (NodeRunner), so there is
     * no separate node pid to find in /proc - the old cmdline scan
     * excluded our own pid and therefore always reported node=[] while
     * Node was up. The honest signal is bootstrap's own stage marker,
     * which passes through here. Package-private for desktop tests.
     */
    static void noteNodeSignal(String text) {
        if (text == null) return;
        if (text.contains("stage=bootstrap.node.started")) {
            embeddedNodeStarted = true;
        } else if (text.contains("stage=bootstrap.node.stopped")
                || text.contains("stage=bootstrap.node.exited")
                || text.contains("stage=bootstrap.node.failed")) {
            embeddedNodeStarted = false;
        }
    }

    /** Heartbeat node field: own pid, labelled embedded, or empty. */
    static String nodeLabel(boolean started, int pid) {
        return started ? "[embedded:" + pid + "]" : "[]";
    }

    // ------------------------------------------------------------- writing

    private static void write(String level, String tag, String msg, Throwable th) {
        try {
            String text = msg == null ? "" : msg;
            noteNodeSignal(text);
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
                    // Echo only stage markers and W/E to logcat: routine
                    // I/D (incl. the 10 s heartbeat) would just be read
                    // back and discarded by the capture thread.
                    boolean emit = "E".equals(level) || "W".equals(level)
                            || text.startsWith("stage=");
                    writeLineLocked(line, emit);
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
        try { if (mirrorOut != null) mirrorOut.flush(); } catch (Throwable ignored) {}
    }

    /**
     * Mirror = salinan berkas primer utuh, disinkronkan dari offset
     * terakhir. Node dan matchserver menempel langsung ke primer;
     * menulis mirror hanya dari baris dex (cara lama) membuat log
     * Node/match hilang dari Download yang dikirim Kas.
     */
    private static void syncMirrorLocked() {
        if (mirrorOut == null || primaryFile == null) return;
        try {
            long len = primaryFile.length();
            if (len < mirrorOffset) mirrorOffset = 0;
            if (len == mirrorOffset) return;
            // Raw byte copy with a reused buffer: no UTF-8 decode/encode
            // round-trip, no 64 KiB allocation per flush. Capped per
            // flush so a big backlog cannot hold LOCK (and stall game
            // threads logging a stage) - the rest follows next flush.
            long budget = Math.min(len - mirrorOffset, MIRROR_SYNC_CAP_BYTES);
            java.io.FileInputStream in = new java.io.FileInputStream(primaryFile);
            try {
                long skipped = 0;
                while (skipped < mirrorOffset) {
                    long n = in.skip(mirrorOffset - skipped);
                    if (n <= 0) break;
                    skipped += n;
                }
                while (budget > 0) {
                    int want = (int) Math.min(SYNC_BUFFER.length, budget);
                    int n = in.read(SYNC_BUFFER, 0, want);
                    if (n <= 0) break;
                    mirrorOut.write(SYNC_BUFFER, 0, n);
                    mirrorOffset += n;
                    budget -= n;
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

    /** Caller holds LOCK (DATE_FORMAT is not thread-safe). */
    private static String timestamp() {
        return DATE_FORMAT.format(new Date());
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
                new FileOutputStream(file, true), "UTF-8"), IO_BUFFER_BYTES);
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

    // Set by findMirrorUri for the entry it returns.
    private static String mirrorFoundName = null;
    private static boolean mirrorFoundOwn = false;

    private static void openMirrorMediaStoreLocked(boolean truncate) throws Exception {
        ContentResolver resolver = appContext.getContentResolver();
        // Always look for the existing entry first, truncate included.
        // The old truncate path skipped the lookup (mirrorUri is null at
        // process start) and inserted a brand-new entry every session,
        // which MediaStore deduped to "ff22-full.log (1).txt", "(2)"...
        Uri uri = mirrorUri != null ? mirrorUri : findMirrorUri(resolver);
        if (uri == null) {
            createMirrorEntryLocked(resolver);
            if (truncate) mirrorOffset = 0;
            return;
        }
        mirrorUri = uri;
        if (mirrorFoundOwn && mirrorFoundName != null
                && !FILE_NAME.equals(mirrorFoundName)) {
            // Our own entry got a deduped name in an earlier session:
            // reclaim the fixed name if it is free now. If a foreign
            // ff22-full.log still blocks it, keep reusing this entry -
            // stable name, no new "(N)" duplicate every session.
            try {
                ContentValues rename = new ContentValues();
                rename.put(MediaStore.MediaColumns.DISPLAY_NAME, FILE_NAME);
                if (resolver.update(uri, rename, null, null) > 0) {
                    // Verify: provider may dedupe to another variant.
                    mirrorFoundName = displayName(resolver, uri);
                }
            } catch (Throwable ignored) {}
        }
        boolean overSized = !truncate && sizeOf(resolver, uri) > MAX_BYTES;
        OutputStream out;
        try {
            out = resolver.openOutputStream(uri, (truncate || overSized) ? "wt" : "wa");
        } catch (Throwable th) {
            if (mirrorFoundOwn) throw th; // ours: retry later, never duplicate
            // Foreign entry we cannot write (e.g. copied in by hand):
            // create our own once; later sessions find and reuse it.
            mirrorUri = null;
            createMirrorEntryLocked(resolver);
            if (truncate) mirrorOffset = 0;
            return;
        }
        if (out == null) throw new IllegalStateException("MediaStore open returned null");
        mirrorOut = new BufferedOutputStream(out, IO_BUFFER_BYTES);
        if (truncate || overSized) mirrorOffset = 0;
        mirrorState = "mediastore:" + MIRROR_RELATIVE_PATH + "/"
                + (mirrorFoundName != null ? mirrorFoundName
                        : displayName(resolver, uri))
                + ((truncate || overSized) ? " (truncated)" : " (append)");
    }

    private static void createMirrorEntryLocked(ContentResolver resolver) throws Exception {
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, FILE_NAME);
        // No MIME_TYPE: "text/plain" made MediaProvider append ".txt"
        // to the .log name on device; let it infer from the extension.
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, MIRROR_RELATIVE_PATH);
        values.put(MediaStore.MediaColumns.IS_PENDING, Integer.valueOf(1));
        Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (uri == null) throw new IllegalStateException("MediaStore insert returned null");
        mirrorUri = uri;
        mirrorFoundOwn = true;
        OutputStream out = resolver.openOutputStream(uri, "wt");
        if (out == null) throw new IllegalStateException("MediaStore open returned null");
        mirrorOut = new BufferedOutputStream(out, IO_BUFFER_BYTES);
        // Publish immediately; the open stream stays valid.
        try {
            ContentValues done = new ContentValues();
            done.put(MediaStore.MediaColumns.IS_PENDING, Integer.valueOf(0));
            resolver.update(uri, done, null, null);
        } catch (Throwable ignored) {}
        mirrorFoundName = displayName(resolver, uri);
        mirrorState = "mediastore:" + MIRROR_RELATIVE_PATH + "/" + mirrorFoundName;
    }

    /** Fixed name, or a MediaStore-deduped variant of it. Test hook. */
    static boolean isMirrorDisplayName(String name) {
        return name != null && (name.equals(FILE_NAME)
                || name.startsWith(FILE_NAME + " (")
                || name.equals(FILE_NAME + ".txt")
                || name.startsWith("ff22-full ("));
    }

    private static Uri findMirrorUri(ContentResolver resolver) {
        mirrorFoundName = null;
        mirrorFoundOwn = false;
        Cursor cursor = null;
        try {
            String[] projection = {
                    MediaStore.MediaColumns._ID,
                    MediaStore.MediaColumns.DISPLAY_NAME,
                    MediaStore.MediaColumns.RELATIVE_PATH,
                    MediaStore.MediaColumns.OWNER_PACKAGE_NAME};
            // Prefix query so deduped variants ("ff22-full.log (1).txt")
            // are found and reused instead of spawning the next number.
            cursor = resolver.query(MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                    projection, MediaStore.MediaColumns.DISPLAY_NAME + " LIKE ?",
                    new String[]{"ff22-full%"}, null);
            if (cursor == null) return null;
            String pkg = safePackage(appContext);
            Uri best = null;
            int bestRank = Integer.MAX_VALUE;
            while (cursor.moveToNext()) {
                String rel = getString(cursor, MediaStore.MediaColumns.RELATIVE_PATH);
                if (rel == null || !(rel.equals(MIRROR_RELATIVE_PATH)
                        || rel.startsWith(MIRROR_RELATIVE_PATH + "/"))) continue;
                String name = getString(cursor, MediaStore.MediaColumns.DISPLAY_NAME);
                if (!isMirrorDisplayName(name)) continue;
                boolean own = pkg.equals(
                        getString(cursor, MediaStore.MediaColumns.OWNER_PACKAGE_NAME));
                // Own exact > own variant > foreign exact > foreign variant.
                int rank = (own ? 0 : 2) + (FILE_NAME.equals(name) ? 0 : 1);
                if (rank >= bestRank) continue;
                long id = cursor.getLong(
                        cursor.getColumnIndexOrThrow(MediaStore.MediaColumns._ID));
                best = Uri.withAppendedPath(
                        MediaStore.Downloads.EXTERNAL_CONTENT_URI, String.valueOf(id));
                bestRank = rank;
                mirrorFoundName = name;
                mirrorFoundOwn = own;
                if (rank == 0) break;
            }
            return best;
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
        mirrorOut = new BufferedOutputStream(
                new FileOutputStream(mirrorFile, !(truncate || overSized)),
                IO_BUFFER_BYTES);
        if (truncate || overSized) mirrorOffset = 0;
        mirrorState = "file:" + mirrorFile.getAbsolutePath()
                + ((truncate || overSized) ? " (truncated)" : " (append)");
    }

    private static void truncateMirrorLocked() {
        if (mirrorOut == null && mirrorUri == null && mirrorFile == null) return;
        closeMirrorLocked();
        openMirrorLocked(true);
    }

    private static void closeMirrorLocked() {
        if (mirrorOut != null) {
            try { mirrorOut.flush(); } catch (Throwable ignored) {}
            try { mirrorOut.close(); } catch (Throwable ignored) {}
            mirrorOut = null;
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
                        new InputStreamReader(proc.getInputStream(), "UTF-8"),
                        IO_BUFFER_BYTES);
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

    /**
     * Device noise that flooded the log (~516 KB/90 s on Kas's device)
     * and carries no FF22 signal. Checked before redaction, formatting
     * and LOCK, so dropped lines cost almost nothing. Keep-list wins
     * over every noise rule: FF22* tags, YOUME anywhere, E/F Unity.
     * Package-private for desktop tests.
     */
    static boolean isLogcatNoise(String level, String tag, String msg) {
        if (tag == null) tag = "";
        if (msg == null) msg = "";
        if (tag.startsWith("FF22")) return false;
        if ("Unity".equals(tag) && ("E".equals(level) || "F".equals(level))) {
            return false;
        }
        if (tag.contains("YOUME") || msg.contains("YOUME")) return false;
        if (containsIgnoreCase(tag, "gralloc")) return true;
        if (containsIgnoreCase(tag, "turbosched")) return true;
        if ("libc".equals(tag) && containsIgnoreCase(msg, "property")) return true;
        if (msg.contains("avc:") && (msg.contains("proc_net")
                || msg.contains("proc/net"))) return true;
        if (containsIgnoreCase(tag, "chromium")
                && containsIgnoreCase(msg, "seed")) return true;
        if (msg.contains("variations_seed")) return true;
        return false;
    }

    /** Allocation-free case-insensitive contains (needle is lowercase). */
    private static boolean containsIgnoreCase(String text, String needleLower) {
        int max = text.length() - needleLower.length();
        for (int i = 0; i <= max; i++) {
            int j = 0;
            while (j < needleLower.length()
                    && Character.toLowerCase(text.charAt(i + j))
                            == needleLower.charAt(j)) {
                j++;
            }
            if (j == needleLower.length()) return true;
        }
        return false;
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
        String msg = m.group(6);
        LOGCAT_IN_BYTES.addAndGet(line.length() + 1L);
        if (isLogcatNoise(level, tag, msg)) {
            LOGCAT_DROPPED_COUNT.incrementAndGet();
            LOGCAT_DROPPED_BYTES.addAndGet(line.length() + 1L);
            return;
        }
        LOGCAT_KEPT_BYTES.addAndGet(line.length() + 1L);
        noteNodeSignal(msg);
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
                + truncate(redact(msg));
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
            if (initialized && mirrorOut == null
                    && System.currentTimeMillis() - lastMirrorAttemptMs >= 60000) {
                openMirrorLocked(true);
                writeLineLocked(format("I", TAG, "mirror retry state=" + mirrorState), true);
            }
        }
        // Light heartbeat: no /proc/net reads (SELinux-denied on device,
        // they only produced the avc proc_net noise) and no full /proc
        // cmdline scan (hundreds of files every 10 s). Ports come from
        // the loopback socket probe, cached while everything is up;
        // match from its pidfile; node is embedded in this process.
        long primaryLen = primaryFile == null ? primaryBytes : primaryFile.length();
        // Node/match append to the primary directly, so the tracked
        // byte count drifts low; resync it so rotation stays honest.
        synchronized (LOCK) {
            if (primaryLen > primaryBytes) primaryBytes = primaryLen;
        }
        StringBuilder sb = new StringBuilder(256);
        sb.append("heartbeat ports").append(portProbe())
          .append(" procs match=").append(matchPidLabel())
          .append(" node=").append(nodeLabel(embeddedNodeStarted, PID))
          .append(" rssKb=").append(selfRssKb())
          .append(" threads=").append(Thread.activeCount())
          .append(" primaryBytes=").append(primaryLen)
          .append(" lcIn=").append(LOGCAT_IN_BYTES.get())
          .append(" lcKept=").append(LOGCAT_KEPT_BYTES.get())
          .append(" lcDrop=").append(LOGCAT_DROPPED_COUNT.get())
          .append('/').append(LOGCAT_DROPPED_BYTES.get())
          .append(" mirror=").append(mirrorState);
        write("I", TAG, sb.toString(), null);
        flush();
    }

    /**
     * " tcp3000=LISTEN ... udp10100=BOUND" by real loopback probe
     * (already the mechanism since the socket-probe change; /proc/net
     * never worked on device). While any port is down it probes every
     * heartbeat - that is when the signal matters; once all are up the
     * result is cached for a minute so the game servers are not poked
     * with a fresh connection every 10 s.
     */
    private static String portProbe() {
        long now = System.currentTimeMillis();
        if (portProbeCache != null && portsAllUp
                && now - lastPortProbeMs < PORT_PROBE_CACHE_MS) {
            return portProbeCache;
        }
        StringBuilder sb = new StringBuilder(128);
        boolean allUp = true;
        for (int port : TCP_PORTS) {
            boolean up = tcpConnectable(port);
            allUp &= up;
            sb.append(" tcp").append(port).append('=')
              .append(up ? "LISTEN" : "-");
        }
        for (int port : UDP_PORTS) {
            boolean up = udpBoundProbe(port);
            allUp &= up;
            sb.append(" udp").append(port).append('=')
              .append(up ? "BOUND" : "-");
        }
        portProbeCache = sb.toString();
        lastPortProbeMs = now;
        portsAllUp = allUp;
        return portProbeCache;
    }

    /** /proc/net ditolak SELinux di perangkat Kas: probe soket nyata.
     *  IPv6 loopback fallback in case a server bound ::1 only. */
    private static boolean tcpConnectable(int port) {
        return tcpConnectable("127.0.0.1", port) || tcpConnectable("::1", port);
    }

    private static boolean tcpConnectable(String host, int port) {
        java.net.Socket sock = null;
        try {
            sock = new java.net.Socket();
            sock.connect(new java.net.InetSocketAddress(host, port), 300);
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

    /**
     * Match pid from the supervisor pidfile (one small file), verified
     * against that single /proc entry - no scan of every process.
     * Cmdlines themselves are never logged.
     */
    private static String matchPidLabel() {
        try {
            if (appContext == null) return "[]";
            File pidFile = new File(appContext.getFilesDir(),
                    "ff22server/matchserver.pid");
            String text = readSmallFile(pidFile);
            if (text == null) return "[]";
            int pid = Integer.parseInt(text.trim());
            if (pid <= 0 || !new File("/proc/" + pid).isDirectory()) return "[]";
            String cmdline = readCmdline(new File("/proc/" + pid + "/cmdline"));
            // Unreadable cmdline (SELinux) still counts: pidfile + live
            // pid. A readable cmdline without the marker means the pid
            // was recycled - report honestly as down.
            if (cmdline != null && !cmdline.contains("libmatchserver")) return "[]";
            return "[" + pid + "]";
        } catch (Throwable ignored) {
            return "[]";
        }
    }

    private static String readSmallFile(File file) {
        FileInputStream in = null;
        try {
            in = new FileInputStream(file);
            byte[] buf = new byte[64];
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
