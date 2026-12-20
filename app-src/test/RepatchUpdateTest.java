import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;

import id.hozinking.ff22lanpatcher.core.MatchServerPatches;
import id.hozinking.ff22lanpatcher.core.PatcherCore;
import id.hozinking.ff22lanpatcher.core.module.ApkIdentity;
import id.hozinking.ff22lanpatcher.core.module.Ff22Lan170Module;
import id.hozinking.ff22lanpatcher.core.module.ModuleMatch;
import id.hozinking.ff22lanpatcher.core.module.ModuleRegistry;
import id.hozinking.ff22lanpatcher.core.module.PatchModule;

/**
 * Regresi screenshot 20 Des 2026: APK hasil mabar versi lama dipilih
 * lagi untuk update, tetapi patcher menolak "sudah terpasang".
 * Patch ulang harus mengganti dex+overlay ke aset patcher sekarang,
 * mempertahankan status login/mabar, dan tetap idempoten.
 */
public class RepatchUpdateTest {
    private static final byte[] NEW_MABAR = bytes("NEW-MABAR-DEX");
    private static final byte[] NEW_COMBINED = bytes("NEW-COMBINED-DEX");
    private static final byte[] NEW_LOGIN = bytes("NEW-LOGIN-DEX");

    public static void main(String[] args) throws Exception {
        File root = findRoot();
        // mini.apk hanya ada di pohon lokal Kas, tidak ikut repo publik;
        // fixture manifest biner yang sama ikut repo untuk CI.
        File miniApk = new File(root, "mini.apk");
        byte[] manifest = miniApk.isFile()
                ? readZipEntry(miniApk, "AndroidManifest.xml")
                : Files.readAllBytes(new File(root,
                        "app-src/test/fixtures/AndroidManifest.xml").toPath());
        byte[] oldMabar = Files.readAllBytes(
                new File(root, "classes3-mabar.dex").toPath());
        byte[] oldCombined = Files.readAllBytes(
                new File(root, "classes3-minimal-gm.dex").toPath());
        byte[] oldLogin = Files.readAllBytes(
                new File(root, "classes3-minimal.dex").toPath());
        // Keystore dari Secret (KEYSTORE_PATH) di CI publik; lokal dari
        // aset tertanam; run-module-tests.sh membuat keystore uji
        // sementara bila keduanya tidak ada.
        String ksEnv = System.getenv("KEYSTORE_PATH");
        File ksFile = (ksEnv != null && new File(ksEnv).isFile())
                ? new File(ksEnv)
                : new File(root, "app-src/assets/patch/keystore.p12");
        byte[] keystore = Files.readAllBytes(ksFile.toPath());
        byte[] matchServer = patchedMatchServer();

        runCase(root, manifest, matchServer, keystore, oldMabar, true,
                NEW_MABAR, "mabar lama -> mabar baru");
        runCase(root, manifest, matchServer, keystore, oldCombined, true,
                NEW_COMBINED, "gabungan lama -> mabar baru, login dipertahankan");
        runCase(root, manifest, matchServer, keystore, oldMabar, false,
                NEW_COMBINED, "mabar lama -> hapus login");
        runCase(root, manifest, originalMatchServer(), keystore, oldLogin,
                false, NEW_LOGIN, "login lama -> login baru", false);
        runCase(root, manifest, matchServer, keystore, oldCombined, false,
                NEW_COMBINED, "gabungan lama -> login, mabar dipertahankan");

        try {
            patch(root, manifest, matchServer, keystore,
                    bytes("DEX-TIDAK-DIKENAL"), true, true);
            throw new AssertionError("dex tak dikenal harus tetap ditolak");
        } catch (IOException expected) {
            check(expected.getMessage().contains("tidak dikenal"),
                    "pesan dex tak dikenal: " + expected.getMessage());
            System.out.println("PASS dex tak dikenal tetap ditolak");
        }
        System.out.println("RepatchUpdateTest: ALL PASS");
    }

    private static void runCase(File root, byte[] manifest,
                                byte[] matchServer, byte[] keystore,
                                byte[] inputDex, boolean wantMabar,
                                byte[] expectedDex, String label)
            throws Exception {
        runCase(root, manifest, matchServer, keystore, inputDex, wantMabar,
                expectedDex, label, true);
    }

