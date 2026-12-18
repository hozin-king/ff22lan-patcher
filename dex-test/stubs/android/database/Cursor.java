package android.database;
public interface Cursor {
    boolean moveToNext();
    boolean moveToFirst();
    String getString(int column);
    long getLong(int column);
    boolean isNull(int column);
    int getColumnIndex(String name);
    int getColumnIndexOrThrow(String name);
    void close();
}
