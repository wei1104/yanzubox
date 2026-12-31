package android.os;

public class CancellationSignal {
    public boolean isCanceled() { return false; }
    public void cancel() {}
    public void throwIfCanceled() {}
}