    private static void runCase(File root, byte[] manifest,
                                byte[] matchServer, byte[] keystore,
                                byte[] inputDex, boolean wantMabar,
                                byte[] expectedDex, String label,
                                boolean includeMabarOverlay)
            throws Exception {
        Outcome outcome = patch(root, manifest, matchServer, keystore,
                inputDex, wantMabar, includeMabarOverlay);
        Map<String, byte[]> entries = outcome.entries;
        check(Arrays.equals(expectedDex, entries.get("classes3.dex")),
                label + ": dex hasil bukan aset baru");
        check(!entries.containsKey(
                        "assets/ff22patch-minimal-gm/old-only.js"),
                label + ": overlay lama masih tertinggal");
        if (wantMabar || expectedDex == NEW_COMBINED) {
            check(Arrays.equals(bytes("NEW-OVERLAY"),
                            entries.get("assets/ff22patch-minimal-gm/tcp/rooms.js")),
                    label + ": overlay baru tidak terpasang");
            check(entries.containsKey(
                            "assets/ff22patch-minimal-gm/new-only.js"),
                    label + ": berkas overlay baru hilang");
        }
        check(outcome.logs.toString().contains("update otomatis"),
                label + ": log update otomatis tidak ada: " + outcome.logs);
        check(outcome.result.matchServerPatchesAlreadyApplied
                        == MatchServerPatches.MABAR_PATCHES.length
                        || !wantMabar,
                label + ": patch byte lama tidak idempoten");
        System.out.println("PASS " + label);
    }

    private static Outcome patch(File root, byte[] manifest,
                                 byte[] matchServer, byte[] keystore,
                                 byte[] inputDex, boolean wantMabar,
                                 boolean includeMabarOverlay)
            throws Exception {
        final byte[] input = syntheticApk(manifest, matchServer, inputDex,
                includeMabarOverlay);
        final ByteArrayOutputStream output = new ByteArrayOutputStream();
        final List<String> logs = new ArrayList<String>();
        PatcherCore.PatchOptions options = new PatcherCore.PatchOptions();
        options.minimalGm = wantMabar;
        options.minimal = !wantMabar;
        options.registry = acceptingRegistry();
        PatcherCore.Result result = PatcherCore.patch(
                new PatcherCore.InputSupplier() {
                    public InputStream open() {
                        return new ByteArrayInputStream(input);
                    }
                },
                new PatcherCore.OutputSupplier() {
                    public OutputStream open() {
                        return output;
                    }
                },
                assets(keystore),
                new File(System.getProperty("java.io.tmpdir")),
                new PatcherCore.Listener() {
                    public void onProgress(int percent, String message) { }
                    public void onLog(String message) { logs.add(message); }
                },
                options);
        Outcome outcome = new Outcome();
        outcome.result = result;
        outcome.logs = logs;
        outcome.entries = readZip(output.toByteArray());
        return outcome;
    }

    private static byte[] syntheticApk(byte[] manifest, byte[] matchServer,
                                       byte[] classes3,
                                       boolean includeMabarOverlay)
            throws Exception {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        ZipOutputStream zip = new ZipOutputStream(bytes);
        put(zip, "AndroidManifest.xml", manifest);
        put(zip, "classes.dex", bytes("CLASSES"));
        put(zip, "classes2.dex", bytes("CLASSES2"));
        put(zip, "classes3.dex", classes3);
        put(zip, "assets/ff22server.bin", bytes("SERVER"));
        put(zip, "lib/arm64-v8a/libff22guard.so", bytes("GUARD"));
        put(zip, MatchServerPatches.ENTRY_NAME, matchServer);
        if (includeMabarOverlay) {
            put(zip, "assets/ff22patch-minimal-gm/tcp/rooms.js",
                    bytes("OLD-OVERLAY"));
            put(zip, "assets/ff22patch-minimal-gm/old-only.js",
                    bytes("OLD-ONLY"));
        }
        zip.close();
        return bytes.toByteArray();
    }

    private static void put(ZipOutputStream zip, String name, byte[] data)
            throws Exception {
        ZipEntry entry = new ZipEntry(name);
        entry.setMethod(ZipEntry.STORED);
        entry.setSize(data.length);
        entry.setCompressedSize(data.length);
        java.util.zip.CRC32 crc = new java.util.zip.CRC32();
        crc.update(data);
        entry.setCrc(crc.getValue());
        zip.putNextEntry(entry);
        zip.write(data);
        zip.closeEntry();
    }

