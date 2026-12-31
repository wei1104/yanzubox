package android.content.pm;

import java.util.ArrayList;
import java.util.List;

/** Minimal JVM stub for Android PackageManager (identity queries used by TVBox Init). */
public class PackageManager {
    public static final int GET_SIGNATURES = 64;
    public static final int GET_META_DATA = 128;
    public static final int MATCH_DEFAULT_ONLY = 65536;

    public ApplicationInfo getApplicationInfo(String packageName, int flags) throws NameNotFoundException {
        return new ApplicationInfo();
    }

    public CharSequence getApplicationLabel(ApplicationInfo info) {
        return "TVBox";
    }

    public PackageInfo getPackageInfo(String packageName, int flags) throws NameNotFoundException {
        return new PackageInfo();
    }

    public List<PackageInfo> getInstalledPackages(int flags) {
        return new ArrayList<PackageInfo>();
    }

    public List<ResolveInfo> queryIntentActivities(android.content.Intent intent, int flags) {
        return new ArrayList<ResolveInfo>();
    }

    public ResolveInfo resolveActivity(android.content.Intent intent, int flags) {
        return null;
    }
}
