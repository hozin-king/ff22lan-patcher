package id.hozinking.youmevoice;

/**
 * Lib voice YouMe terpisah: init -> join channel -> open mic/speaker -> leave.
 * Appkey/secret diteruskan pemanggil dan TIDAK disimpan di lib ini.
 * Perilaku asli FF22LAN 1.70: init region SG, join SingleMode role
 * TALKER_FREE (1), tanpa token. Token opsional lewat setToken().
 */
public final class VoiceClient {
    public static final int ROLE_TALKER_FREE = 1;
    public static final int ROLE_LISTENER = 3;

    public enum State { IDLE, INITED, JOINED }

    private final NativeBridge nativeBridge;
    private State state = State.IDLE;
    private Region region = Region.SG;
    private String channelId;
    private final AccountDirectory accounts = new AccountDirectory();
    private AccountInfo ownAccount;

    public VoiceClient(NativeBridge nativeBridge) {
        if (nativeBridge == null) throw new IllegalArgumentException("nativeBridge null");
        this.nativeBridge = nativeBridge;
    }

    /** Klien asli memakai libyoume_voice_engine.so dari APK pemanggil. */
    public static VoiceClient create() { return new VoiceClient(new YoumeNativeBridge()); }

    public synchronized State state() { return state; }
    public synchronized Region region() { return region; }
    public synchronized String channelId() { return channelId; }

    public synchronized int init(String appKey, String appSecret, Region region) {
        requireText(appKey, "appKey"); requireText(appSecret, "appSecret");
        if (region == null) region = Region.SG;
        if (state != State.IDLE) return 0; // sudah init, jangan init ulang
        String ext = region == Region.EXT ? "ext" : "";
        int rc = nativeBridge.init(appKey, appSecret, region.id, ext);
        if (rc == 0) { this.region = region; state = State.INITED; }
        return rc;
    }

    public synchronized void setRegion(Region region) {
        if (region == null) throw new IllegalArgumentException("region null");
        this.region = region;
        if (state != State.IDLE)
            nativeBridge.setServerRegion(region.id, region == Region.EXT ? "ext" : "",
                    region == Region.EXT);
    }

    /** Opsional; jalur asli FF tidak memakai token. */
    public synchronized void setToken(String token) {
        requireText(token, "token");
        nativeBridge.setToken(token);
    }

    public synchronized int join(String userId, String channelId) {
        return join(userId, channelId, ROLE_TALKER_FREE);
    }

    public synchronized int join(String userId, String channelId, int userRole) {
        requireText(userId, "userId"); requireText(channelId, "channelId");
        if (state == State.IDLE) throw new IllegalStateException("init dulu sebelum join");
        if (state == State.JOINED && channelId.equals(this.channelId)) return 0;
        if (state == State.JOINED) leave();
        int rc = nativeBridge.joinSingle(userId, channelId, userRole, false);
        if (rc == 0) { this.channelId = channelId; state = State.JOINED; }
        return rc;
    }

    public synchronized int leave() {
        if (state != State.JOINED) return 0;
        int rc = nativeBridge.leaveAll();
        channelId = null; state = State.INITED;
        return rc;
    }

    /** Open mic: true = mic menyala. */
    public synchronized void setOpenMic(boolean on) { nativeBridge.setMicrophoneMute(!on); }
    public synchronized boolean isOpenMic() { return !nativeBridge.getMicrophoneMute(); }

    /** Speaker: true = suara orang lain terdengar. */
    public synchronized void setSpeakerOn(boolean on) {
        nativeBridge.setSpeakerMute(!on);
        nativeBridge.setOutputToSpeaker(on);
    }
    public synchronized boolean isSpeakerOn() { return !nativeBridge.getSpeakerMute(); }

    /** Minta daftar anggota channel saat ini (hasil lewat callback native). */
    public synchronized int requestChannelUsers(int maxCount) {
        if (state != State.JOINED) throw new IllegalStateException("belum join channel");
        return nativeBridge.getChannelUserList(channelId, Math.max(1, maxCount), false);
    }

    public synchronized int shutdown() {
        if (state == State.JOINED) leave();
        int rc = state == State.IDLE ? 0 : nativeBridge.unInit();
        state = State.IDLE; channelId = null;
        return rc;
    }

    /** Direktori nama/ID/guild akun untuk ditampilkan di UI. */
    public AccountDirectory accounts() { return accounts; }

    /** Akun sendiri; otomatis masuk direktori dan dipakai saat join. */
    public synchronized void setOwnAccount(AccountInfo account) {
        if (account == null) throw new IllegalArgumentException("account null");
        ownAccount = account;
        accounts.upsert(account);
    }

    public synchronized AccountInfo ownAccount() { return ownAccount; }

    /** Label tampil "Nama [Guild] (ID)"; ID saja bila belum dikenal. */
    public String displayName(String id) { return accounts.displayName(id); }

    private static void requireText(String v, String name) {
        if (v == null || v.trim().isEmpty())
            throw new IllegalArgumentException(name + " kosong");
    }
}
