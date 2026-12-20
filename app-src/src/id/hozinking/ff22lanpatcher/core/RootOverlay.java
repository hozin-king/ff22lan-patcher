package id.hozinking.ff22lanpatcher.core;

import java.security.MessageDigest;
import java.util.List;

/**
 * Mode ROOT v2.38: terapkan overlay server Minimal+Mabar langsung ke
 * folder game yang sudah terpasang, tanpa patch APK ulang.
 *
 * Syaratnya APK game yang terpasang sudah hasil Patch Minimal+Mabar
 * (dex mabar ada di game; mode root tidak mengubah APK sama
 * sekali). Yang disentuh hanya 43 berkas overlay di pohon server
 * ff22server/releases/.../src. Profil (lan-profile.json) dan data
 * akun (ff22server/data) berada di luar pohon itu dan tidak pernah
 * disentuh, dihapus, atau ditimpa.
 *
 * Setiap berkas asli dibackup dulu ke
 * ff22server/root-backup-<waktu>/ beserta manifest SHA-256-nya,
 * lalu berkas baru dipasang atomik (tmp + mv), kepemilikan
 * dikembalikan ke uid game, dan hash di disk diverifikasi ulang.
 * Rollback memulihkan backup terakhir persis seperti semula,
 * termasuk menghapus berkas yang tadinya tidak ada.
 *
 * Kelas ini murni pembangun skrip sh (tanpa Android) supaya bisa
 * diuji simulasi di JVM dengan pohon folder palsu.
 */
public final class RootOverlay {

    public static final String VERSION = "2.57.0";
    public static final String GAME_PACKAGE = "com.smokeydev.ff22lan";
    public static final String RELEASE_REL =
            "ff22server/releases/9f746cbe49310f0ed23f6841";
    public static final String MARKER_NAME =
            ".ff22minimal-gm-overlay.txt";

    /** Tujuan di pohon server game (sama persis dengan GmOverlay dex). */
    public static final String[] DEST_FILES = new String[]{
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

    /** Nama aset di APK patcher ini (tanpa awalan src/). */
    public static final String[] ASSET_FILES = new String[]{
            "patch/ff22patch-minimal-gm/events/index.js",
            "patch/ff22patch-minimal-gm/handlers/BatchGetSelectedProfiles.js",
            "patch/ff22patch-minimal-gm/handlers/CSRanked.js",
            "patch/ff22patch-minimal-gm/handlers/ConfirmFriendRequest.js",
            "patch/ff22patch-minimal-gm/handlers/FuzzySearchAccountByName.js",
            "patch/ff22patch-minimal-gm/handlers/GetAccountInfoByAccountID.js",
            "patch/ff22patch-minimal-gm/handlers/GetActivityDesc.js",
            "patch/ff22patch-minimal-gm/handlers/GetAgoraToken.js",
            "patch/ff22patch-minimal-gm/handlers/GetBackpack.js",
            "patch/ff22patch-minimal-gm/handlers/GetFriend.js",
            "patch/ff22patch-minimal-gm/handlers/GetLoginData.js",
            "patch/ff22patch-minimal-gm/handlers/Leaderboard.js",
            "patch/ff22patch-minimal-gm/handlers/LoginGetDesc.js",
            "patch/ff22patch-minimal-gm/handlers/LoginGetSplash.js",
            "patch/ff22patch-minimal-gm/handlers/ProfileSocial.js",
            "patch/ff22patch-minimal-gm/handlers/RequestAddingFriend.js",
            "patch/ff22patch-minimal-gm/handlers/SendMatchLikeInfo.js",
            "patch/ff22patch-minimal-gm/handlers/_csrank.js",
            "patch/ff22patch-minimal-gm/lan/profiles.js",
            "patch/ff22patch-minimal-gm/routes/eventsWeb.js",
            "patch/ff22patch-minimal-gm/servers/tcp.js",
            "patch/ff22patch-minimal-gm/tcp/_chatModeration.js",
            "patch/ff22patch-minimal-gm/tcp/_socialChat.js",
            "patch/ff22patch-minimal-gm/tcp/gateway.js",
            "patch/ff22patch-minimal-gm/tcp/groups.js",
            "patch/ff22patch-minimal-gm/tcp/handlers/ChannelChat.js",
            "patch/ff22patch-minimal-gm/tcp/handlers/ChatReport.js",
            "patch/ff22patch-minimal-gm/tcp/handlers/GroupOps.js",
            "patch/ff22patch-minimal-gm/tcp/handlers/MatchmakingGroupStart.js",
            "patch/ff22patch-minimal-gm/tcp/handlers/MatchmakingStart.js",
            "patch/ff22patch-minimal-gm/tcp/matchmaker.js",
            "patch/ff22patch-minimal-gm/tcp/rooms.js",
            "patch/ff22patch-minimal-gm/utils/address.js",
            "patch/ff22patch-minimal-gm/utils/eventLog.js",
            "patch/ff22patch-minimal-gm/handlers/ZGuildSocial.js",
            "patch/ff22patch-minimal-gm/handlers/ZMatchHistory.js",
            "patch/ff22patch-minimal-gm/handlers/ZSettingsSync.js",
            "patch/ff22patch-minimal-gm/tcp/_roommaps.js",
            "patch/ff22patch-minimal-gm/tcp/handlers/RoomChangeAvailableMaps.js",
            "patch/ff22patch-minimal-gm/tcp/handlers/RoomCreateRule.js",
            "patch/ff22patch-minimal-gm/utils/guild.js",
            "patch/ff22patch-minimal-gm/utils/settingsSync.js",
            "patch/ff22patch-minimal-gm/utils/socialCloud.js"
    };

    private RootOverlay() {
    }

    public static String sha256Hex(byte[] data) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(data);
        StringBuilder sb = new StringBuilder(digest.length * 2);
        for (byte b : digest) {
            sb.append(Character.forDigit((b >> 4) & 0xf, 16));
            sb.append(Character.forDigit(b & 0xf, 16));
        }
        return sb.toString();
    }

