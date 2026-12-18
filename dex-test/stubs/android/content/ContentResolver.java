package android.content;
import android.database.Cursor;
import android.net.Uri;
import java.io.FileNotFoundException;
import java.io.OutputStream;
public class ContentResolver {
    public Cursor query(Uri u, String[] p, String s, String[] a, String o) { return null; }
    public Uri insert(Uri u, ContentValues v) { return null; }
    public int update(Uri u, ContentValues v, String s, String[] a) { return 0; }
    public OutputStream openOutputStream(Uri u, String mode) throws FileNotFoundException { return null; }
}
