package id.hozinking.ff22lanpatcher.core;

import java.io.BufferedInputStream;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.nio.charset.Charset;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.cert.Certificate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Calendar;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.zip.CRC32;
import java.util.zip.Deflater;
import java.util.zip.Inflater;
import java.util.zip.InflaterInputStream;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import id.hozinking.ff22lanpatcher.core.module.ApkIdentity;
import id.hozinking.ff22lanpatcher.core.module.AxmlIdentityParser;
import id.hozinking.ff22lanpatcher.core.module.Ff22Lan170Module;
import id.hozinking.ff22lanpatcher.core.module.ModuleMatch;
import id.hozinking.ff22lanpatcher.core.module.ModuleRegistry;

/**
 * Inti patcher universal modular (murni Java, tanpa dependensi Android
 * agar bisa diuji di JVM desktop). Modul pertama: FF22LAN 1.70.0.
 *
 * Alur:
 *  1. Pass validasi: pindai header lokal ZIP secara streaming (tanpa
 *     inflate, kecuali AndroidManifest.xml) — cek nama entri, entri wajib,
 *     dan package dari binary AndroidManifest.xml.
 *  2. Pass patch: salin semua entri secara streaming ke output, buang
 *     tanda tangan lama META-INF, ganti classes3.dex dengan payload,
 *     tambahkan overlay assets/ff22patch/*, sejajarkan entri STORED
 *     (.so 4096 byte, lainnya 4 byte), lalu tanda tangani dengan
 *     APK Signature Scheme v2 dalam satu aliran tulis (tanpa berkas
 *     sementara untuk keseluruhan APK).
 *
 * Batasan jujur: APK hasil harus &lt; 4 GiB dan &lt; 65535 entri (ZIP64
 * tidak ditulis); APK FF22LAN (~913 MB, 738 entri) jauh di bawah itu.
 */
public final class PatcherCore {

    public static final String EXPECTED_PACKAGE_MOD = Ff22Lan170Module.PACKAGE_NAME;
    /** Package lama yang kini sengaja ditolak karena tidak ada modulnya. */
    public static final String EXPECTED_PACKAGE_ORIGINAL = "com.dts.freefireth";
    private static final Set<String> IDENTITY_HASH_ENTRIES = new HashSet<String>(
            Arrays.asList("AndroidManifest.xml", "classes.dex", "classes2.dex",
                    "classes3.dex", "assets/ff22server.bin",
                    "lib/arm64-v8a/libff22guard.so",
                    MatchServerPatches.ENTRY_NAME));
    public static final String OVERLAY_PREFIX = "assets/ff22patch/";
    /** Nama APK hasil yang selalu tetap (ditulis atomik oleh pemanggil). */
    public static final String OUTPUT_APK_NAME = AtomicOutputCommitter.OUTPUT_NAME;
    /** Folder hasil default: subfolder Download, bukan root Download. */
    public static final String OUTPUT_RELATIVE_PATH =
            AtomicOutputCommitter.DEFAULT_RELATIVE_PATH;
    public static final String KEYSTORE_ALIAS = "ff22patch";
    /** Password keystore tertanam; memang diketahui patcher (gaya LSPatch). */
    public static final String KEYSTORE_PASSWORD = "ff22lan-patch";

    private static final Charset UTF8 = Charset.forName("UTF-8");
    private static final int BUFFER = 128 * 1024;
    private static final long MAX_ZIP32 = 0xFFFFFFF0L;

    private PatcherCore() {
    }

    // ------------------------------------------------------------------
    // Antarmuka yang disediakan pemanggil (Android / desktop)
    // ------------------------------------------------------------------

    public interface InputSupplier {
        InputStream open() throws IOException;
    }

    public interface OutputSupplier {
        OutputStream open() throws IOException;
    }

    /** Aset patch yang tertanam di APK patcher. */
    public interface PatchAssets {
        InputStream openClasses3Dex() throws IOException;

        /** Nama relatif berkas overlay, mis. "README.txt" atau "sub/x.bin". */
        List<String> listOverlay() throws IOException;

        InputStream openOverlay(String relativeName) throws IOException;

        InputStream openKeystore() throws IOException;
    }

    public interface Listener {
        /** persen 0..100, atau -1 bila total belum diketahui. */
        void onProgress(int percent, String message);

        void onLog(String message);
    }

    public static final class Result {
        public int entriesCopied;
        public int entriesSkippedSignature;
        public boolean classes3Replaced;
        public int overlayAdded;
        public long outputBytes;
        public String detectedPackage;
        public boolean matchServerPresent;
        public int matchServerPatchesApplied;
        public int matchServerPatchesAlreadyApplied;
        public String trainingDifficulty;
        public String moduleId;
        public String moduleName;
        public String apkSha256;
    }

    /** Pilihan kesulitan bot training yang ditulis ke APK hasil. */
    public static final String[] TRAINING_DIFFICULTIES =
            new String[]{"diam", "santai", "normal", "brutal"};
    public static final String DEFAULT_TRAINING_DIFFICULTY = "normal";
    /** Entri APK hasil berisi pilihan kesulitan (dibaca dex/PatchOverlay). */
    public static final String TRAINING_DIFFICULTY_ENTRY =
            OVERLAY_PREFIX + "training-difficulty.txt";

    public static final class PatchOptions {
        public String trainingDifficulty = DEFAULT_TRAINING_DIFFICULTY;
        /** Kosong = pilih otomatis; terisi = modul itu wajib cocok. */
        public String moduleId;
        public ModuleRegistry registry;
    }

    static String normalizeDifficulty(String value) throws IOException {
        if (value == null) {
            return DEFAULT_TRAINING_DIFFICULTY;
        }
        String v = value.trim().toLowerCase(Locale.US);
        for (String allowed : TRAINING_DIFFICULTIES) {
            if (allowed.equals(v)) {
                return v;
            }
        }
        throw new IOException("Kesulitan bot training tidak dikenal: \"" + value
                + "\" (pilihan: diam, santai, normal, brutal).");
    }

    public static final class Validation {
        public int entryCount;
        public long totalUncompressed;
        public boolean hasClasses3;
        public boolean hasMatchServer;
        public int matchServerPatchesToApply;
        public int matchServerPatchesAlreadyApplied;
        public String detectedPackage;
        public ApkIdentity identity;
        public ModuleMatch moduleMatch;
        public final List<String> warnings = new ArrayList<String>();
    }

    // ------------------------------------------------------------------
    // Validasi (pass 1)
    // ------------------------------------------------------------------

