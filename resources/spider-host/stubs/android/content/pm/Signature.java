package android.content.pm;

/** Minimal JVM stub for Android Signature. */
public class Signature {
    private final String value;

    public Signature(String value) {
        this.value = value;
    }

    public Signature(byte[] bytes) {
        this.value = bytes == null ? "" : new String(bytes, java.nio.charset.StandardCharsets.UTF_8);
    }

    public String toCharsString() {
        return value;
    }

    public byte[] toByteArray() {
        return value.getBytes(java.nio.charset.StandardCharsets.UTF_8);
    }

    public int hashCode() {
        return value.hashCode();
    }

    public boolean equals(Object o) {
        return o instanceof Signature && value.equals(((Signature) o).value);
    }
}
