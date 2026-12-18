package id.hozinking.ff22lanpatcher.core.module;

/**
 * Deskriptor modul patch per aplikasi/versi.
 *
 * Modul hanya boleh menyatakan cocok bila package, versi, hash, dan
 * struktur APK terbukti sesuai. Executor adalah kode yang benar-benar
 * mengubah APK; deskriptor tanpa executor terdaftar tidak pernah jalan.
 */
public interface PatchModule {
    /** ID stabil, mis. ff22lan-1.70.0-arm64. */
    String id();

    String displayName();

    /** Prioritas hanya memecah seri yang memang dirancang; seri tetap ditolak. */
    int priority();

    /** ID executor di PatcherCore, mis. ff22lan-v1. */
    String executorId();

    /** Akar aset modul di dalam APK patcher, mis. patch atau modules/x. */
    String assetRoot();

    ModuleMatch evaluate(ApkIdentity identity);
}
