package android.provider;

import android.content.ContentResolver;

public final class Settings {
    public static final class Secure {
        public static final String ANDROID_ID = "android_id";
        public static String getString(ContentResolver resolver, String name) {
            return "9774d56d682e549c";
        }
        public static boolean putString(ContentResolver resolver, String name, String value) { return true; }
    }
    public static final class System {
        public static String getString(ContentResolver resolver, String name) { return ""; }
    }
    public static final class Global {
        public static String getString(ContentResolver resolver, String name) { return ""; }
    }
}
