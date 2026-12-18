package android.provider;
import android.net.Uri;
public class MediaStore {
    public interface MediaColumns {
        String _ID = "_id";
        String DISPLAY_NAME = "_display_name";
        String MIME_TYPE = "mime_type";
        String SIZE = "_size";
        String RELATIVE_PATH = "relative_path";
        String IS_PENDING = "is_pending";
        String OWNER_PACKAGE_NAME = "owner_package_name";
    }
    public static class Downloads {
        public static final Uri EXTERNAL_CONTENT_URI =
                new Uri("content://media/external/downloads");
    }
}
