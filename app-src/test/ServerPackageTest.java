package id.hozinking.ff22lanpatcher.core;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.Charset;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.TreeMap;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipOutputStream;

/**
 * Uji ServerPackage: cache+delta kecil tanpa unduh full, cache rusak,
 * delta gagal (tidak wajib/wajib), tanpa cache unduh full sekali.
 * URL file:// lokal; URL "tidak-ada" membuktikan jalur itu tidak dipakai.
 *
 * Mode data nyata (opsional): ServerPackageTest <full.zip> <delta.zip>
 * <targetManifestSha256> — menerapkan delta nyata ke salinan full.
 */
public final class ServerPackageTest {

    private static final Charset UTF8 = Charset.forName("UTF-8");
    private static File work;

    private static final class Log implements ServerPackage.Listener {
        final List<String> lines = new ArrayList<String>();

        @Override
        public void onProgress(int percent, String message) {
        }

        @Override
        public void onLog(String message) {
            lines.add(message);
        }

        boolean contains(String needle) {
            for (String line : lines) {
                if (line.contains(needle)) {
                    return true;
                }
            }
            return false;
        }
    }

    public static void main(String[] args) throws Exception {
        work = Files.createTempDirectory("serverpackage-test").toFile();
        if (args.length == 3) {
            realData(args[0], args[1], args[2]);
            return;
        }
        cacheBasePlusDeltaNoFullDownload();
        cacheTargetNoNetwork();
        noCacheDownloadsFullThenDelta();
        noCacheFullTargetNoDelta();
        corruptCacheRedownloadsFull();
        deltaFailsFallsBackToOldCache();
        deltaFailsRequiredStopsClearly();
        deltaFailsRequiredRescuedByFullTarget();
        corruptCacheAndFullFailsClearMessage();
        unsafeDeltaPathRejected();
        corruptBaseCacheFallsBackToFull();
        deltaDeleteAbsentInBaseOk();
        System.out.println("ServerPackageTest: ALL PASS");
    }

    // --- Skenario ------------------------------------------------------

    private static void cacheBasePlusDeltaNoFullDownload() throws Exception {
        Fixture f = new Fixture("delta-ok");
        f.installCache(f.baseZip);
        f.cfg.fullUrl = f.missingUrl(); // full TIDAK boleh diunduh
        Log log = new Log();
        File result = ServerPackage.ensureCached(f.cacheDir, f.cfg, log);
        check(f.targetSha.equals(manifestSha(result)), "hasil manifest target");
        check("isi-baru".equals(readEntry(result, "src/handlers/A.js")),
                "berkas berubah dari delta");
        check("tetap".equals(readEntry(result, "src/handlers/B.js")),
                "berkas lama dipertahankan");
        check(readEntry(result, "src/handlers/C.js") == null,
                "berkas terhapus oleh delta");
        check("baru".equals(readEntry(result, "src/handlers/D.js")),
                "berkas baru dari delta");
        check(log.contains("Update server kecil diterapkan"), "log delta: " + log.lines);
        // Panggilan kedua: cache target, nol jaringan.
        f.cfg.deltaUrl = f.missingUrl();
        ServerPackage.ensureCached(f.cacheDir, f.cfg, new Log());
    }

    private static void cacheTargetNoNetwork() throws Exception {
        Fixture f = new Fixture("cache-target");
        f.installCache(f.targetZip);
        f.cfg.fullUrl = f.missingUrl();
        f.cfg.deltaUrl = f.missingUrl();
        Log log = new Log();
        File result = ServerPackage.ensureCached(f.cacheDir, f.cfg, log);
        check(f.targetSha.equals(manifestSha(result)), "cache target dipakai");
        check(log.contains("tidak unduh lagi"), "log cache: " + log.lines);
    }

    private static void noCacheDownloadsFullThenDelta() throws Exception {
        Fixture f = new Fixture("tanpa-cache");
        Log log = new Log();
        File result = ServerPackage.ensureCached(f.cacheDir, f.cfg, log);
        check(f.targetSha.equals(manifestSha(result)),
                "full basis + delta = target");
        check(log.contains("Server lengkap terunduh"), "log full: " + log.lines);
    }

