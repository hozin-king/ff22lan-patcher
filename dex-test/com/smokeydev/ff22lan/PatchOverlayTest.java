package com.smokeydev.ff22lan;

import android.content.Context;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Desktop unit tests for PatchOverlay fail-closed merge.
 * Run: dex-test/run.sh [path-to-real-ff22patch-assets-dir]
 */
public final class PatchOverlayTest {
    private static int passed = 0, failed = 0;

    public static void main(String[] args) throws Exception {
        testHappyMergeAndStaleCleanup();
        testHashMismatchLeavesTreeUntouched();
        testMissingAssetLeavesTreeUntouched();
        testBadManifestsRejected();
        testTraversalRejected();
        testCorruptStateRejected();
        testReapplyIdempotentBackupStaysOriginal();
        if (args.length > 0) testRealOverlay(new File(args[0]));
        System.out.println("PatchOverlayTest: " + passed + " passed, " + failed + " failed");
        if (failed > 0) System.exit(1);
    }

    // Overlay v1 overwrites src/a.js (original) + adds src/new.js; v2 drops
    // both and adds src/b.js. Original must be restored, new.js deleted,
    // untouched original src/keep.js preserved throughout.
    private static void testHappyMergeAndStaleCleanup() throws Exception {
        File server = freshServer();
        write(server, "src/a.js", "ORIGINAL-A");
        write(server, "src/keep.js", "KEEP");
        Map<String, String> v1 = overlay("a.js", "PATCHED-A", "new.js", "NEW");
        PatchOverlay.apply(ctx(v1), server);
        check("overwrite applied", read(server, "src/a.js").equals("PATCHED-A"));
        check("new file added", read(server, "src/new.js").equals("NEW"));
        check("untouched original preserved", read(server, "src/keep.js").equals("KEEP"));
        check("no tmp left", !anyTmp(server));
        check("state written", new File(server, ".ff22patch-state.txt").isFile());

        Map<String, String> v2 = overlay("b.js", "PATCHED-B");
        PatchOverlay.apply(ctx(v2), server);
        check("stale overwrite restored to original", read(server, "src/a.js").equals("ORIGINAL-A"));
        check("stale overlay-created file deleted", !new File(server, "src/new.js").exists());
        check("v2 file applied", read(server, "src/b.js").equals("PATCHED-B"));
        check("keep still preserved", read(server, "src/keep.js").equals("KEEP"));
        check("backup consumed", !new File(server, ".ff22patch-backup/src/a.js").exists());
    }

    private static void testHashMismatchLeavesTreeUntouched() throws Exception {
        File server = freshServer();
        write(server, "src/a.js", "ORIGINAL-A");
        Map<String, String> bad = overlay("a.js", "PATCHED-A", "new.js", "NEW");
        // Corrupt one asset after manifest generation: hash must catch it in
        // staging, before anything is renamed into place.
        bad.put("ff22patch/new.js", "XYZ"); // same length: SHA-256 must catch it
        expectFail("hash mismatch throws", () -> PatchOverlay.apply(ctx(bad), server));
        check("original untouched on hash failure", read(server, "src/a.js").equals("ORIGINAL-A"));
        check("no partial new file", !new File(server, "src/new.js").exists());
        check("no tmp left after failure", !anyTmp(server));
        check("no state after failure", !new File(server, ".ff22patch-state.txt").exists());
    }

    private static void testMissingAssetLeavesTreeUntouched() throws Exception {
        File server = freshServer();
        write(server, "src/a.js", "ORIGINAL-A");
        Map<String, String> m = overlay("a.js", "PATCHED-A", "new.js", "NEW");
        m.remove("ff22patch/new.js");
        expectFail("missing asset throws", () -> PatchOverlay.apply(ctx(m), server));
        check("original untouched on missing asset", read(server, "src/a.js").equals("ORIGINAL-A"));
    }

