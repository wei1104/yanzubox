import { spawn, execSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import { mpvPath, ocrWorkerScript } from './paths';
import { readJsonFile, writeJsonFile } from './store';
import { logger } from './logger';
import {
  analyzeIntroSamples,
  findAdHits,
  type IntroSample,
} from '../shared/ad-rules';
import type { AdSkipMemoryItem } from '../shared/types';

export interface AdSkipMemoryEntry {
  seconds: number;
  reason: string;
  hits?: string[];
  updatedAt: number;
  source: 'ocr' | 'manual';
}

interface MemoryFile {
  bySite: Record<string, AdSkipMemoryEntry>;
  byShow: Record<string, AdSkipMemoryEntry>;
}

export interface IntroScanRequest {
  url: string;
  headers?: Record<string, string>;
  siteKey?: string;
  vodName?: string;
  isCancelled?: () => boolean;
}

export interface IntroScanResult {
  seconds: number;
  kind: 'gambling' | 'selling' | 'mixed';
  keywords: string[];
}

interface OcrPending {
  resolve: (text: string) => void;
  timer: NodeJS.Timeout;
}

/** 清洗剧名用于同剧跨集共享片头偏移 */
function normalizeShowKeyForAd(vodName?: string): string {
  return String(vodName || '')
    .replace(/第\s*[0-9零一二三四五六七八九十百]+\s*[集期话]/g, '')
    .replace(/[\s（(【\[]?[^）)】\]]*[）)】\]]/g, (m) => (/19|20\d{2}|国语|粤语|中字/.test(m) ? '' : m))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
}

export class AdSkipper {
  private ocrProc: ChildProcess | null = null;
  private ocrReady = false;
  private ocrFailed = false;
  private ocrStarting: Promise<boolean> | null = null;
  private ocrBuf = '';
  private ocrQueue: OcrPending[] = [];
  private scanSeq = 0;
  private currentScanCancel: (() => void) | null = null;

  private memoryFile(): string {
    const dir = path.join(app.getPath('userData'), 'data');
    mkdirSync(dir, { recursive: true });
    return path.join(dir, 'ad-skip.json');
  }

  private readMemory(): MemoryFile {
    const m = readJsonFile<MemoryFile>(this.memoryFile(), { bySite: {}, byShow: {} });
    return { bySite: m?.bySite ?? {}, byShow: m?.byShow ?? {} };
  }

  /** 查找当前站点/剧集已记忆的片头广告结束点（手动记忆优先于 OCR 记忆） */
  getRememberedSkip(siteKey?: string, vodName?: string): AdSkipMemoryEntry | null {
    if (!siteKey) return null;
    const m = this.readMemory();
    const showKey = normalizeShowKeyForAd(vodName);
    const candidates = [
      showKey ? m.byShow[`${siteKey}::${showKey}`] : undefined,
      m.bySite[siteKey],
    ].filter(Boolean) as AdSkipMemoryEntry[];
    if (!candidates.length) return null;
    candidates.sort((a, b) => (a.source === b.source ? b.updatedAt - a.updatedAt : a.source === 'manual' ? -1 : 1));
    return candidates[0];
  }

  rememberSkip(
    siteKey: string,
    vodName: string | undefined,
    entry: { seconds: number; reason: string; hits?: string[]; source: 'ocr' | 'manual' },
  ): void {
    if (!siteKey || entry.seconds < 2) return;
    const m = this.readMemory();
    const full: AdSkipMemoryEntry = { ...entry, updatedAt: Date.now() };
    m.bySite[siteKey] = full;
    const showKey = normalizeShowKeyForAd(vodName);
    if (showKey) m.byShow[`${siteKey}::${showKey}`] = full;
    writeJsonFile(this.memoryFile(), m);
  }

