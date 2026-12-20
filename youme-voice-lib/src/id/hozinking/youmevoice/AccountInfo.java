package id.hozinking.youmevoice;

/** Identitas akun untuk ditampilkan: nama, ID, guild, region, status online. */
public final class AccountInfo {
    public final String id;
    public final String name;
    public final String guild;
    public final Region region;
    public final boolean online;

    public AccountInfo(String id, String name, String guild, Region region, boolean online) {
        if (id == null || id.trim().isEmpty()) throw new IllegalArgumentException("id kosong");
        this.id = id.trim();
        this.name = name == null || name.trim().isEmpty() ? this.id : name.trim();
        this.guild = guild == null ? "" : guild.trim();
        this.region = region == null ? Region.SG : region;
        this.online = online;
    }

    /** Label tampilan: "Nama (12345678)" atau "Nama [Guild] (12345678)". */
    public String displayLabel() {
        return guild.isEmpty() ? name + " (" + id + ")"
                               : name + " [" + guild + "] (" + id + ")";
    }

    boolean matches(String q) {
        String s = q.toLowerCase();
        return id.toLowerCase().contains(s) || name.toLowerCase().contains(s)
                || guild.toLowerCase().contains(s)
                || region.name().toLowerCase().contains(s);
    }

    @Override public boolean equals(Object o) {
        return o instanceof AccountInfo && id.equals(((AccountInfo) o).id);
    }
    @Override public int hashCode() { return id.hashCode(); }
    @Override public String toString() { return displayLabel(); }
}