    public static Validation validate(InputSupplier input, Listener listener) throws Exception {
        return validate(input, listener, null, null);
    }

    public static Validation validate(InputSupplier input, Listener listener,
                                      ModuleRegistry registry,
                                      String requestedModuleId) throws Exception {
        String apkSha256 = sha256OfInput(input);
        if (listener != null) {
            listener.onLog("SHA-256 APK sumber: " + apkSha256);
        }
        try {
            return validateRaw(input, listener, registry, requestedModuleId, apkSha256);
        } catch (NeedFallback e) {
            if (listener != null) {
                listener.onLog("Pindai cepat tidak bisa (" + e.getMessage()
                        + "), memakai pindai penuh…");
            }
            return validateViaZipInputStream(
                    input, listener, registry, requestedModuleId, apkSha256);
        }
    }

    private static String sha256OfInput(InputSupplier input) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        InputStream in = new BufferedInputStream(input.open(), BUFFER);
        try {
            byte[] buf = new byte[BUFFER];
            int n;
            while ((n = in.read(buf)) >= 0) {
                if (n > 0) digest.update(buf, 0, n);
            }
        } finally {
            in.close();
        }
        return hex(digest.digest());
    }

    static String sha256Hex(byte[] data) throws Exception {
        return hex(MessageDigest.getInstance("SHA-256").digest(data));
    }

    private static String hex(byte[] bytes) {
        StringBuilder out = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            out.append(Character.forDigit((b >>> 4) & 0xF, 16));
            out.append(Character.forDigit(b & 0xF, 16));
        }
        return out.toString();
    }

    private static final class NeedFallback extends Exception {
        NeedFallback(String msg) {
            super(msg);
        }
    }

    private static Validation validateRaw(InputSupplier input, Listener listener,
                                          ModuleRegistry registry,
                                          String requestedModuleId,
                                          String apkSha256) throws Exception {
        Validation v = new Validation();
        v.identity = new ApkIdentity();
        v.identity.apkSha256 = apkSha256;
        Set<String> names = v.identity.entries;
        byte[] manifest = null;
        InputStream raw = new BufferedInputStream(input.open(), BUFFER);
        try {
            byte[] header = new byte[30];
            while (true) {
                int first = raw.read();
                if (first < 0) {
                    break;
                }
                header[0] = (byte) first;
                readFully(raw, header, 1, 3);
                int sig = u32(header, 0);
                if (sig != 0x04034b50) {
                    break; // Central Directory / signing block / EOCD: selesai.
                }
                readFully(raw, header, 4, 26);
                int flags = u16(header, 6);
                int method = u16(header, 8);
                long compSize = u32u(header, 18);
                long size = u32u(header, 22);
                int nameLen = u16(header, 26);
                int extraLen = u16(header, 28);
                if ((flags & 0x1) != 0) {
                    throw new IOException("APK terenkripsi (flag ZIP encryption), tidak didukung.");
                }
                if ((flags & 0x8) != 0) {
                    throw new NeedFallback("entri memakai data descriptor");
                }
                byte[] nameBytes = new byte[nameLen];
                readFully(raw, nameBytes, 0, nameLen);
                byte[] extra = new byte[extraLen];
                readFully(raw, extra, 0, extraLen);
                // ZIP64 extra (0x0001): ukuran asli bila field 32-bit = 0xFFFFFFFF.
                if (size == 0xFFFFFFFFL || compSize == 0xFFFFFFFFL) {
                    long[] z64 = parseZip64Extra(extra);
                    int idx = 0;
                    if (size == 0xFFFFFFFFL && idx < z64.length) size = z64[idx++];
                    if (compSize == 0xFFFFFFFFL && idx < z64.length) compSize = z64[idx++];
                }
                String name = new String(nameBytes, UTF8);
                checkEntryName(name);
                if (!names.add(name)) {
                    v.identity.duplicateEntries.add(name);
                }
                v.entryCount++;
                v.identity.entryCount = v.entryCount;
                v.identity.entrySizes.put(name, Long.valueOf(size));
                if (size >= 0) {
                    v.totalUncompressed += size;
                    v.identity.totalUncompressed = v.totalUncompressed;
                }
                if ("classes3.dex".equals(name)) {
                    v.hasClasses3 = true;
                }
                if ("AndroidManifest.xml".equals(name)) {
                    manifest = readEntryData(raw, method, compSize, size);
                    v.identity.entrySha256.put(name, sha256Hex(manifest));
                } else if (MatchServerPatches.ENTRY_NAME.equals(name)) {
                    v.hasMatchServer = true;
                    int[] counts = checkMatchServerRaw(raw, method, compSize);
                    v.matchServerPatchesToApply = counts[0];
                    v.matchServerPatchesAlreadyApplied = counts[1];
                    v.identity.facts.put("libmatchserver.patchBytes", "verified");
                } else if (IDENTITY_HASH_ENTRIES.contains(name)) {
                    v.identity.entrySha256.put(name,
                            hashEntryData(raw, method, compSize));
                } else {
                    skipFully(raw, compSize);
                }
            }
        } finally {
            raw.close();
        }
        finishValidation(v, names, manifest, registry, requestedModuleId);
        return v;
    }

    private static Validation validateViaZipInputStream(InputSupplier input, Listener listener,
                                                        ModuleRegistry registry,
                                                        String requestedModuleId,
                                                        String apkSha256)
            throws Exception {
        Validation v = new Validation();
        v.identity = new ApkIdentity();
        v.identity.apkSha256 = apkSha256;
        Set<String> names = v.identity.entries;
        byte[] manifest = null;
        ZipInputStream zis = new ZipInputStream(new BufferedInputStream(input.open(), BUFFER));
        try {
            ZipEntry entry;
            byte[] buf = new byte[BUFFER];
            while ((entry = zis.getNextEntry()) != null) {
                String name = entry.getName();
                checkEntryName(name);
                if (!names.add(name)) {
                    v.identity.duplicateEntries.add(name);
                }
                v.entryCount++;
                if ("classes3.dex".equals(name)) {
                    v.hasClasses3 = true;
                }
                boolean capture = "AndroidManifest.xml".equals(name);
                ByteArrayOutputStream cap = capture ? new ByteArrayOutputStream() : null;
                MatchServerChecker checker = MatchServerPatches.ENTRY_NAME.equals(name)
                        ? new MatchServerChecker() : null;
                MessageDigest entryDigest = IDENTITY_HASH_ENTRIES.contains(name)
                        ? MessageDigest.getInstance("SHA-256") : null;
                if (checker != null) {
                    v.hasMatchServer = true;
                }
                int n;
                long count = 0;
                while ((n = zis.read(buf)) >= 0) {
                    count += n;
                    if (checker != null) {
                        checker.feed(buf, 0, n);
                    }
                    if (entryDigest != null && n > 0) {
                        entryDigest.update(buf, 0, n);
                    }
                    if (cap != null && cap.size() < 8 * 1024 * 1024) {
                        cap.write(buf, 0, Math.min(n, 8 * 1024 * 1024 - cap.size()));
                    }
                }
                if (checker != null) {
                    int[] counts = checker.verify();
                    v.matchServerPatchesToApply = counts[0];
                    v.matchServerPatchesAlreadyApplied = counts[1];
                    v.identity.facts.put("libmatchserver.patchBytes", "verified");
                }
                if (entryDigest != null) {
                    v.identity.entrySha256.put(name, hex(entryDigest.digest()));
                }
                v.identity.entryCount = v.entryCount;
                v.identity.entrySizes.put(name, Long.valueOf(count));
                v.totalUncompressed += count;
                v.identity.totalUncompressed = v.totalUncompressed;
                if (capture) {
                    manifest = cap.toByteArray();
                }
                zis.closeEntry();
            }
        } finally {
            zis.close();
        }
        finishValidation(v, names, manifest, registry, requestedModuleId);
        return v;
    }

    private static void finishValidation(Validation v, Set<String> names, byte[] manifest,
                                         ModuleRegistry registry,
                                         String requestedModuleId)
            throws Exception {
        if (v.entryCount == 0) {
            throw new IOException("Berkas bukan APK/ZIP yang valid (tidak ada entri).");
        }
        if (!names.contains("AndroidManifest.xml")) {
            throw new IOException("AndroidManifest.xml tidak ditemukan — bukan APK.");
        }
        if (manifest == null) {
            throw new IOException("AndroidManifest.xml tidak bisa dibaca.");
        }
        AxmlIdentityParser.parseInto(manifest, v.identity);
        v.detectedPackage = v.identity.packageName;
        v.hasClasses3 = names.contains("classes3.dex");
        v.hasMatchServer = names.contains(MatchServerPatches.ENTRY_NAME);
        ModuleRegistry effective = registry == null
                ? ModuleRegistry.builtIns() : registry;
        v.moduleMatch = effective.select(v.identity, requestedModuleId);
        if (!Ff22Lan170Module.EXECUTOR_ID.equals(v.moduleMatch.module.executorId())) {
            throw new IOException("Modul " + v.moduleMatch.module.id()
                    + " cocok tetapi executor " + v.moduleMatch.module.executorId()
                    + " belum terdaftar. APK tidak diubah.");
        }
    }

    static void checkEntryName(String name) throws IOException {
        if (name == null || name.length() == 0) {
            throw new IOException("Nama entri ZIP kosong.");
        }
        if (name.startsWith("/") || name.startsWith("\\") || name.indexOf('\\') >= 0
                || name.indexOf('\0') >= 0) {
            throw new IOException("Nama entri ZIP tidak aman: " + name);
        }
        String[] parts = name.split("/");
        for (String part : parts) {
            if ("..".equals(part)) {
                throw new IOException("Nama entri ZIP mengandung \"..\": " + name);
            }
        }
    }

    static boolean isSignatureEntry(String name) {
        String upper = name.toUpperCase(Locale.US);
        if (!upper.startsWith("META-INF/")) {
            return false;
        }
        String base = upper.substring("META-INF/".length());
        if (base.indexOf('/') >= 0) {
            return false;
        }
        return base.equals("MANIFEST.MF")
                || base.endsWith(".SF")
                || base.endsWith(".RSA")
                || base.endsWith(".DSA")
                || base.endsWith(".EC");
    }

    // ------------------------------------------------------------------
    // Package dari binary AndroidManifest.xml (string pool AXML)
    // ------------------------------------------------------------------

    static String detectPackage(byte[] axml) {
        List<String> strings = parseAxmlStrings(axml);
        String fallback = null;
        for (String s : strings) {
            if (EXPECTED_PACKAGE_MOD.equals(s) || EXPECTED_PACKAGE_ORIGINAL.equals(s)) {
                return s;
            }
            if (fallback == null && s.matches("[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)+")
                    && s.indexOf('.') > 0 && !s.startsWith("android.")
                    && !s.startsWith("androidx.") && !s.startsWith("com.google.")
                    && !s.startsWith("kotlin.") && !s.startsWith("org.")) {
                fallback = s;
            }
        }
        return fallback;
    }

    static List<String> parseAxmlStrings(byte[] data) {
        List<String> out = new ArrayList<String>();
        if (data == null || data.length < 8) {
            return out;
        }
        // Header berkas AXML: type 0x0003, headerSize, size.
        int offset = u16(data, 2);
        while (offset + 8 <= data.length) {
            int chunkType = u16(data, offset);
            int chunkSize = u32(data, offset + 4);
            if (chunkSize < 8 || offset + chunkSize > data.length + 8) {
                break;
            }
            if (chunkType == 0x0001) { // RES_STRING_POOL_TYPE
                parseStringPool(data, offset, out);
                break;
            }
            if (chunkSize <= 0) {
                break;
            }
            offset += chunkSize;
        }
        return out;
    }

    private static void parseStringPool(byte[] data, int base, List<String> out) {
        if (base + 28 > data.length) {
            return;
        }
        int stringCount = u32(data, base + 8);
        int flags = u32(data, base + 16);
        int stringsStart = u32(data, base + 20);
        boolean utf8 = (flags & 0x100) != 0;
        int offsetsBase = base + u16(data, base + 2);
        for (int i = 0; i < stringCount; i++) {
            int offPos = offsetsBase + i * 4;
            if (offPos + 4 > data.length) {
                break;
            }
            int pos = base + stringsStart + u32(data, offPos);
            if (pos < 0 || pos >= data.length) {
                continue;
            }
            try {
                out.add(utf8 ? readUtf8String(data, pos) : readUtf16String(data, pos));
            } catch (RuntimeException e) {
                // Lewati string rusak; string lain tetap berguna.
            }
        }
    }

    private static String readUtf8String(byte[] data, int pos) {
        int[] p = new int[]{pos};
        readUtf8Length(data, p); // panjang karakter (diabaikan)
        int byteLen = readUtf8Length(data, p);
        int start = p[0];
        int end = Math.min(data.length, start + byteLen);
        return new String(data, start, Math.max(0, end - start), UTF8);
    }

    private static int readUtf8Length(byte[] data, int[] p) {
        int b = data[p[0]++] & 0xFF;
        if ((b & 0x80) != 0) {
            b = ((b & 0x7F) << 8) | (data[p[0]++] & 0xFF);
        }
        return b;
    }

    private static String readUtf16String(byte[] data, int pos) {
        int len = u16(data, pos);
        pos += 2;
        if ((len & 0x8000) != 0) {
            len = ((len & 0x7FFF) << 16) | u16(data, pos);
            pos += 2;
        }
        int byteLen = Math.min(len * 2, data.length - pos);
        if (byteLen < 0) {
            byteLen = 0;
        }
        return new String(data, pos, byteLen, Charset.forName("UTF-16LE"));
    }

    // ------------------------------------------------------------------
    // Patch + sign (pass 2, satu aliran tulis ke output)
    // ------------------------------------------------------------------

    public static Result patch(InputSupplier input, OutputSupplier output,
                               PatchAssets assets, File spoolDir,
                               Listener listener) throws Exception {
        return patch(input, output, assets, spoolDir, listener, new PatchOptions());
    }

    public static Result patch(InputSupplier input, OutputSupplier output,
                               PatchAssets assets, File spoolDir,
                               Listener listener, PatchOptions options) throws Exception {
        String difficulty = normalizeDifficulty(
                options == null ? null : options.trainingDifficulty);
        Validation validation = validate(input, listener,
                options == null ? null : options.registry,
                options == null ? null : options.moduleId);
        if (listener != null) {
            listener.onLog("APK terdeteksi: " + validation.identity.summary()
                    + " • modul " + validation.moduleMatch.module.id()
                    + " (" + validation.moduleMatch.describe() + ") • "
                    + (validation.totalUncompressed / (1024 * 1024)) + " MiB tak terkompresi");
            for (String w : validation.warnings) {
                listener.onLog("Peringatan: " + w);
            }
        }

        // Muat kunci tanda tangan tertanam.
        KeyStore ks = KeyStore.getInstance("PKCS12");
        InputStream ksIn = assets.openKeystore();
        try {
            ks.load(ksIn, KEYSTORE_PASSWORD.toCharArray());
        } finally {
            ksIn.close();
        }
        PrivateKey privateKey = (PrivateKey) ks.getKey(KEYSTORE_ALIAS,
                KEYSTORE_PASSWORD.toCharArray());
        Certificate certificate = ks.getCertificate(KEYSTORE_ALIAS);
        if (privateKey == null || certificate == null) {
            throw new IOException("Keystore tertanam tidak berisi alias " + KEYSTORE_ALIAS + ".");
        }

        List<String> overlay = assets.listOverlay();
        Set<String> overlayEntryNames = new HashSet<String>();
        for (String rel : overlay) {
            checkEntryName(rel);
            overlayEntryNames.add(OVERLAY_PREFIX + rel);
        }

        Result result = new Result();
        result.detectedPackage = validation.detectedPackage;
        result.moduleId = validation.moduleMatch.module.id();
        result.moduleName = validation.moduleMatch.module.displayName();
        result.apkSha256 = validation.identity.apkSha256;
        result.matchServerPresent = validation.hasMatchServer;
        result.trainingDifficulty = difficulty;
        if (listener != null && validation.hasMatchServer) {
            listener.onLog("libmatchserver.so: " + validation.matchServerPatchesToApply
                    + " patch byte akan diterapkan, "
                    + validation.matchServerPatchesAlreadyApplied
                    + " sudah terpasang (idempotent).");
        }

        // Output baru dibuka setelah validasi lolos.
        OutputStream rawOut = output.open();
        ZipWriter writer = new ZipWriter(rawOut);
        try {
            long processed = 0;
            long total = Math.max(1, validation.totalUncompressed);
            ZipInputStream zis = new ZipInputStream(
                    new BufferedInputStream(input.open(), BUFFER));
            try {
                ZipEntry entry;
                while ((entry = zis.getNextEntry()) != null) {
                    String name = entry.getName();
                    if (entry.isDirectory()) {
                        zis.closeEntry();
                        continue;
                    }
                    if (isSignatureEntry(name)) {
                        result.entriesSkippedSignature++;
                        drain(zis);
                        zis.closeEntry();
                        continue;
                    }
                    if ("classes3.dex".equals(name) || overlayEntryNames.contains(name)
                            || name.startsWith(OVERLAY_PREFIX)) {
                        // Overlay lama diganti utuh oleh overlay patcher
                        // (+ training-difficulty.txt dari pilihan UI).
                        drain(zis);
                        zis.closeEntry();
                        continue; // diganti payload / overlay di bawah
                    }
                    int method = entry.getMethod();
                    if (MatchServerPatches.ENTRY_NAME.equals(name)) {
                        // Spool dulu: patch byte mengubah CRC, jadi header
                        // STORED harus ditulis dengan CRC hasil patch.
                        Spooled spooled = spool(zis, spoolDir);
                        try {
                            int[] counts = applyMatchServerPatches(spooled.file);
                            result.matchServerPatchesApplied = counts[0];
                            result.matchServerPatchesAlreadyApplied = counts[1];
                            // CRC berubah sesudah patch; hitung ulang.
                            spooled.crc = crcOfFile(spooled.file);
                            writer.writeStoredFromFile(name, spooled.file,
                                    spooled.size, spooled.crc, entry.getTime());
                        } finally {
                            spooled.file.delete();
                        }
                        processed += spooled.size;
                        if (listener != null) {
                            listener.onLog("libmatchserver.so di-patch: "
                                    + result.matchServerPatchesApplied + " diterapkan, "
                                    + result.matchServerPatchesAlreadyApplied
                                    + " sudah terpasang.");
                        }
                    } else if (method == ZipEntry.STORED) {
                        if (entry.getSize() >= 0 && entry.getCrc() >= 0) {
                            writer.writeStored(name, zis, entry.getSize(), entry.getCrc(),
                                    entry.getTime());
                            processed += entry.getSize();
                        } else {
                            Spooled spooled = spool(zis, spoolDir);
                            try {
                                writer.writeStoredFromFile(name, spooled.file,
                                        spooled.size, spooled.crc, entry.getTime());
                            } finally {
                                spooled.file.delete();
                            }
                            processed += spooled.size;
                        }
                    } else if (method == ZipEntry.DEFLATED) {
                        long written = writer.writeDeflated(name, zis, entry.getTime());
                        processed += written;
                    } else {
                        throw new IOException("Metode kompresi ZIP tidak didukung ("
                                + method + ") pada entri " + name);
                    }
                    result.entriesCopied++;
                    zis.closeEntry();
                    if (listener != null) {
                        int pct = (int) Math.min(95, processed * 95 / total);
                        listener.onProgress(pct, "Menyalin " + name);
                    }
                }
            } finally {
                zis.close();
            }

            // Payload classes3.dex (STORED, sejajar 4).
            if (listener != null) {
                listener.onProgress(96, "Memasang classes3.dex patch…");
            }
            InputStream dexIn = assets.openClasses3Dex();
            Spooled dex;
            try {
                dex = spool(dexIn, spoolDir);
            } finally {
                dexIn.close();
            }
            try {
                if (dex.size < 8) {
                    throw new IOException("Payload classes3.dex kosong/rusak.");
                }
                writer.writeStoredFromFile("classes3.dex", dex.file, dex.size, dex.crc,
                        System.currentTimeMillis());
            } finally {
                dex.file.delete();
            }
            result.classes3Replaced = validation.hasClasses3;

            // Overlay assets/ff22patch/*
            for (String rel : overlay) {
                String entryName = OVERLAY_PREFIX + rel;
                if (TRAINING_DIFFICULTY_ENTRY.equals(entryName)) {
                    continue; // ditulis dari pilihan UI di bawah, bukan overlay
                }
                InputStream in = assets.openOverlay(rel);
                Spooled spooled;
                try {
                    spooled = spool(in, spoolDir);
                } finally {
                    in.close();
                }
                try {
                    writer.writeStoredFromFile(entryName, spooled.file, spooled.size,
                            spooled.crc, System.currentTimeMillis());
                } finally {
                    spooled.file.delete();
                }
                result.overlayAdded++;
                if (listener != null) {
                    listener.onLog("Overlay ditambahkan: " + entryName
                            + " (" + spooled.size + " byte)");
                }
            }

            // Pilihan kesulitan bot training: dibaca dex (PatchOverlay)
            // dari assets/ff22patch/training-difficulty.txt, lalu diteruskan
            // sebagai env ke match server (lihat README: desain env).
            byte[] difficultyBytes = ("# Kesulitan bot training FF22LAN "
                    + "(diam|santai|normal|brutal)\n" + difficulty + "\n")
                    .getBytes(UTF8);
            Spooled difficultySpooled = spool(
                    new ByteArrayInputStream(difficultyBytes), spoolDir);
            try {
                writer.writeStoredFromFile(TRAINING_DIFFICULTY_ENTRY,
                        difficultySpooled.file, difficultySpooled.size,
                        difficultySpooled.crc, System.currentTimeMillis());
            } finally {
                difficultySpooled.file.delete();
            }
            if (listener != null) {
                listener.onLog("Kesulitan bot training ditulis: " + difficulty
                        + " (" + TRAINING_DIFFICULTY_ENTRY + ")");
                listener.onProgress(98, "Menandatangani APK (v2)…");
            }
            writer.finishWithV2Signature(privateKey, certificate);
            result.outputBytes = writer.totalWritten();
        } finally {
            rawOut.close();
        }
        if (listener != null) {
            listener.onProgress(100, "Selesai.");
            listener.onLog("Selesai: " + result.entriesCopied + " entri disalin, "
                    + result.entriesSkippedSignature + " berkas tanda tangan lama dibuang, "
                    + "classes3.dex " + (result.classes3Replaced ? "diganti" : "ditambahkan")
                    + ", " + result.overlayAdded + " overlay, libmatchserver "
                    + result.matchServerPatchesApplied + " patch byte ("
                    + result.matchServerPatchesAlreadyApplied + " sudah terpasang), "
                    + "bot training=" + result.trainingDifficulty + ", output "
                    + result.outputBytes + " byte.");
        }
        return result;
    }

    // ------------------------------------------------------------------
    // Penulis ZIP streaming + alignment + tanda tangan v2
    // ------------------------------------------------------------------

    private static final class CdEntry {
        String name;
        int method;
        int flags;
        int dosTime;
        int dosDate;
        long crc;
        long compSize;
        long size;
        long localOffset;
    }

    private static final class ZipWriter {
        private final OutputStream out;
        private final ApkSignerV2.ChunkDigester digester = new ApkSignerV2.ChunkDigester();
        private final List<CdEntry> central = new ArrayList<CdEntry>();
        private long offset = 0;

        ZipWriter(OutputStream out) {
            this.out = out;
        }

        long totalWritten() {
            return offset;
        }

        private void writeSection1(byte[] data, int off, int len) throws Exception {
            out.write(data, off, len);
            digester.update(data, off, len);
            offset += len;
            if (offset > MAX_ZIP32) {
                throw new IOException("APK hasil melebihi 4 GiB; ZIP64 tidak didukung patcher ini.");
            }
        }

        private void writeSection1(byte[] data) throws Exception {
            writeSection1(data, 0, data.length);
        }

        private static int alignmentFor(String name) {
            return name.toLowerCase(Locale.US).endsWith(".so") ? 4096 : 4;
        }

        /** Extra field padding agar data STORED mulai pada batas alignment. */
        private byte[] alignmentExtra(String name, int nameLen) {
            int align = alignmentFor(name);
            long dataStartWithoutExtra = offset + 30L + nameLen;
            int pad = (int) ((align - (dataStartWithoutExtra % align)) % align);
            if (pad == 0) {
                return new byte[0];
            }
            if (pad < 4) {
                pad += align;
            }
            byte[] extra = new byte[pad];
            // ID extra alignment Android (dipakai zipalign): 0xd935.
            extra[0] = (byte) 0x35;
            extra[1] = (byte) 0xd9;
            int payload = pad - 4;
            extra[2] = (byte) payload;
            extra[3] = (byte) (payload >>> 8);
            return extra;
        }

        private CdEntry beginEntry(String name, int method, boolean descriptor,
                                   long crc, long compSize, long size, long timeMillis)
                throws Exception {
            byte[] nameBytes = name.getBytes(UTF8);
            byte[] extra = method == ZipEntry.STORED
                    ? alignmentExtra(name, nameBytes.length) : new byte[0];
            int flags = 0x800; // nama UTF-8
            if (descriptor) {
                flags |= 0x8;
            }
            int[] dos = dosDateTime(timeMillis);
            CdEntry cd = new CdEntry();
            cd.name = name;
            cd.method = method;
            cd.flags = flags;
            cd.dosTime = dos[0];
            cd.dosDate = dos[1];
            cd.localOffset = offset;

            ByteArrayOutputStream header = new ByteArrayOutputStream();
            header.write(le32(0x04034b50));
            header.write(le16(method == ZipEntry.DEFLATED ? 20 : 10));
            header.write(le16(flags));
            header.write(le16(method));
            header.write(le16(dos[0]));
            header.write(le16(dos[1]));
            header.write(le32(descriptor ? 0 : (int) crc));
            header.write(le32(descriptor ? 0 : (int) compSize));
            header.write(le32(descriptor ? 0 : (int) size));
            header.write(le16(nameBytes.length));
            header.write(le16(extra.length));
            header.write(nameBytes);
            header.write(extra);
            writeSection1(header.toByteArray());
            central.add(cd);
            return cd;
        }

        void writeStored(String name, InputStream in, long size, long crc, long timeMillis)
                throws Exception {
            CdEntry cd = beginEntry(name, ZipEntry.STORED, false, crc, size, size, timeMillis);
            CRC32 actual = new CRC32();
            long count = copy(in, actual);
            if (count != size) {
                throw new IOException("Ukuran entri STORED berubah saat disalin: " + name
                        + " (" + count + " != " + size + ")");
            }
            if (actual.getValue() != crc) {
                throw new IOException("CRC entri STORED tidak cocok: " + name);
            }
            cd.crc = crc;
            cd.compSize = size;
            cd.size = size;
        }

        void writeStoredFromFile(String name, File file, long size, long crc, long timeMillis)
                throws Exception {
            InputStream in = new BufferedInputStream(new FileInputStream(file), BUFFER);
            try {
                writeStored(name, in, size, crc, timeMillis);
            } finally {
                in.close();
            }
        }

        /** @return ukuran tak terkompresi yang ditulis */
        long writeDeflated(String name, InputStream in, long timeMillis) throws Exception {
            CdEntry cd = beginEntry(name, ZipEntry.DEFLATED, true, 0, 0, 0, timeMillis);
            Deflater deflater = new Deflater(Deflater.DEFAULT_COMPRESSION, true);
            CRC32 crc = new CRC32();
            byte[] inBuf = new byte[BUFFER];
            byte[] outBuf = new byte[BUFFER];
            long size = 0;
            long compSize = 0;
            try {
                int n;
                while ((n = in.read(inBuf)) >= 0) {
                    if (n == 0) {
                        continue;
                    }
                    crc.update(inBuf, 0, n);
                    size += n;
                    deflater.setInput(inBuf, 0, n);
                    while (!deflater.needsInput()) {
                        int produced = deflater.deflate(outBuf, 0, outBuf.length);
                        if (produced > 0) {
                            writeSection1(outBuf, 0, produced);
                            compSize += produced;
                        }
                    }
                }
                deflater.finish();
                while (!deflater.finished()) {
                    int produced = deflater.deflate(outBuf, 0, outBuf.length);
                    if (produced > 0) {
                        writeSection1(outBuf, 0, produced);
                        compSize += produced;
                    }
                }
            } finally {
                deflater.end();
            }
            // Data descriptor (dengan signature).
            ByteArrayOutputStream descriptor = new ByteArrayOutputStream();
            descriptor.write(le32(0x08074b50));
            descriptor.write(le32((int) crc.getValue()));
            descriptor.write(le32((int) compSize));
            descriptor.write(le32((int) size));
            writeSection1(descriptor.toByteArray());

            cd.crc = crc.getValue();
            cd.compSize = compSize;
            cd.size = size;
            return size;
        }

        private long copy(InputStream in, CRC32 crc) throws Exception {
            byte[] buf = new byte[BUFFER];
            long count = 0;
            int n;
            while ((n = in.read(buf)) >= 0) {
                if (n == 0) {
                    continue;
                }
                crc.update(buf, 0, n);
                writeSection1(buf, 0, n);
                count += n;
            }
            return count;
        }

        void finishWithV2Signature(PrivateKey privateKey, Certificate certificate)
                throws Exception {
            if (central.size() > 0xFFFE) {
                throw new IOException("Terlalu banyak entri untuk ZIP32: " + central.size());
            }
            long signingBlockOffset = offset;

            // Central Directory dibangun di memori (metadata saja, kecil).
            ByteArrayOutputStream cdOut = new ByteArrayOutputStream();
            for (CdEntry cd : central) {
                byte[] nameBytes = cd.name.getBytes(UTF8);
                cdOut.write(le32(0x02014b50));
                cdOut.write(le16(20)); // version made by
                cdOut.write(le16(cd.method == ZipEntry.DEFLATED ? 20 : 10));
                cdOut.write(le16(cd.flags));
                cdOut.write(le16(cd.method));
                cdOut.write(le16(cd.dosTime));
                cdOut.write(le16(cd.dosDate));
                cdOut.write(le32((int) cd.crc));
                cdOut.write(le32((int) cd.compSize));
                cdOut.write(le32((int) cd.size));
                cdOut.write(le16(nameBytes.length));
                cdOut.write(le16(0)); // extra
                cdOut.write(le16(0)); // comment
                cdOut.write(le16(0)); // disk start
                cdOut.write(le16(0)); // internal attrs
                cdOut.write(le32(0)); // external attrs
                cdOut.write(le32((int) cd.localOffset));
                cdOut.write(nameBytes);
            }
            byte[] cdBytes = cdOut.toByteArray();

            // EOCD versi digest: offset CD = offset signing block.
            byte[] eocdForDigest = buildEocd(central.size(), cdBytes.length, signingBlockOffset);

            digester.nextSection();
            digester.update(cdBytes, 0, cdBytes.length);
            digester.nextSection();
            digester.update(eocdForDigest, 0, eocdForDigest.length);
            byte[] contentDigest = digester.finish();

            byte[] signingBlock = ApkSignerV2.buildSigningBlock(
                    contentDigest, privateKey, certificate);
            long cdOffset = signingBlockOffset + signingBlock.length;
            byte[] eocd = buildEocd(central.size(), cdBytes.length, cdOffset);

            out.write(signingBlock);
            out.write(cdBytes);
            out.write(eocd);
            out.flush();
            offset = cdOffset + cdBytes.length + eocd.length;
        }

        private byte[] buildEocd(int count, long cdSize, long cdOffset) throws IOException {
            ByteArrayOutputStream eocd = new ByteArrayOutputStream();
            eocd.write(le32(0x06054b50));
            eocd.write(le16(0));
            eocd.write(le16(0));
            eocd.write(le16(count));
            eocd.write(le16(count));
            eocd.write(le32((int) cdSize));
            eocd.write(le32((int) cdOffset));
            eocd.write(le16(0));
            return eocd.toByteArray();
        }
    }


    // ------------------------------------------------------------------
    // Patch byte libmatchserver.so (daftar terpusat: MatchServerPatches)
    // ------------------------------------------------------------------

    /** Mengumpulkan byte di offset patch selagi entri mengalir lewat. */
    static final class MatchServerChecker {
        private final byte[][] captured =
                new byte[MatchServerPatches.PATCHES.length][];
        private long position = 0;

        void feed(byte[] buf, int off, int len) {
            long chunkStart = position;
            long chunkEnd = position + len;
            for (int i = 0; i < MatchServerPatches.PATCHES.length; i++) {
                MatchServerPatches.BytePatch patch = MatchServerPatches.PATCHES[i];
                long start = patch.fileOffset;
                long end = start + patch.original.length;
                if (end <= chunkStart || start >= chunkEnd) {
                    continue;
                }
                if (captured[i] == null) {
                    captured[i] = new byte[patch.original.length];
                }
                int from = (int) Math.max(0, start - chunkStart);
                int to = (int) Math.min(len, end - chunkStart);
                int dest = (int) (chunkStart + from - start);
                System.arraycopy(buf, off + from, captured[i], dest, to - from);
            }
            position = chunkEnd;
        }

        /** @return {jumlah akan diterapkan, jumlah sudah terpasang} */
        int[] verify() throws IOException {
            int toApply = 0;
            int already = 0;
            for (int i = 0; i < MatchServerPatches.PATCHES.length; i++) {
                MatchServerPatches.BytePatch patch = MatchServerPatches.PATCHES[i];
                if (position < patch.fileOffset + patch.original.length
                        || captured[i] == null) {
                    throw new IOException("libmatchserver.so terlalu kecil ("
                            + position + " byte) untuk patch di offset 0x"
                            + Long.toHexString(patch.fileOffset) + " ("
                            + patch.description + "). Patch ditolak.");
                }
                if (Arrays.equals(captured[i], patch.patched)) {
                    already++;
                } else if (Arrays.equals(captured[i], patch.original)) {
                    toApply++;
                } else {
                    throw new IOException("Byte libmatchserver.so di offset 0x"
                            + Long.toHexString(patch.fileOffset) + " tidak cocok: "
                            + "ditemukan " + MatchServerPatches.hex(captured[i])
                            + ", diharapkan asli " + MatchServerPatches.hex(patch.original)
                            + " atau sudah terpatch "
                            + MatchServerPatches.hex(patch.patched) + " ("
                            + patch.description + "). Patch ditolak.");
                }
            }
            return new int[]{toApply, already};
        }
    }

    /** Periksa byte patch pada entri mentah ZIP (validasi, sebelum output dibuka). */
    private static int[] checkMatchServerRaw(InputStream raw, int method, long compSize)
            throws Exception {
        MatchServerChecker checker = new MatchServerChecker();
        byte[] buf = new byte[BUFFER];
        if (method == ZipEntry.STORED) {
            long remaining = compSize;
            while (remaining > 0) {
                int n = raw.read(buf, 0, (int) Math.min(buf.length, remaining));
                if (n < 0) {
                    throw new EOFException("ZIP terpotong di libmatchserver.so.");
                }
                checker.feed(buf, 0, n);
                remaining -= n;
            }
        } else if (method == ZipEntry.DEFLATED) {
            LimitedInputStream limited = new LimitedInputStream(raw, compSize);
            InflaterInputStream iis = new InflaterInputStream(limited, new Inflater(true));
            int n;
            while ((n = iis.read(buf)) >= 0) {
                checker.feed(buf, 0, n);
            }
            // Jangan close iis (menutup stream mentah di bawahnya). Inflater
            // boleh berhenti sebelum menghabiskan data terkompresi; lewati
            // sisanya agar posisi stream tepat di header entri berikutnya.
            skipFully(raw, limited.remaining);
        } else {
            throw new NeedFallback("metode kompresi libmatchserver.so " + method);
        }
        return checker.verify();
    }

    private static final class LimitedInputStream extends InputStream {
        private final InputStream in;
        long remaining;

        LimitedInputStream(InputStream in, long limit) {
            this.in = in;
            this.remaining = limit;
        }

        @Override
        public int read() throws IOException {
            if (remaining <= 0) {
                return -1;
            }
            int b = in.read();
            if (b >= 0) {
                remaining--;
            }
            return b;
        }

        @Override
        public int read(byte[] buf, int off, int len) throws IOException {
            if (remaining <= 0) {
                return -1;
            }
            int n = in.read(buf, off, (int) Math.min(len, remaining));
            if (n > 0) {
                remaining -= n;
            }
            return n;
        }
    }

    /**
     * Terapkan patch byte pada berkas spool libmatchserver.so.
     * Idempotent; menolak bila byte tidak cocok dengan asli maupun hasil.
     *
     * @return {jumlah diterapkan, jumlah sudah terpasang}
     */
    static int[] applyMatchServerPatches(File file) throws IOException {
        int applied = 0;
        int already = 0;
        RandomAccessFile raf = new RandomAccessFile(file, "rw");
        try {
            for (MatchServerPatches.BytePatch patch : MatchServerPatches.PATCHES) {
                if (raf.length() < patch.fileOffset + patch.original.length) {
                    throw new IOException("libmatchserver.so terlalu kecil ("
                            + raf.length() + " byte) untuk patch di offset 0x"
                            + Long.toHexString(patch.fileOffset) + " ("
                            + patch.description + "). Patch ditolak.");
                }
                byte[] current = new byte[patch.original.length];
                raf.seek(patch.fileOffset);
                raf.readFully(current);
                if (Arrays.equals(current, patch.patched)) {
                    already++;
                } else if (Arrays.equals(current, patch.original)) {
                    raf.seek(patch.fileOffset);
                    raf.write(patch.patched);
                    applied++;
                } else {
                    throw new IOException("Byte libmatchserver.so di offset 0x"
                            + Long.toHexString(patch.fileOffset) + " tidak cocok: "
                            + "ditemukan " + MatchServerPatches.hex(current)
                            + ", diharapkan asli " + MatchServerPatches.hex(patch.original)
                            + " atau sudah terpatch "
                            + MatchServerPatches.hex(patch.patched) + " ("
                            + patch.description + "). Patch ditolak.");
                }
            }
        } finally {
            raf.close();
        }
        return new int[]{applied, already};
    }

    private static long crcOfFile(File file) throws IOException {
        CRC32 crc = new CRC32();
        InputStream in = new BufferedInputStream(new FileInputStream(file), BUFFER);
        try {
            byte[] buf = new byte[BUFFER];
            int n;
            while ((n = in.read(buf)) >= 0) {
                crc.update(buf, 0, n);
            }
        } finally {
            in.close();
        }
        return crc.getValue();
    }

    // ------------------------------------------------------------------
    // Utilitas
    // ------------------------------------------------------------------

    private static final class Spooled {
        File file;
        long size;
        long crc;
    }

    private static Spooled spool(InputStream in, File spoolDir) throws IOException {
        File file = File.createTempFile("ff22patch-", ".tmp", spoolDir);
        CRC32 crc = new CRC32();
        long size = 0;
        OutputStream out = new FileOutputStream(file);
        try {
            byte[] buf = new byte[BUFFER];
            int n;
            while ((n = in.read(buf)) >= 0) {
                if (n == 0) {
                    continue;
                }
                crc.update(buf, 0, n);
                out.write(buf, 0, n);
                size += n;
            }
        } finally {
            out.close();
        }
        Spooled s = new Spooled();
        s.file = file;
        s.size = size;
        s.crc = crc.getValue();
        return s;
    }

    private static void drain(InputStream in) throws IOException {
        byte[] buf = new byte[BUFFER];
        while (in.read(buf) >= 0) {
            // buang
        }
    }

    private static String hashEntryData(InputStream raw, int method, long compSize)
            throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        InputStream limited = new LimitedInputStream(raw, compSize);
        InputStream data;
        if (method == ZipEntry.STORED) {
            data = limited;
        } else if (method == ZipEntry.DEFLATED) {
            data = new InflaterInputStream(limited, new Inflater(true));
        } else {
            throw new NeedFallback("metode kompresi entri identitas " + method);
        }
        byte[] buf = new byte[BUFFER];
        int n;
        while ((n = data.read(buf)) >= 0) {
            if (n > 0) digest.update(buf, 0, n);
        }
        return hex(digest.digest());
    }

    private static byte[] readEntryData(InputStream raw, int method, long compSize, long size)
            throws Exception {
        if (compSize > 64L * 1024 * 1024) {
            throw new NeedFallback("AndroidManifest.xml terlalu besar untuk pindai cepat");
        }
        byte[] comp = new byte[(int) compSize];
        readFully(raw, comp, 0, comp.length);
        if (method == ZipEntry.STORED) {
            return comp;
        }
        if (method == ZipEntry.DEFLATED) {
            InflaterInputStream iis = new InflaterInputStream(
                    new ByteArrayInputStream(comp), new Inflater(true));
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[BUFFER];
            int n;
            while ((n = iis.read(buf)) >= 0) {
                out.write(buf, 0, n);
                if (out.size() > 64 * 1024 * 1024) {
                    throw new IOException("AndroidManifest.xml hasil inflate terlalu besar.");
                }
            }
            iis.close();
            return out.toByteArray();
        }
        throw new NeedFallback("metode kompresi manifest " + method);
    }

    private static long[] parseZip64Extra(byte[] extra) {
        int pos = 0;
        while (pos + 4 <= extra.length) {
            int id = u16(extra, pos);
            int len = u16(extra, pos + 2);
            pos += 4;
            if (id == 0x0001) {
                int count = Math.min(len / 8, 2);
                long[] values = new long[count];
                for (int i = 0; i < count; i++) {
                    long v = 0;
                    for (int b = 7; b >= 0; b--) {
                        v = (v << 8) | (extra[pos + i * 8 + b] & 0xFFL);
                    }
                    values[i] = v;
                }
                return values;
            }
            pos += len;
        }
        return new long[0];
    }

    private static void readFully(InputStream in, byte[] buf, int off, int len)
            throws IOException {
        int pos = off;
        int end = off + len;
        while (pos < end) {
            int n = in.read(buf, pos, end - pos);
            if (n < 0) {
                throw new EOFException("ZIP terpotong di tengah header/data.");
            }
            pos += n;
        }
    }

    private static void skipFully(InputStream in, long count) throws IOException {
        long remaining = count;
        byte[] buf = new byte[BUFFER];
        while (remaining > 0) {
            long skipped = in.skip(remaining);
            if (skipped > 0) {
                remaining -= skipped;
                continue;
            }
            int n = in.read(buf, 0, (int) Math.min(buf.length, remaining));
            if (n < 0) {
                throw new EOFException("ZIP terpotong saat melewati entri.");
            }
            remaining -= n;
        }
    }

    private static int[] dosDateTime(long timeMillis) {
        Calendar cal = Calendar.getInstance();
        if (timeMillis > 0) {
            cal.setTimeInMillis(timeMillis);
        } else {
            cal.set(1980, Calendar.JANUARY, 1, 0, 0, 0);
        }
        int year = cal.get(Calendar.YEAR);
        if (year < 1980) {
            return new int[]{0, (1 << 5) | 1};
        }
        if (year > 2107) {
            year = 2107;
        }
        int dosTime = (cal.get(Calendar.HOUR_OF_DAY) << 11)
                | (cal.get(Calendar.MINUTE) << 5)
                | (cal.get(Calendar.SECOND) / 2);
        int dosDate = ((year - 1980) << 9)
                | ((cal.get(Calendar.MONTH) + 1) << 5)
                | cal.get(Calendar.DAY_OF_MONTH);
        return new int[]{dosTime, dosDate};
    }

    static int u16(byte[] b, int off) {
        return (b[off] & 0xFF) | ((b[off + 1] & 0xFF) << 8);
    }

    static int u32(byte[] b, int off) {
        return (b[off] & 0xFF) | ((b[off + 1] & 0xFF) << 8)
                | ((b[off + 2] & 0xFF) << 16) | ((b[off + 3] & 0xFF) << 24);
    }

    static long u32u(byte[] b, int off) {
        return u32(b, off) & 0xFFFFFFFFL;
    }

    static byte[] le16(int v) {
        return new byte[]{(byte) v, (byte) (v >>> 8)};
    }

    static byte[] le32(int v) {
        return ApkSignerV2.le32(v);
    }
}