    private static String quote(String path) {
        if (path == null || path.indexOf('\'') >= 0
                || path.indexOf('\n') >= 0) {
            throw new IllegalArgumentException("jalur tidak aman: " + path);
        }
        return "'" + path + "'";
    }

    static String header(String gameFilesDir) {
        // Kas 19 Des 21.13: /data/user/0/com.smokeydev.ff22lan/files/
        // ff22server JELAS ADA dan game sudah lobby, tetapi cek lama
        // TREE=0 karena try_tree mewajibkan subfolder src terlihat.
        // Deteksi sekarang menerima ff22server itu sendiri (dan folder
        // releases/<hash> walau src belum terlihat): RELEASE diarahkan
        // ke releases/<hash> di dalamnya dan apply membuat src bila
        // perlu. Semua lokasi dicari: user 0/clone/dual, user_de,
        // data_mirror CE/DE, /mnt/user, adoptable, eksternal.
        String pkg = GAME_PACKAGE;
        String[] bases = new String[]{
                "/data/user/*/" + pkg + "/files",
                "/data/data/" + pkg + "/files",
                "/data/user_de/*/" + pkg + "/files",
                "/data_mirror/data_ce/null/*/" + pkg + "/files",
                "/data_mirror/data_de/null/*/" + pkg + "/files",
                "/mnt/user/*/" + pkg + "/files",
                "/mnt/expand/*/user/*/" + pkg + "/files",
                "/storage/emulated/*/Android/data/" + pkg + "/files",
                "/sdcard/Android/data/" + pkg + "/files",
        };
        StringBuilder relGlobs = new StringBuilder();
        StringBuilder srvGlobs = new StringBuilder();
        for (String b : bases) {
            relGlobs.append(' ').append(b).append("/ff22server/releases/*");
            srvGlobs.append(' ').append(b).append("/ff22server");
        }
        return "GAME_FILES_PREF=" + quote(gameFilesDir) + "\n"
                + "GAME_FILES=\"$GAME_FILES_PREF\"\n"
                + "RELEASE=\"\"\n"
                + "fail() { echo \"ROOT_FAIL $1\"; exit 1; }\n"
                + "hash_of() { sha256sum \"$1\" 2>/dev/null"
                + " | cut -d' ' -f1; }\n"
                // Folder releases/<hash> diterima apa adanya, src ada
                // atau belum: game unpack ke sini, apply membuat src.
                + "try_release() { [ -n \"$RELEASE\" ] && return; "
                + "[ -d \"$1\" ] || return; RELEASE=\"$1\"; "
                + "GAME_FILES=${1%/ff22server/releases/*}; }\n"
                // Folder ff22server diterima: pakai releases/* terbaru
                // di dalamnya, atau hash bawaan bila releases kosong.
                + "try_server() { [ -n \"$RELEASE\" ] && return; "
                + "[ -d \"$1\" ] || return; "
                + "GAME_FILES=${1%/ff22server}; "
                + "for d in $(ls -dt \"$1/releases\"/* 2>/dev/null); do "
                + "[ -d \"$d\" ] && { RELEASE=\"$d\"; return; }; done; "
                + "RELEASE=\"$1/releases/9f746cbe49310f0ed23f6841\"; }\n"
                + "try_release \"$GAME_FILES_PREF/" + RELEASE_REL + "\"\n"
                + "try_server \"$GAME_FILES_PREF/ff22server\"\n"
                + "for d in $(ls -dt" + relGlobs
                + " 2>/dev/null); do try_release \"$d\"; done\n"
                + "for d in $(ls -dt" + srvGlobs
                + " 2>/dev/null); do try_server \"$d\"; done\n"
                + "[ -n \"$RELEASE\" ] || RELEASE=\"$GAME_FILES_PREF/"
                + RELEASE_REL + "\"\n"
                + "fix_ctx() { chcon --reference=\"$RELEASE/src\" \"$1\""
                + " 2>/dev/null || restorecon \"$1\" 2>/dev/null || true; }\n";
    }