  listMemory(): AdSkipMemoryItem[] {
    const m = this.readMemory();
    const out: AdSkipMemoryItem[] = [];
    for (const [k, v] of Object.entries(m.bySite)) {
      out.push({ key: `site:${k}`, label: `站点 ${k}`, seconds: v.seconds, source: v.source, updatedAt: v.updatedAt, reason: v.reason });
    }
    for (const [k, v] of Object.entries(m.byShow)) {
      const label = k.split('::')[1] || k;
      out.push({ key: `show:${k}`, label: `剧集《${label}》`, seconds: v.seconds, source: v.source, updatedAt: v.updatedAt, reason: v.reason });
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  clearMemory(scopeKey?: string): void {
    if (!scopeKey) {
      writeJsonFile(this.memoryFile(), { bySite: {}, byShow: {} });
      return;
    }
    const m = this.readMemory();
    const [kind, ...rest] = scopeKey.split(':');
    const k = rest.join(':');
    if (kind === 'site') {
      delete m.bySite[k];
    } else if (kind === 'show') {
      delete m.byShow[k];
    }
    writeJsonFile(this.memoryFile(), m);
  }

  private async ensureOcr(): Promise<boolean> {
    if (this.ocrReady && this.ocrProc && this.ocrProc.exitCode === null) return true;
    if (this.ocrFailed) return false;
    if (this.ocrStarting) return this.ocrStarting;
    this.ocrStarting = new Promise<boolean>((resolve) => {
      const settle = (value: boolean): void => {
        this.ocrStarting = null;
        resolve(value);
      };
      const script = ocrWorkerScript();
      if (!existsSync(script)) {
        logger.warn('ad-skip', `未找到 OCR 脚本：${script}`);
        this.ocrFailed = true;
        settle(false);
        return;
      }
      try {
        const proc = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], {
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        this.ocrProc = proc;
        let settled = false;
        const startupTimer = setTimeout(() => {
          if (settled) return;
          settled = true;
          logger.warn('ad-skip', 'OCR 引擎启动超时，降级为仅手动/字幕去广告');
          this.ocrFailed = true;
          try { proc.kill(); } catch { /* ignore */ }
          settle(false);
        }, 10000);

        proc.stdout?.setEncoding('utf8');
        proc.stdout?.on('data', (chunk: string) => {
          this.ocrBuf += chunk;
          let idx: number;
          while ((idx = this.ocrBuf.indexOf('\n')) >= 0) {
            const line = this.ocrBuf.slice(0, idx).trim();
            this.ocrBuf = this.ocrBuf.slice(idx + 1);
            if (!line) continue;
            if (!this.ocrReady) {
              try {
                const info = JSON.parse(line);
                if (info.ready) {
                  this.ocrReady = true;
                  clearTimeout(startupTimer);
                  settled = true;
                  logger.info('ad-skip', `离线 OCR 引擎就绪（${info.lang || 'profile'}）`);
                  settle(true);
                } else {
                  throw new Error(String(info.error || 'ocr init failed'));
                }
              } catch (e) {
                clearTimeout(startupTimer);
                settled = true;
                this.ocrFailed = true;
                logger.warn('ad-skip', `OCR 初始化失败：${(e as Error).message}`);
                try { proc.kill(); } catch { /* ignore */ }
                settle(false);
              }
              continue;
            }
            // ready 之后的每一行对应一个排队的 OCR 任务
            const task = this.ocrQueue.shift();
            if (!task) continue;
            clearTimeout(task.timer);
            try {
              const parsed = JSON.parse(line);
              task.resolve(parsed && parsed.ok ? String(parsed.text || '') : '');
            } catch {
              task.resolve('');
            }
          }
        });
        proc.on('error', (err) => {
          logger.warn('ad-skip', `OCR 进程启动失败：${err.message}`);
          if (!settled) {
            settled = true;
            clearTimeout(startupTimer);
            this.ocrFailed = true;
            settle(false);
          }
          this.failOcrProc(proc);
        });
        proc.on('exit', () => {
          this.failOcrProc(proc);
          if (!settled) {
            settled = true;
            clearTimeout(startupTimer);
            this.ocrFailed = true;
            settle(false);
          }
        });
      } catch (e) {
        logger.warn('ad-skip', `启动 OCR 异常：${(e as Error).message}`);
        this.ocrFailed = true;
        settle(false);
      }
    });
    return this.ocrStarting;
  }

  private failOcrProc(proc: ChildProcess): void {
    if (this.ocrProc !== proc) return;
    this.ocrProc = null;
    this.ocrReady = false;
    for (const p of this.ocrQueue.splice(0)) {
      clearTimeout(p.timer);
      p.resolve('');
    }
  }

  private ocrImage(filePath: string): Promise<string> {
    const proc = this.ocrProc;
    const stdin = proc?.stdin;
    if (!proc || !stdin || !this.ocrReady) return Promise.resolve('');
    return new Promise<string>((resolve) => {
      const entry: OcrPending = {
        resolve,
        timer: setTimeout(() => {
          const i = this.ocrQueue.indexOf(entry);
          if (i >= 0) this.ocrQueue.splice(i, 1);
          resolve('');
        }, 20000),
      };
      this.ocrQueue.push(entry);
      try {
        stdin.write(filePath + '\n');
      } catch {
        clearTimeout(entry.timer);
        this.ocrQueue = this.ocrQueue.filter((q) => q !== entry);
        resolve('');
      }
    });
  }

  private headerArgs(headers?: Record<string, string>): string[] {
    if (!headers) return [];
    const out: string[] = [];
    const fields: string[] = [];
    for (const [k, raw] of Object.entries(headers)) {
      if (typeof raw !== 'string' || !raw) continue;
      const v = raw.startsWith('@') ? raw.slice(1) : raw;
      if (!v) continue;
      if (/^user-agent$/i.test(k)) {
        out.push(`--user-agent=${v.replace(/[\r\n]/g, ' ')}`);
      } else if (!/^(host|origin|connection|content-length|accept-encoding)$/i.test(k)) {
        fields.push(`${k}: ${v.replace(/[\r\n]/g, ' ').replace(/,/g, ' ')}`);
      }
    }
    if (fields.length) out.push(`--http-header-fields=${fields.join(',')}`);
    return out;
  }

  /** 取消正在进行的片头广告扫描 */
  cancelCurrentScan(): void {
    if (this.currentScanCancel) {
      this.currentScanCancel();
      this.currentScanCancel = null;
    }
  }

  /**
   * 后台无窗口抽帧 + 常驻 WinRT OCR 扫描片头广告（0~96 秒，每 4 秒一帧）。
   * 不创建任何可见窗口、不 seek 主播放器、不影响用户正在观看的画面。
   */
  async scanIntro(req: IntroScanRequest): Promise<IntroScanResult | null> {
    this.cancelCurrentScan();
    const ok = await this.ensureOcr();
    if (!ok) return null;
    if (req.isCancelled?.()) return null;

    const seq = ++this.scanSeq;
    const dir = path.join(os.tmpdir(), `yanzu-adscan-${process.pid}-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    const bin = mpvPath();
    if (!existsSync(bin)) {
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
      return null;
    }

    let killed = false;
    let child: ChildProcess | null = null;
    let cancelFlag = false;
    const cleanupDir = () => {
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    };
    const killChild = () => {
      if (killed) return;
      killed = true;
      if (child && child.pid) {
        try { execSync(`taskkill /F /T /PID ${child.pid}`, { stdio: 'ignore', windowsHide: true }); } catch {
          try { child.kill('SIGKILL'); } catch { /* ignore */ }
        }
      }
    };

    const result = await new Promise<IntroScanResult | null>((resolve) => {
      const args = [
        '--no-config',
        '--no-terminal',
        '--no-audio',
        '--no-sub',
        '--hwdec=no',
        '--vo=image',
        `--vo-image-outdir=${dir}`,
        '--vo-image-format=png',
        '--vo-image-png-compression=1',
        '--vf=fps=0.5,scale=960:-2',
        '--start=0',
        '--length=96',
        '--cache=yes',
        '--demuxer-max-bytes=64MiB',
        '--demuxer-readahead-secs=4',
        '--network-timeout=10',
        ...this.headerArgs(req.headers),
        req.url,
      ];
      let proc: ChildProcess;
      try {
        proc = spawn(bin, args, { stdio: 'ignore', windowsHide: true });
      } catch (e) {
        logger.warn('ad-skip', `启动抽帧失败：${(e as Error).message}`);
        resolve(null);
        return;
      }
      child = proc;
      const timeout = setTimeout(() => {
        killChild();
        resolve(null);
      }, 50000);

      const finish = (val: IntroScanResult | null) => {
        clearTimeout(timeout);
        killChild();
        resolve(val);
      };

      const cancel = () => {
        cancelFlag = true;
        finish(null);
      };
      this.currentScanCancel = cancel;

      proc.on('error', () => finish(null));
      proc.on('exit', () => {
        if (cancelFlag || req.isCancelled?.() || seq !== this.scanSeq) {
          finish(null);
          return;
        }
        void (async () => {
          try {
            const files = readdirSync(dir)
              .filter((f) => f.endsWith('.png'))
              .sort((a, b) => parseInt(a.replace(/\D/g, ''), 10) - parseInt(b.replace(/\D/g, ''), 10));
            const samples: IntroSample[] = [];
            for (let i = 0; i < files.length; i++) {
              if (cancelFlag || req.isCancelled?.() || seq !== this.scanSeq) {
                finish(null);
                return;
              }
              const text = await this.ocrImage(path.join(dir, files[i]));
              const hits = findAdHits(text);
              samples.push({ t: i * 2, gambling: hits.gambling, selling: hits.selling });
              // 每凑够一帧就试判一次：一旦广告段结束且后随干净帧，立即给出结论，无需识别剩余帧
              const verdict = analyzeIntroSamples(samples);
              if (verdict) {
                finish({ ...verdict });
                return;
              }
              // 如果前 32 秒已经覆盖 16 帧且从未出现任何广告特征，说明无片头广告直接结束
              if (i >= 15 && samples.every((s) => s.gambling.length === 0 && s.selling.length === 0)) {
                finish(null);
                return;
              }
            }
            finish(null);
          } catch (e) {
            logger.warn('ad-skip', `OCR 解析片头帧异常：${(e as Error).message}`);
            finish(null);
          }
        })();
      });
    });

    this.currentScanCancel = null;
    cleanupDir();
    return result;
  }

  dispose(): void {
    this.cancelCurrentScan();
    if (this.ocrProc) {
      try { this.ocrProc.stdin?.write('QUIT\n'); } catch { /* ignore */ }
      try { this.ocrProc.kill(); } catch { /* ignore */ }
      this.ocrProc = null;
    }
    this.ocrReady = false;
  }
}