    private static void testBadManifestsRejected() throws Exception {
        File server = freshServer();
        write(server, "src/a.js", "ORIGINAL-A");
        expectFail("missing manifest throws",
                () -> PatchOverlay.apply(ctx(new LinkedHashMap<String, String>()), server));
        Map<String, String> v1 = new LinkedHashMap<String, String>();
        v1.put("ff22patch/index.txt", "a.js=src/a.js\n"); // legacy format, no hash
        v1.put("ff22patch/a.js", "PATCHED-A");
        expectFail("legacy v1 manifest rejected", () -> PatchOverlay.apply(ctx(v1), server));
        Map<String, String> trunc = overlay("a.js", "PATCHED-A", "new.js", "NEW");
        String idx = trunc.get("ff22patch/index.txt");
        trunc.put("ff22patch/index.txt", idx.substring(0, idx.lastIndexOf('\n', idx.length() - 2) + 1));
        expectFail("truncated manifest (count mismatch) throws",
                () -> PatchOverlay.apply(ctx(trunc), server));
        Map<String, String> dup = overlay("a.js", "PATCHED-A");
        dup.put("ff22patch/index.txt", "# ff22patch-manifest v2 count=2\n"
                + entry("a.js", "PATCHED-A") + entry("a.js", "PATCHED-A"));
        expectFail("duplicate dst throws", () -> PatchOverlay.apply(ctx(dup), server));
        check("original untouched after bad manifests", read(server, "src/a.js").equals("ORIGINAL-A"));
    }

    private static void testTraversalRejected() throws Exception {
        File server = freshServer();
        Map<String, String> m = new LinkedHashMap<String, String>();
        m.put("ff22patch/a.js", "EVIL");
        m.put("ff22patch/index.txt", "# ff22patch-manifest v2 count=1\n"
                + "a.js=../evil.js|" + "EVIL".length() + "|" + sha("EVIL") + "\n");
        expectFail("dst traversal throws", () -> PatchOverlay.apply(ctx(m), server));
        check("evil file not created", !new File(server.getParentFile(), "evil.js").exists());
    }

    private static void testCorruptStateRejected() throws Exception {
        File server = freshServer();
        write(server, "src/a.js", "ORIGINAL-A");
        write(server, ".ff22patch-state.txt",
                "# ff22patch-state v1 count=1\n../outside.js|0|" + sha("x") + "\n");
        expectFail("traversal in state throws",
                () -> PatchOverlay.apply(ctx(overlay("a.js", "PATCHED-A")), server));
        check("original untouched on corrupt state", read(server, "src/a.js").equals("ORIGINAL-A"));
    }

    private static void testReapplyIdempotentBackupStaysOriginal() throws Exception {
        File server = freshServer();
        write(server, "src/a.js", "ORIGINAL-A");
        PatchOverlay.apply(ctx(overlay("a.js", "PATCHED-A")), server);
        PatchOverlay.apply(ctx(overlay("a.js", "PATCHED-A")), server);
        PatchOverlay.apply(ctx(overlay("a.js", "PATCHED-A2")), server);
        check("updated overlay applied", read(server, "src/a.js").equals("PATCHED-A2"));
        PatchOverlay.apply(ctx(overlay("b.js", "B")), server);
        check("restore after re-applies gives true original",
                read(server, "src/a.js").equals("ORIGINAL-A"));
    }

    /** Real overlay (count from manifest) onto a synthetic server tree. */
    private static void testRealOverlay(File assetsDir) throws Exception {
        File server = freshServer();
        // Dummy originals for every dst + one untouched original.
        String index = new String(Files.readAllBytes(
                new File(assetsDir, "index.txt").toPath()), StandardCharsets.UTF_8);
        int n = 0;
        int manifestCount = -1;
        for (String line : index.split("\n")) {
            if (line.startsWith("# ff22patch-manifest v2 count=")) {
                manifestCount = Integer.parseInt(
                        line.substring(line.indexOf('=') + 1).trim());
            }
            if (line.isEmpty() || line.startsWith("#")) continue;
            String dst = line.substring(line.indexOf('=') + 1).split("\\|")[0];
            write(server, dst, "ORIGINAL " + dst);
            n++;
        }
        write(server, "src/untouched-original.js", "KEEP-ME");
        Context c = new Context();
        c.getAssets().dir = assetsDir.getParentFile(); // open("ff22patch/...") resolves under it
        PatchOverlay.apply(c, server);
        check("real overlay count == manifest count", n == manifestCount);
        boolean allMatch = true;
        for (String line : index.split("\n")) {
            if (line.isEmpty() || line.startsWith("#")) continue;
            String[] p = line.substring(line.indexOf('=') + 1).split("\\|");
            File f = new File(server, p[0]);
            if (!f.isFile() || f.length() != Long.parseLong(p[1])
                    || !shaBytes(Files.readAllBytes(f.toPath())).equals(p[2])) allMatch = false;
        }
        check("real overlay all size+sha256 verified on disk", allMatch);
        check("real overlay untouched original preserved",
                read(server, "src/untouched-original.js").equals("KEEP-ME"));
        check("real overlay no tmp left", !anyTmp(server));
        // Re-apply (every bootstrap does): must stay verified + idempotent.
        PatchOverlay.apply(c, server);
        check("real overlay re-apply ok", read(server, "src/untouched-original.js").equals("KEEP-ME"));
    }

