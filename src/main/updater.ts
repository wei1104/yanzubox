import { app, net, shell } from 'electron';
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, statSync, unlinkSync } from 'node:fs';
import { Readable } from 'node:stream';
import path from 'node:path';
import { logger } from './logger';
import type { UpdateStatus } from '../shared/types';

/** GitHub 仓库（可通过环境变量覆盖接口地址便于测试） */
const REPO_OWNER = 'wei1104';
const REPO_NAME = 'yanzubox';
const DEFAULT_API_URL = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`;
const UA = 'yanzubox-updater/1.0';

interface GithubAsset {
  name?: string;
  browser_download_url?: string;
  size?: number;
}

interface GithubRelease {
  tag_name?: string;
  name?: string;
  body?: string;
  html_url?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: GithubAsset[];
}

function compareVersions(a: string, b: string): number {
  const pa = String(a || '').replace(/^v/i, '').split(/[._-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b || '').replace(/^v/i, '').split(/[._-]/).map((x) => parseInt(x, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

function request(url: string, init?: RequestInit): Promise<Response> {
  // Electron 的 net.fetch 走 Chromium 网络栈，会自动遵循系统代理设置，国内网络更稳
  try {
    if (typeof net?.fetch === 'function') return net.fetch(url, init);
  } catch {
    // 回退 Node fetch
  }
  return fetch(url, init);
}

function isAllowedAssetUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (process.env.YANZU_UPDATE_ALLOW_ANY_URL === '1') return u.protocol === 'http:' || u.protocol === 'https:';
    return u.protocol === 'https:' && (u.hostname === 'github.com' || u.hostname.endsWith('.githubusercontent.com'));
  } catch {
    return false;
  }
}

export class UpdateManager {
  private status: UpdateStatus;
  private onStatus: ((s: UpdateStatus) => void) | null = null;
  private busy: Promise<UpdateStatus> | null = null;
  private assetUrl = '';

  constructor() {
    this.status = { state: 'idle', currentVersion: this.currentVersion(), at: Date.now() };
  }

  setEmitter(fn: (s: UpdateStatus) => void): void {
    this.onStatus = fn;
  }

  currentVersion(): string {
    return app.getVersion();
  }

  getStatus(): UpdateStatus {
    return { ...this.status, currentVersion: this.currentVersion() };
  }

  private update(patch: Partial<UpdateStatus>): UpdateStatus {
    this.status = { ...this.status, ...patch, currentVersion: this.currentVersion(), at: Date.now() };
    try {
      this.onStatus?.(this.getStatus());
    } catch {
      // ignore listener errors
    }
    return this.getStatus();
  }

  /**
   * 检查 GitHub Release 最新版本。
   * @param manual 手动点击检查时即使该版本被「暂不更新」也提示；自动检查若命中忽略版本则标记 suppressed
   * @param skippedVersion 用户之前选择「暂不更新」的版本
   */
  async check(opts: { manual?: boolean; skippedVersion?: string } = {}): Promise<UpdateStatus> {
    if (this.status.state === 'downloading' || this.status.state === 'installing') return this.getStatus();
    if (this.status.state === 'checking' && this.busy) return this.busy;
    const manual = Boolean(opts.manual);
    this.update({ state: 'checking', error: undefined, message: '正在检查更新…' });
    this.busy = (async (): Promise<UpdateStatus> => {
      try {
        const apiUrl = process.env.YANZU_UPDATE_API_URL || DEFAULT_API_URL;
        const res = await request(apiUrl, {
          headers: { 'User-Agent': UA, Accept: 'application/vnd.github+json' },
          signal: AbortSignal.timeout(15000),
        });
        if (!res.ok) throw new Error(`GitHub 接口返回 ${res.status}`);
        const release = (await res.json()) as GithubRelease;
        if (!release || release.draft || !release.tag_name) throw new Error('未找到已发布的版本');
        const latest = String(release.tag_name).replace(/^v/i, '').trim();
        const current = this.currentVersion();
        const cmp = compareVersions(latest, current);
        if (cmp <= 0) {
          this.assetUrl = '';
          const st = this.update({
            state: 'up-to-date',
            latestVersion: current,
            message: `当前已是最新版本 v${current}`,
            error: undefined,
            progress: undefined,
            downloadedBytes: undefined,
            canInstall: false,
            suppressed: false,
          });
          logger.info('update', `检查更新：当前 v${current} 已是最新`);
          return st;
        }
        const assets = Array.isArray(release.assets) ? release.assets : [];
        const setupAsset =
          assets.find((a) => /setup.*\.exe$/i.test(a.name || '')) ||
          assets.find((a) => /yanzubox.*\.exe$/i.test(a.name || '') && !/portable/i.test(a.name || ''));
        const assetUrl = setupAsset?.browser_download_url && isAllowedAssetUrl(setupAsset.browser_download_url)
          ? setupAsset.browser_download_url
          : '';
        this.assetUrl = assetUrl;
        const skipped = !manual && Boolean(opts.skippedVersion) && opts.skippedVersion === latest;
        const body = String(release.body || '').slice(0, 4000);
        const st = this.update({
          state: 'available',
          latestVersion: latest,
          releaseName: release.name || `v${latest}`,
          notes: body,
          htmlUrl: release.html_url,
          assetName: setupAsset?.name,
          assetSize: Number(setupAsset?.size) || undefined,
          canInstall: Boolean(assetUrl),
          suppressed: skipped,
          error: undefined,
          message: `发现新版本 v${latest}`,
          progress: undefined,
          downloadedBytes: undefined,
        });
        logger.info('update', `检查更新：发现新版本 v${latest}（当前 v${current}）${assetUrl ? '' : '，Release 未找到可自动安装的 setup.exe'}`);
        return st;
      } catch (e) {
        const msg = (e as Error).message || String(e);
        logger.warn('update', `检查更新失败：${msg}`);
        const autoSilent = !manual;
        const st = this.update({
          state: autoSilent ? 'idle' : 'error',
          error: msg,
          message: autoSilent ? undefined : `检查更新失败：${msg}`,
          suppressed: false,
        });
        return st;
      } finally {
        this.busy = null;
      }
    })();
    return this.busy;
  }

  /** 下载安装包并覆盖安装（Windows NSIS /S 静默安装）；返回下载启动后的状态。 */
  startInstall(): UpdateStatus {
    if (this.status.state === 'downloading' || this.status.state === 'installing') return this.getStatus();
    if (this.status.state !== 'available' && this.status.state !== 'downloaded' && this.status.state !== 'error') {
      return this.update({ state: 'error', error: '请先检查更新' });
    }
    if (!this.assetUrl) {
      return this.update({ state: 'error', error: '当前 Release 没有提供可自动安装的 setup.exe 安装包' });
    }
    void this.downloadAndInstall().catch((e) => {
      const msg = (e as Error).message || String(e);
      logger.error('update', `更新下载/安装失败：${msg}`);
      this.update({ state: 'error', error: msg, message: `更新失败：${msg}` });
    });
    return this.getStatus();
  }

  private installDir(): string {
    const dir = path.join(app.getPath('temp'), 'yanzubox-update');
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  private installerPath(): string {
    const name = path.basename(this.status.assetName || `yanzubox-${this.status.latestVersion}-setup.exe`);
    return path.join(this.installDir(), name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_'));
  }

  private async downloadAndInstall(): Promise<void> {
    const latest = this.status.latestVersion || '';
    const dest = this.installerPath();
    const expected = Number(this.status.assetSize) || 0;
    let downloaded = 0;

    if (existsSync(dest) && expected > 0 && statSync(dest).size === expected) {
      downloaded = expected;
    } else {
      try {
        if (existsSync(dest)) unlinkSync(dest);
      } catch {
        // ignore
      }
      this.update({
        state: 'downloading',
        progress: 0,
        downloadedBytes: 0,
        message: `正在从 GitHub 下载 v${latest} 安装包…`,
        error: undefined,
      });
      const res = await request(this.assetUrl, {
        headers: { 'User-Agent': UA },
        redirect: 'follow',
        signal: AbortSignal.timeout(30 * 60 * 1000),
      });
      if (!res.ok || !res.body) throw new Error(`下载安装包失败：HTTP ${res.status}`);
      const total = Number(res.headers.get('content-length')) || expected || 0;
      const stream = createWriteStream(dest);
      let lastEmit = 0;
      try {
        const nodeStream = Readable.fromWeb(res.body as never);
        for await (const chunk of nodeStream as AsyncIterable<Buffer>) {
          downloaded += chunk.length;
          if (!stream.write(chunk)) {
            await new Promise<void>((resolve) => stream.once('drain', () => resolve()));
          }
          const now = Date.now();
          if (now - lastEmit > 200) {
            lastEmit = now;
            this.update({
              downloadedBytes: downloaded,
              assetSize: total || this.status.assetSize,
              progress: total > 0 ? Math.min(99, Math.round((downloaded / total) * 100)) : undefined,
            });
          }
        }
      } finally {
        await new Promise<void>((resolve, reject) => {
          stream.end(() => resolve());
          stream.once('error', reject);
        });
      }
      const finalSize = existsSync(dest) ? statSync(dest).size : 0;
      if (finalSize < 1024 * 1024) throw new Error('下载的安装包不完整，请稍后重试');
      if (expected > 0 && Math.abs(finalSize - expected) > 1024) {
        throw new Error(`安装包大小校验不一致（期望 ${expected} 字节，实际 ${finalSize} 字节）`);
      }
      this.update({
        state: 'downloaded',
        progress: 100,
        downloadedBytes: finalSize,
        assetSize: expected || finalSize,
        message: `v${latest} 安装包已下载完成`,
      });
    }

    if (process.env.YANZU_UPDATE_DRY_RUN === '1') {
      logger.info('update', `[dry-run] 安装包下载完成：${dest}（${downloaded} 字节），跳过实际安装`);
      this.update({ state: 'downloaded', message: `安装包已下载完成（测试模式，未执行安装）：${dest}` });
      return;
    }

    this.update({
      state: 'installing',
      message: `正在启动 v${latest} 安装程序并覆盖安装，程序即将自动关闭并重启…`,
    });
    logger.info('update', `启动安装包：${dest} /S`);
    const proc = spawn(dest, ['/S'], { detached: true, stdio: 'ignore', windowsHide: true });
    proc.on('error', (e) => {
      logger.error('update', `启动安装程序失败：${e.message}`);
      this.update({ state: 'error', error: `启动安装程序失败：${e.message}` });
    });
    proc.unref();
    setTimeout(() => {
      try {
        app.quit();
      } catch {
        // ignore
      }
    }, 1200);
  }

  /** 打开发布页（在系统浏览器中查看完整更新说明） */
  openReleasePage(url: string): void {
    if (url && /^https?:\/\//i.test(url)) void shell.openExternal(url);
  }
}
