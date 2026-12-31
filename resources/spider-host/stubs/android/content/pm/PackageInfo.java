package android.content.pm;

/** Minimal JVM stub for Android PackageInfo. */
public class PackageInfo {
    public String packageName = "com.example.tvbox";
    public String versionName = "1.0.0";
    public int versionCode = 1;
    public ApplicationInfo applicationInfo = new ApplicationInfo();
    public Signature[] signatures = new Signature[] { new Signature("sidecar") };
    public long firstInstallTime = 0L;
    public long lastUpdateTime = 0L;
}
