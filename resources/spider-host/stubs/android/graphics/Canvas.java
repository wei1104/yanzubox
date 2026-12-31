package android.graphics;

/** Minimal JVM stub for Android Canvas. Drawing calls are no-ops on desktop. */
public class Canvas {
    public Canvas() {}
    public Canvas(Bitmap bitmap) {}
    public void drawColor(int color) {}
    public void drawRect(float left, float top, float right, float bottom, Paint paint) {}
    public void drawRect(Rect r, Paint paint) {}
    public void drawText(String text, float x, float y, Paint paint) {}
    public void drawLine(float startX, float startY, float stopX, float stopY, Paint paint) {}
    public void drawCircle(float cx, float cy, float radius, Paint paint) {}
    public int save() { return 0; }
    public void restore() {}
    public void restoreToCount(int saveCount) {}
    public void translate(float dx, float dy) {}
    public void scale(float sx, float sy) {}
    public void rotate(float degrees) {}
    public boolean clipRect(Rect rect) { return true; }
    public boolean clipRect(float left, float top, float right, float bottom) { return true; }
    public int getWidth() { return 0; }
    public int getHeight() { return 0; }
}
