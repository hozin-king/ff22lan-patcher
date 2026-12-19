package com.smokeydev.ff22lan;

import android.content.Context;
import android.util.Log;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.security.MessageDigest;
import java.util.Arrays;

/**
 * Overlay mode Patch Minimal+Mabar: mabar/social/moderasi/log +
 * antrean Play BR Ranked LAN di atas server asli bersih.
 * Tanpa dummy/marquee/pet, tanpa mengubah
 * version.js, download resource, profil, atau state akun.
 *
 * v2.32: berkas overlay wajib diterapkan dan diverifikasi SHA-256 pada
 * setiap start host, termasuk di atas pohon server lama. Penanda
 * .ff22minimal-gm-overlay.txt hanya ditulis bila semua berkas
 * terbukti sama persis dengan aset di APK. Data/profil tidak disentuh.
 * v2.34 full offline: splash/activity/login-desc jawab lokal tanpa
 * URL internet, deteksi IP anti-hang, BR Ranked antrean+matchserver
 * lokal (alamat dari socket klien). version.js/download asli utuh.
 */
final class GmOverlay {
    private static final String TAG = "FF22Gm";
    private static final String OVERLAY_VERSION = "2.56.0";
    private static final String MARKER_NAME =
            ".ff22minimal-gm-overlay.txt";
    private static final String RELEASE_DIR =
            "ff22server/releases/9f746cbe49310f0ed23f6841";
    // Tujuan di pohon server perangkat.
    private static final String[] DEST_FILES = new String[]{
            "src/events/index.js",
            "src/handlers/BatchGetSelectedProfiles.js",
            "src/handlers/CSRanked.js",
            "src/handlers/ConfirmFriendRequest.js",
            "src/handlers/FuzzySearchAccountByName.js",
            "src/handlers/GetAccountInfoByAccountID.js",
            "src/handlers/GetActivityDesc.js",
            "src/handlers/GetAgoraToken.js",
            "src/handlers/GetBackpack.js",
            "src/handlers/GetFriend.js",
            "src/handlers/GetLoginData.js",
            "src/handlers/Leaderboard.js",
            "src/handlers/LoginGetDesc.js",
            "src/handlers/LoginGetSplash.js",
            "src/handlers/ProfileSocial.js",
            "src/handlers/RequestAddingFriend.js",
            "src/handlers/SendMatchLikeInfo.js",
            "src/handlers/_csrank.js",
            "src/lan/profiles.js",
            "src/routes/eventsWeb.js",
            "src/servers/tcp.js",
            "src/tcp/_chatModeration.js",
            "src/tcp/_socialChat.js",
            "src/tcp/gateway.js",
            "src/tcp/groups.js",
            "src/tcp/handlers/ChannelChat.js",
            "src/tcp/handlers/ChatReport.js",
            "src/tcp/handlers/GroupOps.js",
            "src/tcp/handlers/MatchmakingGroupStart.js",
            "src/tcp/handlers/MatchmakingStart.js",
            "src/tcp/matchmaker.js",
            "src/tcp/rooms.js",
            "src/utils/address.js",
            "src/utils/eventLog.js",
            "src/handlers/ZGuildSocial.js",
            "src/handlers/ZMatchHistory.js",
            "src/handlers/ZSettingsSync.js",
            "src/tcp/_roommaps.js",
            "src/tcp/handlers/RoomChangeAvailableMaps.js",
            "src/tcp/handlers/RoomCreateRule.js",
            "src/utils/guild.js",
            "src/utils/settingsSync.js",
            "src/utils/socialCloud.js"
    };
    // Nama aset di dalam APK hasil patch. Patcher menyalin isi
    // server-minimal-gm/src apa adanya, jadi aset TIDAK berawalan
    // src/. v2.30/v2.31 membaca "src/events/..." dari aset sehingga
    // overlay gagal diam-diam di perangkat.
    private static final String[] ASSET_FILES = new String[]{
            "ff22patch-minimal-gm/events/index.js",
            "ff22patch-minimal-gm/handlers/BatchGetSelectedProfiles.js",
            "ff22patch-minimal-gm/handlers/CSRanked.js",
            "ff22patch-minimal-gm/handlers/ConfirmFriendRequest.js",
            "ff22patch-minimal-gm/handlers/FuzzySearchAccountByName.js",
            "ff22patch-minimal-gm/handlers/GetAccountInfoByAccountID.js",
            "ff22patch-minimal-gm/handlers/GetActivityDesc.js",
            "ff22patch-minimal-gm/handlers/GetAgoraToken.js",
            "ff22patch-minimal-gm/handlers/GetBackpack.js",
            "ff22patch-minimal-gm/handlers/GetFriend.js",
            "ff22patch-minimal-gm/handlers/GetLoginData.js",
            "ff22patch-minimal-gm/handlers/Leaderboard.js",
            "ff22patch-minimal-gm/handlers/LoginGetDesc.js",
            "ff22patch-minimal-gm/handlers/LoginGetSplash.js",
            "ff22patch-minimal-gm/handlers/ProfileSocial.js",
            "ff22patch-minimal-gm/handlers/RequestAddingFriend.js",
            "ff22patch-minimal-gm/handlers/SendMatchLikeInfo.js",
            "ff22patch-minimal-gm/handlers/_csrank.js",
            "ff22patch-minimal-gm/lan/profiles.js",
            "ff22patch-minimal-gm/routes/eventsWeb.js",
            "ff22patch-minimal-gm/servers/tcp.js",
            "ff22patch-minimal-gm/tcp/_chatModeration.js",
            "ff22patch-minimal-gm/tcp/_socialChat.js",
            "ff22patch-minimal-gm/tcp/gateway.js",
            "ff22patch-minimal-gm/tcp/groups.js",
            "ff22patch-minimal-gm/tcp/handlers/ChannelChat.js",
            "ff22patch-minimal-gm/tcp/handlers/ChatReport.js",
            "ff22patch-minimal-gm/tcp/handlers/GroupOps.js",
            "ff22patch-minimal-gm/tcp/handlers/MatchmakingGroupStart.js",
            "ff22patch-minimal-gm/tcp/handlers/MatchmakingStart.js",
            "ff22patch-minimal-gm/tcp/matchmaker.js",
            "ff22patch-minimal-gm/tcp/rooms.js",
            "ff22patch-minimal-gm/utils/address.js",
            "ff22patch-minimal-gm/utils/eventLog.js",
            "ff22patch-minimal-gm/handlers/ZGuildSocial.js",
            "ff22patch-minimal-gm/handlers/ZMatchHistory.js",
            "ff22patch-minimal-gm/handlers/ZSettingsSync.js",
            "ff22patch-minimal-gm/tcp/_roommaps.js",
            "ff22patch-minimal-gm/tcp/handlers/RoomChangeAvailableMaps.js",
            "ff22patch-minimal-gm/tcp/handlers/RoomCreateRule.js",
            "ff22patch-minimal-gm/utils/guild.js",
            "ff22patch-minimal-gm/utils/settingsSync.js",
            "ff22patch-minimal-gm/utils/socialCloud.js"
    };

