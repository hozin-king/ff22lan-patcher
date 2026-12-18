package com.smokeydev.ff22lan;

import android.content.Context;
import android.util.Log;
import java.io.BufferedInputStream;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * Applies the server overlay files shipped by FF22 Patcher on top of the
 * unpacked built-in server, fail-closed:
 *
 * <ul>
 *   <li>The manifest ({@code ff22patch/index.txt}, format v2) must declare its
 *       entry count and every entry's size + SHA-256. A missing, malformed,
 *       truncated or duplicate manifest aborts the bootstrap.</li>
 *   <li>Every overlay file is first staged to a temp file in its destination
 *       directory and verified (size + SHA-256, re-read from disk). Only when
 *       ALL files staged cleanly are they renamed into place (atomic per
 *       file, same filesystem). A staging failure leaves the server tree
 *       completely untouched.</li>
 *   <li>After the renames every destination is re-verified on disk. Any
 *       failure throws, so {@link ServerBootstrap} never starts Node, the
 *       match server or the proxy on a partially merged server.</li>
 *   <li>Before an original server file is overwritten for the first time it
 *       is backed up under {@code .ff22patch-backup/}. The applied set is
 *       recorded in {@code .ff22patch-state.txt}; files that were in the
 *       previous overlay but are gone from the current one are cleaned up:
 *       overlay-created files are deleted, overwritten originals are
 *       restored from backup. Files never listed in any overlay manifest
 *       (the rest of the built-in server) are never touched.</li>
 * </ul>
 */
final class PatchOverlay {
    private static final String TAG = "FF22Patch";
    private static final String MANIFEST_ASSET = "ff22patch/index.txt";
    /** Complete merged server (built-in + all fixes) shipped by the patcher. */
    private static final String FULL_SERVER_ASSET = "ff22patch/ff22server-full.zip";
    private static final String FULL_MANIFEST_ENTRY = ".ff22server-full-manifest.txt";
    /** Cache marker: fingerprint of the full-server manifest last fully
     *  hash-verified/healed on this tree. While it matches the shipped
     *  manifest, a launch only checks existence+size per file instead of
     *  hashing thousands of files; missing/size-different files are still
     *  healed from the archive (hash-verified on write), and a missing or
     *  mismatching marker falls back to hashing everything. */
    private static final String FULL_STATE_FILE = ".ff22server-full-state.txt";
    private static final String STATE_FILE = ".ff22patch-state.txt";
    private static final String BACKUP_DIR = ".ff22patch-backup";
    private static final String TMP_SUFFIX = ".ff22tmp";

    private PatchOverlay() {}

    /** Source of overlay assets; lets the merge logic run in desktop tests. */
    interface AssetSource {
        InputStream open(String path) throws IOException;
    }

    private static final class Entry {
        final String src;
        final String dst;
        final long size;
        final String sha256;
        File tmpFile; // staged temp file, set during apply

        Entry(String src, String dst, long size, String sha256) {
            this.src = src;
            this.dst = dst;
            this.size = size;
            this.sha256 = sha256;
        }
    }

    /** Applied set from the last apply, plus stale cleanup still owed if a
     *  previous apply died mid-commit (pending state). */
    private static final class PrevState {
        final Map<String, PrevEntry> current = new HashMap<String, PrevEntry>();
        final Map<String, PrevEntry> staleOwed = new HashMap<String, PrevEntry>();
        PrevEntry lookup(String dst) {
            PrevEntry p = current.get(dst);
            return p != null ? p : staleOwed.get(dst);
        }
    }

    private static final class PrevEntry {
        final String dst;
        final boolean existedBefore; // true: original server file (backed up)
        final String sha256;

        PrevEntry(String dst, boolean existedBefore, String sha256) {
            this.dst = dst;
            this.existedBefore = existedBefore;
            this.sha256 = sha256;
        }
    }

