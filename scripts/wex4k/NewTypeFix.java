import com.google.gson.Gson;
import com.google.gson.reflect.TypeToken;
import org.objectweb.asm.*;
import org.objectweb.asm.tree.*;

import java.io.*;
import java.util.*;
import java.util.zip.*;

public class NewTypeFix {
    public static void main(String[] args) throws Exception {
        Map<String, List<String[]>> map;
        try (Reader r = new FileReader(args[2])) {
            java.lang.reflect.Type t = new TypeToken<Map<String, List<String[]>>>() {}.getType();
            map = new Gson().fromJson(r, t);
        }
        File in = new File(args[0]);
        File out = new File(args[1]);
        final int[] fixed = {0};
        try (ZipInputStream zi = new ZipInputStream(new FileInputStream(in));
             ZipOutputStream zo = new ZipOutputStream(new FileOutputStream(out))) {
            ZipEntry ze;
            while ((ze = zi.getNextEntry()) != null) {
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                while ((n = zi.read(buf)) > 0) bos.write(buf, 0, n);
                byte[] b = bos.toByteArray();
                if (ze.getName().endsWith(".class")) {
                    String clsInternal = ze.getName().substring(0, ze.getName().length() - 6);
                    ClassNode cn = new ClassNode();
                    new ClassReader(b).accept(cn, ClassReader.SKIP_DEBUG | ClassReader.SKIP_FRAMES);
                    for (MethodNode mn : cn.methods) {
                        String mkey = clsInternal + "." + mn.name + mn.desc;
                        List<String[]> pairs = map.get(mkey);
                        if (pairs == null || pairs.isEmpty()) continue;

                        Map<String, Deque<String>> byOwner = new HashMap<>();
                        for (String[] p : pairs) {
                            byOwner.computeIfAbsent(p[1], k -> new ArrayDeque<>()).addLast(p[0]);
                        }

                        InsnList il = mn.instructions;
                        for (AbstractInsnNode ins = il.getFirst(); ins != null; ins = ins.getNext()) {
                            if (ins.getOpcode() != Opcodes.NEW) continue;
                            final TypeInsnNode newNode = (TypeInsnNode) ins;
                            final String asmType = newNode.desc;
                            final String marker = "UNINIT@" + System.identityHashCode(newNode);
                            Deque<String> stack = new ArrayDeque<>();
                            stack.push(marker);
                            for (AbstractInsnNode j = newNode.getNext(); j != null; j = j.getNext()) {
                                int op = j.getOpcode();
                                if (op < 0) continue;
                                if (op == Opcodes.NEW) {
                                    stack.push("other");
                                } else if (op == Opcodes.DUP) {
                                    if (!stack.isEmpty()) stack.push(stack.peek()); else stack.push("other");
                                } else if (op == Opcodes.DUP_X1) {
                                    String t1 = stack.poll(), t2 = stack.poll();
                                    if (t1 != null) stack.push(t1);
                                    if (t2 != null) stack.push(t2);
                                    if (t1 != null) stack.push(t1);
                                } else if (op == Opcodes.SWAP) {
                                    String t1 = stack.poll(), t2 = stack.poll();
                                    if (t1 != null) stack.push(t1);
                                    if (t2 != null) stack.push(t2);
                                } else if (op == Opcodes.POP || op == Opcodes.POP2) {
                                    if (!stack.isEmpty()) stack.pop();
                                } else if (j instanceof MethodInsnNode) {
                                    MethodInsnNode mi = (MethodInsnNode) j;
                                    Type mtype = Type.getMethodType(mi.desc);
                                    Type[] at = mtype.getArgumentTypes();
                                    for (Type a : at) {
                                        if (a.getSort() == Type.LONG || a.getSort() == Type.DOUBLE) { if (!stack.isEmpty()) stack.pop(); }
                                        if (!stack.isEmpty()) stack.pop();
                                    }
                                    String recv = stack.isEmpty() ? null : stack.pop();
                                    if (op == Opcodes.INVOKESPECIAL && "<init>".equals(mi.name) && marker.equals(recv)) {
                                        Deque<String> cand = byOwner.get(mi.owner);
                                        String dexType = cand != null ? cand.pollFirst() : null;
                                        if (dexType != null && !dexType.equals(asmType)
                                                && (asmType.equals(mi.owner) || "java/lang/Object".equals(asmType))) {
                                            newNode.desc = dexType;
                                            fixed[0]++;
                                            if (fixed[0] <= 30) System.out.println("FIX " + mkey + " NEW " + asmType + " -> " + dexType);
                                        }
                                        break;
                                    }
                                    if (!"V".equals(mtype.getReturnType().getDescriptor())) stack.push("other");
                                } else if (op == Opcodes.ICONST_0 || (op >= Opcodes.ICONST_M1 && op <= Opcodes.DCONST_1)
                                        || op == Opcodes.LDC || op == Opcodes.BIPUSH || op == Opcodes.SIPUSH
                                        || op == Opcodes.GETSTATIC || op == Opcodes.ALOAD || op == Opcodes.ILOAD
                                        || op == Opcodes.LLOAD || op == Opcodes.FLOAD || op == Opcodes.DLOAD) {
                                    stack.push("other");
                                } else if (j instanceof InsnNode && op >= Opcodes.ISTORE && op <= Opcodes.ASTORE) {
                                    if (!stack.isEmpty()) stack.pop();
                                }
                            }
                        }
                    }
                    ClassWriter cw = new ClassWriter(0);
                    cn.accept(cw);
                    b = cw.toByteArray();
                }
                zo.putNextEntry(new ZipEntry(ze.getName()));
                zo.write(b);
                zo.closeEntry();
            }
        }
        System.out.println("total NEW fixed=" + fixed[0]);
    }
}
