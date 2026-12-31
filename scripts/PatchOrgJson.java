import java.io.*;
import java.nio.file.*;
import java.util.zip.*;
import org.objectweb.asm.*;

public class PatchOrgJson {
    public static void main(String[] args) throws Exception {
        Path jar = Paths.get(args[0]);
        Path outDir = Paths.get(args[1]);
        for (final String cls : new String[]{"org/json/JSONObject.class", "org/json/JSONArray.class"}) {
            byte[] data;
            try (ZipFile zf = new ZipFile(jar.toFile())) {
                ZipEntry e = zf.getEntry(cls);
                try (InputStream in = zf.getInputStream(e)) {
                    data = in.readAllBytes();
                }
            }
            final boolean isObj = cls.endsWith("JSONObject.class");
            ClassReader cr = new ClassReader(data);
            ClassWriter cw = new ClassWriter(cr, ClassWriter.COMPUTE_FRAMES);
            ClassVisitor cv = new ClassVisitor(Opcodes.ASM9, cw) {
                @Override
                public MethodVisitor visitMethod(int access, String name, String desc, String sig, String[] ex) {
                    if ("getString".equals(name) && ("(Ljava/lang/String;)Ljava/lang/String;".equals(desc) || "(I)Ljava/lang/String;".equals(desc))) {
                        return null;
                    }
                    return super.visitMethod(access, name, desc, sig, ex);
                }
            };
            cr.accept(cv, 0);
            String desc = isObj ? "(Ljava/lang/String;)Ljava/lang/String;" : "(I)Ljava/lang/String;";
            MethodVisitor mv = cw.visitMethod(Opcodes.ACC_PUBLIC, "getString", desc, null, new String[]{"org/json/JSONException"});
            mv.visitCode();
            mv.visitVarInsn(Opcodes.ALOAD, 0);
            mv.visitVarInsn(isObj ? Opcodes.ALOAD : Opcodes.ILOAD, 1);
            mv.visitMethodInsn(Opcodes.INVOKEVIRTUAL, isObj ? "org/json/JSONObject" : "org/json/JSONArray", "get",
                    isObj ? "(Ljava/lang/String;)Ljava/lang/Object;" : "(I)Ljava/lang/Object;", false);
            mv.visitMethodInsn(Opcodes.INVOKESTATIC, "spiderhost/JsonCompat", "asString", "(Ljava/lang/Object;)Ljava/lang/String;", false);
            mv.visitInsn(Opcodes.DUP);
            LabelNodeHolder holder = new LabelNodeHolder();
            mv.visitJumpInsn(Opcodes.IFNONNULL, holder.label);
            mv.visitTypeInsn(Opcodes.NEW, "org/json/JSONException");
            mv.visitInsn(Opcodes.DUP);
            mv.visitLdcInsn(isObj ? "value is not a string" : "value is not a string");
            mv.visitMethodInsn(Opcodes.INVOKESPECIAL, "org/json/JSONException", "<init>", "(Ljava/lang/String;)V", false);
            mv.visitInsn(Opcodes.ATHROW);
            mv.visitLabel(holder.label);
            mv.visitInsn(Opcodes.ARETURN);
            mv.visitMaxs(0, 0);
            mv.visitEnd();

            Path out = outDir.resolve(cls);
            Files.createDirectories(out.getParent());
            Files.write(out, cw.toByteArray());
            System.out.println("patched -> " + out);
        }
    }
    static class LabelNodeHolder {
        final org.objectweb.asm.Label label = new org.objectweb.asm.Label();
    }
}
