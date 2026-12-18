package id.hozinking.ff22lanpatcher.core.module;

/**
 * Modul pertama: FF22LAN Free Fire 1.70.0 arm64-v8a.
 *
 * Hash APK utuh yang dikenal diterima sebagai bukti kuat. APK hasil patch
 * ulang mempunyai hash utuh berbeda, jadi jalur kedua memeriksa package,
 * versi, entri wajib, hash entri yang tidak diubah patch, dan fakta byte
 * libmatchserver.so yang diverifikasi PatcherCore. Salah satu gagal =
 * modul menolak; tidak ada tebakan versi.
 */
public final class Ff22Lan170Module implements PatchModule {
    public static final String ID = "ff22lan-1.70.0-arm64";
    public static final String EXECUTOR_ID = "ff22lan-v1";
    public static final String PACKAGE_NAME = "com.smokeydev.ff22lan";
    public static final String VERSION_NAME = "1.70.0";
    public static final long VERSION_CODE = 2019114971L;
    public static final String KNOWN_APK_SHA256 =
            "db3f4498494c8e2b48eb4481a23fa1335f682848b4020dc879ee61ba35d02c02";

    private static final String[] REQUIRED_ENTRIES = new String[]{
            "AndroidManifest.xml",
            "classes.dex",
            "classes2.dex",
            "classes3.dex",
            "assets/obb.bin",
            "assets/ff22server.bin",
            "lib/arm64-v8a/libmatchserver.so",
            "lib/arm64-v8a/libil2cpp.so",
            "lib/arm64-v8a/libff22guard.so"
    };

    /** Entri yang tidak diubah patch; hashnya wajib sama persis. */
    private static final String[][] UNCHANGED_ENTRY_SHA256 = new String[][]{
            {"AndroidManifest.xml",
                    "3b8a2b4a422f942b96e304597a27c306a477d0d98d501a75abdd5a72b09ca254"},
            {"classes.dex",
                    "c9baca37a0836349c8871d809b9b40cd358a182e5cc9bf3825b1f99e2f6cf9a7"},
            {"classes2.dex",
                    "9a74f7a6b0d0e0eaf00642ac437bc46c5bf810306afa7fb37ff6e451c36fc9cf"},
            {"assets/ff22server.bin",
                    "6382f6749b0735b559dd41439456dd2d8a0e4963308fec8b1a7325f74e8554cd"},
            {"lib/arm64-v8a/libff22guard.so",
                    "d8be86c28b078c1ef5f8c3d485cdaa55002e9c6ee5a733d70f5d0a9aff44947d"}
    };

    public String id() {
        return ID;
    }

    public String displayName() {
        return "FF22LAN 1.70.0 arm64-v8a";
    }

    public int priority() {
        return 100;
    }

    public String executorId() {
        return EXECUTOR_ID;
    }

    public String assetRoot() {
        // Akar lama dipertahankan agar payload CS/server yang sedang
        // diperbaiki tidak berpindah. Modul baru memakai modules/<id>.
        return "patch";
    }

    public ModuleMatch evaluate(ApkIdentity identity) {
        ModuleMatch match = new ModuleMatch(this);
        if (identity == null) {
            return match.reject("identitas APK kosong");
        }
        if (!PACKAGE_NAME.equals(identity.packageName)) {
            match.reject("package " + identity.packageName
                    + " bukan " + PACKAGE_NAME);
        } else {
            match.accept(100, "package cocok");
        }
        if (!VERSION_NAME.equals(identity.versionName)) {
            match.reject("versionName " + identity.versionName
                    + " bukan " + VERSION_NAME);
        } else {
            match.accept(50, "versionName cocok");
        }
        if (identity.versionCode != VERSION_CODE) {
            match.reject("versionCode " + identity.versionCode
                    + " bukan " + VERSION_CODE);
        } else {
            match.accept(50, "versionCode cocok");
        }
        for (String entry : REQUIRED_ENTRIES) {
            if (!identity.hasEntry(entry)) {
                match.reject("entri wajib hilang: " + entry);
            }
        }
        if (match.rejections.isEmpty()) {
            match.accept(50, "struktur entri wajib lengkap");
        }
        for (String[] expected : UNCHANGED_ENTRY_SHA256) {
            String actual = identity.entrySha256(expected[0]);
            if (!expected[1].equals(actual)) {
                match.reject("hash entri berubah: " + expected[0]);
            }
        }
        if (match.rejections.isEmpty()) {
            match.accept(100, "hash entri inti cocok");
        }
        if (!"verified".equals(identity.fact("libmatchserver.patchBytes"))) {
            match.reject("byte libmatchserver.so belum terverifikasi untuk modul ini");
        } else {
            match.accept(100, "byte libmatchserver.so cocok/sudah terpatch");
        }
        if (KNOWN_APK_SHA256.equals(identity.apkSha256)) {
            match.accept(100, "hash APK utuh dikenal");
        } else if (match.rejections.isEmpty()) {
            // Boleh untuk APK hasil patch ulang / tanda tangan berbeda,
            // asal semua bukti struktural di atas lolos.
            match.accept(10, "hash APK utuh berbeda tetapi struktur terverifikasi");
        }
        return match;
    }
}