    /**
     * Cek kesiapan: root jalan, pohon server ada, dan APK game
     * terpasang membawa overlay Minimal+Mabar (tanda dex mabar).
     * Keluaran: ROOT=1 TREE=0/1 LOGIN_FIX=0/1 BACKUPS=<jumlah>
     */
    public static String buildCheckScript(String gameFilesDir) {
        return header(gameFilesDir)
                + "[ \"$(id -u)\" = \"0\" ] || fail \"bukan root\"\n"
                + "TREE=0; SRC=0; FF22=0; [ -d \"$RELEASE/src\" ] && SRC=1; "
                + "[ -d \"$GAME_FILES/ff22server\" ] && FF22=1; "
                + "[ \"$SRC\" = 1 ] || [ -d \"$RELEASE\" ] || "
                + "[ \"$FF22\" = 1 ] && TREE=1\n"
                + "LOGIN_FIX=0; APK_FOUND=0\n"
                + "[ -f \"$RELEASE/" + MARKER_NAME + "\" ] && LOGIN_FIX=1\n"
                + "APKS=$(pm path " + GAME_PACKAGE + " 2>/dev/null"
                + " | cut -d: -f2; cmd package path " + GAME_PACKAGE
                + " 2>/dev/null | cut -d: -f2; dumpsys package "
                + GAME_PACKAGE + " 2>/dev/null"
                + " | grep -E 'codePath=|resourcePath='"
                + " | sed 's/.*=//' | awk '{print $1}';"
                + " ls /data/app/*/" + GAME_PACKAGE + "-*/base.apk"
                + " /data/app/*/*" + GAME_PACKAGE + "*/base.apk"
                + " 2>/dev/null)\n"
                + "for APK in $APKS; do [ -f \"$APK\" ] || continue;"
                + " APK_FOUND=1;"
                + " if grep -a -q 'ff22patch-minimal-gm/' \"$APK\""
                + " 2>/dev/null || grep -a -q 'GmOverlay' \"$APK\""
                + " 2>/dev/null; then LOGIN_FIX=1; fi; done\n"
                + "BACKUPS=$(ls -d \"$GAME_FILES/ff22server\""
                + "/root-backup-* 2>/dev/null | wc -l)\n"
                + "echo \"ROOT=1 TREE=$TREE LOGIN_FIX=$LOGIN_FIX"
                + " APK=$APK_FOUND BACKUPS=$BACKUPS SRC=$SRC FF22=$FF22 TREE_PATH=$RELEASE\"\n";
    }

