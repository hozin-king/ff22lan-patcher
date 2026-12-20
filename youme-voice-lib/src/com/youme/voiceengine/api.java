package com.youme.voiceengine;

/**
 * Deklarasi JNI persis nama simbol di libyoume_voice_engine.so
 * (Java_com_youme_voiceengine_api_*). Nama paket/kelas/metode TIDAK boleh
 * diubah: pengikatan native murni berdasarkan nama, tanpa RegisterNatives.
 * Tanda tangan diambil dari classes.dex FF22LAN 1.70 (jadx + method_ids).
 * Hanya subset yang dipakai VoiceClient; simbol lain tetap ada di .so.
 */
public final class api {
    private api() {}

    public static native int init(String appKey, String appSecret, int region, String extRegionName);
    public static native int unInit();
    public static native boolean isInited();
    public static native boolean isJoined();
    public static native boolean isInChannel(String channelId);
    public static native int joinChannelSingleMode(String userId, String channelId, int userRole, boolean checkRoomExist);
    public static native int joinChannelMultiMode(String userId, String channelId, int userRole, boolean checkRoomExist);
    public static native int leaveChannelAll();
    public static native int leaveChannelMultiMode(String channelId);
    public static native void setServerRegion(int region, String extRegionName, boolean isExt);
    public static native void setToken(String token);
    public static native void setMicrophoneMute(boolean mute);
    public static native boolean getMicrophoneMute();
    public static native void setSpeakerMute(boolean mute);
    public static native boolean getSpeakerMute();
    public static native int setOutputToSpeaker(boolean toSpeaker);
    public static native void setVolume(int volume);
    public static native int getVolume();
    public static native void setMicVolume(int volume);
    public static native int getMicVolume();
    public static native int getChannelUserList(String channelId, int maxCount, boolean checkRoomExist);
    public static native String getSdkInfo();
}
