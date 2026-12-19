package id.hozinking.ff22lanpatcher.core;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLConnection;
import java.nio.charset.Charset;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipOutputStream;

/**
 * Server lengkap FF22LAN tidak tertanam di APK patcher (patcher tetap
 * kecil). Paketnya aset rilis GitHub terpisah; patcher mengunduhnya
 * SEKALI, memverifikasi, lalu menyimpannya sebagai cache di folder
 * berkas aplikasi. Patch berikutnya memakai cache tanpa unduh.
 *
 * Identitas versi server = SHA-256 manifest di dalam zip
 * ({@code .ff22server-full-manifest.txt}: daftar path|ukuran|sha256
 * semua berkas), BUKAN hash byte zip-nya. Dengan begitu cache lama
 * bisa diperbarui dengan paket DELTA kecil (hanya berkas overlay yang
 * berubah, biasanya puluhan KB) tanpa mengunduh ulang 15 MB:
 *
 * <ol>
 *   <li>Cache manifest == target dan semua berkas terverifikasi
 *       &rarr; pakai cache, nol unduhan.</li>
 *   <li>Cache manifest == basis dan ada delta &rarr; unduh delta kecil
 *       saja, terapkan ke salinan cache secara atomik (tulis berkas
 *       sementara, verifikasi hash tiap berkas + manifest hasil ==
 *       target, baru tukar). Cache lama tidak disentuh sebelum hasil
 *       terbukti benar.</li>
 *   <li>Tidak ada cache valid &rarr; unduh paket full sekali (lalu
 *       delta bila full masih basis lama).</li>
 * </ol>
 *
 * Keputusan bila delta gagal (unduhan rusak/hash beda/basis tidak
 * cocok): cache lama yang masih valid DIPAKAI dengan peringatan log
 * yang jelas, dan delta dicoba lagi pada Patch berikutnya — kecuali
 * {@link #DELTA_REQUIRED} true, artinya server lama tidak kompatibel
 * dengan patcher ini; maka cache lama TIDAK dipakai: dicoba unduh
 * full target bila paket full memang generasi target, selain itu
 * Patch berhenti dengan pesan jelas. Cache lama tidak pernah dihapus
 * sebelum penggantinya terbukti valid.
 *
 * Rilis server baru: jalankan {@code tools/build-server-delta.py}
 * (menghasilkan ff22server-delta.zip + blok konstanta siap tempel),
 * terbitkan delta sebagai tag {@code delta-vN}, tempel konstanta di
 * bawah. Paket full hanya perlu diterbitkan ulang bila basis berubah
 * besar (mis. node_modules) atau delta sudah tidak kecil lagi.
 */
public final class ServerPackage {

    public static final String FILE_NAME = "ff22server-full.zip";
    public static final String DELTA_FILE_NAME = "ff22server-delta.zip";
    static final String MANIFEST_NAME = ".ff22server-full-manifest.txt";
    static final String DELTA_MANIFEST_NAME = ".ff22server-delta-manifest.txt";

    // --- Paket full (unduhan pertama / penyelamat) -------------------
    public static final String DOWNLOAD_URL =
            "https://github.com/hozin-king/ff22lan-patcher/releases/download/"
                    + "server-v3/ff22server-full.zip";
    public static final long EXPECTED_SIZE = 15171042L;
    public static final String EXPECTED_SHA256 =
            "ac9a10a5b671722cefcc2f6ee25dcde84ea2220009552254ccfe4964536be645";
    /** SHA-256 manifest di dalam paket full di atas. */
    public static final String FULL_MANIFEST_SHA256 =
            "42c673dc8bc98d672dbf7ecb3eecd86e97ab2ca13090b0ed95de57d8db0aa2c8";

