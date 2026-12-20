package id.hozinking.youmevoice;

/** Region server YouMe (YouMeConst.YOUME_RTC_SERVER_REGION, FF22LAN 1.70). */
public enum Region {
    CN(0), HK(1), US(2), SG(3), KR(4), AU(5), DE(6), BR(7), IN(8), JP(9),
    IE(10), USW(11), USM(12), CA(13), LON(14), FRA(15), DXB(16),
    EXT(10000), UNKNOWN(10001), DEFAULT(10002);

    public final int id;
    Region(int id) { this.id = id; }

    public static Region fromId(int id) {
        for (Region r : values()) if (r.id == id) return r;
        return UNKNOWN;
    }
}
