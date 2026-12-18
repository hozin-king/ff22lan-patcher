package id.hozinking.ff22lanpatcher.core.module;

import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

/** Identitas APK hasil pemindaian, dipakai memilih modul patch. */
public final class ApkIdentity {
    public String packageName;
    public long versionCode = -1;
    public String versionName;
    public String apkSha256;
    public int entryCount;
    public long totalUncompressed;
    public final Set<String> entries = new HashSet<String>();
    public final Map<String, Long> entrySizes = new HashMap<String, Long>();
    public final Map<String, String> entrySha256 = new HashMap<String, String>();
    public final Set<String> duplicateEntries = new HashSet<String>();
    /** Fakta struktural terverifikasi executor, mis. byte patch lib cocok. */
    public final Map<String, String> facts = new HashMap<String, String>();

    public boolean hasEntry(String name) {
        return entries.contains(name);
    }

    public long entrySize(String name) {
        Long size = entrySizes.get(name);
        return size == null ? -1 : size.longValue();
    }

    public String entrySha256(String name) {
        return entrySha256.get(name);
    }

    public String fact(String name) {
        return facts.get(name);
    }

    public Set<String> entryNames() {
        return Collections.unmodifiableSet(entries);
    }

    public String summary() {
        return "package=" + packageName
                + ", versionName=" + versionName
                + ", versionCode=" + versionCode
                + ", entries=" + entryCount
                + ", apkSha256=" + apkSha256;
    }
}
