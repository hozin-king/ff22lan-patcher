import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import id.hozinking.ff22lanpatcher.core.module.ApkIdentity;
import id.hozinking.ff22lanpatcher.core.module.AxmlIdentityParser;
import id.hozinking.ff22lanpatcher.core.module.Ff22Lan170Module;
import id.hozinking.ff22lanpatcher.core.module.ModuleMatch;
import id.hozinking.ff22lanpatcher.core.module.ModuleRegistry;
import id.hozinking.ff22lanpatcher.core.module.PatchModule;

/** Uji registry modular: cocok, tolak aman, ambigu, dan AXML nyata opsional. */
public class ModuleRegistryTest {
    public static void main(String[] args) throws Exception {
        ModuleRegistry registry = ModuleRegistry.builtIns();

        ModuleMatch exact = registry.select(validIdentity());
        assertEquals(Ff22Lan170Module.ID, exact.module.id(), "modul exact");

        ApkIdentity repatched = validIdentity();
        repatched.apkSha256 = "0000000000000000000000000000000000000000000000000000000000000000";
        registry.select(repatched);

        expectReject(registry, mutate(new Mutator() {
            public void apply(ApkIdentity id) { id.packageName = "com.dts.freefireth"; }
        }), "package asli tanpa modul");
        expectReject(registry, mutate(new Mutator() {
            public void apply(ApkIdentity id) { id.versionName = "1.71.0"; }
        }), "versi lebih tinggi belum ada modul");
        expectReject(registry, mutate(new Mutator() {
            public void apply(ApkIdentity id) { id.versionCode++; }
        }), "versionCode beda");
        expectReject(registry, mutate(new Mutator() {
            public void apply(ApkIdentity id) { id.entries.remove("assets/ff22server.bin"); }
        }), "struktur kurang");
        expectReject(registry, mutate(new Mutator() {
            public void apply(ApkIdentity id) {
                id.entrySha256.put("classes.dex", "00");
            }
        }), "hash entri inti beda");
        expectReject(registry, mutate(new Mutator() {
            public void apply(ApkIdentity id) { id.facts.clear(); }
        }), "byte lib belum terverifikasi");
        expectReject(registry, mutate(new Mutator() {
            public void apply(ApkIdentity id) { id.duplicateEntries.add("classes.dex"); }
        }), "entri duplikat");

        ModuleRegistry ambiguous = new ModuleRegistry();
        ambiguous.register(new Ff22Lan170Module());
        ambiguous.register(new PatchModule() {
            public String id() { return "ff22lan-copy"; }
            public String displayName() { return "copy"; }
            public int priority() { return 100; }
            public String executorId() { return Ff22Lan170Module.EXECUTOR_ID; }
            public String assetRoot() { return "patch"; }
            public ModuleMatch evaluate(ApkIdentity identity) {
                return new Ff22Lan170Module().evaluate(identity);
            }
        });
        try {
            ambiguous.select(validIdentity());
            throw new AssertionError("ambigu harus ditolak");
        } catch (IOException expected) {
            assertContains(expected.getMessage(), "ambigu", "pesan ambigu");
        }

        if (args.length > 0) {
            ApkIdentity real = readManifestIdentity(new File(args[0]));
            assertEquals(Ff22Lan170Module.PACKAGE_NAME, real.packageName, "package AXML");
            assertEquals(Ff22Lan170Module.VERSION_NAME, real.versionName, "versionName AXML");
            if (real.versionCode != Ff22Lan170Module.VERSION_CODE) {
                throw new AssertionError("versionCode AXML=" + real.versionCode);
            }
            System.out.println("AXML nyata OK: " + real.summary());
        }
        System.out.println("ModuleRegistryTest: ALL PASS");
    }

    private interface Mutator {
        void apply(ApkIdentity identity);
    }

    private static ApkIdentity mutate(Mutator mutator) {
        ApkIdentity identity = validIdentity();
        mutator.apply(identity);
        return identity;
    }

    private static void expectReject(ModuleRegistry registry, ApkIdentity identity,
                                     String label) throws Exception {
        try {
            registry.select(identity);
        } catch (IOException expected) {
            System.out.println("tolak OK: " + label + " -> " + expected.getMessage());
            return;
        }
        throw new AssertionError("harusnya ditolak: " + label);
    }

    private static ApkIdentity validIdentity() {
        ApkIdentity id = new ApkIdentity();
        id.packageName = Ff22Lan170Module.PACKAGE_NAME;
        id.versionName = Ff22Lan170Module.VERSION_NAME;
        id.versionCode = Ff22Lan170Module.VERSION_CODE;
        id.apkSha256 = Ff22Lan170Module.KNOWN_APK_SHA256;
        id.entryCount = 738;
        String[] entries = new String[]{
                "AndroidManifest.xml", "classes.dex", "classes2.dex", "classes3.dex",
                "assets/obb.bin", "assets/ff22server.bin",
                "lib/arm64-v8a/libmatchserver.so", "lib/arm64-v8a/libil2cpp.so",
                "lib/arm64-v8a/libff22guard.so"
        };
        for (String entry : entries) id.entries.add(entry);
        id.entrySha256.put("AndroidManifest.xml",
                "3b8a2b4a422f942b96e304597a27c306a477d0d98d501a75abdd5a72b09ca254");
        id.entrySha256.put("classes.dex",
                "c9baca37a0836349c8871d809b9b40cd358a182e5cc9bf3825b1f99e2f6cf9a7");
        id.entrySha256.put("classes2.dex",
                "9a74f7a6b0d0e0eaf00642ac437bc46c5bf810306afa7fb37ff6e451c36fc9cf");
        id.entrySha256.put("assets/ff22server.bin",
                "6382f6749b0735b559dd41439456dd2d8a0e4963308fec8b1a7325f74e8554cd");
        id.entrySha256.put("lib/arm64-v8a/libff22guard.so",
                "d8be86c28b078c1ef5f8c3d485cdaa55002e9c6ee5a733d70f5d0a9aff44947d");
        id.facts.put("libmatchserver.patchBytes", "verified");
        return id;
    }

    private static ApkIdentity readManifestIdentity(File apk) throws Exception {
        ZipInputStream zis = new ZipInputStream(new FileInputStream(apk));
        try {
            ZipEntry entry;
            byte[] buf = new byte[8192];
            while ((entry = zis.getNextEntry()) != null) {
                if (!"AndroidManifest.xml".equals(entry.getName())) continue;
                java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
                int n;
                while ((n = zis.read(buf)) >= 0) out.write(buf, 0, n);
                ApkIdentity identity = new ApkIdentity();
                AxmlIdentityParser.parseInto(out.toByteArray(), identity);
                return identity;
            }
        } finally {
            zis.close();
        }
        throw new IOException("AndroidManifest.xml tidak ditemukan");
    }

    private static void assertEquals(String expected, String actual, String label) {
        if (expected == null ? actual != null : !expected.equals(actual)) {
            throw new AssertionError(label + ": expected=" + expected + " actual=" + actual);
        }
    }

    private static void assertContains(String text, String needle, String label) {
        if (text == null || text.indexOf(needle) < 0) {
            throw new AssertionError(label + ": " + text);
        }
    }
}
