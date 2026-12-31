package android.content;

/** 最小 ContentValues 桩。 */
public class ContentValues extends java.util.HashMap<String, Object> {
    public ContentValues() { super(); }
    public ContentValues(int size) { super(size); }
    public void put(String key, String value) { super.put(key, value); }
    public void put(String key, Integer value) { super.put(key, value); }
    public void put(String key, Long value) { super.put(key, value); }
    public void put(String key, Boolean value) { super.put(key, value); }
}
