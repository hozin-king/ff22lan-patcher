package id.hozinking.ff22lanpatcher.core;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Pindai APK rekursif via root di semua storage untuk picker
 * internal. Picker lama hanya mendaftar satu folder lewat File
 * biasa: scoped storage menyembunyikan APK milik aplikasi lain
 * di Download, daftar folder tidak kosong sehingga fallback
 * root tidak pernah jalan, dan APK Kas tidak tampil. Sekarang
 * picker memindai rekursif semua storage lewat root dan hanya
 * menampilkan berkas .apk.
 *
 * Kelas murni (tanpa Android) supaya skrip + parser bisa diuji
 * simulasi di JVM dengan pohon storage palsu.
 */
public final class ApkScan {

    public static final int MAX_RESULTS = 1000;

    /** Akar storage yang dipindai: internal, SD card, media_rw. */
    public static final String[] DEFAULT_ROOTS = new String[]{
            "/storage/emulated/0",
            "/sdcard",
            "/storage",
            "/mnt/media_rw",
    };

    public static final class Entry {
        public final String name;
        public final String path;
        public final long size;
        public final long mtime;

        public Entry(String path, long size, long mtime) {
            this.path = path;
            int slash = path.lastIndexOf('/');
            this.name = slash >= 0 ? path.substring(slash + 1) : path;
            this.size = size;
            this.mtime = mtime;
        }

        @Override
        public String toString() {
            long mb = size / (1024 * 1024);
            return name + (size > 0 ? "  (" + mb + " MB)" : "")
                    + "\n" + parentDir();
        }

        public String parentDir() {
            int slash = path.lastIndexOf('/');
            return slash > 0 ? path.substring(0, slash) : "/";
        }
    }

    private ApkScan() {
    }

    private static String quote(String path) {
        if (path == null || path.indexOf('\'') >= 0
                || path.indexOf('\n') >= 0) {
            throw new IllegalArgumentException("jalur tidak aman: " + path);
        }
        return "'" + path + "'";
    }

    /**
     * Skrip root: find rekursif .apk (huruf besar/kecil) di semua
     * akar yang ada, keluaran per baris "ukuran|mtime|path".
     * Akar duplikat alias (/sdcard = /storage/emulated/0) dibuang
     * parser; find dibatasi MAX_RESULTS baris supaya storage
     * raksasa tidak membuat picker macet.
     */
    public static String buildScanScript(String... roots) {
        String[] use = roots == null || roots.length == 0
                ? DEFAULT_ROOTS : roots;
        StringBuilder sb = new StringBuilder();
        sb.append("ROOTS=\"\"\n");
        for (String root : use) {
            // /storage dan /mnt/media_rw: tiap subfolder adalah
            // volume sendiri (SD card UUID, USB); /storage/emulated
            // dilewati karena sudah dicakup /storage/emulated/0.
            if ("/storage".equals(root) || "/mnt/media_rw".equals(root)) {
                sb.append("for d in ").append(quote(root))
                        .append("/*; do [ -d \"$d\" ] || continue; ")
                        .append("case \"$d\" in */emulated|*/self) continue;;")
                        .append(" esac; ROOTS=\"$ROOTS $d\"; done\n");
            } else {
                sb.append("[ -d ").append(quote(root))
                        .append(" ] && ROOTS=\"$ROOTS ").append(root)
                        .append("\"\n");
            }
        }
        sb.append("[ -n \"$ROOTS\" ] || { echo \"SCAN_FAIL tidak ada"
                + " storage\"; exit 1; }\n");
        // stat per berkas lewat -exec +: satu proses untuk banyak
        // berkas. Bila stat toybox gagal, jatuh ke daftar path saja.
        sb.append("OUT=$(find $ROOTS -type f -iname '*.apk'"
                + " -exec stat -c '%s|%Y|%n' {} + 2>/dev/null"
                + " | head -n ").append(MAX_RESULTS).append(")\n");
        sb.append("if [ -z \"$OUT\" ]; then OUT=$(find $ROOTS -type f"
                + " -iname '*.apk' 2>/dev/null | head -n ")
                .append(MAX_RESULTS).append("); fi\n");
        sb.append("printf '%s\\n' \"$OUT\"\n");
        sb.append("echo \"SCAN_OK ROOT_OK\"\n");
        return sb.toString();
    }

    /**
     * Parse keluaran skrip: baris "ukuran|mtime|path" atau path
     * polos. Hanya .apk, duplikat path + alias /sdcard dibuang,
     * urut mtime terbaru dulu lalu nama.
     */
    public static List<Entry> parseScanOutput(String output) {
        Map<String, Entry> byPath = new LinkedHashMap<String, Entry>();
        if (output != null) {
            for (String raw : output.split("\n")) {
                String line = raw.trim();
                if (line.length() == 0 || "SCAN_OK".equals(line)
                        || line.startsWith("SCAN_FAIL")
                        || line.startsWith("ROOT_FAIL")) {
                    continue;
                }
                long size = 0;
                long mtime = 0;
                String path = line;
                String[] parts = line.split("\\|", 3);
                if (parts.length == 3 && parts[2].startsWith("/")) {
                    try {
                        size = Long.parseLong(parts[0].trim());
                        mtime = Long.parseLong(parts[1].trim());
                        path = parts[2].trim();
                    } catch (NumberFormatException ignored) {
                        path = line;
                    }
                }
                if (!path.startsWith("/")
                        || !path.toLowerCase().endsWith(".apk")) {
                    continue;
                }
                String key = normalize(path);
                Entry old = byPath.get(key);
                if (old == null || size > old.size) {
                    byPath.put(key, new Entry(path, size, mtime));
                }
            }
        }
        List<Entry> out = new ArrayList<Entry>(byPath.values());
        Collections.sort(out, new Comparator<Entry>() {
            @Override
            public int compare(Entry a, Entry b) {
                if (a.mtime != b.mtime) {
                    return a.mtime > b.mtime ? -1 : 1;
                }
                return a.name.compareToIgnoreCase(b.name);
            }
        });
        return out;
    }

    /** /sdcard/X dan /storage/emulated/0/X adalah berkas sama. */
    static String normalize(String path) {
        if (path.startsWith("/sdcard/")) {
            return "/storage/emulated/0/" + path.substring(8);
        }
        if (path.startsWith("/storage/self/primary/")) {
            return "/storage/emulated/0/"
                    + path.substring("/storage/self/primary/".length());
        }
        return path;
    }
}
