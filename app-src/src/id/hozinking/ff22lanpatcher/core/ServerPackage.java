package id.hozinking.ff22lanpatcher.core;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLConnection;
import java.security.MessageDigest;

/**
 * Server lengkap FF22LAN tidak lagi tertanam di APK patcher (patcher
 * tetap kecil). Paketnya disimpan sebagai aset rilis GitHub terpisah
 * (tag tetap {@code server-v1}); patcher mengunduhnya sekali,
 * memverifikasi ukuran + SHA-256, lalu menyimpannya sebagai cache di
 * folder berkas aplikasi. Patch berikutnya memakai cache tanpa unduh.
 *
 * Fallback jelas: cache valid selalu dipakai lebih dulu; bila unduhan
 * gagal dan tidak ada cache valid, patch berhenti dengan pesan yang
 * menyebut penyebabnya — tidak diam-diam patch tanpa server lengkap.
 * Bila server diperbarui, terbitkan tag server-vN baru dan naikkan
 * konstanta di sini (URL + ukuran + hash) bersamaan.
 */
public final class ServerPackage {

    public static final String FILE_NAME = "ff22server-full.zip";
    public static final String DOWNLOAD_URL =
            "https://github.com/hozin-king/ff22lan-patcher/releases/download/"
                    + "server-v1/ff22server-full.zip";
    public static final long EXPECTED_SIZE = 15149798L;
    public static final String EXPECTED_SHA256 =
            "be52df318f737a2569fcaf61e7ebcaa5552457a4f363e21885ff60d3f6c3b9c4";

    private ServerPackage() {
    }

    public interface Listener {
        void onProgress(int percent, String message);

        void onLog(String message);
    }

    /**
     * Pastikan paket server lengkap tersedia dan terverifikasi di
     * {@code cacheDir}. Mengembalikan berkas cache siap pakai.
     */
    public static File ensureCached(File cacheDir, Listener listener)
            throws IOException {
        return ensureCached(cacheDir, DOWNLOAD_URL, EXPECTED_SIZE,
                EXPECTED_SHA256, listener);
    }

    static File ensureCached(File cacheDir, String url, long expectedSize,
            String expectedSha256, Listener listener) throws IOException {
        if (!cacheDir.isDirectory() && !cacheDir.mkdirs()) {
            throw new IOException("Folder cache server tidak bisa dibuat: "
                    + cacheDir);
        }
        File cached = new File(cacheDir, FILE_NAME);
        if (isValid(cached, expectedSize, expectedSha256)) {
            log(listener, "Server lengkap sudah ada di cache ("
                    + (expectedSize / 1048576L) + " MB), tidak unduh lagi.");
            return cached;
        }
        if (cached.isFile()) {
            log(listener, "Cache server lengkap rusak/berbeda, unduh ulang.");
            //noinspection ResultOfMethodCallIgnored
            cached.delete();
        }
        File part = new File(cacheDir, FILE_NAME + ".part");
        try {
            download(url, part, expectedSize, listener);
        } catch (IOException e) {
            //noinspection ResultOfMethodCallIgnored
            part.delete();
            throw new IOException("Gagal mengunduh server lengkap dari GitHub ("
                    + e.getMessage() + "). Patch butuh paket ini sekali saja; "
                    + "nyalakan internet lalu tekan Patch lagi. "
                    + "Hasil lama tidak ditimpa.", e);
        }
        if (!isValid(part, expectedSize, expectedSha256)) {
            //noinspection ResultOfMethodCallIgnored
            part.delete();
            throw new IOException("Unduhan server lengkap tidak cocok "
                    + "(ukuran/hash berbeda), dibuang. Coba Patch lagi; "
                    + "bila tetap gagal, paket di GitHub perlu diperbarui.");
        }
        if (!part.renameTo(cached)) {
            //noinspection ResultOfMethodCallIgnored
            part.delete();
            throw new IOException("Tidak bisa menyimpan cache server lengkap.");
        }
        log(listener, "Server lengkap terunduh dan terverifikasi (SHA-256 cocok).");
        return cached;
    }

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
            Listener listener) throws IOException {
        log(listener, "Mengunduh server lengkap dari GitHub ("
                + (expectedSize / 1048576L) + " MB, sekali saja)…");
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
                    if (listener != null && expectedSize > 0) {
                        int percent = (int) Math.min(100,
                                done * 100 / expectedSize);
                        if (percent != lastPercent) {
                            lastPercent = percent;
                            listener.onProgress(percent,
                                    "Mengunduh server lengkap… " + percent + "%");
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

    static String sha256Hex(File file) throws IOException {
        MessageDigest md;
        try {
            md = MessageDigest.getInstance("SHA-256");
        } catch (Exception e) {
            throw new IOException("SHA-256 tidak tersedia", e);
        }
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
        StringBuilder sb = new StringBuilder(64);
        for (byte b : md.digest()) {
            sb.append(String.format("%02x", b & 0xff));
        }
        return sb.toString();
    }

    private static void log(Listener listener, String message) {
        if (listener != null) {
            listener.onLog(message);
        }
    }
}
