package id.hozinking.youmevoice;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Direktori akun di dalam lib: simpan nama/ID/guild/region/online,
 * tampilkan terurut (online dulu, lalu nama), bisa dicari.
 * Data diisi pemanggil (social Cloudflare / channel voice); lib tidak
 * mengarang nama atau guild.
 */
public final class AccountDirectory {
    private final Map<String, AccountInfo> byId = new LinkedHashMap<String, AccountInfo>();

    public synchronized void upsert(AccountInfo account) {
        if (account == null) throw new IllegalArgumentException("account null");
        byId.put(account.id, account);
    }

    public synchronized void remove(String id) { if (id != null) byId.remove(id.trim()); }
    public synchronized void clear() { byId.clear(); }
    public synchronized int size() { return byId.size(); }

    public synchronized AccountInfo get(String id) {
        return id == null ? null : byId.get(id.trim());
    }

    /** Nama tampil untuk ID; ID itu sendiri bila belum dikenal. */
    public synchronized String displayName(String id) {
        AccountInfo a = get(id);
        return a == null ? String.valueOf(id) : a.displayLabel();
    }

    public synchronized int onlineCount() {
        int n = 0;
        for (AccountInfo a : byId.values()) if (a.online) n++;
        return n;
    }

    /** Semua akun: online dulu, lalu nama A-Z, lalu ID. */
    public synchronized List<AccountInfo> list() { return sorted(new ArrayList<AccountInfo>(byId.values())); }

    /** Cari berdasarkan nama, ID, guild, atau region. Kosong = semua. */
    public synchronized List<AccountInfo> search(String query) {
        if (query == null || query.trim().isEmpty()) return list();
        List<AccountInfo> out = new ArrayList<AccountInfo>();
        for (AccountInfo a : byId.values()) if (a.matches(query.trim())) out.add(a);
        return sorted(out);
    }

    /** Akun per region, untuk tampilan daftar per region. */
    public synchronized List<AccountInfo> byRegion(Region region) {
        List<AccountInfo> out = new ArrayList<AccountInfo>();
        for (AccountInfo a : byId.values()) if (a.region == region) out.add(a);
        return sorted(out);
    }

    private static List<AccountInfo> sorted(List<AccountInfo> list) {
        Collections.sort(list, new Comparator<AccountInfo>() {
            public int compare(AccountInfo a, AccountInfo b) {
                if (a.online != b.online) return a.online ? -1 : 1;
                int c = a.name.compareToIgnoreCase(b.name);
                return c != 0 ? c : a.id.compareTo(b.id);
            }
        });
        return Collections.unmodifiableList(list);
    }
}