    private static void noCacheFullTargetNoDelta() throws Exception {
        Fixture f = new Fixture("full-target");
        f.cfg.fullUrl = url(f.targetZip);
        f.cfg.fullSize = f.targetZip.length();
        f.cfg.fullSha256 = ServerPackage.sha256Hex(f.targetZip);
        f.cfg.fullManifestSha256 = f.targetSha;
        f.cfg.deltaUrl = "";
        f.cfg.deltaSize = 0;
        f.cfg.deltaSha256 = "";
        File result = ServerPackage.ensureCached(f.cacheDir, f.cfg, new Log());
        check(f.targetSha.equals(manifestSha(result)), "full target langsung");
    }

    private static void corruptCacheRedownloadsFull() throws Exception {
        Fixture f = new Fixture("cache-rusak");
        // Manifest mengaku target, isi berkas diubah: verifikasi gagal.
        TreeMap<String, String> tampered = new TreeMap<String, String>(f.targetFiles);
        tampered.put("src/handlers/A.js", "diutak-atik");
        File corrupt = writeServerZip(new File(f.dir, "corrupt.zip"), tampered,
                f.targetFiles);
        f.installCache(corrupt);
        Log log = new Log();
        File result = ServerPackage.ensureCached(f.cacheDir, f.cfg, log);
        check(f.targetSha.equals(manifestSha(result)), "cache rusak diganti");
        check("isi-baru".equals(readEntry(result, "src/handlers/A.js")),
                "isi benar sesudah unduh ulang");
        check(log.contains("rusak"), "log rusak jelas: " + log.lines);
    }

    private static void deltaFailsFallsBackToOldCache() throws Exception {
        Fixture f = new Fixture("delta-gagal");
        f.installCache(f.baseZip);
        byte[] before = Files.readAllBytes(f.cacheFile().toPath());
        f.cfg.fullUrl = f.missingUrl(); // tidak boleh unduh 15 MB
        f.cfg.deltaSha256 = ServerPackage.sha256Hex("bukan delta".getBytes(UTF8));
        Log log = new Log();
        File result = ServerPackage.ensureCached(f.cacheDir, f.cfg, log);
        check(f.baseSha.equals(manifestSha(result)), "cache lama dipakai");
        check(Arrays.equals(before, Files.readAllBytes(result.toPath())),
                "cache lama tidak diubah");
        check(log.contains("PERINGATAN") && log.contains("tetap dipakai"),
                "peringatan jelas: " + log.lines);
    }

    private static void deltaFailsRequiredStopsClearly() throws Exception {
        Fixture f = new Fixture("delta-wajib-gagal");
        f.installCache(f.baseZip);
        byte[] before = Files.readAllBytes(f.cacheFile().toPath());
        f.cfg.deltaRequired = true;
        f.cfg.deltaSha256 = ServerPackage.sha256Hex("bukan delta".getBytes(UTF8));
        try {
            ServerPackage.ensureCached(f.cacheDir, f.cfg, new Log());
            throw new AssertionError("harusnya berhenti");
        } catch (IOException e) {
            check(e.getMessage().contains("wajib")
                            && e.getMessage().contains("TIDAK dipakai"),
                    "pesan wajib jelas: " + e.getMessage());
        }
        check(Arrays.equals(before, Files.readAllBytes(f.cacheFile().toPath())),
                "cache lama utuh sesudah gagal wajib");
    }

    private static void deltaFailsRequiredRescuedByFullTarget() throws Exception {
        Fixture f = new Fixture("delta-wajib-penyelamat");
        f.installCache(f.baseZip);
        f.cfg.deltaRequired = true;
        f.cfg.deltaSha256 = ServerPackage.sha256Hex("bukan delta".getBytes(UTF8));
        f.cfg.fullUrl = url(f.targetZip);
        f.cfg.fullSize = f.targetZip.length();
        f.cfg.fullSha256 = ServerPackage.sha256Hex(f.targetZip);
        f.cfg.fullManifestSha256 = f.targetSha;
        Log log = new Log();
        File result = ServerPackage.ensureCached(f.cacheDir, f.cfg, log);
        check(f.targetSha.equals(manifestSha(result)), "full target penyelamat");
        check(log.contains("penyelamat"), "log penyelamat: " + log.lines);
    }