    private GmOverlay() {
    }

    /**
     * Bila pohon server di perangkat bekas patch penuh (penanda
     * _dummy.js), buang pohon kode server itu saja supaya unpack
     * berikutnya mengambil server asli bersih dari vault. Data akun
     * (ff22server/data) dan profil lokal berada di luar pohon ini
     * dan tidak disentuh. Pohon lama lain tidak dibuang: dua berkas
     * overlay di bawah wajib menimpanya pada setiap start.
     */
    static void prepareCleanTree(Context context) {
        try {
            File release = new File(context.getFilesDir(), RELEASE_DIR);
            File dummyMarker = new File(release, "src/handlers/_dummy.js");
            if (!dummyMarker.exists()) {
                return;
            }
            Log.i(TAG, "pohon server bekas patch penuh terdeteksi; "
                    + "pohon kode dibuang agar unpack server asli bersih "
                    + "(data/profil tidak disentuh)");
            deleteRecursively(release);
        } catch (Throwable th) {
            Log.w(TAG, "prepareCleanTree gagal: " + th.getMessage());
        }
    }

    static boolean apply(Context context, File releaseDir) {
        // Overlay root yang LEBIH BARU dari aset APK ini tidak boleh
        // ditimpa balik tiap start (mode Root v2.38: pasang overlay
        // baru tanpa patch APK ulang). Hanya dihormati bila penanda
        // root terbukti: versi > versi APK dan hash tiap berkas di
        // penanda cocok dengan isi disk. Penanda rusak/basi jatuh ke
        // jalur normal di bawah (aset APK menimpa + verifikasi).
        String rootVersion = verifiedNewerRootMarker(releaseDir);
        if (rootVersion != null) {
            Log.i(TAG, "overlay root v" + rootVersion
                    + " lebih baru dari aset APK v" + OVERLAY_VERSION
                    + " dan terverifikasi hash; tidak ditimpa");
            return true;
        }
        StringBuilder marker = new StringBuilder();
        marker.append("version=").append(OVERLAY_VERSION).append('\n');
        boolean allVerified = true;
        for (int i = 0; i < DEST_FILES.length; i++) {
            String rel = DEST_FILES[i];
            try {
                byte[] wanted = readAsset(context, ASSET_FILES[i]);
                String wantedHash = sha256Hex(wanted);
                File dest = new File(releaseDir, rel);
                boolean alreadySame = dest.isFile()
                        && Arrays.equals(readFile(dest), wanted);
                if (!alreadySame) {
                    writeAtomically(dest, wanted);
                }
                byte[] onDisk = readFile(dest);
                String onDiskHash = sha256Hex(onDisk);
                if (!Arrays.equals(onDisk, wanted)
                        || !wantedHash.equals(onDiskHash)) {
                    throw new IOException("verifikasi hash tidak cocok");
                }
                marker.append(rel).append('=').append(wanted.length)
                        .append('|').append(wantedHash).append('\n');
                Log.i(TAG, "overlay mabar v" + OVERLAY_VERSION + " "
                        + (alreadySame ? "sudah sama" : "diterapkan")
                        + " terverifikasi: " + rel + " ("
                        + wanted.length + " byte, sha256="
                        + wantedHash + ")");
            } catch (Throwable th) {
                allVerified = false;
                Log.e(TAG, "overlay mabar v" + OVERLAY_VERSION
                        + " GAGAL untuk " + rel + ": " + th.getMessage());
            }
        }
        File markerFile = new File(releaseDir, MARKER_NAME);
        try {
            if (allVerified) {
                writeAtomically(markerFile,
                        marker.toString().getBytes("UTF-8"));
                Log.i(TAG, "overlay mabar v" + OVERLAY_VERSION
                        + " lengkap terverifikasi " + DEST_FILES.length + "/" + DEST_FILES.length + "; penanda "
                        + MARKER_NAME + " ditulis");
            } else if (markerFile.exists()) {
                markerFile.delete();
                Log.e(TAG, "overlay mabar v" + OVERLAY_VERSION
                        + " tidak lengkap; penanda lama dihapus");
            }
        } catch (Throwable th) {
            allVerified = false;
            Log.e(TAG, "penanda overlay mabar gagal: " + th.getMessage());
        }
        return allVerified;
    }

