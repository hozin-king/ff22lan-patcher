package id.hozinking.youmevoice;

import com.youme.voiceengine.api;

/** Implementasi asli: memuat libyoume_voice_engine.so lalu memanggil JNI-nya. */
public final class YoumeNativeBridge implements NativeBridge {
    private static volatile boolean loaded;

    /** Muat .so dari APK (System.loadLibrary) atau berkas eksplisit bila path diberi. */
    public static synchronized void loadLibrary(String explicitPath) {
        if (loaded) return;
        if (explicitPath != null && !explicitPath.isEmpty()) System.load(explicitPath);
        else System.loadLibrary("youme_voice_engine");
        loaded = true;
    }

    public YoumeNativeBridge() { loadLibrary(null); }
    public YoumeNativeBridge(String explicitPath) { loadLibrary(explicitPath); }

    public int init(String k, String s, int r, String e) { return api.init(k, s, r, e); }
    public int unInit() { return api.unInit(); }
    public boolean isInited() { return api.isInited(); }
    public boolean isJoined() { return api.isJoined(); }
    public int joinSingle(String u, String c, int role, boolean chk) {
        return api.joinChannelSingleMode(u, c, role, chk);
    }
    public int leaveAll() { return api.leaveChannelAll(); }
    public void setServerRegion(int r, String e, boolean x) { api.setServerRegion(r, e, x); }
    public void setToken(String t) { api.setToken(t); }
    public void setMicrophoneMute(boolean m) { api.setMicrophoneMute(m); }
    public boolean getMicrophoneMute() { return api.getMicrophoneMute(); }
    public void setSpeakerMute(boolean m) { api.setSpeakerMute(m); }
    public boolean getSpeakerMute() { return api.getSpeakerMute(); }
    public int setOutputToSpeaker(boolean s) { return api.setOutputToSpeaker(s); }
    public int getChannelUserList(String c, int n, boolean chk) {
        return api.getChannelUserList(c, n, chk);
    }
}