    private static void corruptCacheAndFullFailsClearMessage() throws Exception {
        Fixture f = new Fixture("rusak-full-gagal");
        Files.write(f.cacheFile().toPath(), "bukan zip".getBytes(UTF8));
        f.cfg.fullUrl = f.missingUrl();
        try {
            ServerPackage.ensureCached(f.cacheDir, f.cfg, new Log());
            throw new AssertionError("harusnya berhenti");
        } catch (IOException e) {
            check(e.getMessage().contains("Gagal mengunduh server lengkap"),
                    "pesan jelas: " + e.getMessage());
        }
        check(!new File(f.cacheDir, ServerPackage.FILE_NAME + ".part").exists(),
                "berkas .part dibersihkan");
    }

    private static void unsafeDeltaPathRejected() throws Exception {
        Fixture f = new Fixture("delta-zip-slip");
        f.installCache(f.baseZip);
        TreeMap<String, String> evil = new TreeMap<String, String>();
        evil.put("../evil.js", "jahat");
        File evilDelta = writeDeltaZip(new File(f.dir, "evil-delta.zip"),
                f.baseSha, f.targetSha, evil, new ArrayList<String>());
        f.cfg.deltaUrl = url(evilDelta);
        f.cfg.deltaSize = evilDelta.length();
        f.cfg.deltaSha256 = ServerPackage.sha256Hex(evilDelta);
        f.cfg.fullUrl = f.missingUrl();
        Log log = new Log();
        File result = ServerPackage.ensureCached(f.cacheDir, f.cfg, log);
        check(f.baseSha.equals(manifestSha(result)),
                "delta path jahat ditolak, cache lama dipakai");
        check(log.contains("PERINGATAN"), "peringatan: " + log.lines);
    }

    private static void corruptBaseCacheFallsBackToFull() throws Exception {
        Fixture f = new Fixture("basis-rusak");
        TreeMap<String, String> tampered =
                new TreeMap<String, String>(f.baseFiles);
        tampered.put("src/handlers/B.js", "rusak");
        File corrupt = writeServerZip(new File(f.dir, "corrupt-base.zip"),
                tampered, f.baseFiles);
        f.installCache(corrupt);
        Log log = new Log();
        File result = ServerPackage.ensureCached(f.cacheDir, f.cfg, log);
        check(f.targetSha.equals(manifestSha(result)),
                "basis rusak -> full + delta = target");
        check(log.contains("cache lama ternyata rusak"),
                "log jelas: " + log.lines);
    }

    /**
     * Delta kumulatif menghapus berkas yang tidak ada di basis ini
     * (berkas itu baru muncul di generasi delta lain yang delta yang
     * sama layani, lalu di-revert). Harus berhasil, bukan gagal.
     */
    private static void deltaDeleteAbsentInBaseOk() throws Exception {
        Fixture f = new Fixture("delta-hapus-tidak-ada");
        f.installCache(f.baseZip);
        TreeMap<String, String> changes = new TreeMap<String, String>();
        changes.put("src/handlers/A.js", "isi-baru");
        changes.put("src/handlers/D.js", "baru");
        File delta = writeDeltaZip(new File(f.dir, "delta-hapus.zip"),
                f.baseSha, f.targetSha, changes,
                Arrays.asList("src/handlers/C.js", "src/handlers/E.js"));
        f.cfg.deltaUrl = url(delta);
        f.cfg.deltaSize = delta.length();
        f.cfg.deltaSha256 = ServerPackage.sha256Hex(delta);
        f.cfg.fullUrl = f.missingUrl();
        File result = ServerPackage.ensureCached(f.cacheDir, f.cfg, new Log());
        check(f.targetSha.equals(manifestSha(result)),
                "hapus berkas tidak-ada di basis tetap mencapai target");
        check(readEntry(result, "src/handlers/C.js") == null,
                "berkas yang ada tetap terhapus");
    }