    // --- Generasi server yang diminta patcher ini --------------------
    /** Manifest cache lama yang delta di bawah bisa diterapkan padanya. */
    public static final String BASE_MANIFEST_SHA256 =
            "42c673dc8bc98d672dbf7ecb3eecd86e97ab2ca13090b0ed95de57d8db0aa2c8";
    /** Generasi cache sesudah delta-v1; delta kumulatif juga berlaku padanya. */
    public static final String ALT_BASE_MANIFEST_SHA256 =
            "ee70f27e72d8db4f08ec0a921d6662fb753cd5211ef2a983149fe5f5aa5fae79";
    /** Generasi cache sesudah delta-v2; delta kumulatif juga berlaku padanya. */
    public static final String ALT2_BASE_MANIFEST_SHA256 =
            "71e7ceacd1c5ac483b119e58a3900514e072bd6d449fcb1e56fbb5f206a1b042";
    /** Generasi cache sesudah delta-v3; delta kumulatif juga berlaku padanya. */
    public static final String ALT3_BASE_MANIFEST_SHA256 =
            "83c07aa62f8951acddc4d3e483d17a566d00e4bc01a32067c97f19c7c58bf948";
    /** Generasi cache sesudah delta-v4; delta kumulatif juga berlaku padanya. */
    public static final String ALT4_BASE_MANIFEST_SHA256 =
            "162411779e75b8443ebe12c682aa08b656ca233999f19f89c969a374a342cbcb";
    /** Generasi cache sesudah delta-v5; delta kumulatif juga berlaku padanya. */
    public static final String ALT5_BASE_MANIFEST_SHA256 =
            "c40a128ed41e5dba47a6430498a26d07cf7f1b64a0ab2040caa3a0ad6fc2d31c";
    /** Generasi cache sesudah delta-v6; delta kumulatif juga berlaku padanya. */
    public static final String ALT6_BASE_MANIFEST_SHA256 =
            "987e0f365cae8b91c3788fc328ba1fb1b4448c9e9c0940971a445e5a012af41f";
    /** Generasi cache sesudah delta-v7; delta kumulatif juga berlaku padanya. */
    public static final String ALT7_BASE_MANIFEST_SHA256 =
            "991153f2b04b16b6584102f5e22d716addc4172cf8231730321e729d7b925f8a";
    /** Generasi cache sesudah delta-v8; delta kumulatif juga berlaku padanya. */
    public static final String ALT8_BASE_MANIFEST_SHA256 =
            "eae4d1a969ad36e41053cb1b2a6e68b625b4b299448cba3d16a9e7345ce9d53d";
    /** Generasi cache sesudah delta-v9; delta kumulatif juga berlaku padanya. */
    public static final String ALT9_BASE_MANIFEST_SHA256 =
            "e7dddd675d268ff1df45f8b6b8d1d2b6022dbed3d6309284f666eddb8645a0ce";
    /** Generasi cache sesudah delta-v10; delta kumulatif juga berlaku padanya. */
    public static final String ALT10_BASE_MANIFEST_SHA256 =
            "865806e8b88ccb32ef7fd11a37964d4a105f7fb61c8f4cce99c276ce7efb34de";
    /** Generasi cache sesudah delta-v11; delta kumulatif juga berlaku padanya. */
    public static final String ALT11_BASE_MANIFEST_SHA256 =
            "d831e92d42976b4a3d8c937b82dfdf53171d05790a43c933030df74e13330f2d";
    /** Generasi cache sesudah delta-v12; delta kumulatif juga berlaku padanya. */
    public static final String ALT12_BASE_MANIFEST_SHA256 =
            "ba432323c3d804ba06af3a312e32413a4290264087e27e4a82fe2d7790b0d12f";
    /** Generasi cache sesudah delta-v13; delta kumulatif juga berlaku padanya. */
    public static final String ALT13_BASE_MANIFEST_SHA256 =
            "4f886719a645945d7203a0b1a1ec1cb50c2d0cf9d5ad574f0f36aa293aa6d35f";
    /** Generasi cache sesudah delta-v15; delta kumulatif juga berlaku padanya. */
    public static final String ALT14_BASE_MANIFEST_SHA256 =
            "0db2be618d16f6bfc722ec62bf1a4b183493eb864a8463fd824a6003fdb7d270";
    /** Generasi cache sesudah delta-v15; delta kumulatif juga berlaku padanya. */
    public static final String ALT15_BASE_MANIFEST_SHA256 =
            "660752f25dd59549c32a6b408ec0edd89162a858145f9db720705c9a186bae25";
    /** Generasi cache sesudah delta-v16; delta kumulatif juga berlaku padanya. */
    public static final String ALT16_BASE_MANIFEST_SHA256 =
            "da77e99f376c3d2246aeaa6e69fd60b0102bb6a9bdca58353f41f62f5dd6c89b";
    /** Generasi cache sesudah delta-v17; delta kumulatif juga berlaku padanya. */
    public static final String ALT17_BASE_MANIFEST_SHA256 =
            "fa2f2fe8a66637d49d947330c5a8db6ab092ec7c23ce88e89b6aa19c2f23639b";
    /** Generasi cache sesudah delta-v18; delta kumulatif juga berlaku padanya. */
    public static final String ALT18_BASE_MANIFEST_SHA256 =
            "d4075fabd06f826c7723a067b0dfa71fdb1d0dfade98a558c77341b6ea8b5614";
    /** Generasi cache sesudah delta-v20; delta kumulatif juga berlaku padanya. */
    public static final String ALT19_BASE_MANIFEST_SHA256 =
            "ab0efeecbefefb0fec7e915ebe2002151ff22caf79c8fa2e7dba847dfb4b0a69";
    /** Generasi cache sesudah delta-v20; delta kumulatif juga berlaku padanya. */
    public static final String ALT20_BASE_MANIFEST_SHA256 =
            "f1d6fe520162351e39ef277894915a058aa8e72ae9f8632eaa7f99860f3373bc";
    /** Generasi cache sesudah delta-v21; delta kumulatif juga berlaku padanya. */
    public static final String ALT21_BASE_MANIFEST_SHA256 =
            "c11482b70f4493dab2a577c8f942ce4aca38c2b8e18df5d531e4b504ed00c8db";
    /** Generasi cache sesudah delta-v22; delta kumulatif juga berlaku padanya. */
    public static final String ALT22_BASE_MANIFEST_SHA256 =
            "bd0fa3b98fa4f22326196ac61d6b7a10716366cc15a6631ef4a5aaf5e7987174";
    /** Generasi cache sesudah delta-v23; delta kumulatif juga berlaku padanya. */
    public static final String ALT23_BASE_MANIFEST_SHA256 =
            "d29a9922234ffe8c18bc76285de3d0429c6f48d48072fc60cf2257daa18b7183";
    /** Generasi cache sesudah delta-v24; delta kumulatif juga berlaku padanya. */
    public static final String ALT24_BASE_MANIFEST_SHA256 =
            "7a062de95bd129b87950b0ff537f16a304490bffc6ac773db1d84918667a20ea";
    /** Generasi cache sesudah delta-v25; delta kumulatif juga berlaku padanya. */
    public static final String ALT25_BASE_MANIFEST_SHA256 =
            "61f4abcc6e747c6bce03972b328490e224f32d455961ec2b0942f68062a3a749";
    /** Manifest hasil akhir yang harus dipakai patch. */
    public static final String TARGET_MANIFEST_SHA256 =
            "61f4abcc6e747c6bce03972b328490e224f32d455961ec2b0942f68062a3a749";

