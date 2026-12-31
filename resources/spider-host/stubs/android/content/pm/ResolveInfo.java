package android.content.pm;

/** Minimal JVM stub for Android ResolveInfo. */
public class ResolveInfo {
    public ActivityInfo activityInfo = new ActivityInfo();
    public ApplicationInfo applicationInfo = new ApplicationInfo();

    public static class ActivityInfo {
        public String packageName = "com.example.tvbox";
        public String name = "";
        public ApplicationInfo applicationInfo = new ApplicationInfo();
    }
}