    // ---- helpers ----

    private interface Throwing { void run() throws Exception; }

    private static void expectFail(String name, Throwing t) {
        try {
            t.run();
            check(name + " (no exception!)", false);
        } catch (IOException e) {
            check(name + " [" + e.getMessage() + "]",
                    e.getMessage() != null && e.getMessage().contains("bootstrap aborted"));
        } catch (Exception e) {
            check(name + " (wrong exception " + e + ")", false);
        }
    }

    private static void check(String name, boolean ok) {
        if (ok) { passed++; System.out.println("  ok   " + name); }
        else { failed++; System.out.println("  FAIL " + name); }
    }

    /** Builds assets map: ff22patch/index.txt (v2) + ff22patch/<src> files.
     *  Pairs are (srcName, content); dst is src/<srcName>. */
    private static Map<String, String> overlay(String... pairs) throws Exception {
        Map<String, String> m = new LinkedHashMap<String, String>();
        StringBuilder idx = new StringBuilder();
        idx.append("# ff22patch-manifest v2 count=").append(pairs.length / 2).append('\n');
        for (int i = 0; i < pairs.length; i += 2) {
            m.put("ff22patch/" + pairs[i], pairs[i + 1]);
            idx.append(entry(pairs[i], pairs[i + 1]));
        }
        m.put("ff22patch/index.txt", idx.toString());
        return m;
    }

    private static String entry(String src, String content) throws Exception {
        return src + "=src/" + src + "|" + content.getBytes(StandardCharsets.UTF_8).length
                + "|" + sha(content) + "\n";
    }

    private static Context ctx(Map<String, String> assets) {
        Context c = new Context();
        for (Map.Entry<String, String> e : assets.entrySet()) {
            c.getAssets().map.put(e.getKey(), e.getValue().getBytes(StandardCharsets.UTF_8));
        }
        return c;
    }

    private static File freshServer() throws IOException {
        return Files.createTempDirectory("ff22-overlay-test").toFile();
    }

    private static void write(File root, String rel, String content) throws IOException {
        File f = new File(root, rel);
        f.getParentFile().mkdirs();
        try (FileOutputStream fos = new FileOutputStream(f)) {
            fos.write(content.getBytes(StandardCharsets.UTF_8));
        }
    }

    private static String read(File root, String rel) throws IOException {
        return new String(Files.readAllBytes(new File(root, rel).toPath()), StandardCharsets.UTF_8);
    }

    private static boolean anyTmp(File dir) {
        File[] kids = dir.listFiles();
        if (kids == null) return false;
        for (File k : kids) {
            if (k.getName().endsWith(".ff22tmp")) return true;
            if (k.isDirectory() && anyTmp(k)) return true;
        }
        return false;
    }

    private static String sha(String s) throws Exception {
        return shaBytes(s.getBytes(StandardCharsets.UTF_8));
    }

    private static String shaBytes(byte[] b) throws Exception {
        byte[] d = MessageDigest.getInstance("SHA-256").digest(b);
        StringBuilder sb = new StringBuilder();
        for (byte x : d) sb.append(String.format("%02x", x));
        return sb.toString();
    }
}
