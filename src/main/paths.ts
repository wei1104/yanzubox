import { app } from 'electron';
import { existsSync } from 'node:fs';
import path from 'node:path';

export function resourcesDir(): string {
  return app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources');
}

export function mpvPath(): string {
  if (process.env.YANZU_MPV && existsSync(process.env.YANZU_MPV)) return process.env.YANZU_MPV;
  return path.join(resourcesDir(), 'mpv', 'mpv.exe');
}

export function mpvConfigDir(): string {
  return path.join(resourcesDir(), 'mpv', 'portable_config');
}

export function ocrWorkerScript(): string {
  return path.join(resourcesDir(), 'ocr', 'ocr-worker.ps1');
}

export interface JavaInfo {
  path: string;
  source: 'bundled' | 'system' | 'missing';
}

export function javaPath(): JavaInfo {
  if (process.env.YANZU_JAVA && existsSync(process.env.YANZU_JAVA)) {
    return { path: process.env.YANZU_JAVA, source: 'system' };
  }
  const bundled = path.join(resourcesDir(), 'jre', 'bin', 'java.exe');
  if (existsSync(bundled)) return { path: bundled, source: 'bundled' };
  if (process.env.JAVA_HOME) {
    const fromHome = path.join(process.env.JAVA_HOME, 'bin', 'java.exe');
    if (existsSync(fromHome)) return { path: fromHome, source: 'system' };
  }
  return { path: 'java', source: 'system' };
}

export function libJars(): string[] {
  const dir = path.join(resourcesDir(), 'libs');
  if (!existsSync(dir)) return [];
  return [
    'json-20240303.jar',
    'gson-2.11.0.jar',
    'okhttp-4.12.0.jar',
    'okio-jvm-3.6.0.jar',
    'kotlin-stdlib-1.8.21.jar',
    'nanohttpd-2.3.1.jar',
    'bcprov-jdk18on-1.78.1.jar',
  ]
    .map((name) => path.join(dir, name))
    .filter((p) => existsSync(p));
}

export function spiderHostDir(): string {
  return path.join(resourcesDir(), 'spider-host');
}

export function stdJar(): string {
  return path.join(resourcesDir(), 'stdspider', 'std-spider.jar');
}

export function stdConvertedJar(): string {
  return path.join(resourcesDir(), 'stdspider', 'std-spider-converted.jar');
}

/** 本地脱壳并转为纯 JVM 字节码的 wexguard 4K 爬虫包（不含任何 .so / 壳类）。 */
export function wex4kJar(): string {
  return path.join(resourcesDir(), 'stdspider', 'wex4k-spider.jar');
}

export function dex2jarDir(): string {
  return path.join(resourcesDir(), 'dex2jar', 'dex-tools-v2.4');
}
