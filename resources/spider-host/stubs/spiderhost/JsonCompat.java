package spiderhost;

/**
 * Android org.json 的 getString 语义：Number / Boolean 自动转字符串，
 * null 与 JSONObject.NULL 返回 null（由调用方抛 JSONException）。
 */
public final class JsonCompat {
    private JsonCompat() {}

    public static String asString(Object v) {
        if (v == null || v == org.json.JSONObject.NULL) return null;
        return v instanceof String ? (String) v : String.valueOf(v);
    }
}
