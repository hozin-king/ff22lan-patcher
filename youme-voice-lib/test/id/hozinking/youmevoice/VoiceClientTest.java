package id.hozinking.youmevoice;

import java.util.ArrayList;
import java.util.List;

public final class VoiceClientTest {
    static final class Fake implements NativeBridge {
        final List<String> calls = new ArrayList<String>();
        boolean micMute = true, spkMute = true;
        public int init(String k, String s, int r, String e) {
            calls.add("init region=" + r + " ext=" + e); return 0; }
        public int unInit() { calls.add("unInit"); return 0; }
        public boolean isInited() { return true; }
        public boolean isJoined() { return false; }
        public int joinSingle(String u, String c, int role, boolean chk) {
            calls.add("join user=" + u + " ch=" + c + " role=" + role + " chk=" + chk); return 0; }
        public int leaveAll() { calls.add("leaveAll"); return 0; }
        public void setServerRegion(int r, String e, boolean x) { calls.add("region=" + r); }
        public void setToken(String t) { calls.add("token"); }
        public void setMicrophoneMute(boolean m) { micMute = m; calls.add("micMute=" + m); }
        public boolean getMicrophoneMute() { return micMute; }
        public void setSpeakerMute(boolean m) { spkMute = m; calls.add("spkMute=" + m); }
        public boolean getSpeakerMute() { return spkMute; }
        public int setOutputToSpeaker(boolean s) { calls.add("toSpeaker=" + s); return 0; }
        public int getChannelUserList(String c, int n, boolean chk) {
            calls.add("users ch=" + c + " n=" + n); return 0; }
    }

    static void check(boolean ok, String msg) {
        if (!ok) throw new AssertionError(msg);
    }

    public static void main(String[] args) {
        check(Region.SG.id == 3 && Region.fromId(3) == Region.SG, "region SG=3");
        check(Region.values().length == 20, "20 region");
        check(Region.fromId(999) == Region.UNKNOWN, "region tak dikenal");

        Fake fake = new Fake();
        VoiceClient v = new VoiceClient(fake);
        boolean threw = false;
        try { v.join("12345678", "match-1"); } catch (IllegalStateException e) { threw = true; }
        check(threw, "join sebelum init harus ditolak");

        check(v.init("KEY", "SECRET", Region.SG) == 0, "init rc");
        check(v.state() == VoiceClient.State.INITED, "state INITED");
        check(v.init("KEY", "SECRET", Region.SG) == 0, "init ulang idempoten");
        check(v.join("12345678", "match-1") == 0, "join rc");
        check(v.state() == VoiceClient.State.JOINED, "state JOINED");
        v.setOpenMic(true);  check(v.isOpenMic(), "open mic on");
        v.setOpenMic(false); check(!v.isOpenMic(), "open mic off");
        v.setSpeakerOn(true); check(v.isSpeakerOn(), "speaker on");
        check(v.requestChannelUsers(50) == 0, "daftar user channel");
        check(v.leave() == 0 && v.state() == VoiceClient.State.INITED, "leave");
        check(v.shutdown() == 0 && v.state() == VoiceClient.State.IDLE, "shutdown");

        String joined = fake.calls.toString();
        check(joined.contains("init region=3"), "init SG: " + joined);
        check(joined.contains("join user=12345678 ch=match-1 role=1 chk=false"),
                "join talker-free tanpa cek room: " + joined);
        check(!joined.contains("SECRET") && !joined.contains("KEY"),
                "kredensial tidak boleh masuk log panggilan");
        // Tampil nama + ID akun.
        v.setOwnAccount(new AccountInfo("12345678", "hozinking", "HOZIN", Region.SG, true));
        v.accounts().upsert(new AccountInfo("87654321", "teman", "", Region.SG, false));
        v.accounts().upsert(new AccountInfo("11112222", "zaki", "HOZIN", Region.HK, true));
        check("hozinking [HOZIN] (12345678)".equals(v.displayName("12345678")),
                "label nama+guild+ID: " + v.displayName("12345678"));
        check("teman (87654321)".equals(v.displayName("87654321")), "label tanpa guild");
        check("99999999".equals(v.displayName("99999999")), "ID tak dikenal tampil apa adanya");
        check(v.accounts().size() == 3 && v.accounts().onlineCount() == 2, "jumlah/online");
        check(v.accounts().list().get(0).online && !v.accounts().list().get(2).online,
                "online tampil dulu");
        check(v.accounts().search("hozin").size() == 2, "cari guild");
        check(v.accounts().search("1234").size() == 1, "cari ID");
        check(v.accounts().search("zaki").size() == 1, "cari nama");
        check(v.accounts().byRegion(Region.SG).size() == 2, "per region SG");
        v.accounts().upsert(new AccountInfo("87654321", "teman-baru", "", Region.SG, true));
        check(v.accounts().size() == 3, "upsert ID sama tidak duplikat");
        check(v.displayName("87654321").startsWith("teman-baru"), "nama terbarui");

        System.out.println("VoiceClientTest ALL PASS calls=" + fake.calls);
    }
}