    private static PatcherCore.PatchAssets assets(final byte[] keystore) {
        return new PatcherCore.PatchAssets() {
            public InputStream openClasses3Dex() {
                return new ByteArrayInputStream(bytes("FULL-DEX"));
            }
            public List<String> listOverlay() {
                return Arrays.asList("full.js");
            }
            public InputStream openOverlay(String relativeName) {
                return new ByteArrayInputStream(bytes("FULL"));
            }
            public InputStream openKeystore() {
                return new ByteArrayInputStream(keystore);
            }
            public InputStream openMinimalClasses3Dex() {
                return new ByteArrayInputStream(NEW_LOGIN);
            }
            public InputStream openMabarClasses3Dex() {
                return new ByteArrayInputStream(NEW_MABAR);
            }
            public InputStream openMinimalGmClasses3Dex() {
                return new ByteArrayInputStream(NEW_COMBINED);
            }
            public List<String> listMinimalGmOverlay() {
                return Arrays.asList("tcp/rooms.js", "new-only.js");
            }
            public InputStream openMinimalGmOverlay(String relativeName) {
                return new ByteArrayInputStream(bytes(
                        "tcp/rooms.js".equals(relativeName)
                                ? "NEW-OVERLAY" : "NEW-ONLY"));
            }
        };
    }

    private static ModuleRegistry acceptingRegistry() {
        ModuleRegistry registry = new ModuleRegistry();
        registry.register(new PatchModule() {
            public String id() { return "repatch-test"; }
            public String displayName() { return "repatch test"; }
            public int priority() { return 1; }
            public String executorId() {
                return Ff22Lan170Module.EXECUTOR_ID;
            }
            public String assetRoot() { return "patch"; }
            public ModuleMatch evaluate(ApkIdentity identity) {
                return new ModuleMatch(this).accept(1, "sintetis");
            }
        });
        return registry;
    }

    private static byte[] originalMatchServer() {
        int size = 0;
        for (MatchServerPatches.BytePatch patch
                : MatchServerPatches.MABAR_PATCHES) {
            size = Math.max(size,
                    (int) patch.fileOffset + patch.original.length);
        }
        byte[] data = new byte[size];
        for (MatchServerPatches.BytePatch patch
                : MatchServerPatches.MABAR_PATCHES) {
            System.arraycopy(patch.original, 0, data,
                    (int) patch.fileOffset, patch.original.length);
        }
        return data;
    }

    private static byte[] patchedMatchServer() {
        int size = 0;
        for (MatchServerPatches.BytePatch patch
                : MatchServerPatches.MABAR_PATCHES) {
            size = Math.max(size,
                    (int) patch.fileOffset + patch.patched.length);
        }
        byte[] data = new byte[size];
        for (MatchServerPatches.BytePatch patch
                : MatchServerPatches.MABAR_PATCHES) {
            System.arraycopy(patch.original, 0, data,
                    (int) patch.fileOffset, patch.original.length);
        }
        for (MatchServerPatches.BytePatch patch
                : MatchServerPatches.MABAR_PATCHES) {
            System.arraycopy(patch.patched, 0, data,
                    (int) patch.fileOffset, patch.patched.length);
        }
        return data;
    }

    private static Map<String, byte[]> readZip(byte[] data) throws Exception {
        Map<String, byte[]> entries = new HashMap<String, byte[]>();
        ZipInputStream zip = new ZipInputStream(
                new ByteArrayInputStream(data));
        ZipEntry entry;
        while ((entry = zip.getNextEntry()) != null) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = zip.read(buf)) >= 0) {
                if (n > 0) out.write(buf, 0, n);
            }
            check(!entries.containsKey(entry.getName()),
                    "entri duplikat " + entry.getName());
            entries.put(entry.getName(), out.toByteArray());
            zip.closeEntry();
        }
        zip.close();
        return entries;
    }

    private static byte[] readZipEntry(File apk, String wanted)
            throws Exception {
        ZipInputStream zip = new ZipInputStream(new FileInputStream(apk));
        ZipEntry entry;
        while ((entry = zip.getNextEntry()) != null) {
            if (wanted.equals(entry.getName())) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                while ((n = zip.read(buf)) >= 0) {
                    if (n > 0) out.write(buf, 0, n);
                }
                zip.close();
                return out.toByteArray();
            }
            zip.closeEntry();
        }
        zip.close();
        throw new IOException(wanted + " tidak ada di " + apk);
    }

    private static File findRoot() {
        File dir = new File(System.getProperty("user.dir"))
                .getAbsoluteFile();
        while (dir != null) {
            if (new File(dir, "classes3-mabar.dex").isFile()
                    && new File(dir, "app-src/AndroidManifest.xml")
                            .isFile()) {
                return dir;
            }
            dir = dir.getParentFile();
        }
        throw new IllegalStateException("root ff22lan-patcher tidak ketemu");
    }

    private static byte[] bytes(String value) {
        try {
            return value.getBytes("UTF-8");
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }

    private static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }

    private static final class Outcome {
        PatcherCore.Result result;
        List<String> logs;
        Map<String, byte[]> entries;
    }
}
