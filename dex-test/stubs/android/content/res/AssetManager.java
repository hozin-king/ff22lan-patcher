package android.content.res;
import java.io.*;
import java.util.*;
/** Desktop test stub: assets backed by a map or a directory. */
public class AssetManager {
    public final Map<String, byte[]> map = new HashMap<String, byte[]>();
    public File dir; // if set, open() reads dir/<path>
    public InputStream open(String path) throws IOException {
        if (dir != null) return new FileInputStream(new File(dir, path));
        byte[] b = map.get(path);
        if (b == null) throw new FileNotFoundException(path);
        return new ByteArrayInputStream(b);
    }
}
