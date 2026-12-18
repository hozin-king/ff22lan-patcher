package android.content;
import java.util.HashMap;
public class ContentValues extends HashMap<String, Object> {
    public void put(String k, String v) { super.put(k, v); }
    public void put(String k, Integer v) { super.put(k, v); }
}