    /**
     * Versi penanda root bila lebih baru dari OVERLAY_VERSION dan
     * semua baris rel=size|sha256 cocok dengan berkas di disk;
     * selain itu null. Format penanda sama dengan yang ditulis
     * apply() dan RootOverlay patcher (version=X.Y.Z-root).
     */
    private static String verifiedNewerRootMarker(File releaseDir) {
        try {
            File markerFile = new File(releaseDir, MARKER_NAME);
            if (!markerFile.isFile()) {
                return null;
            }
            String text = new String(readFile(markerFile), "UTF-8");
            String version = null;
            int checked = 0;
            for (String line : text.split("\n")) {
                line = line.trim();
                if (line.length() == 0) {
                    continue;
                }
                if (line.startsWith("version=")) {
                    version = line.substring("version=".length());
                    continue;
                }
                int eq = line.indexOf('=');
                int bar = line.lastIndexOf('|');
                if (eq <= 0 || bar <= eq) {
                    return null;
                }
                String rel = line.substring(0, eq);
                if (rel.startsWith("/") || rel.contains("..")) {
                    return null;
                }
                long size = Long.parseLong(line.substring(eq + 1, bar));
                String hash = line.substring(bar + 1);
                File dest = new File(releaseDir, rel);
                if (!dest.isFile() || dest.length() != size
                        || !hash.equals(sha256Hex(readFile(dest)))) {
                    return null;
                }
                checked++;
            }
            if (version == null || checked == 0
                    || compareVersions(version, OVERLAY_VERSION) <= 0) {
                return null;
            }
            return version;
        } catch (Throwable th) {
            Log.w(TAG, "penanda overlay root tidak terbukti: "
                    + th.getMessage());
            return null;
        }
    }

