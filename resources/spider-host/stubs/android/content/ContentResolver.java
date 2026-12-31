package android.content;

import android.database.Cursor;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.net.Uri;

/** 最小 ContentResolver 桩：返回空游标，避免部分 spider 在 init 阶段直接抛 NoSuchMethodError。 */
public class ContentResolver {
    private static final class EmptyCursor implements Cursor {
        public int getCount() { return 0; }
        public int getColumnIndex(String columnName) { return -1; }
        public String getString(int columnIndex) { return null; }
        public int getInt(int columnIndex) { return 0; }
        public long getLong(int columnIndex) { return 0L; }
        public boolean isNull(int columnIndex) { return true; }
        public boolean moveToFirst() { return false; }
        public boolean moveToNext() { return false; }
        public void close() {}
    }

    public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) {
        return new EmptyCursor();
    }

    public Cursor query(Uri uri, String[] projection, Bundle queryArgs, CancellationSignal cancellationSignal) {
        return new EmptyCursor();
    }

    public int update(Uri uri, ContentValues values, String where, String[] selectionArgs) { return 0; }
    public Uri insert(Uri uri, ContentValues values) { return uri; }
    public int delete(Uri uri, String where, String[] selectionArgs) { return 0; }
}
