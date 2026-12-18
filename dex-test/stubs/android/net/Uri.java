package android.net;
public class Uri {
    private final String value;
    public Uri(String value) { this.value = value; }
    public static Uri withAppendedPath(Uri base, String segment) {
        return new Uri(base.value + "/" + segment);
    }
    @Override public String toString() { return value; }
}
