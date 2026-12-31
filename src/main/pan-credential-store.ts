import { app } from 'electron';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { PanQrProvider } from '../shared/types';

/**
 * 非 settings 类网盘凭据（天翼/迅雷/123 会话 JSON、115 Cookie、移动云 Base64 凭据）的持久化，
 * 并负责写入爬虫实际读取的 <系统临时目录>/tvbox-ext/TVBox/ 目录。
 * 爬虫桩 Environment.getExternalStorageDirectory() 返回 <java.io.tmpdir>/tvbox-ext，
 * C0511k.b() 在其下再拼 TVBox 目录，二者完全对应。
 */
export interface SavedPanRecord {
  provider: PanQrProvider;
  label: string;
  savedAt: number;
  accountName?: string;
  preview?: string;
  files: Record<string, string>;
}

function tvBoxDir(): string {
  const dir = path.join(tmpdir(), 'tvbox-ext', 'TVBox');
  mkdirSync(dir, { recursive: true });
  return dir;
}

function storeFile(): string {
  const dir = path.join(app.getPath('userData'), 'data');
  mkdirSync(dir, { recursive: true });
  return path.join(dir, 'pan-credentials.json');
}

function safeFileName(name: string): boolean {
  return /^[A-Za-z0-9_.-]+$/.test(name);
}

export function writeTvBoxFiles(files: Record<string, string>): void {
  for (const [name, content] of Object.entries(files ?? {})) {
    if (!safeFileName(name) || typeof content !== 'string') continue;
    writeFileSync(path.join(tvBoxDir(), name), content, 'utf8');
  }
}

export function readPanRecords(): SavedPanRecord[] {
  const file = storeFile();
  if (!existsSync(file)) return [];
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter((r): r is SavedPanRecord => Boolean(r && typeof r === 'object' && 'provider' in r && 'files' in r));
  } catch {
    return [];
  }
}

export function savePanRecord(rec: SavedPanRecord): void {
  const all = readPanRecords().filter((r) => r.provider !== rec.provider);
  all.push(rec);
  writeFileSync(storeFile(), JSON.stringify(all, null, 2), 'utf8');
  writeTvBoxFiles(rec.files);
}

export function removePanRecord(provider: PanQrProvider): SavedPanRecord | null {
  const all = readPanRecords();
  const hit = all.find((r) => r.provider === provider) ?? null;
  writeFileSync(storeFile(), JSON.stringify(all.filter((r) => r.provider !== provider), null, 2), 'utf8');
  if (hit?.files) {
    for (const name of Object.keys(hit.files)) {
      if (safeFileName(name)) rmSync(path.join(tvBoxDir(), name), { force: true });
    }
  }
  return hit;
}

/** 启动时把持久化的文件铺回临时 TVBox 目录（系统临时目录可能在重启后被清理）。 */
export function seedSavedPanFiles(extra115Cookie?: string): void {
  for (const rec of readPanRecords()) {
    writeTvBoxFiles(rec.files || {});
  }
  if (extra115Cookie && extra115Cookie.trim()) {
    writeTvBoxFiles({ '115.txt': extra115Cookie.trim(), '115_cookie.txt': extra115Cookie.trim() });
  }
}