    /**
     * Terapkan overlay. stageDir berisi berkas baru dengan struktur
     * sama seperti DEST_FILES; hashes/sizes sejajar DEST_FILES.
     * backupDir dibuat baru di dalam ff22server game.
     */
    public static String buildApplyScript(String gameFilesDir,
            String stageDir, String backupDir,
            List<String> hashes, List<Long> sizes) {
        if (hashes.size() != DEST_FILES.length
                || sizes.size() != DEST_FILES.length) {
            throw new IllegalArgumentException("hash/ukuran tidak sejajar");
        }
        StringBuilder sb = new StringBuilder();
        sb.append(header(gameFilesDir));
        sb.append("STAGE=").append(quote(stageDir)).append('\n');
        sb.append("BACKUP=").append(quote(backupDir)).append('\n');
        sb.append("BACKUP=\"$GAME_FILES/ff22server/$(basename \"$BACKUP\")\"\n");
        sb.append("[ \"$(id -u)\" = \"0\" ] || fail \"bukan root\"\n");
        sb.append("[ -d \"$RELEASE\" ] || [ -d \"$GAME_FILES/ff22server\" ]"
                + " || fail \"pohon server belum ada di $RELEASE; folder"
                + " ff22server tidak terlihat root\"\n");
        // Game dimatikan supaya server tidak membaca berkas setengah
        // jalan. Profil/state tidak disentuh perintah ini.
        sb.append("am force-stop ").append(GAME_PACKAGE)
                .append(" 2>/dev/null || true\n");
        sb.append("OWNER=$(stat -c %u:%g \"$GAME_FILES\" 2>/dev/null"
                + " || echo \"\")\n");
        // src belum ada bukan alasan gagal: ff22server ada = pohon ada.
        sb.append("mkdir -p \"$RELEASE/src\""
                + " || fail \"gagal membuat folder src server\"\n");
        sb.append("[ -n \"$OWNER\" ] && chown \"$OWNER\" \"$RELEASE\""
                + " \"$RELEASE/src\" 2>/dev/null || true\n");
        sb.append("mkdir -p \"$BACKUP/files\""
                + " || fail \"gagal membuat folder backup\"\n");
        sb.append(": > \"$BACKUP/manifest.txt\""
                + " || fail \"gagal menulis manifest backup\"\n");
        // Penanda overlay lama ikut dibackup: rollback sesudah apply
        // kedua harus memulihkan penanda pertama, bukan menghapusnya
        // (tanpa penanda, GmOverlay menimpa balik berkas pulihan).
        sb.append("if [ -f \"$RELEASE/").append(MARKER_NAME)
                .append("\" ]; then cp -p \"$RELEASE/").append(MARKER_NAME)
                .append("\" \"$BACKUP/marker.txt\""
                        + " || fail \"gagal backup penanda\"; fi\n");
        // 1) Verifikasi stage + backup berkas asli + manifest.
        for (int i = 0; i < DEST_FILES.length; i++) {
            String rel = DEST_FILES[i];
            sb.append("REL=").append(quote(rel)).append('\n');
            sb.append("[ -f \"$STAGE/$REL\" ]"
                    + " || fail \"berkas stage hilang: $REL\"\n");
            sb.append("[ \"$(hash_of \"$STAGE/$REL\")\" = ")
                    .append(quote(hashes.get(i)))
                    .append(" ] || fail \"hash stage tidak cocok: $REL\"\n");
            sb.append("if [ -f \"$RELEASE/$REL\" ]; then\n");
            sb.append("  mkdir -p \"$BACKUP/files/$(dirname \"$REL\")\""
                    + " || fail \"gagal membuat folder backup $REL\"\n");
            sb.append("  cp -p \"$RELEASE/$REL\" \"$BACKUP/files/$REL\""
                    + " || fail \"gagal backup $REL\"\n");
            sb.append("  echo \"$REL|present|$(hash_of"
                    + " \"$RELEASE/$REL\")\" >> \"$BACKUP/manifest.txt\"\n");
            sb.append("else\n");
            sb.append("  echo \"$REL|absent|\" >> \"$BACKUP/manifest.txt\"\n");
            sb.append("fi\n");
        }
        // 2) Pasang atomik + kepemilikan game + verifikasi hash disk.
        for (int i = 0; i < DEST_FILES.length; i++) {
            String rel = DEST_FILES[i];
            sb.append("REL=").append(quote(rel)).append('\n');
            sb.append("mkdir -p \"$RELEASE/$(dirname \"$REL\")\""
                    + " || fail \"gagal membuat folder tujuan $REL\"\n");
            sb.append("cp \"$STAGE/$REL\" \"$RELEASE/$REL.root-tmp\""
                    + " || fail \"gagal menyalin $REL\"\n");
            sb.append("chmod 644 \"$RELEASE/$REL.root-tmp\" 2>/dev/null"
                    + " || true\n");
            sb.append("[ -n \"$OWNER\" ] && chown \"$OWNER\""
                    + " \"$RELEASE/$REL.root-tmp\" 2>/dev/null || true\n");
            sb.append("fix_ctx \"$RELEASE/$REL.root-tmp\"\n");
            sb.append("mv \"$RELEASE/$REL.root-tmp\" \"$RELEASE/$REL\""
                    + " || fail \"gagal memasang $REL\"\n");
            sb.append("[ \"$(hash_of \"$RELEASE/$REL\")\" = ")
                    .append(quote(hashes.get(i)))
                    .append(" ] || fail \"hash terpasang tidak cocok: $REL"
                    + " (backup aman di $BACKUP)\"\n");
                    }
        // 3) Penanda overlay, format sama dengan GmOverlay dex.
        sb.append("{\n");
        sb.append("echo \"version=").append(VERSION).append("-root\"\n");
        for (int i = 0; i < DEST_FILES.length; i++) {
            sb.append("echo \"").append(DEST_FILES[i]).append('=')
                    .append(sizes.get(i)).append('|')
                    .append(hashes.get(i)).append("\"\n");
        }
        sb.append("} > \"$RELEASE/").append(MARKER_NAME)
                .append(".root-tmp\" || fail \"gagal menulis penanda\"\n");
        sb.append("chmod 644 \"$RELEASE/").append(MARKER_NAME)
                .append(".root-tmp\" 2>/dev/null || true\n");
        sb.append("[ -n \"$OWNER\" ] && chown \"$OWNER\" \"$RELEASE/")
                .append(MARKER_NAME).append(".root-tmp\" 2>/dev/null"
                + " || true\n");
        sb.append("fix_ctx \"$RELEASE/").append(MARKER_NAME)
                .append(".root-tmp\"\n");
        sb.append("mv \"$RELEASE/").append(MARKER_NAME)
                .append(".root-tmp\" \"$RELEASE/").append(MARKER_NAME)
                .append("\" || fail \"gagal memasang penanda\"\n");
        sb.append("echo \"ROOT_OK backup=$BACKUP files=")
                .append(DEST_FILES.length).append("\"\n");
        return sb.toString();
    }