    // --- Paket delta kecil (tag delta-v20, kumulatif dari basis server-v3) --
    // Diisi dari keluaran tools/build-server-delta.py --delta-tag delta-v20
    // --also-base <target delta-v1..v18> (64 berkas berubah, 17 baru dari
    // basis full; terbitkan delta-v20 SEBELUM patcher v2.45.0).
    public static final String DELTA_DOWNLOAD_URL =
            "https://github.com/hozin-king/ff22lan-patcher/releases/download/"
                    + "delta-v26/ff22server-delta.zip";
    public static final long DELTA_EXPECTED_SIZE = 504148L;
    public static final String DELTA_EXPECTED_SHA256 =
            "4942ec484553f5d1e8420399ab87324d0d7b1c57ff63eb59a687c51184aa7b55";
    /**
     * True hanya bila server generasi basis tidak kompatibel dengan
     * patcher ini (mis. protokol berubah): delta gagal = Patch berhenti
     * / unduh full target, cache lama tidak dipakai diam-diam.
     */
    public static final boolean DELTA_REQUIRED = false;

    private static final Charset UTF8 = Charset.forName("UTF-8");
    /** Waktu tetap entri zip hasil delta (deterministik, bukan jam HP). */
    private static final long FIXED_ENTRY_TIME = 1766016000000L; // 2026-12-18 UTC

    private ServerPackage() {
    }

    public interface Listener {
        void onProgress(int percent, String message);

        void onLog(String message);
    }

    /** Konfigurasi generasi server; dipisah agar bisa diuji di desktop. */
    static final class Config {
        String fullUrl;
        long fullSize;
        String fullSha256;
        String fullManifestSha256;
        String baseManifestSha256;
        String[] altBaseManifestSha256;
        String targetManifestSha256;
        String deltaUrl;
        long deltaSize;
        String deltaSha256;
        boolean deltaRequired;

        boolean hasDelta() {
            return deltaUrl != null && deltaUrl.length() > 0;
        }
    }

    static Config defaultConfig() {
        Config c = new Config();
        c.fullUrl = DOWNLOAD_URL;
        c.fullSize = EXPECTED_SIZE;
        c.fullSha256 = EXPECTED_SHA256;
        c.fullManifestSha256 = FULL_MANIFEST_SHA256;
        c.baseManifestSha256 = BASE_MANIFEST_SHA256;
        c.altBaseManifestSha256 = new String[] {
                ALT_BASE_MANIFEST_SHA256, ALT2_BASE_MANIFEST_SHA256, ALT3_BASE_MANIFEST_SHA256,
                ALT4_BASE_MANIFEST_SHA256, ALT5_BASE_MANIFEST_SHA256,
                ALT6_BASE_MANIFEST_SHA256, ALT7_BASE_MANIFEST_SHA256, ALT8_BASE_MANIFEST_SHA256,
                ALT9_BASE_MANIFEST_SHA256, ALT10_BASE_MANIFEST_SHA256,
                ALT11_BASE_MANIFEST_SHA256,
                ALT12_BASE_MANIFEST_SHA256,
                ALT13_BASE_MANIFEST_SHA256,
                ALT14_BASE_MANIFEST_SHA256,
                ALT15_BASE_MANIFEST_SHA256,
                ALT16_BASE_MANIFEST_SHA256,
                ALT17_BASE_MANIFEST_SHA256,
                ALT18_BASE_MANIFEST_SHA256, ALT19_BASE_MANIFEST_SHA256,
                ALT20_BASE_MANIFEST_SHA256, ALT21_BASE_MANIFEST_SHA256,
                ALT22_BASE_MANIFEST_SHA256, ALT23_BASE_MANIFEST_SHA256,
                ALT24_BASE_MANIFEST_SHA256,
                ALT25_BASE_MANIFEST_SHA256 };
        c.targetManifestSha256 = TARGET_MANIFEST_SHA256;
        c.deltaUrl = DELTA_DOWNLOAD_URL;
        c.deltaSize = DELTA_EXPECTED_SIZE;
        c.deltaSha256 = DELTA_EXPECTED_SHA256;
        c.deltaRequired = DELTA_REQUIRED;
        return c;
    }

