package id.hozinking.youmevoice;

/** Jembatan ke libyoume_voice_engine.so; bisa diganti fake saat tes. */
public interface NativeBridge {
    int init(String appKey, String appSecret, int region, String extRegionName);
    int unInit();
    boolean isInited();
    boolean isJoined();
    int joinSingle(String userId, String channelId, int userRole, boolean checkRoomExist);
    int leaveAll();
    void setServerRegion(int region, String extRegionName, boolean isExt);
    void setToken(String token);
    void setMicrophoneMute(boolean mute);
    boolean getMicrophoneMute();
    void setSpeakerMute(boolean mute);
    boolean getSpeakerMute();
    int setOutputToSpeaker(boolean toSpeaker);
    int getChannelUserList(String channelId, int maxCount, boolean checkRoomExist);
}
