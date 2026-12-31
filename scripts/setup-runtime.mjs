#!/usr/bin/env node
/**
 * 准备不入库的第三方二进制运行时：
 * 1. 从 mpv 官方 GitHub Releases 下载最新 Windows x86_64 zip 并提取 mpv.exe（及 mpv.com / d3dcompiler_43.dll）
 * 2. 用本机 JDK 17+ 的 jlink 生成精简 JRE 到 resources/jre
 *
 * 可用环境变量 YANZU_SETUP_RESOURCES 指定目标 resources 目录（默认项目内 resources/）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const resDir = process.env.YANZU_SETUP_RESOURCES || path.join(projectRoot, 'resources');

async function downloadFile(url, dest) {
  const tmp = dest + '.part';
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  // 依次尝试：镜像直连（国内快且不占本地代理带宽）→ 官方直连/环境代理 → 备用镜像
  const attempts = [
    { u: 'https://ghfast.top/' + url, extra: ['--noproxy', '*'] },
    { u: url, extra: [] },
    { u: 'https://gh-proxy.com/' + url, extra: ['--noproxy', '*'] },
  ];
  for (const item of attempts) {
    try {
      execFileSync(
        'curl.exe',
        ['-fL', '-sS', ...item.extra, '--connect-timeout', '10', '--max-time', '120', '-o', tmp, item.u],
        { stdio: 'inherit' },
      );
      fs.renameSync(tmp, dest);
      return;
    } catch {
      fs.rmSync(tmp, { force: true });
    }
  }
  throw new Error(`所有下载通道均失败：${url}`);
}

async function setupMpv() {
  const mpvDir = path.join(resDir, 'mpv');
  const mpvExe = path.join(mpvDir, 'mpv.exe');
  if (fs.existsSync(mpvExe)) {
    console.log('[mpv] 已存在，跳过：', mpvExe);
    return;
  }
  console.log('[mpv] 查询官方最新 Windows x86_64 发行包…');
  const rel = await fetch('https://api.github.com/repos/mpv-player/mpv/releases/latest', {
    headers: { 'User-Agent': 'yanzubox-setup', Accept: 'application/vnd.github+json' },
  }).then((r) => r.json());
  const assets = Array.isArray(rel.assets) ? rel.assets : [];
  const pick =
    assets.find((a) => /^mpv-v.*-x86_64-pc-windows-msvc\.zip$/.test(a.name)) ||
    assets.find((a) => /^mpv-v.*-x86_64-w64-mingw32-full\.zip$/.test(a.name));
  if (!pick) throw new Error('未找到官方 mpv x86_64 zip 资产，请手动下载 mpv.exe 放入 resources/mpv/');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yz-mpv-'));
  try {
    const zipPath = path.join(tmpDir, 'mpv.zip');
    console.log(`[mpv] 下载 ${pick.name} …`);
    await downloadFile(pick.browser_download_url, zipPath);
    console.log('[mpv] 解压…');
    const sysTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    execFileSync(sysTar, ['-xf', zipPath.replace(/\\/g, '/'), '-C', tmpDir.replace(/\\/g, '/')], { stdio: 'inherit' });
    const found = [];
    (function walk(d) {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/^(mpv\.exe|mpv\.com|d3dcompiler_43\.dll)$/i.test(e.name)) found.push(p);
      }
    })(tmpDir);
    if (!found.some((p) => p.toLowerCase().endsWith('mpv.exe'))) throw new Error('压缩包内未找到 mpv.exe');
    fs.mkdirSync(mpvDir, { recursive: true });
    for (const p of found) {
      fs.copyFileSync(p, path.join(mpvDir, path.basename(p)));
      console.log(`[mpv] 已就位 resources/mpv/${path.basename(p)}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function findJdkBin() {
  const candidates = [];
  if (process.env.JAVA_HOME) candidates.push(path.join(process.env.JAVA_HOME, 'bin'));
  const adoptium = 'C:/Program Files/Eclipse Adoptium';
  if (fs.existsSync(adoptium)) {
    for (const d of fs.readdirSync(adoptium)) candidates.push(path.join(adoptium, d, 'bin'));
  }
  for (const bin of candidates) {
    if (fs.existsSync(path.join(bin, 'jlink.exe')) && fs.existsSync(path.join(bin, 'javac.exe'))) return bin;
  }
  return null;
}

async function setupJre() {
  const jreDir = path.join(resDir, 'jre');
  if (fs.existsSync(path.join(jreDir, 'bin', 'java.exe'))) {
    console.log('[jre] 已存在，跳过：', jreDir);
    return;
  }
  const jdkBin = findJdkBin();
  if (!jdkBin) {
    console.warn('[jre] 未找到 JDK 17+ 的 jlink/javac，请设置 JAVA_HOME 或手动放置精简 JRE 到 resources/jre。');
    return;
  }
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'yz-jre-'));
  try {
    const target = path.join(tmpOut, 'jre');
    console.log(`[jre] 使用 ${path.dirname(jdkBin)} 的 jlink 构建精简 JRE…`);
    execFileSync(
      path.join(jdkBin, 'jlink.exe'),
      [
        '--add-modules',
        'java.base,java.desktop,java.management,java.naming,java.net.http,java.scripting,java.sql,java.xml,jdk.crypto.ec,jdk.unsupported',
        '--strip-debug',
        '--no-man-pages',
        '--no-header-files',
        '--compress=2',
        '--output',
        target,
      ],
      { stdio: 'inherit' },
    );
    fs.rmSync(jreDir, { recursive: true, force: true });
    fs.cpSync(target, jreDir, { recursive: true });
    console.log('[jre] 已生成 resources/jre');
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
}

await setupMpv();
await setupJre();
console.log('运行时依赖准备完成。');