    /** Delta nyata ke salinan full nyata; full URL sengaja tidak ada. */
    private static void realData(String fullPath, String deltaPath,
            String targetSha) throws Exception {
        File cacheDir = new File(work, "real-cache");
        cacheDir.mkdirs();
        File cached = new File(cacheDir, ServerPackage.FILE_NAME);
        Files.copy(new File(fullPath).toPath(), cached.toPath());
        ServerPackage.ManifestInfo base = ServerPackage.identify(cached);
        check(base != null, "manifest full nyata terbaca");
        File delta = new File(deltaPath);
        ServerPackage.Config cfg = new ServerPackage.Config();
        cfg.fullUrl = new File(work, "tidak-ada.zip").toURI().toURL().toString();
        cfg.fullSize = 1;
        cfg.fullSha256 = "00";
        cfg.fullManifestSha256 = base.manifestSha256;
        cfg.baseManifestSha256 = base.manifestSha256;
        cfg.targetManifestSha256 = targetSha;
        cfg.deltaUrl = url(delta);
        cfg.deltaSize = delta.length();
        cfg.deltaSha256 = ServerPackage.sha256Hex(delta);
        cfg.deltaRequired = true; // gagal harus meledak, bukan diam-diam lama
        long start = System.currentTimeMillis();
        Log log = new Log();
        File result = ServerPackage.ensureCached(cacheDir, cfg, log);
        long ms = System.currentTimeMillis() - start;
        check(targetSha.equals(manifestSha(result)), "manifest target nyata");
        System.out.println("realData: delta " + delta.length() + " byte -> cache "
                + result.length() + " byte, " + ms + " ms, log=" + log.lines);
        System.out.println("ServerPackageTest realData: PASS");
    }

    // --- Fixture ---------------------------------------------------------

    private static final class Fixture {
        final File dir;
        final File cacheDir;
        final TreeMap<String, String> baseFiles = new TreeMap<String, String>();
        final TreeMap<String, String> targetFiles = new TreeMap<String, String>();
        final File baseZip;
        final File targetZip;
        final File deltaZip;
        final String baseSha;
        final String targetSha;
        final ServerPackage.Config cfg = new ServerPackage.Config();

        Fixture(String name) throws Exception {
            dir = new File(work, name);
            cacheDir = new File(dir, "cache");
            cacheDir.mkdirs();
            baseFiles.put("src/handlers/A.js", "isi-lama");
            baseFiles.put("src/handlers/B.js", "tetap");
            baseFiles.put("src/handlers/C.js", "dihapus");
            baseFiles.put("config/items.json", "{\"x\":1}");
            targetFiles.put("src/handlers/A.js", "isi-baru");
            targetFiles.put("src/handlers/B.js", "tetap");
            targetFiles.put("src/handlers/D.js", "baru");
            targetFiles.put("config/items.json", "{\"x\":1}");
            baseZip = writeServerZip(new File(dir, "base.zip"), baseFiles, baseFiles);
            targetZip = writeServerZip(new File(dir, "target.zip"),
                    targetFiles, targetFiles);
            baseSha = manifestSha(baseZip);
            targetSha = manifestSha(targetZip);
            TreeMap<String, String> changes = new TreeMap<String, String>();
            changes.put("src/handlers/A.js", "isi-baru");
            changes.put("src/handlers/D.js", "baru");
            deltaZip = writeDeltaZip(new File(dir, "delta.zip"), baseSha,
                    targetSha, changes, Arrays.asList("src/handlers/C.js"));
            cfg.fullUrl = url(baseZip);
            cfg.fullSize = baseZip.length();
            cfg.fullSha256 = ServerPackage.sha256Hex(baseZip);
            cfg.fullManifestSha256 = baseSha;
            cfg.baseManifestSha256 = baseSha;
            cfg.targetManifestSha256 = targetSha;
            cfg.deltaUrl = url(deltaZip);
            cfg.deltaSize = deltaZip.length();
            cfg.deltaSha256 = ServerPackage.sha256Hex(deltaZip);
            cfg.deltaRequired = false;
        }