    /**
     * Pastikan paket server lengkap generasi target tersedia dan
     * terverifikasi di {@code cacheDir}. Mengembalikan berkas cache
     * siap pakai (mungkin generasi basis bila delta gagal dan tidak
     * wajib — selalu dengan peringatan log).
     */
    public static File ensureCached(File cacheDir, Listener listener)
            throws IOException {
        return ensureCached(cacheDir, defaultConfig(), listener);
    }

    static File ensureCached(File cacheDir, Config cfg, Listener listener)
            throws IOException {
        if (!cfg.hasDelta()
                && !cfg.targetManifestSha256.equals(cfg.fullManifestSha256)) {
            throw new IOException("Konfigurasi server patcher tidak konsisten "
                    + "(target tanpa delta). Perbarui aplikasi patcher.");
        }
        if (!cacheDir.isDirectory() && !cacheDir.mkdirs()) {
            throw new IOException("Folder cache server tidak bisa dibuat: "
                    + cacheDir);
        }
        File cached = new File(cacheDir, FILE_NAME);
        ManifestInfo info = identify(cached);
        if (info != null
                && cfg.targetManifestSha256.equals(info.manifestSha256)) {
            if (verifyEntries(cached, info) == null) {
                log(listener, "Server lengkap sudah ada di cache dan "
                        + "terverifikasi, tidak unduh lagi.");
                return cached;
            }
            log(listener, "Cache server lengkap rusak (isi tidak cocok "
                    + "manifest), unduh ulang paket full.");
        } else if (info != null && cfg.hasDelta()
                && isDeltaBase(cfg, info.manifestSha256)) {
            // Isi cache basis diverifikasi saat delta diterapkan
            // (hash tiap berkas); verifikasi terpisah hanya bila delta
            // gagal dan cache lama mau dipakai sebagai cadangan.
            return applyDeltaOrFallback(cacheDir, cached, info, cfg, listener);
        } else if (info != null) {
            log(listener, "Cache server generasi lama/tidak dikenal, "
                    + "unduh paket full sekali.");
        } else if (cached.isFile()) {
            // Jangan hapus dulu: pengganti harus terbukti valid dulu.
            log(listener, "Cache server lengkap rusak/tidak terbaca, "
                    + "unduh ulang paket full.");
        }
        return downloadFullThenDelta(cacheDir, cached, cfg, listener);
    }

    /**
     * Unduh full, pasang atomik, lalu delta bila full masih basis.
     * Bila unduhan/verifikasi gagal, cache lama (bila ada) tidak
     * disentuh dan pesan menyebut penyebabnya.
     */
    private static boolean isDeltaBase(Config cfg, String manifestSha256) {
        if (cfg.baseManifestSha256.equals(manifestSha256)) return true;
        if (cfg.altBaseManifestSha256 != null) {
            for (String alt : cfg.altBaseManifestSha256) {
                if (alt != null && alt.equals(manifestSha256)) return true;
            }
        }
        return false;
    }

    private static File downloadFullThenDelta(File cacheDir, File cached,
            Config cfg, Listener listener) throws IOException {
        File part = new File(cacheDir, FILE_NAME + ".part");
        try {
            download(cfg.fullUrl, part, cfg.fullSize,
                    "server lengkap", listener);
        } catch (IOException e) {
            deleteQuietly(part);
            throw new IOException("Gagal mengunduh server lengkap dari GitHub ("
                    + e.getMessage() + "). Patch butuh paket ini sekali saja; "
                    + "nyalakan internet lalu tekan Patch lagi. "
                    + "Hasil lama tidak ditimpa.", e);
        }
        if (!isValid(part, cfg.fullSize, cfg.fullSha256)) {
            deleteQuietly(part);
            throw new IOException("Unduhan server lengkap tidak cocok "
                    + "(ukuran/hash berbeda), dibuang. Coba Patch lagi; "
                    + "bila tetap gagal, paket di GitHub perlu diperbarui.");
        }
        ManifestInfo info = identify(part);
        if (info == null
                || !cfg.fullManifestSha256.equals(info.manifestSha256)
                || verifyEntries(part, info) != null) {
            deleteQuietly(part);
            throw new IOException("Paket server lengkap terunduh tetapi isinya "
                    + "tidak cocok dengan manifest yang diharapkan, dibuang. "
                    + "Coba Patch lagi; bila tetap gagal, paket di GitHub "
                    + "perlu diperbarui.");
        }
        installAtomically(part, cached);
        log(listener, "Server lengkap terunduh dan terverifikasi (SHA-256 cocok).");
        if (cfg.hasDelta()
                && cfg.baseManifestSha256.equals(info.manifestSha256)
                && !cfg.targetManifestSha256.equals(info.manifestSha256)) {
            return applyDeltaOrFallback(cacheDir, cached, info, cfg, listener);
        }
        return cached;
    }