    static String difficulty(Context context) {
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(
                context.getAssets().open("ff22patch/training-difficulty.txt"), "UTF-8"))) {
            String line;
            while ((line = reader.readLine()) != null) {
                String t = line.trim().toLowerCase();
                if (t.equals("diam") || t.equals("santai") || t.equals("normal") || t.equals("brutal")) return t;
            }
        } catch (Throwable ignored) {}
        return "normal";
    }

    static String difficultyValue(Context context) {
        String t = difficulty(context);
        if (t.equals("diam")) return "-1";
        if (t.equals("santai")) return "0";
        return "2"; // normal+brutal: bot pintar (difficulty 2)
    }

    /**
     * Merges the overlay into {@code serverDir}.
     *
     * @throws IOException on ANY problem (missing/corrupt manifest or asset,
     *         hash/size/count mismatch, write/rename/cleanup failure). The
     *         caller must abort the bootstrap: a partially merged server
     *         must never be started. Re-running apply() is idempotent and
     *         heals a tree left mid-commit by an earlier failure.
     */
    static void apply(final Context context, File serverDir) throws IOException {
        AssetSource assets = new AssetSource() {
            @Override public InputStream open(String path) throws IOException {
                return context.getAssets().open(path);
            }
        };
        FullLog.stage(TAG, "overlay.apply.begin",
                "serverDir=" + (serverDir == null ? "null" : serverDir.getName()));
        // Complete merged server first: heals any missing/different file of
        // the built-in server. Only files that are missing or whose hash
        // differs are written; identical files are left untouched.
        int healed = applyFullServer(assets, serverDir);
        if (healed >= 0) {
            Log.i(TAG, "full server merged: " + healed + " file(s) written "
                    + "(missing/different only)");
            FullLog.stage(TAG, "overlay.fullServer.done", "written=" + healed);
        } else {
            FullLog.stage(TAG, "overlay.fullServer.absent", "");
        }
        int count = apply(assets, serverDir);
        Log.i(TAG, "server overlay applied+verified: " + count + " files");
        FullLog.stage(TAG, "overlay.apply.done", "files=" + count);
    }

    /**
     * Extracts from the complete merged server archive
     * ({@code ff22patch/ff22server-full.zip}) only the files that are
     * missing from {@code serverDir} or differ from the archive manifest
     * (size + SHA-256). Identical files are never rewritten, and overlay
     * destinations are excluded entirely (the overlay merge right after
     * owns them; healing them here would flap every launch). When the
     * cache marker ({@link #FULL_STATE_FILE}) matches this manifest,
     * present files are checked by existence+size only instead of
     * hashing the whole tree; missing/size-different files are still
     * healed hash-verified, and a missing/mismatching marker hashes
     * everything. Reserved runtime files (.env, .unpacked, overlay
     * state/backup) are never touched. Returns the number of files
     * written, or -1 when the archive is not shipped (older patch).
     * Fail-closed on a corrupt archive/manifest or any write/verify
     * failure.
     */
    static int applyFullServer(AssetSource assets, File serverDir) throws IOException {
        if (serverDir == null || !serverDir.isDirectory()) {
            throw new IOException("server dir missing: " + serverDir);
        }
        File root = serverDir.getCanonicalFile();
        FullManifest full;
        try {
            full = readFullManifest(assets);
        } catch (IOException e) {
            // Archive not shipped: overlay-only patch, keep old behaviour.
            if (e.getMessage() != null && e.getMessage().startsWith("full server absent")) {
                return -1;
            }
            throw e;
        }
        List<Entry> manifest = full.entries;
        // Overlay destinations are owned by the overlay merge that runs
        // right after this: their on-disk content intentionally differs
        // from the full manifest, so healing them here would only be
        // overwritten again by the overlay (and vice versa every launch).
        // Previous-overlay destinations are excluded too: stale cleanup
        // restores/deletes them in the same launch, and it invalidates
        // the cache marker so the next launch hash-heals whatever remains.
        Set<String> overlayDst = overlayDestinations(assets, root);
        // Marker hit = this exact manifest was already hash-verified or
        // healed on this tree: existence+size is enough, no re-hashing
        // thousands of files. Marker absent/mismatching = hash every
        // size-matching file (fail-closed), then write the marker.
        boolean markerHit = fullMarkerMatches(root, manifest.size(), full.fingerprint);
        // Decide what is needed: missing or different on disk.
        Map<String, Entry> needed = new HashMap<String, Entry>();
        int excluded = 0;
        // Canonical containment is checked once per parent directory
        // (thousands of files share a few hundred dirs; a canonical
        // realpath per file dominated the scan). Writes below still
        // re-check the full destination path before renaming into it.
        Set<String> checkedDirs = new HashSet<String>();
        String lastCheckedDir = null;
        for (Entry e : manifest) {
            if (overlayDst.contains(e.dst)) {
                excluded++;
                continue;
            }
            File dst;
            if (lastCheckedDir != null
                    && e.dst.length() > lastCheckedDir.length()
                    && e.dst.regionMatches(0, lastCheckedDir, 0, lastCheckedDir.length())
                    && e.dst.charAt(lastCheckedDir.length()) == '/'
                    && e.dst.indexOf('/', lastCheckedDir.length() + 1) < 0) {
                dst = new File(root, e.dst); // same parent as previous entry
            } else {
                int slash = e.dst.lastIndexOf('/');
                String dir = slash < 0 ? "" : e.dst.substring(0, slash);
                if (checkedDirs.contains(dir)) {
                    dst = new File(root, e.dst);
                } else {
                    dst = resolveInside(root, e.dst);
                    checkedDirs.add(dir);
                }
                lastCheckedDir = dir;
            }
            if (!dst.isFile() || dst.length() != e.size
                    || (!markerHit && !sha256(dst).equals(e.sha256))) {
                needed.put(e.dst, e);
            }
        }
        FullLog.stage(TAG, "overlay.fullServer.manifest",
                "entries=" + manifest.size() + " needed=" + needed.size()
                        + " excludedOverlay=" + excluded
                        + " marker=" + (markerHit ? "hit" : "miss"));
        if (needed.isEmpty()) {
            if (!markerHit) writeFullMarker(root, manifest.size(), full.fingerprint);
            return 0;
        }
        // Stream the archive once, writing only the needed entries,
        // each verified against the manifest before its atomic rename.
        int written = 0;
        InputStream raw = assets.open(FULL_SERVER_ASSET);
        try (ZipInputStream zis = new ZipInputStream(new BufferedInputStream(raw, 65536))) {
            ZipEntry ze;
            while ((ze = zis.getNextEntry()) != null) {
                String name = ze.getName();
                Entry e = needed.get(name);
                if (e == null || ze.isDirectory()) {
                    zis.closeEntry();
                    continue;
                }
                File dst = resolveInside(root, e.dst);
                File parent = dst.getParentFile();
                if (parent == null) throw new IOException("full server dst has no parent: " + e.dst);
                if (!parent.isDirectory() && !parent.mkdirs() && !parent.isDirectory()) {
                    throw new IOException("cannot create full server directory: " + parent);
                }
                resolveInside(root, e.dst);
                File tmp = new File(parent, dst.getName() + TMP_SUFFIX);
                if (tmp.exists() && !tmp.delete()) {
                    throw new IOException("cannot clear stale temp file: " + tmp);
                }
                MessageDigest digest = newDigest();
                long count = 0;
                try (FileOutputStream fos = new FileOutputStream(tmp)) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = zis.read(buf)) != -1) {
                        fos.write(buf, 0, n);
                        digest.update(buf, 0, n);
                        count += n;
                    }
                    fos.flush();
                    fos.getFD().sync();
                } catch (IOException | RuntimeException ex) {
                    tmp.delete();
                    throw ex;
                }
                if (count != e.size || !hex(digest.digest()).equals(e.sha256)) {
                    tmp.delete();
                    throw new IOException("full server entry corrupt: " + e.dst);
                }
                if (!tmp.renameTo(dst)) {
                    tmp.delete();
                    throw new IOException("atomic rename failed: " + tmp + " -> " + dst);
                }
                needed.remove(name);
                written++;
                zis.closeEntry();
                // Nothing left to heal: do not stream/decompress the
                // rest of the archive.
                if (needed.isEmpty()) break;
            }
        }
        FullLog.stage(TAG, "overlay.fullServer.extracted", "written=" + written);
        if (!needed.isEmpty()) {
            throw new IOException("full server archive missing " + needed.size()
                    + " manifest entries, first: " + needed.keySet().iterator().next());
        }
        // Only now (every needed file written + hash-verified, the rest
        // verified above) may the marker vouch for this tree. A crash
        // before this point leaves no/stale marker, so the next launch
        // re-hashes and heals instead of trusting a half-merged tree.
        if (!markerHit) writeFullMarker(root, manifest.size(), full.fingerprint);
        return written;
    }

    /** Current + previous overlay destinations, best-effort: a corrupt
     *  overlay manifest/state yields no exclusion here and is then
     *  rejected fail-closed by the overlay merge itself, exactly as
     *  before; exclusion only skips redundant full-server rewrites. */
    private static Set<String> overlayDestinations(AssetSource assets, File root) {
        Set<String> dst = new HashSet<String>();
        try {
            for (Entry e : readManifest(assets)) dst.add(e.dst);
        } catch (IOException ignored) {
            return new HashSet<String>();
        }
        try {
            PrevState prev = readState(root);
            dst.addAll(prev.current.keySet());
            dst.addAll(prev.staleOwed.keySet());
        } catch (IOException ignored) {
            // Overlay merge re-reads state and fails closed on corruption.
        }
        return dst;
    }

    private static String fullMarkerContent(int count, String fingerprint) {
        return "# ff22server-full-state v1 count=" + count + "\n" + fingerprint + "\n";
    }

    private static boolean fullMarkerMatches(File root, int count, String fingerprint) {
        File marker = new File(root, FULL_STATE_FILE);
        try {
            if (!marker.isFile() || marker.length() > 256) return false;
            byte[] buf = new byte[(int) marker.length()];
            int off = 0;
            try (InputStream in = new FileInputStream(marker)) {
                int n;
                while (off < buf.length && (n = in.read(buf, off, buf.length - off)) != -1) {
                    off += n;
                }
            }
            return off == buf.length
                    && new String(buf, "UTF-8").equals(fullMarkerContent(count, fingerprint));
        } catch (IOException | RuntimeException e) {
            return false; // unreadable marker = miss = full hash check
        }
    }

    /** Cache only: the tree is already verified when this runs, so a
     *  marker write failure must not abort the bootstrap; it just means
     *  the next launch hashes again. */
    private static void writeFullMarker(File root, int count, String fingerprint) {
        try {
            writeAtomic(new File(root, FULL_STATE_FILE),
                    fullMarkerContent(count, fingerprint).getBytes("UTF-8"));
            FullLog.stage(TAG, "overlay.fullServer.marker.written", "entries=" + count);
        } catch (IOException | RuntimeException e) {
            FullLog.stage(TAG, "overlay.fullServer.marker.writeFailed",
                    String.valueOf(e.getMessage()));
        }
    }

    private static final class FullManifest {
        final List<Entry> entries;
        /** SHA-256 over the manifest entry lines, in file order. */
        final String fingerprint;

        FullManifest(List<Entry> entries, String fingerprint) {
            this.entries = entries;
            this.fingerprint = fingerprint;
        }
    }

    private static FullManifest readFullManifest(AssetSource assets) throws IOException {
        InputStream raw;
        try {
            raw = assets.open(FULL_SERVER_ASSET);
        } catch (IOException e) {
            throw new IOException("full server absent: " + e.getMessage(), e);
        }
        List<Entry> entries = new ArrayList<Entry>();
        Set<String> seenDst = new HashSet<String>();
        MessageDigest fingerprint = newDigest();
        int declaredCount = -1;
        boolean found = false;
        try (ZipInputStream zis = new ZipInputStream(new BufferedInputStream(raw, 65536))) {
            ZipEntry ze;
            while ((ze = zis.getNextEntry()) != null) {
                if (!FULL_MANIFEST_ENTRY.equals(ze.getName())) {
                    zis.closeEntry();
                    continue;
                }
                found = true;
                BufferedReader reader = new BufferedReader(
                        new InputStreamReader(zis, "UTF-8"), 32768);
                String line;
                int lineNo = 0;
                while ((line = reader.readLine()) != null) {
                    lineNo++;
                    line = line.trim();
                    if (line.isEmpty()) continue;
                    if (line.startsWith("#")) {
                        if (line.contains("ff22server-full")) {
                            declaredCount = parseDeclaredCount(line);
                            if (entries.isEmpty() && declaredCount > 16) {
                                // Presize: avoids repeated growth/rehashing
                                // of thousands of entries (time + transient RAM).
                                entries = new ArrayList<Entry>(declaredCount);
                                seenDst = new HashSet<String>(
                                        declaredCount * 4 / 3 + 16);
                            }
                        }
                        continue;
                    }
                    fingerprint.update(line.getBytes("UTF-8"));
                    fingerprint.update((byte) '\n');
                    // Manual split: regex split per line x thousands of
                    // entries was measurable launch time + garbage.
                    int p1 = line.indexOf('|');
                    int p2 = p1 < 0 ? -1 : line.indexOf('|', p1 + 1);
                    if (p1 < 0 || p2 < 0 || line.indexOf('|', p2 + 1) >= 0) {
                        throw new IOException("malformed full server manifest line "
                                + lineNo + ": " + line);
                    }
                    String dst = line.substring(0, p1).trim();
                    long size = parseManifestSize(line, p1 + 1, p2);
                    String sha = line.substring(p2 + 1).trim();
                    if (size < 0 || !isSha256Hex(sha)) {
                        throw new IOException("malformed full server manifest line "
                                + lineNo + ": " + line);
                    }
                    sha = sha.toLowerCase();
                    checkRelativePath(dst, "full server dst");
                    if (dst.equals(STATE_FILE) || dst.startsWith(BACKUP_DIR + "/")
                            || dst.equals(".env") || dst.equals(".unpacked")
                            || dst.equals(FULL_MANIFEST_ENTRY)
                            || dst.equals(FULL_STATE_FILE)) {
                        throw new IOException(
                                "full server destination collides with reserved file: " + dst);
                    }
                    if (!seenDst.add(dst)) {
                        throw new IOException("duplicate full server entry: " + dst);
                    }
                    entries.add(new Entry(dst, dst, size, sha));
                }
                break;
            }
        }
        if (!found) throw new IOException("full server manifest missing in archive");
        if (declaredCount < 0 || entries.size() != declaredCount) {
            throw new IOException("full server manifest count mismatch: header="
                    + declaredCount + " parsed=" + entries.size());
        }
        return new FullManifest(entries, hex(fingerprint.digest()));
    }

    static int apply(AssetSource assets, File serverDir) throws IOException {
        try {
            return applyOrThrow(assets, serverDir);
        } catch (IOException e) {
            FullLog.e(TAG, "stage=overlay.apply.failed", e);
            throw new IOException("server overlay FAILED, bootstrap aborted "
                    + "(partial server NOT started): " + e.getMessage(), e);
        }
    }

    /** True iff prev state records exactly these entries and every
     *  destination is present with the manifest size + SHA-256.
     *  Short-circuits on the first mismatch (size before hashing). */
    private static boolean overlayAlreadyApplied(File root, List<Entry> entries,
                                                 PrevState prev) throws IOException {
        for (Entry e : entries) {
            PrevEntry p = prev.current.get(e.dst);
            if (p == null || !p.sha256.equals(e.sha256)) return false;
            File dst = resolveInside(root, e.dst);
            if (!dst.isFile() || dst.length() != e.size) return false;
            if (!sha256(dst).equals(e.sha256)) return false;
        }
        return true;
    }

    private static int applyOrThrow(AssetSource assets, File serverDir) throws IOException {
        if (serverDir == null || !serverDir.isDirectory()) {
            throw new IOException("server dir missing: " + serverDir);
        }
        File root = serverDir.getCanonicalFile();
        List<Entry> entries = readManifest(assets);
        PrevState prev = readState(root);
        FullLog.stage(TAG, "overlay.manifest.parsed",
                "entries=" + entries.size()
                        + " prevCurrent=" + prev.current.size()
                        + " prevStaleOwed=" + prev.staleOwed.size());

        // Fast path, the steady state on every launch after the first:
        // the previous apply recorded exactly this manifest (same dst
        // set + SHA-256s, no stale cleanup owed) and every destination
        // still hash-matches on disk. Then stage/backup/commit/state
        // rewrite would only rewrite identical bytes (write+fsync+rename
        // per file), so verify hashes only and touch nothing. Any
        // mismatch (missing/corrupt/changed file, changed manifest,
        // stale owed) falls through to the full merge below, which
        // heals exactly as before.
        if (prev.staleOwed.isEmpty() && prev.current.size() == entries.size()
                && overlayAlreadyApplied(root, entries, prev)) {
            FullLog.stage(TAG, "overlay.skip.identical",
                    "files=" + entries.size() + " verified=hash");
            return entries.size();
        }

        // Phase 1: stage + verify every file. Nothing in the server tree is
        // modified yet, so a failure here leaves it exactly as it was.
        try {
            for (Entry e : entries) stage(assets, root, e);
        } catch (IOException | RuntimeException ex) {
            deleteTmps(entries);
            throw ex;
        }

        FullLog.stage(TAG, "overlay.phase1.stage.done", "files=" + entries.size());
        // Phase 2: back up originals we are about to overwrite for the
        // first time (dst not recorded by a previous successful apply).
        Map<String, Boolean> existedBefore = new HashMap<String, Boolean>();
        try {
            for (Entry e : entries) {
                PrevEntry p = prev.lookup(e.dst);
                if (p != null) {
                    existedBefore.put(e.dst, p.existedBefore);
                    continue;
                }
                File dst = resolveInside(root, e.dst);
                if (dst.isFile()) {
                    copyAtomic(dst, backupFile(root, e.dst));
                    existedBefore.put(e.dst, Boolean.TRUE);
                } else if (dst.exists()) {
                    throw new IOException("overlay destination is not a regular file: " + e.dst);
                } else {
                    existedBefore.put(e.dst, Boolean.FALSE);
                }
            }
        } catch (IOException | RuntimeException ex) {
            deleteTmps(entries);
            throw ex;
        }

        FullLog.stage(TAG, "overlay.phase2.backup.done", "files=" + entries.size());
        // Record intent (new applied set + stale cleanup owed) BEFORE the
        // commit, so a crash mid-commit retries with correct existedBefore
        // flags instead of mistaking just-written overlay files for
        // originals. The final state (phase 6) drops the stale-owed lines.
        Set<String> currentDst = new HashSet<String>();
        for (Entry e : entries) currentDst.add(e.dst);
        Map<String, PrevEntry> stale = new HashMap<String, PrevEntry>();
        for (PrevEntry p : prev.current.values()) {
            if (!currentDst.contains(p.dst)) stale.put(p.dst, p);
        }
        for (PrevEntry p : prev.staleOwed.values()) {
            if (!currentDst.contains(p.dst)) stale.put(p.dst, p);
        }
        try {
            writeState(root, entries, existedBefore, stale);
        } catch (IOException | RuntimeException ex) {
            deleteTmps(entries);
            throw ex;
        }

        FullLog.stage(TAG, "overlay.state.intent.written",
                "files=" + entries.size() + " stale=" + stale.size());
        // Phase 3: commit. renameTo within the same directory is atomic and
        // replaces the destination; never delete-then-rename.
        for (Entry e : entries) {
            File dst = resolveInside(root, e.dst);
            if (!e.tmpFile.renameTo(dst)) {
                deleteTmps(entries);
                throw new IOException("atomic rename failed: " + e.tmpFile + " -> " + dst);
            }
            e.tmpFile = null;
        }

        FullLog.stage(TAG, "overlay.phase3.commit.done", "files=" + entries.size());
        // Phase 4: verify the merged tree on disk (count is entries.size();
        // every file present with the manifest size + SHA-256).
        for (Entry e : entries) {
            File dst = resolveInside(root, e.dst);
            if (!dst.isFile()) throw new IOException("overlay file missing after merge: " + e.dst);
            if (dst.length() != e.size) {
                throw new IOException("overlay size mismatch after merge: " + e.dst
                        + " expected=" + e.size + " actual=" + dst.length());
            }
            String actual = sha256(dst);
            if (!actual.equals(e.sha256)) {
                throw new IOException("overlay SHA-256 mismatch after merge: " + e.dst
                        + " expected=" + e.sha256 + " actual=" + actual);
            }
        }

        FullLog.stage(TAG, "overlay.phase4.verify.done", "files=" + entries.size());
        // Phase 5: clean stale files from the previous overlay. Only paths
        // recorded in the previous state are touched, each re-validated to
        // stay inside the server dir.
        for (PrevEntry p : stale.values()) {
            File dst = resolveInside(root, p.dst);
            if (p.existedBefore) {
                File backup = backupFile(root, p.dst);
                if (!backup.isFile()) {
                    // Already restored by a crashed earlier attempt? Then dst
                    // no longer holds the overlay content and we are done.
                    // Otherwise never delete an original we cannot restore.
                    if (dst.isFile() && !sha256(dst).equals(p.sha256)) continue;
                    throw new IOException("stale overlay file " + p.dst
                            + " overwrote an original but its backup is missing; "
                            + "refusing to delete it");
                }
                copyAtomic(backup, dst);
                if (!backup.delete()) {
                    throw new IOException("cannot remove used backup for " + p.dst);
                }
            } else if (dst.exists()) {
                if (!dst.isFile()) {
                    throw new IOException("stale overlay path is not a regular file: " + p.dst);
                }
                if (!dst.delete()) throw new IOException("cannot delete stale overlay file: " + p.dst);
            }
        }

        FullLog.stage(TAG, "overlay.phase5.staleCleanup.done",
                "stale=" + stale.size());
        if (!stale.isEmpty()) {
            // Stale cleanup just restored/deleted files the full-server
            // marker may vouch for (possibly same size, different
            // content). Invalidate it so the next launch hash-checks and
            // heals them instead of trusting size alone. Fail-closed:
            // throwing here leaves the intent state in place, so a retry
            // redoes the (idempotent) cleanup + invalidation.
            File marker = new File(root, FULL_STATE_FILE);
            if (marker.exists() && !marker.delete()) {
                throw new IOException("cannot invalidate full server marker: " + marker);
            }
            FullLog.stage(TAG, "overlay.fullServer.marker.invalidated",
                    "stale=" + stale.size());
        }
        // Phase 6: record the applied set last, atomically. Until this lands,
        // a retry redoes the whole (idempotent) merge + cleanup.
        writeState(root, entries, existedBefore, null);
        FullLog.stage(TAG, "overlay.phase6.state.done", "files=" + entries.size());
        return entries.size();
    }

    // ---- manifest ----

    private static List<Entry> readManifest(AssetSource assets) throws IOException {
        List<Entry> entries = new ArrayList<Entry>();
        Set<String> seenSrc = new HashSet<String>();
        Set<String> seenDst = new HashSet<String>();
        int declaredCount = -1;
        InputStream in;
        try {
            in = assets.open(MANIFEST_ASSET);
        } catch (IOException e) {
            throw new IOException("overlay manifest missing (" + MANIFEST_ASSET + "): "
                    + e.getMessage(), e);
        }
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(in, "UTF-8"))) {
            String line;
            int lineNo = 0;
            while ((line = reader.readLine()) != null) {
                lineNo++;
                line = line.trim();
                if (line.isEmpty()) continue;
                if (line.startsWith("#")) {
                    // "# ff22patch-manifest v2 count=47"
                    if (line.contains("ff22patch-manifest")) {
                        if (!line.contains("v2")) {
                            throw new IOException("unsupported overlay manifest version: " + line);
                        }
                        declaredCount = parseDeclaredCount(line);
                    }
                    continue;
                }
                int eq = line.indexOf('=');
                if (eq <= 0) throw badManifest(lineNo, line);
                String src = line.substring(0, eq).trim();
                String[] parts = line.substring(eq + 1).split("\\|", -1);
                if (parts.length != 3) throw badManifest(lineNo, line);
                String dst = parts[0].trim();
                long size;
                try {
                    size = Long.parseLong(parts[1].trim());
                } catch (NumberFormatException e) {
                    throw badManifest(lineNo, line);
                }
                String sha = parts[2].trim().toLowerCase();
                if (size < 0 || !isSha256Hex(sha)) throw badManifest(lineNo, line);
                checkRelativePath(src, "manifest src");
                checkRelativePath(dst, "manifest dst");
                if (src.equals("index.txt") || src.equals("training-difficulty.txt")) {
                    throw new IOException("overlay manifest must not list " + src);
                }
                if (dst.equals(STATE_FILE) || dst.startsWith(BACKUP_DIR + "/")
                        || dst.equals(".env") || dst.equals(".unpacked")
                        || dst.equals(FULL_STATE_FILE)) {
                    throw new IOException("overlay destination collides with reserved file: " + dst);
                }
                if (!seenSrc.add(src)) throw new IOException("duplicate overlay src: " + src);
                if (!seenDst.add(dst)) throw new IOException("duplicate overlay dst: " + dst);
                entries.add(new Entry(src, dst, size, sha));
            }
        }
        if (declaredCount < 0) {
            throw new IOException("overlay manifest has no v2 header with count");
        }
        if (entries.isEmpty()) throw new IOException("overlay manifest is empty");
        if (entries.size() != declaredCount) {
            throw new IOException("overlay manifest count mismatch: header declares "
                    + declaredCount + " but " + entries.size() + " entries parsed "
                    + "(truncated or corrupt index.txt)");
        }
        return entries;
    }

    private static IOException badManifest(int lineNo, String line) {
        return new IOException("malformed overlay manifest line " + lineNo + ": " + line
                + " (expected src=dst|size|sha256)");
    }

    private static int parseDeclaredCount(String header) throws IOException {
        int i = header.indexOf("count=");
        if (i < 0) throw new IOException("overlay manifest header lacks count=: " + header);
        String rest = header.substring(i + "count=".length()).trim();
        int end = 0;
        while (end < rest.length() && Character.isDigit(rest.charAt(end))) end++;
        if (end == 0) throw new IOException("overlay manifest header has bad count: " + header);
        try {
            return Integer.parseInt(rest.substring(0, end));
        } catch (NumberFormatException e) {
            throw new IOException("overlay manifest header has bad count: " + header);
        }
    }

    // ---- previous state ----

    private static PrevState readState(File root) throws IOException {
        PrevState prev = new PrevState();
        File state = new File(root, STATE_FILE);
        if (!state.exists()) return prev; // first apply (or legacy install)
        if (!state.isFile()) throw new IOException("overlay state is not a file: " + state);
        try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(new FileInputStream(state), "UTF-8"))) {
            String line;
            int lineNo = 0;
            while ((line = reader.readLine()) != null) {
                lineNo++;
                line = line.trim();
                if (line.isEmpty() || line.startsWith("#")) continue;
                String[] parts = line.split("\\|", -1);
                if (parts.length != 3) {
                    throw new IOException("corrupt overlay state line " + lineNo + ": " + line);
                }
                String dst = parts[0].trim();
                boolean staleOwed = dst.startsWith("!");
                if (staleOwed) dst = dst.substring(1);
                checkRelativePath(dst, "state dst");
                if (!parts[1].equals("0") && !parts[1].equals("1")) {
                    throw new IOException("corrupt overlay state line " + lineNo + ": " + line);
                }
                String sha = parts[2].trim().toLowerCase();
                if (!isSha256Hex(sha)) {
                    throw new IOException("corrupt overlay state line " + lineNo + ": " + line);
                }
                Map<String, PrevEntry> into = staleOwed ? prev.staleOwed : prev.current;
                if (into.put(dst, new PrevEntry(dst, parts[1].equals("1"), sha)) != null) {
                    throw new IOException("duplicate overlay state entry: " + dst);
                }
            }
        }
        return prev;
    }

    private static void writeState(File root, List<Entry> entries,
                                   Map<String, Boolean> existedBefore,
                                   Map<String, PrevEntry> staleOwed) throws IOException {
        StringBuilder sb = new StringBuilder();
        sb.append("# ff22patch-state v1 count=").append(entries.size()).append('\n');
        for (Entry e : entries) {
            sb.append(e.dst).append('|')
              .append(Boolean.TRUE.equals(existedBefore.get(e.dst)) ? '1' : '0').append('|')
              .append(e.sha256).append('\n');
        }
        if (staleOwed != null) {
            for (PrevEntry p : staleOwed.values()) {
                sb.append('!').append(p.dst).append('|')
                  .append(p.existedBefore ? '1' : '0').append('|')
                  .append(p.sha256).append('\n');
            }
        }
        writeAtomic(new File(root, STATE_FILE), sb.toString().getBytes("UTF-8"));
    }

    // ---- file helpers ----

    private static void stage(AssetSource assets, File root, Entry e) throws IOException {
        File dst = resolveInside(root, e.dst);
        File parent = dst.getParentFile();
        if (parent == null) throw new IOException("overlay dst has no parent: " + e.dst);
        if (!parent.isDirectory() && !parent.mkdirs() && !parent.isDirectory()) {
            throw new IOException("cannot create overlay directory: " + parent);
        }
        // Parent may have been a symlink; re-check containment after mkdirs.
        resolveInside(root, e.dst);
        File tmp = new File(parent, dst.getName() + TMP_SUFFIX);
        if (tmp.exists() && !tmp.delete()) {
            throw new IOException("cannot clear stale temp file: " + tmp);
        }
        e.tmpFile = tmp;
        MessageDigest digest = newDigest();
        long written = 0;
        InputStream in;
        try {
            in = assets.open("ff22patch/" + e.src);
        } catch (IOException ex) {
            throw new IOException("overlay asset missing: ff22patch/" + e.src
                    + " (" + ex.getMessage() + ")", ex);
        }
        try (InputStream input = in; FileOutputStream fos = new FileOutputStream(tmp)) {
            byte[] buf = new byte[65536];
            int n;
            while ((n = input.read(buf)) != -1) {
                fos.write(buf, 0, n);
                digest.update(buf, 0, n);
                written += n;
            }
            fos.flush();
            fos.getFD().sync();
        }
        if (written != e.size) {
            throw new IOException("overlay size mismatch: " + e.src
                    + " manifest=" + e.size + " asset=" + written);
        }
        String streamed = hex(digest.digest());
        if (!streamed.equals(e.sha256)) {
            throw new IOException("overlay SHA-256 mismatch: " + e.src
                    + " manifest=" + e.sha256 + " asset=" + streamed);
        }
        // Re-read the staged file from disk: proves what will be renamed in.
        if (tmp.length() != e.size || !sha256(tmp).equals(e.sha256)) {
            throw new IOException("staged overlay file failed on-disk verification: " + e.dst);
        }
    }

    private static void copyAtomic(File from, File to) throws IOException {
        File parent = to.getParentFile();
        if (parent != null && !parent.isDirectory() && !parent.mkdirs() && !parent.isDirectory()) {
            throw new IOException("cannot create directory: " + parent);
        }
        File tmp = new File(parent, to.getName() + TMP_SUFFIX);
        if (tmp.exists() && !tmp.delete()) throw new IOException("cannot clear temp file: " + tmp);
        try {
            try (InputStream in = new FileInputStream(from);
                 FileOutputStream fos = new FileOutputStream(tmp)) {
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) != -1) fos.write(buf, 0, n);
                fos.flush();
                fos.getFD().sync();
            }
            if (tmp.length() != from.length()) {
                throw new IOException("copy size mismatch: " + from + " -> " + to);
            }
            if (!tmp.renameTo(to)) throw new IOException("atomic rename failed: " + tmp + " -> " + to);
        } catch (IOException | RuntimeException ex) {
            tmp.delete();
            throw ex;
        }
    }

    private static void writeAtomic(File to, byte[] bytes) throws IOException {
        File parent = to.getParentFile();
        File tmp = new File(parent, to.getName() + TMP_SUFFIX);
        if (tmp.exists() && !tmp.delete()) throw new IOException("cannot clear temp file: " + tmp);
        try {
            try (FileOutputStream fos = new FileOutputStream(tmp)) {
                fos.write(bytes);
                fos.flush();
                fos.getFD().sync();
            }
            if (!tmp.renameTo(to)) throw new IOException("atomic rename failed: " + tmp + " -> " + to);
        } catch (IOException | RuntimeException ex) {
            tmp.delete();
            throw ex;
        }
    }

    private static File backupFile(File root, String dst) throws IOException {
        File backupRoot = new File(root, BACKUP_DIR).getCanonicalFile();
        if (!backupRoot.getPath().startsWith(root.getPath() + File.separator)) {
            throw new IOException("backup dir escapes server dir: " + backupRoot);
        }
        File backup = new File(backupRoot, dst).getCanonicalFile();
        if (!backup.getPath().startsWith(backupRoot.getPath() + File.separator)) {
            throw new IOException("backup path escapes backup dir: " + dst);
        }
        return backup;
    }

    /** Resolves a validated relative path, rejecting symlink escapes. */
    private static File resolveInside(File root, String rel) throws IOException {
        checkRelativePath(rel, "path");
        File f = new File(root, rel);
        // Canonicalize the deepest existing ancestor (the file itself may not
        // exist yet) so a symlinked directory cannot redirect writes/deletes
        // outside the server tree.
        File ancestor = f;
        while (ancestor != null && !ancestor.exists()) ancestor = ancestor.getParentFile();
        if (ancestor == null) throw new IOException("cannot resolve path: " + rel);
        String canon = ancestor.getCanonicalPath();
        if (!canon.equals(root.getPath())
                && !canon.startsWith(root.getPath() + File.separator)) {
            throw new IOException("path escapes server dir: " + rel);
        }
        return f;
    }

    private static void checkRelativePath(String rel, String what) throws IOException {
        if (rel == null || rel.isEmpty() || rel.startsWith("/") || rel.startsWith("\\")
                || rel.contains("\\") || rel.contains("//") || rel.endsWith("/")) {
            throw new IOException("invalid " + what + ": " + rel);
        }
        // Segment scan without regex split (called per manifest entry).
        int start = 0;
        while (true) {
            int slash = rel.indexOf('/', start);
            int end = slash < 0 ? rel.length() : slash;
            int len = end - start;
            if (len == 0
                    || (len == 1 && rel.charAt(start) == '.')
                    || (len == 2 && rel.charAt(start) == '.'
                            && rel.charAt(start + 1) == '.')) {
                throw new IOException("invalid " + what + " (traversal): " + rel);
            }
            if (slash < 0) return;
            start = slash + 1;
        }
    }

    private static void deleteTmps(List<Entry> entries) {
        for (Entry e : entries) {
            if (e.tmpFile != null) {
                e.tmpFile.delete();
                e.tmpFile = null;
            }
        }
    }

    private static boolean isSha256Hex(String s) {
        if (s.length() != 64) return false;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')
                    || (c >= 'A' && c <= 'F'))) return false;
        }
        return true;
    }

    /** Parses a non-negative decimal size in {@code line[from..to)}
     *  (surrounding spaces allowed); -1 when malformed/overflowing.
     *  Avoids substring+parseLong per manifest entry. */
    private static long parseManifestSize(String line, int from, int to) {
        while (from < to && line.charAt(from) == ' ') from++;
        while (to > from && line.charAt(to - 1) == ' ') to--;
        if (from >= to) return -1;
        long value = 0;
        for (int i = from; i < to; i++) {
            char c = line.charAt(i);
            if (c < '0' || c > '9') return -1;
            if (value > (Long.MAX_VALUE - (c - '0')) / 10) return -1;
            value = value * 10 + (c - '0');
        }
        return value;
    }

    private static MessageDigest newDigest() throws IOException {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IOException("SHA-256 unavailable", e);
        }
    }

    private static String sha256(File f) throws IOException {
        MessageDigest digest = newDigest();
        try (InputStream in = new FileInputStream(f)) {
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) != -1) digest.update(buf, 0, n);
        }
        return hex(digest.digest());
    }

    private static String hex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(Character.forDigit((b >> 4) & 0xF, 16));
            sb.append(Character.forDigit(b & 0xF, 16));
        }
        return sb.toString();
    }
}