        File cacheFile() {
            return new File(cacheDir, ServerPackage.FILE_NAME);
        }

        void installCache(File zip) throws IOException {
            Files.copy(zip.toPath(), cacheFile().toPath(),
                    java.nio.file.StandardCopyOption.REPLACE_EXISTING);
        }

        String missingUrl() throws Exception {
            return new File(dir, "tidak-ada.zip").toURI().toURL().toString();
        }
    }

    /** Zip server: manifest dari manifestFiles, isi dari contentFiles. */
    private static File writeServerZip(File out,
            TreeMap<String, String> contentFiles,
            TreeMap<String, String> manifestFiles) throws IOException {
        TreeMap<String, ServerPackage.ManifestEntry> entries =
                new TreeMap<String, ServerPackage.ManifestEntry>();
        for (java.util.Map.Entry<String, String> e : manifestFiles.entrySet()) {
            byte[] data = e.getValue().getBytes(UTF8);
            entries.put(e.getKey(), new ServerPackage.ManifestEntry(
                    data.length, ServerPackage.sha256Hex(data)));
        }
        ZipOutputStream zip = new ZipOutputStream(new FileOutputStream(out));
        try {
            put(zip, ServerPackage.MANIFEST_NAME,
                    ServerPackage.buildManifest(entries));
            for (java.util.Map.Entry<String, String> e : contentFiles.entrySet()) {
                put(zip, e.getKey(), e.getValue().getBytes(UTF8));
            }
        } finally {
            zip.close();
        }
        return out;
    }

    private static File writeDeltaZip(File out, String baseSha, String targetSha,
            TreeMap<String, String> changes, List<String> deletes)
            throws IOException {
        StringBuilder sb = new StringBuilder();
        sb.append("# ff22server-delta v1\n");
        sb.append("base-manifest-sha256=").append(baseSha).append('\n');
        sb.append("target-manifest-sha256=").append(targetSha).append('\n');
        for (java.util.Map.Entry<String, String> e : changes.entrySet()) {
            byte[] data = e.getValue().getBytes(UTF8);
            sb.append(e.getKey()).append('|').append(data.length).append('|')
                    .append(ServerPackage.sha256Hex(data)).append('\n');
        }
        for (String path : deletes) {
            sb.append('-').append(path).append('\n');
        }
        ZipOutputStream zip = new ZipOutputStream(new FileOutputStream(out));
        try {
            put(zip, ServerPackage.DELTA_MANIFEST_NAME,
                    sb.toString().getBytes(UTF8));
            for (java.util.Map.Entry<String, String> e : changes.entrySet()) {
                put(zip, e.getKey(), e.getValue().getBytes(UTF8));
            }
        } finally {
            zip.close();
        }
        return out;
    }

    private static void put(ZipOutputStream zip, String name, byte[] data)
            throws IOException {
        zip.putNextEntry(new ZipEntry(name));
        zip.write(data);
        zip.closeEntry();
    }

    private static String manifestSha(File zipFile) {
        ServerPackage.ManifestInfo info = ServerPackage.identify(zipFile);
        return info == null ? null : info.manifestSha256;
    }

    private static String readEntry(File zipFile, String name) throws IOException {
        ZipFile zip = new ZipFile(zipFile);
        try {
            ZipEntry entry = zip.getEntry(name);
            if (entry == null) {
                return null;
            }
            java.io.InputStream in = zip.getInputStream(entry);
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
            }
            in.close();
            return new String(out.toByteArray(), UTF8);
        } finally {
            zip.close();
        }
    }

    private static String url(File file) throws Exception {
        return file.toURI().toURL().toString();
    }

    private static void check(boolean condition, String what) {
        if (!condition) {
            throw new AssertionError("GAGAL: " + what);
        }
    }
}