    /**
     * Cache basis valid ada: unduh + terapkan delta kecil. Gagal dan
     * tidak wajib &rarr; pakai cache lama + peringatan. Gagal dan wajib
     * &rarr; unduh full target bila tersedia, selain itu berhenti jelas.
     */
    private static File applyDeltaOrFallback(File cacheDir, File cached,
            ManifestInfo baseInfo, Config cfg, Listener listener)
            throws IOException {
        File deltaPart = new File(cacheDir, DELTA_FILE_NAME + ".part");
        try {
            download(cfg.deltaUrl, deltaPart, cfg.deltaSize,
                    "update server kecil", listener);
            if (!isValid(deltaPart, cfg.deltaSize, cfg.deltaSha256)) {
                throw new IOException("ukuran/hash delta berbeda");
            }
            File updated = applyDelta(cacheDir, cached, baseInfo, deltaPart,
                    cfg, listener);
            installAtomically(updated, cached);
            log(listener, "Update server kecil diterapkan dan terverifikasi; "
                    + "cache server sekarang generasi terbaru.");
            return cached;
        } catch (IOException e) {
            if (!cfg.deltaRequired) {
                if (verifyEntries(cached, baseInfo) != null) {
                    log(listener, "Update server kecil gagal (" + e.getMessage()
                            + ") dan cache lama ternyata rusak; mengunduh "
                            + "paket full sekali.");
                    return downloadFullThenDelta(cacheDir, cached, cfg, listener);
                }
                log(listener, "PERINGATAN: update server kecil gagal ("
                        + e.getMessage() + "). Server lama di cache yang masih "
                        + "valid tetap dipakai untuk Patch ini; update dicoba "
                        + "lagi pada Patch berikutnya. Tidak unduh 15 MB.");
                return cached;
            }
            if (cfg.targetManifestSha256.equals(cfg.fullManifestSha256)) {
                log(listener, "Update server kecil gagal (" + e.getMessage()
                        + ") padahal wajib untuk kompatibilitas; mengunduh "
                        + "paket full generasi terbaru sebagai penyelamat.");
                return downloadFullThenDelta(cacheDir, cached, cfg, listener);
            }
            throw new IOException("Update server kecil wajib untuk "
                    + "kompatibilitas patcher ini tetapi gagal ("
                    + e.getMessage() + "). Server lama di cache TIDAK dipakai "
                    + "karena tidak kompatibel dan tidak dihapus. Nyalakan "
                    + "internet lalu tekan Patch lagi.", e);
        } finally {
            deleteQuietly(deltaPart);
        }
    }