    /**
     * Rollback ke backup terakhir. Backup tidak dihapus sesudahnya,
     * jadi rollback bisa diulang dan buktinya tetap ada.
     */
    public static String buildRollbackScript(String gameFilesDir) {
        StringBuilder sb = new StringBuilder();
        sb.append(header(gameFilesDir));
        sb.append("[ \"$(id -u)\" = \"0\" ] || fail \"bukan root\"\n");
        sb.append("BACKUP=$(ls -dt \"$GAME_FILES/ff22server\""
                + "/root-backup-* /data/user/*/" + GAME_PACKAGE
                + "/files/ff22server/root-backup-* /data/data/"
                + GAME_PACKAGE + "/files/ff22server/root-backup-*"
                + " /storage/emulated/*/Android/data/" + GAME_PACKAGE
                + "/files/ff22server/root-backup-* 2>/dev/null"
                + " | head -n 1)\n");
        sb.append("[ -n \"$BACKUP\" ] && [ -f \"$BACKUP/manifest.txt\" ]"
                + " || fail \"belum ada backup root untuk rollback\"\n");
        sb.append("am force-stop ").append(GAME_PACKAGE)
                .append(" 2>/dev/null || true\n");
        sb.append("OWNER=$(stat -c %u:%g \"$GAME_FILES\" 2>/dev/null"
                + " || echo \"\")\n");
        sb.append("while IFS='|' read -r REL STATE HASH; do\n");
        sb.append("  [ -n \"$REL\" ] || continue\n");
        sb.append("  if [ \"$STATE\" = \"present\" ]; then\n");
        sb.append("    [ -f \"$BACKUP/files/$REL\" ]"
                + " || fail \"berkas backup hilang: $REL\"\n");
        sb.append("    mkdir -p \"$RELEASE/$(dirname \"$REL\")\""
                + " || fail \"gagal membuat folder tujuan $REL\"\n");
        sb.append("    cp \"$BACKUP/files/$REL\""
                + " \"$RELEASE/$REL.root-tmp\""
                + " || fail \"gagal menyalin balik $REL\"\n");
        sb.append("    chmod 644 \"$RELEASE/$REL.root-tmp\""
                + " 2>/dev/null || true\n");
        sb.append("    [ -n \"$OWNER\" ] && chown \"$OWNER\""
                + " \"$RELEASE/$REL.root-tmp\" 2>/dev/null || true\n");
        sb.append("    fix_ctx \"$RELEASE/$REL.root-tmp\"\n");
        sb.append("    mv \"$RELEASE/$REL.root-tmp\" \"$RELEASE/$REL\""
                + " || fail \"gagal memulihkan $REL\"\n");
        sb.append("    [ \"$(hash_of \"$RELEASE/$REL\")\" = \"$HASH\" ]"
                + " || fail \"hash pulihan tidak cocok: $REL\"\n");
        sb.append("  else\n");
        sb.append("    rm -f \"$RELEASE/$REL\"\n");
        sb.append("  fi\n");
                sb.append("done < \"$BACKUP/manifest.txt\"\n");
        sb.append("if [ -f \"$BACKUP/marker.txt\" ]; then\n");
        sb.append("  cp \"$BACKUP/marker.txt\" \"$RELEASE/")
                .append(MARKER_NAME).append(".root-tmp\""
                        + " || fail \"gagal memulihkan penanda\"\n");
        sb.append("  chmod 644 \"$RELEASE/").append(MARKER_NAME)
                .append(".root-tmp\" 2>/dev/null || true\n");
        sb.append("  [ -n \"$OWNER\" ] && chown \"$OWNER\" \"$RELEASE/")
                .append(MARKER_NAME).append(".root-tmp\" 2>/dev/null"
                        + " || true\n");
        sb.append("  fix_ctx \"$RELEASE/").append(MARKER_NAME)
                .append(".root-tmp\"\n");
        sb.append("  mv \"$RELEASE/").append(MARKER_NAME)
                .append(".root-tmp\" \"$RELEASE/").append(MARKER_NAME)
                .append("\" || fail \"gagal memasang penanda pulihan\"\n");
        sb.append("else\n");
        sb.append("  rm -f \"$RELEASE/").append(MARKER_NAME)
                .append("\"\n");
        sb.append("fi\n");
        sb.append("echo \"ROOT_OK rollback=$BACKUP\"\n");
        return sb.toString();
    }
}
