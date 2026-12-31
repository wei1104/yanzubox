import com.googlecode.d2j.Method;
import com.googlecode.d2j.reader.DexFileReader;
import com.googlecode.d2j.reader.Op;
import com.googlecode.d2j.visitors.*;
import com.google.gson.Gson;

import java.io.*;
import java.util.*;

public class DexNewExtract {
    static String norm(String s) {
        if (s == null) return s;
        return s.startsWith("L") && s.endsWith(";") ? s.substring(1, s.length() - 1) : s;
    }

    public static void main(String[] args) throws Exception {
        final Map<String, List<String[]>> map = new TreeMap<>();
        DexFileReader reader = new DexFileReader(new File(args[0]));
        reader.accept(new DexFileVisitor() {
            @Override
            public DexClassVisitor visit(int access, final String name, String superName, String[] interfaces) {
                final String clsInternal = norm(name);
                return new DexClassVisitor() {
                    @Override
                    public DexMethodVisitor visitMethod(int access, final Method method) {
                        final String key = clsInternal + "." + method.getName() + method.getDesc();
                        final List<String[]> pairs = new ArrayList<>();
                        return new DexMethodVisitor() {
                            @Override
                            public DexCodeVisitor visitCode() {
                                return new DexCodeVisitor() {
                                    final Map<Integer, String> regNew = new HashMap<>();
                                    @Override
                                    public void visitTypeStmt(Op op, int a, int b, String type) {
                                        if (op == Op.NEW_INSTANCE || "NEW_INSTANCE".equals(op.name())) {
                                            regNew.put(a, norm(type));
                                        }
                                        super.visitTypeStmt(op, a, b, type);
                                    }
                                    @Override
                                    public void visitMethodStmt(Op op, int[] regs, Method m) {
                                        if (m != null && "<init>".equals(m.getName())
                                                && (op == Op.INVOKE_DIRECT || "INVOKE_DIRECT".equals(op.name()))
                                                && regs != null && regs.length > 0) {
                                            String nt = regNew.remove(regs[0]);
                                            if (nt != null) {
                                                pairs.add(new String[]{nt, norm(m.getOwner())});
                                            }
                                        }
                                        super.visitMethodStmt(op, regs, m);
                                    }
                                };
                            }
                            @Override
                            public void visitEnd() {
                                if (!pairs.isEmpty()) map.put(key, pairs);
                                super.visitEnd();
                            }
                        };
                    }
                };
            }
        });
        try (Writer w = new FileWriter(args[1])) {
            new Gson().toJson(map, w);
        }
        System.out.println("extracted methods with NEW_INSTANCE pairs: " + map.size());
        List<String[]> sample = map.get("com/github/catvod/spider/merge/c1/g.<clinit>()V");
        if (sample != null) for (String[] s : sample) System.out.println("sample pair: " + s[0] + " init=" + s[1]);
    }
}