    /**
     * Terapkan delta ke salinan cache; mengembalikan berkas sementara
     * hasil yang sudah terverifikasi penuh (belum dipasang). Cache
     * asli tidak disentuh di sini.
     */
    static File applyDelta(File cacheDir, File cached, ManifestInfo baseInfo,
            File deltaFile, Config cfg, Listener listener) throws IOException {
        DeltaManifest delta = readDeltaManifest(deltaFile);
        if (!delta.baseManifestSha256.contains(baseInfo.manifestSha256)) {
            throw new IOException("delta dibuat untuk basis server lain");
        }
        if (!cfg.targetManifestSha256.equals(delta.targetManifestSha256)) {
            throw new IOException("target delta tidak cocok dengan patcher ini");
        }
        // Rekonstruksi manifest target dari manifest basis + delta.
        TreeMap<String, ManifestEntry> target =
                new TreeMap<String, ManifestEntry>(baseInfo.entries);
        for (String path : delta.deletes) {
            // Berkas bisa tidak ada di generasi basis ini tetapi ada di
            // generasi lain yang delta kumulatif yang sama layani (mis.
            // berkas overlay baru di delta lama yang kini di-revert).
            // Menghapus yang tidak ada = tidak ada yang berubah; aman
            // karena manifest hasil tetap diverifikasi == target di bawah.
            target.remove(path);
        }
        target.putAll(delta.changes);
        byte[] targetManifest = buildManifest(target);
        if (!cfg.targetManifestSha256.equals(sha256Hex(targetManifest))) {
            throw new IOException("manifest hasil delta tidak cocok dengan target");
        }

        ZipFile deltaZip = new ZipFile(deltaFile);
        ZipFile baseZip = new ZipFile(cached);
        File tmp = new File(cacheDir, FILE_NAME + ".delta-tmp");
        try {
            // Entri delta harus persis manifest delta + berkas berubah.
            Set<String> deltaNames = entryNames(deltaZip);
            Set<String> expectedNames =
                    new HashSet<String>(delta.changes.keySet());
            expectedNames.add(DELTA_MANIFEST_NAME);
            if (!deltaNames.equals(expectedNames)) {
                throw new IOException("isi paket delta tidak sesuai manifestnya");
            }
            OutputStream fileOut = new BufferedOutputStream(
                    new FileOutputStream(tmp));
            ZipOutputStream zipOut = new ZipOutputStream(fileOut);
            zipOut.setLevel(6);
            try {
                writeEntry(zipOut, MANIFEST_NAME, targetManifest);
                int total = target.size();
                int done = 0;
                int lastPercent = -1;
                byte[] buf = new byte[65536];
                for (Map.Entry<String, ManifestEntry> e : target.entrySet()) {
                    String path = e.getKey();
                    ZipFile source = delta.changes.containsKey(path)
                            ? deltaZip : baseZip;
                    ZipEntry srcEntry = source.getEntry(path);
                    if (srcEntry == null) {
                        throw new IOException("berkas hilang saat delta: " + path);
                    }
                    InputStream in = new BufferedInputStream(
                            source.getInputStream(srcEntry));
                    try {
                        ZipEntry outEntry = new ZipEntry(path);
                        outEntry.setTime(FIXED_ENTRY_TIME);
                        zipOut.putNextEntry(outEntry);
                        MessageDigest md = newSha256();
                        long size = 0;
                        int n;
                        while ((n = in.read(buf)) > 0) {
                            zipOut.write(buf, 0, n);
                            md.update(buf, 0, n);
                            size += n;
                        }
                        zipOut.closeEntry();
                        if (size != e.getValue().size
                                || !e.getValue().sha256.equals(hex(md.digest()))) {
                            throw new IOException(
                                    "hash berkas tidak cocok: " + path);
                        }
                    } finally {
                        in.close();
                    }
                    done++;
                    if (listener != null && total > 0) {
                        int percent = done * 100 / total;
                        if (percent != lastPercent && percent % 10 == 0) {
                            lastPercent = percent;
                            listener.onProgress(percent,
                                    "Menerapkan update server… " + percent + "%");
                        }
                    }
                }
            } finally {
                zipOut.close();
            }
        } catch (IOException e) {
            deleteQuietly(tmp);
            throw e;
        } finally {
            closeQuietly(deltaZip);
            closeQuietly(baseZip);
        }
        // Tiap berkas hasil sudah di-hash saat disalin di atas dan
        // manifest rekonstruksi cocok target; cukup pastikan manifest
        // yang tertulis di berkas hasil memang manifest target itu.
        ManifestInfo result = identify(tmp);
        if (result == null
                || !cfg.targetManifestSha256.equals(result.manifestSha256)) {
            deleteQuietly(tmp);
            throw new IOException("hasil delta tidak terverifikasi "
                    + "(manifest hasil tidak cocok)");
        }
        return tmp;
    }

    // --- Manifest -----------------------------------------------------

    static final class ManifestEntry {
        final long size;
        final String sha256;

        ManifestEntry(long size, String sha256) {
            this.size = size;
            this.sha256 = sha256;
        }
    }

    static final class ManifestInfo {
        String manifestSha256;
        TreeMap<String, ManifestEntry> entries;
    }

    /** Baca + parse manifest di dalam zip; null bila tidak terbaca. */
    static ManifestInfo identify(File file) {
        if (file == null || !file.isFile()) {
            return null;
        }
        ZipFile zip = null;
        try {
            zip = new ZipFile(file);
            ZipEntry entry = zip.getEntry(MANIFEST_NAME);
            if (entry == null) {
                return null;
            }
            byte[] manifest = readAll(zip.getInputStream(entry));
            ManifestInfo info = new ManifestInfo();
            info.manifestSha256 = sha256Hex(manifest);
            info.entries = parseManifest(manifest);
            return info.entries == null ? null : info;
        } catch (IOException e) {
            return null;
        } finally {
            closeQuietly(zip);
        }
    }

    static TreeMap<String, ManifestEntry> parseManifest(byte[] manifest) {
        String text = new String(manifest, UTF8);
        String[] lines = text.split("\n");
        if (lines.length < 1 || !lines[0].startsWith("# ff22server-full v2 count=")) {
            return null;
        }
        int count;
        try {
            count = Integer.parseInt(lines[0].substring(
                    "# ff22server-full v2 count=".length()).trim());
        } catch (NumberFormatException e) {
            return null;
        }
        TreeMap<String, ManifestEntry> entries =
                new TreeMap<String, ManifestEntry>();
        for (int i = 1; i < lines.length; i++) {
            String line = lines[i].trim();
            if (line.length() == 0) {
                continue;
            }
            String[] parts = line.split("\\|");
            if (parts.length != 3 || !isSafePath(parts[0])) {
                return null;
            }
            try {
                entries.put(parts[0], new ManifestEntry(
                        Long.parseLong(parts[1]), parts[2]));
            } catch (NumberFormatException e) {
                return null;
            }
        }
        return entries.size() == count ? entries : null;
    }

