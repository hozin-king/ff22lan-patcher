import id.hozinking.ff22lanpatcher.core.MatchServerPatches;

import java.util.HashSet;
import java.util.Set;

/**
 * Regresi crash v2.46.0: MABAR_PATCHES dibangun sebelum
 * BEHAVIOR_OFFSETS terinisialisasi (urutan statis Java), sehingga
 * buildByOffsets membaca array null dan class gagal dimuat di
 * perangkat dengan ExceptionInInitializerError. Tes modul lama
 * lolos karena tidak pernah menyentuh class ini saat runtime.
 * Tes ini wajib mengakses ketiga daftar patch sungguhan.
 */
public final class MatchServerPatchesInitTest {
    public static void main(String[] args) {
        // Sentuhan pertama ini memicu <clinit>; di v2.46 meledak di sini.
        int full = MatchServerPatches.PATCHES.length;
        int spectate = MatchServerPatches.SPECTATE_PATCHES.length;
        int mabar = MatchServerPatches.MABAR_PATCHES.length;
        check(full > 0, "PATCHES kosong");
        check(spectate == 3, "SPECTATE_PATCHES harus 3, dapat " + spectate);
        // v2.55: subset 80 membuang patch bot training/CS sehingga
        // match HIDUP 1 tanpa bot. Mabar wajib seluruh patch bot.
        check(mabar == full, "MABAR_PATCHES harus seluruh PATCHES ("
                + full + "), dapat " + mabar);

        Set<Long> seen = new HashSet<Long>();
        for (MatchServerPatches.BytePatch p : MatchServerPatches.MABAR_PATCHES) {
            check(p != null && p.original != null && p.patched != null
                    && p.original.length == p.patched.length
                    && p.original.length > 0,
                    "entri mabar rusak di offset " + p.fileOffset);
            check(seen.add(p.fileOffset),
                    "offset mabar duplikat: 0x" + Long.toHexString(p.fileOffset));
        }
        // Entri perilaku v2.46 yang memicu crash wajib ikut subset mabar.
        for (long off : new long[]{0x52a82cL, 0x502560L, 0x4d9624L, 0x587000L}) {
            check(seen.contains(off),
                    "offset perilaku hilang dari mabar: 0x" + Long.toHexString(off));
        }
        System.out.println("MatchServerPatchesInitTest PASS full=" + full
                + " spectate=" + spectate + " mabar=" + mabar);
    }

    private static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }
}