    /** Banding X.Y.Z (akhiran -root diabaikan); >0 bila a lebih baru. */
    private static int compareVersions(String a, String b) {
        int[] pa = parseVersion(a);
        int[] pb = parseVersion(b);
        for (int i = 0; i < 3; i++) {
            if (pa[i] != pb[i]) {
                return pa[i] - pb[i];
            }
        }
        return 0;
    }

    private static int[] parseVersion(String v) {
        int[] out = new int[]{0, 0, 0};
        String core = v == null ? "" : v.split("-")[0];
        String[] parts = core.split("\\.");
        for (int i = 0; i < Math.min(3, parts.length); i++) {
            try {
                out[i] = Integer.parseInt(parts[i].trim());
            } catch (NumberFormatException ignored) {
                out[i] = 0;
            }
        }
        return out;
    }

    private static void writeAtomically(File dest, byte[] data)
            throws IOException {
        File parent = dest.getParentFile();
        if (parent != null && !parent.exists()) {
            parent.mkdirs();
        }
        File tmp = new File(parent, dest.getName() + ".gm-tmp");
        FileOutputStream out = new FileOutputStream(tmp);
        try {
            out.write(data);
            out.getFD().sync();
        } finally {
            out.close();
        }
        if (!tmp.renameTo(dest)) {
            FileOutputStream direct = new FileOutputStream(dest);
            try {
                direct.write(data);
                direct.getFD().sync();
            } finally {
                direct.close();
            }
            tmp.delete();
        }
    }

    private static String sha256Hex(byte[] data) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(data);
        StringBuilder sb = new StringBuilder(digest.length * 2);
        for (byte b : digest) {
            sb.append(Character.forDigit((b >> 4) & 0xf, 16));
            sb.append(Character.forDigit(b & 0xf, 16));
        }
        return sb.toString();
    }

    private static void deleteRecursively(File file) throws IOException {
        if (file.isDirectory()) {
            File[] children = file.listFiles();
            if (children != null) {
                for (File child : children) {
                    deleteRecursively(child);
                }
            }
        }
        if (file.exists() && !file.delete()) {
            throw new IOException("gagal menghapus " + file.getAbsolutePath());
        }
    }

    private static byte[] readAsset(Context context, String name)
            throws IOException {
        InputStream in = context.getAssets().open(name);
        try {
            return readAll(in);
        } finally {
            in.close();
        }
    }

    private static byte[] readFile(File file) throws IOException {
        InputStream in = new FileInputStream(file);
        try {
            return readAll(in);
        } finally {
            in.close();
        }
    }

    private static byte[] readAll(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int n;
        while ((n = in.read(buffer)) >= 0) {
            out.write(buffer, 0, n);
        }
        return out.toByteArray();
    }
}
