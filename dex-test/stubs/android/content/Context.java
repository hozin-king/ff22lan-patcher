package android.content;
import android.content.res.AssetManager;
import java.io.File;
public class Context {
    private final AssetManager assets = new AssetManager();
    public AssetManager getAssets() { return assets; }
    // FullLog desktop-compile stubs (init is never called in tests).
    public Context getApplicationContext() { return this; }
    public File getExternalFilesDir(String type) { return null; }
    public File getFilesDir() { return new File(System.getProperty("java.io.tmpdir")); }
    public ContentResolver getContentResolver() { return new ContentResolver(); }
    public String getPackageName() { return "test.stub"; }
}