    static byte[] buildManifest(TreeMap<String, ManifestEntry> entries) {
        StringBuilder sb = new StringBuilder();
        sb.append("# ff22server-full v2 count=").append(entries.size()).append('\n');
        for (Map.Entry<String, ManifestEntry> e : entries.entrySet()) {
            sb.append(e.getKey()).append('|').append(e.getValue().size)
                    .append('|').append(e.getValue().sha256).append('\n');
        }
        return sb.toString().getBytes(UTF8);
    }

    /**
     * Verifikasi semua entri zip terhadap manifestnya (ukuran + hash,
     * tanpa entri ekstra/hilang). Null = valid, selain itu alasannya.
     */
    static String verifyEntries(File file, ManifestInfo info) {
        ZipFile zip = null;
        try {
            zip = new ZipFile(file);
            Set<String> names = entryNames(zip);
            Set<String> expected = new HashSet<String>(info.entries.keySet());
            expected.add(MANIFEST_NAME);
            if (!names.equals(expected)) {
                return "daftar berkas tidak sesuai manifest";
            }
            byte[] buf = new byte[65536];
            for (Map.Entry<String, ManifestEntry> e : info.entries.entrySet()) {
                ZipEntry entry = zip.getEntry(e.getKey());
                if (entry.getSize() != e.getValue().size) {
                    return "ukuran berbeda: " + e.getKey();
                }
                InputStream in = new BufferedInputStream(
                        zip.getInputStream(entry));
                try {
                    MessageDigest md = newSha256();
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        md.update(buf, 0, n);
                    }
                    if (!e.getValue().sha256.equals(hex(md.digest()))) {
                        return "hash berbeda: " + e.getKey();
                    }
                } finally {
                    in.close();
                }
            }
            return null;
        } catch (IOException e) {
            return "zip tidak terbaca (" + e.getMessage() + ")";
        } finally {
            closeQuietly(zip);
        }
    }

    // --- Manifest delta ----------------------------------------------

    static final class DeltaManifest {
        final Set<String> baseManifestSha256 = new HashSet<String>();
        String targetManifestSha256;
        final TreeMap<String, ManifestEntry> changes =
                new TreeMap<String, ManifestEntry>();
        final List<String> deletes = new ArrayList<String>();
    }

    static DeltaManifest readDeltaManifest(File deltaFile) throws IOException {
        ZipFile zip = new ZipFile(deltaFile);
        try {
            ZipEntry entry = zip.getEntry(DELTA_MANIFEST_NAME);
            if (entry == null) {
                throw new IOException("manifest delta tidak ada");
            }
            String text = new String(readAll(zip.getInputStream(entry)), UTF8);
            DeltaManifest delta = new DeltaManifest();
            String[] lines = text.split("\n");
            if (lines.length < 1
                    || !"# ff22server-delta v1".equals(lines[0].trim())) {
                throw new IOException("format manifest delta tidak dikenal");
            }
            for (int i = 1; i < lines.length; i++) {
                String line = lines[i].trim();
                if (line.length() == 0) {
                    continue;
                } else if (line.startsWith("base-manifest-sha256=")) {
                    delta.baseManifestSha256.add(
                            line.substring("base-manifest-sha256=".length()));
                } else if (line.startsWith("target-manifest-sha256=")) {
                    delta.targetManifestSha256 =
                            line.substring("target-manifest-sha256=".length());
                } else if (line.startsWith("-")) {
                    String path = line.substring(1);
                    if (!isSafePath(path)) {
                        throw new IOException("path delta tidak aman: " + path);
                    }
                    delta.deletes.add(path);
                } else {
                    String[] parts = line.split("\\|");
                    if (parts.length != 3 || !isSafePath(parts[0])) {
                        throw new IOException("baris manifest delta rusak: " + line);
                    }
                    try {
                        delta.changes.put(parts[0], new ManifestEntry(
                                Long.parseLong(parts[1]), parts[2]));
                    } catch (NumberFormatException e) {
                        throw new IOException("ukuran delta rusak: " + line);
                    }
                }
            }
            if (delta.baseManifestSha256.isEmpty()
                    || delta.targetManifestSha256 == null) {
                throw new IOException("manifest delta tidak lengkap");
            }
            return delta;
        } finally {
            closeQuietly(zip);
        }
    }

    /** Path server yang aman: relatif, tanpa .., tanpa backslash/drive. */
    static boolean isSafePath(String path) {
        if (path == null || path.length() == 0 || path.startsWith("/")
                || path.contains("\\") || path.contains(":")
                || MANIFEST_NAME.equals(path)
                || DELTA_MANIFEST_NAME.equals(path)) {
            return false;
        }
        String[] parts = path.split("/");
        for (String part : parts) {
            if (part.length() == 0 || ".".equals(part) || "..".equals(part)) {
                return false;
            }
        }
        return true;
    }

    // --- Unduh / pasang ----------------------------------------------

    static boolean isValid(File file, long expectedSize, String expectedSha256) {
        if (!file.isFile() || file.length() != expectedSize) {
            return false;
        }
        try {
            return expectedSha256.equals(sha256Hex(file));
        } catch (IOException e) {
            return false;
        }
    }

    private static void download(String url, File part, long expectedSize,
            String label, Listener listener) throws IOException {
        String sizeText = expectedSize >= 1048576L
                ? (expectedSize / 1048576L) + " MB"
                : Math.max(1L, expectedSize / 1024L) + " KB";
        log(listener, "Mengunduh " + label + " dari GitHub (" + sizeText + ")…");
        URLConnection conn = new URL(url).openConnection();
        conn.setConnectTimeout(20000);
        conn.setReadTimeout(60000);
        if (conn instanceof HttpURLConnection) {
            HttpURLConnection http = (HttpURLConnection) conn;
            http.setInstanceFollowRedirects(true);
            http.setRequestProperty("User-Agent", "UniversalPatcher");
            int code = http.getResponseCode();
            if (code < 200 || code >= 300) {
                throw new IOException("HTTP " + code);
            }
        }
        InputStream in = new BufferedInputStream(conn.getInputStream());
        try {
            OutputStream out = new FileOutputStream(part);
            try {
                byte[] buf = new byte[65536];
                long done = 0;
                int lastPercent = -1;
                int n;
                while ((n = in.read(buf)) > 0) {
                    out.write(buf, 0, n);
                    done += n;
                    if (done > expectedSize && expectedSize > 0) {
                        throw new IOException("unduhan lebih besar dari seharusnya");
                    }
                    if (listener != null && expectedSize > 0) {
                        int percent = (int) Math.min(100,
                                done * 100 / expectedSize);
                        if (percent != lastPercent) {
                            lastPercent = percent;
                            listener.onProgress(percent, "Mengunduh " + label
                                    + "… " + percent + "%");
                        }
                    }
                }
                out.flush();
            } finally {
                out.close();
            }
        } finally {
            in.close();
        }
    }

    /**
     * Tukar berkas hasil terverifikasi menjadi cache: cache lama
     * digeser ke .bak dulu, hasil masuk, .bak dibuang; gagal di
     * tengah &rarr; cache lama dikembalikan.
     */
    static void installAtomically(File prepared, File cached) throws IOException {
        File backup = new File(cached.getParentFile(), cached.getName() + ".bak");
        deleteQuietly(backup);
        boolean movedOld = false;
        if (cached.isFile()) {
            if (!cached.renameTo(backup)) {
                throw new IOException("Tidak bisa menggeser cache server lama.");
            }
            movedOld = true;
        }
        if (!prepared.renameTo(cached)) {
            if (movedOld) {
                //noinspection ResultOfMethodCallIgnored
                backup.renameTo(cached);
            }
            throw new IOException("Tidak bisa menyimpan cache server lengkap.");
        }
        deleteQuietly(backup);
    }

    // --- Utilitas ------------------------------------------------------

    private static Set<String> entryNames(ZipFile zip) {
        Set<String> names = new HashSet<String>();
        Enumeration<? extends ZipEntry> e = zip.entries();
        while (e.hasMoreElements()) {
            names.add(e.nextElement().getName());
        }
        return names;
    }

    private static void writeEntry(ZipOutputStream zipOut, String name,
            byte[] data) throws IOException {
        ZipEntry entry = new ZipEntry(name);
        entry.setTime(FIXED_ENTRY_TIME);
        zipOut.putNextEntry(entry);
        zipOut.write(data);
        zipOut.closeEntry();
    }

    private static byte[] readAll(InputStream in) throws IOException {
        try {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
            }
            return out.toByteArray();
        } finally {
            in.close();
        }
    }

    static String sha256Hex(File file) throws IOException {
        MessageDigest md = newSha256();
        InputStream in = new BufferedInputStream(new FileInputStream(file));
        try {
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) {
                md.update(buf, 0, n);
            }
        } finally {
            in.close();
        }
        return hex(md.digest());
    }

    static String sha256Hex(byte[] data) {
        return hex(newSha256().digest(data));
    }

    private static MessageDigest newSha256() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (Exception e) {
            throw new IllegalStateException("SHA-256 tidak tersedia", e);
        }
    }

    private static String hex(byte[] digest) {
        StringBuilder sb = new StringBuilder(64);
        for (byte b : digest) {
            sb.append(String.format("%02x", b & 0xff));
        }
        return sb.toString();
    }

    private static void deleteQuietly(File file) {
        if (file != null && file.isFile()) {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
        }
    }

    private static void closeQuietly(ZipFile zip) {
        if (zip != null) {
            try {
                zip.close();
            } catch (IOException ignored) {
                // Penutupan gagal tidak mengubah hasil verifikasi.
            }
        }
    }

    private static void log(Listener listener, String message) {
        if (listener != null) {
            listener.onLog(message);
        }
    }
}
