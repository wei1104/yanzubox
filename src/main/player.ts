import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { app, screen } from 'electron';
import { mpvConfigDir, mpvPath } from './paths';
import { logger } from './logger';
import {
  formatAudioCodecLabel,
  formatHdrLabel,
  formatVideoCodec,
  normalizeTracks,
  resolveBufferConfig,
  type ResolvedBufferConfig,
} from '../shared/player-format';
import { buildSubtitleAdJsre } from '../shared/ad-rules';
import type { EmbedRect, IntroOutroValues, PlayMeta, PlayerState } from '../shared/types';

/**
 * 独立播放窗口：mpv 以 sidecar 方式启动，自带窗口与 OSD 控制条；
 * 主进程通过 Windows 命名管道（JSON IPC）控制它，并把播放状态回传给渲染层。
 */

export interface PlayerInit {
  url: string;
  headers?: Record<string, string>;
  meta: PlayMeta;
  siteKey?: string;
  startAt?: number;
  volume?: number;
  bufferConfig?: ResolvedBufferConfig;
  subAdFilter?: boolean;
  cdnProxied?: boolean;
  /** 软件内嵌播放：宿主窗口 HWND（来自 Electron BrowserWindow.getNativeWindowHandle） */
  embedHwnd?: number;
  /** 内嵌播放时主窗口内的视频区域（物理像素，相对宿主客户区） */
  embedRect?: EmbedRect;
  /** 当前剧集已设置的片头结束 / 片尾开始时间（秒） */
  introOutro?: IntroOutroValues;
}

type Listener = (state: PlayerState) => void;
type ActionListener = (action: string, payload?: { seconds?: number }) => void;

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

const OBSERVE = {
  timePos: 1,
  duration: 2,
  pause: 3,
  pausedForCache: 4,
  volume: 5,
  mute: 6,
  fullscreen: 7,
  speed: 8,
  width: 9,
  height: 10,
  containerFps: 11,
  videoParams: 12,
  trackList: 13,
  hwdecCurrent: 14,
  videoBitrate: 15,
  audioBitrate: 16,
  cacheSpeed: 17,
  cacheDuration: 18,
  cacheState: 19,
  ontop: 20,
  loopFile: 21,
  aspect: 22,
  subDelay: 23,
  audioParams: 24,
  yanzuRequest: 25,
  eofReached: 26,
} as const;

/** mpv JSON IPC 的请求 id → 真实属性名（属性名用连字符，不能用上面的 JS 键名）。 */
const OBSERVE_PROPERTIES: Record<number, string> = {
  [OBSERVE.timePos]: 'time-pos',
  [OBSERVE.duration]: 'duration',
  [OBSERVE.pause]: 'pause',
  [OBSERVE.pausedForCache]: 'paused-for-cache',
  [OBSERVE.volume]: 'volume',
  [OBSERVE.mute]: 'mute',
  [OBSERVE.fullscreen]: 'fullscreen',
  [OBSERVE.speed]: 'speed',
  [OBSERVE.width]: 'width',
  [OBSERVE.height]: 'height',
  [OBSERVE.containerFps]: 'container-fps',
  [OBSERVE.videoParams]: 'video-params',
  [OBSERVE.trackList]: 'track-list',
  [OBSERVE.hwdecCurrent]: 'hwdec-current',
  [OBSERVE.videoBitrate]: 'video-bitrate',
  [OBSERVE.audioBitrate]: 'audio-bitrate',
  [OBSERVE.cacheSpeed]: 'cache-speed',
  [OBSERVE.cacheDuration]: 'demuxer-cache-duration',
  [OBSERVE.cacheState]: 'demuxer-cache-state',
  [OBSERVE.ontop]: 'ontop',
  [OBSERVE.loopFile]: 'loop-file',
  [OBSERVE.aspect]: 'video-aspect-override',
  [OBSERVE.subDelay]: 'sub-delay',
  [OBSERVE.audioParams]: 'audio-params',
  [OBSERVE.yanzuRequest]: 'user-data/yanzu/request',
  [OBSERVE.eofReached]: 'eof-reached',
};

function emptyState(): PlayerState {
  return {
    active: false,
    playing: false,
    paused: false,
    buffering: false,
    position: 0,
    duration: 0,
    volume: 80,
    muted: false,
    fullscreen: false,
    speed: 1,
    title: '',
    episodeName: '',
    tracks: [],
    subDelay: 0,
    bufferWait: 2,
    ontop: false,
    loopFile: false,
    aspectOverride: 'no',
    embedded: false,
  };
}

const HEADER_BLOCKLIST = /^(accept|accept-encoding|accept-language|connection|content-length|host|origin)$/i;

export class MpvPlayer {
  private state: PlayerState = emptyState();
  private listeners = new Set<Listener>();
  private proc: ChildProcess | null = null;
  private socket: net.Socket | null = null;
  private pipePath = '';
  private seq = 0;
  private reqSeq = 0;
  private pending = new Map<number, PendingRequest>();
  private connectTimer: NodeJS.Timeout | null = null;
  private connectDeadline = 0;
  private disposed = false;
  private stderrTail = '';
  private connectPromise: Promise<void> | null = null;
  private fileLoaded = false;
  private pendingSeek: number | null = null;
  private actionListeners = new Set<ActionListener>();
  private rawTracks: Array<Record<string, any>> = [];
  private videoParams: Record<string, any> | null = null;
  private containerFps = 0;
  private audioChannels = 0;
  private audioDemuxChannels = '';
  private lastActionRaw = '';
  private eofNotified = false;
  private bufferConfig: ResolvedBufferConfig = resolveBufferConfig('balanced');
  private subAdFilter = true;
  private introOutro: IntroOutroValues = {};
  private connectEpoch = 0;
  /** 当前 mpv 进程是否以内嵌模式运行；用于判断切换播放方式时需要重启进程 */
  private embeddedHwnd: number | null = null;
  private embedRect: EmbedRect | null = null;

  onState(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onAction(listener: ActionListener): () => void {
    this.actionListeners.add(listener);
    return () => this.actionListeners.delete(listener);
  }

  getState(): PlayerState {
    return { ...this.state };
  }

  private emit(patch: Partial<PlayerState> = {}): void {
    this.state = { ...this.state, ...patch };
    const snapshot = this.getState();
    for (const l of this.listeners) {
      try {
        l(snapshot);
      } catch {
        // A broken UI listener must not break the player.
      }
    }
  }

  private mpvBinary(): string {
    const bin = mpvPath();
    if (!existsSync(bin)) {
      throw new Error(`找不到 mpv：${bin}。请重新安装 yanzubox 或设置 YANZU_MPV 环境变量。`);
    }
    return bin;
  }

  private buildArgs(init: PlayerInit): string[] {
    const args: string[] = [
      '--idle=yes',
      '--force-window=yes',
      '--keep-open=yes',
      '--no-terminal',
      // 使用 portable_config 内的 uosc + yanzu-ui.lua 替代原生简陋 OSC
      '--osc=no',
      '--osd-level=1',
      '--osd-on-seek=no',
      '--border=no',
      '--hwdec=auto-safe',
      '--cache=yes',
      '--ytdl=no',
      `--demuxer-max-bytes=${Math.max(32, Math.round(this.bufferConfig.maxBytesMiB))}MiB`,
      `--demuxer-readahead-secs=${Math.max(1, Math.round(this.bufferConfig.readahead))}`,
      `--cache-pause-wait=${Math.max(0.2, this.bufferConfig.wait)}`,
      `--cache-pause-initial=${this.bufferConfig.initial ? 'yes' : 'no'}`,
      '--volume=' + String(Math.max(0, Math.min(100, Math.round(init.volume ?? 80)))),
      `--input-ipc-server=${this.pipePath}`,
    ];
    if (init.embedHwnd) {
      // 软件内嵌播放：mpv 渲染到专用透明宿主子窗口里；不加载 uosc/portable_config，
      // 由主界面自己的播放条提供全部控制，并禁用 mpv 自带的鼠标/键盘快捷键避免误触。
      args.push('--no-config', `--wid=${init.embedHwnd}`, '--input-default-bindings=no');
      if (init.embedRect) {
        args.push(`--geometry=${this.formatEmbedGeometry(init.embedRect)}`);
      }
    } else {
      const cfgDir = mpvConfigDir();
      if (existsSync(path.join(cfgDir, 'mpv.conf'))) args.push(`--config-dir=${cfgDir}`);
    }
    try {
      const userData = app.getPath('userData');
      const cacheDir = path.join(userData, 'mpv-cache');
      const shotDir = path.join(userData, 'screenshots');
      mkdirSync(cacheDir, { recursive: true });
      mkdirSync(shotDir, { recursive: true });
      // 把 shader/ICC 缓存引到用户数据目录，避免写入只读的安装目录
      args.push(`--gpu-shader-cache-dir=${path.join(cacheDir, 'shader')}`);
      args.push(`--icc-cache-dir=${path.join(cacheDir, 'icc')}`);
      args.push(`--screenshot-directory=${shotDir}`);
    } catch {
      // 测试环境 userData 不可用时不强制设置缓存目录
    }
    if (!init.embedHwnd) {
      try {
        const work = screen.getPrimaryDisplay().workArea;
        const w = Math.max(960, Math.min(1600, Math.round(work.width * 0.7)));
        const h = Math.max(540, Math.min(Math.round(work.height * 0.78), Math.round((w * 9) / 16)));
        const fw = Math.min(Math.round(work.width * 0.88), Math.round((h * 16) / 9));
        const x = work.x + Math.round((work.width - fw) / 2);
        const y = work.y + Math.round((work.height - h) / 2);
        args.push(`--geometry=${fw}x${h}+${x}+${y}`);
      } catch {
        // screen may be unavailable before app ready in tests; mpv picks its default size.
      }
    }
    if (this.subAdFilter) {
      args.push('--sub-filter-regex-plain=yes');
      for (const re of buildSubtitleAdJsre()) args.push(`--sub-filter-jsre-append=${re}`);
    }
    const title = `${init.meta.vodName || 'yanzubox'} - ${init.meta.episodeName || ''}`.trim();
    args.push(`--force-media-title=${title}`);
    args.push(...this.headerArgs(init.headers));
    return args;
  }

  private headerArgs(headers?: Record<string, string>): string[] {
    const out: string[] = [];
    const fields: string[] = [];
    if (headers) {
      for (const [k, v] of Object.entries(headers)) {
        if (!k || v == null || typeof v !== 'string') continue;
        let value = v.trim();
        if (value.startsWith('@')) value = value.slice(1); // TVBox 头部值有时带 @ 前缀
        if (!value) continue;
        if (/^user-agent$/i.test(k)) {
          out.push(`--user-agent=${value.replace(/[\r\n]/g, ' ')}`);
          continue;
        }
        if (HEADER_BLOCKLIST.test(k)) continue;
        const clean = value.replace(/[\r\n]/g, ' ').replace(/,/g, ' ');
        fields.push(`${k}: ${clean}`);
      }
    }
    if (fields.length) out.push(`--http-header-fields=${fields.join(',')}`);
    return out;
  }

  private formatEmbedGeometry(rect: EmbedRect): string {
    const w = Math.max(160, Math.round(rect.width));
    const h = Math.max(90, Math.round(rect.height));
    return `${w}x${h}+${Math.round(rect.x)}+${Math.round(rect.y)}`;
  }

  /** 主界面布局变化时同步更新内嵌 mpv 子窗口的位置与尺寸 */
  setEmbedRect(rect: EmbedRect | null): void {
    if (!rect) return;
    this.embedRect = rect;
    if (!this.embeddedHwnd) return;
    // 属性写入会在连接建立前被暂存到 embedRect，afterConnect 时补发
    if (this.socket && !this.socket.destroyed) this.command(['set_property', 'geometry', this.formatEmbedGeometry(rect)]);
  }

  async play(init: PlayerInit): Promise<void> {
    if (this.disposed) throw new Error('播放器已关闭');
    this.bufferConfig = init.bufferConfig ?? resolveBufferConfig('balanced');
    this.subAdFilter = init.subAdFilter !== false;
    this.introOutro = init.introOutro ?? {};
    const embedHwnd = init.embedHwnd ?? null;
    if (this.proc && this.proc.exitCode === null && (this.embeddedHwnd ?? null) !== embedHwnd) {
      // 内嵌 / 独立窗口方式切换时必须重启 mpv 进程：--wid 只能在启动时决定
      this.stop();
    }
    const sameProcess = this.proc && this.proc.exitCode === null && (this.embeddedHwnd ?? null) === embedHwnd;
    if (!sameProcess) {
      this.embeddedHwnd = embedHwnd;
      this.embedRect = init.embedRect ?? null;
      this.pipePath = `\\\\.\\pipe\\yanzubox-mpv-${process.pid}-${++this.seq}`;
      this.startProcess(init);
    } else if (init.embedRect) {
      this.setEmbedRect(init.embedRect);
    }
    this.fileLoaded = false;
    this.eofNotified = false;
    this.pendingSeek = init.startAt && init.startAt > 5 ? init.startAt : null;
    this.lastActionRaw = '';
    this.emit({
      active: true,
      playing: false,
      paused: false,
      buffering: true,
      position: init.startAt && init.startAt > 0 ? init.startAt : 0,
      duration: 0,
      error: undefined,
      title: init.meta.vodName || '',
      episodeName: init.meta.episodeName || '',
      vodName: init.meta.vodName,
      vodPic: init.meta.vodPic,
      siteKey: init.siteKey,
      vodId: init.meta.vodId,
      fullscreen: sameProcess ? this.state.fullscreen : false,
      speed: sameProcess ? this.state.speed : 1,
      endedAt: undefined,
      adSkip: undefined,
      adScanning: false,
      introOutro: { ...this.introOutro },
      bufferWait: this.bufferConfig.wait,
      cdnProxied: Boolean(init.cdnProxied),
      embedded: Boolean(embedHwnd),
      width: undefined,
      height: undefined,
      tracks: [],
    } as Partial<PlayerState>);
    try {
      await this.ensureConnected();
      const title = `${init.meta.vodName || 'yanzubox'} - ${init.meta.episodeName || ''}`.trim();
      this.command(['set_property', 'options/force-media-title', title]);
      this.applyBufferConfig();
      this.applySubAdFilter();
      this.applyIntroOutro();
      this.send(['loadfile', init.url, 'replace']);
    } catch (e) {
      this.emit({ buffering: false, playing: false, error: (e as Error).message });
      logger.error('player', (e as Error).message);
      throw e;
    }
  }

  private startProcess(init: PlayerInit): void {
    const bin = this.mpvBinary();
    const args = this.buildArgs(init);
    this.stderrTail = '';
    logger.info('player', `启动 mpv：${bin} ${args.filter((a) => !a.startsWith('--input-ipc-server')).join(' ')}`);
    const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
    this.proc = proc;
    proc.stderr?.on('data', (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-4000);
    });
    proc.on('error', (err) => {
      if (this.proc !== proc) return;
      logger.error('player', `mpv 启动失败：${err.message}`);
      this.handleExit({ error: `无法启动 mpv：${err.message}` });
    });
    proc.on('exit', (code, signal) => {
      if (this.proc !== proc) return;
      logger.info('player', `mpv 退出：code=${code} signal=${signal}`);
      this.handleExit({});
    });
    this.connectPromise = null;
  }

  private handleExit(extra: Partial<PlayerState>): void {
    this.cleanupSocket();
    this.proc = null;
    this.connectPromise = null;
    this.fileLoaded = false;
    this.pendingSeek = null;
    this.rawTracks = [];
    this.videoParams = null;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error('mpv 已退出'));
    }
    this.pending.clear();
    this.emit({ ...emptyState(), volume: this.state.volume, error: extra.error });
  }

  private cleanupSocket(): void {
    this.connectEpoch++;
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.destroy();
      this.socket = null;
    }
  }

  private ensureConnected(): Promise<void> {
    if (this.socket && !this.socket.destroyed) return Promise.resolve();
    if (this.connectPromise) return this.connectPromise;
    this.connectDeadline = Date.now() + 10_000;
    const epoch = this.connectEpoch;
    this.connectPromise = new Promise<void>((resolve, reject) => {
      const attempt = (): void => {
        if (epoch !== this.connectEpoch) {
          reject(new Error('mpv 已退出'));
          return;
        }
        if (this.socket && !this.socket.destroyed) {
          resolve();
          return;
        }
        if (!this.proc || this.proc.exitCode !== null) {
          reject(new Error(`mpv 启动后立即退出${this.stderrTail ? `：${this.stderrTail.slice(-300)}` : ''}`));
          return;
        }
        if (Date.now() > this.connectDeadline) {
          reject(new Error('连接 mpv IPC 超时（mpv 未创建命名管道）'));
          return;
        }
        const sock = net.createConnection(this.pipePath);
        let settled = false;
        sock.once('connect', () => {
          settled = true;
          if (epoch !== this.connectEpoch) {
            sock.destroy();
            reject(new Error('mpv 已退出'));
            return;
          }
          this.socket = sock;
          this.attachSocket(sock);
          this.afterConnect();
          resolve();
        });
        sock.once('error', () => {
          sock.destroy();
          if (!settled) {
            if (epoch !== this.connectEpoch) {
              reject(new Error('mpv 已退出'));
              return;
            }
            if (!this.proc || this.proc.exitCode !== null) {
              reject(new Error(`mpv 启动后立即退出${this.stderrTail ? `：${this.stderrTail.slice(-300)}` : ''}`));
              return;
            }
            this.connectTimer = setTimeout(attempt, 150);
          }
        });
      };
      attempt();
    }).catch((e) => {
      if (epoch === this.connectEpoch) this.connectPromise = null;
      throw e;
    });
    return this.connectPromise;
  }

  private attachSocket(sock: net.Socket): void {
    let buffer = '';
    sock.setEncoding('utf8');
    sock.on('data', (chunk: string) => {
      buffer += chunk;
      let idx: number;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line) this.handleMessage(line);
      }
    });
    sock.on('error', (err) => {
      logger.warn('player', `mpv IPC 错误：${err.message}`);
    });
    sock.on('close', () => {
      if (this.socket === sock) this.socket = null;
    });
  }

  private afterConnect(): void {
    for (const [id, name] of Object.entries(OBSERVE_PROPERTIES)) {
      this.send(['observe_property', Number(id), name]).catch((e) =>
        logger.warn('player', `observe ${name} 失败：${(e as Error).message}`),
      );
    }
    this.command(['set_property', 'volume', Math.max(0, Math.min(100, Math.round(this.state.volume)))]);
    this.applyBufferConfig();
    this.applySubAdFilter();
    this.applyIntroOutro();
    if (this.embeddedHwnd && this.embedRect) {
      this.command(['set_property', 'geometry', this.formatEmbedGeometry(this.embedRect)]);
    }
  }

  private applyIntroOutro(): void {
    // 供 mpv 窗口脚本展示当前片头/片尾设置（0 表示未设置）
    this.command(['set_property', 'user-data/yanzu/intro-end', Math.max(0, Math.round(Number(this.introOutro.introEnd) || 0))]);
    this.command(['set_property', 'user-data/yanzu/outro-start', Math.max(0, Math.round(Number(this.introOutro.outroStart) || 0))]);
  }

  /** 主进程记录新的片头/片尾时间后，同步给 mpv 展示并推送给主界面 */
  setIntroOutro(values: IntroOutroValues): void {
    this.introOutro = {
      introEnd: values.introEnd && values.introEnd > 0 ? Math.round(values.introEnd) : undefined,
      outroStart: values.outroStart && values.outroStart > 0 ? Math.round(values.outroStart) : undefined,
    };
    this.applyIntroOutro();
    this.emit({ introOutro: { ...this.introOutro } });
  }

  private applyBufferConfig(): void {
    const b = this.bufferConfig;
    this.command(['set_property', 'cache-pause-wait', Math.max(0.2, b.wait)]);
    this.command(['set_property', 'demuxer-readahead-secs', Math.max(1, b.readahead)]);
    this.command(['set_property', 'cache-pause-initial', b.initial]);
    this.command(['set_property', 'demuxer-max-bytes', Math.max(32, Math.round(b.maxBytesMiB)) * 1024 * 1024]);
  }

  private applySubAdFilter(): void {
    // sub-filter-jsre 是 mpv 的 list 属性，命令接口要整体替换，用 change-list 避免追加。
    this.command(['set_property', 'sub-filter-regex-plain', this.subAdFilter]);
    this.command(['change-list', 'sub-filter-jsre', 'clr', '']);
    if (this.subAdFilter) {
      for (const re of buildSubtitleAdJsre()) this.command(['change-list', 'sub-filter-jsre', 'append', re]);
    }
  }

  setBufferConfig(cfg: ResolvedBufferConfig): void {
    this.bufferConfig = cfg;
    this.applyBufferConfig();
    this.emit({ bufferWait: cfg.wait });
  }

  setSubAdFilter(enabled: boolean): void {
    this.subAdFilter = enabled;
    this.applySubAdFilter();
  }

  setAdScanning(scanning: boolean): void {
    this.emit({ adScanning: scanning });
  }

  applyAdSkip(to: number, reason: string): void {
    const from = this.state.position;
    this.command(['seek', to, 'absolute']);
    this.emit({ position: to, adSkip: { from, to, reason, ts: Date.now() } });
  }

  undoAdSkip(): void {
    const info = this.state.adSkip;
    if (!info) return;
    this.command(['seek', info.from, 'absolute']);
    this.emit({ adSkip: undefined, position: info.from });
  }

  private send(command: unknown[]): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const sock = this.socket;
      if (!sock || sock.destroyed) {
        reject(new Error('mpv IPC 未连接'));
        return;
      }
      const requestId = ++this.reqSeq;
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`mpv 命令超时：${String(command[0])}`));
      }, 5000);
      this.pending.set(requestId, { resolve, reject, timer });
      try {
        sock.write(JSON.stringify({ command, request_id: requestId }) + '\n');
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(new Error(`写入 mpv 失败：${(e as Error).message}`));
      }
    });
  }

  private command(command: unknown[]): void {
    this.send(command).catch((e) => logger.warn('player', (e as Error).message));
  }

  private handleMessage(line: string): void {
    let msg: Record<string, any>;
    try {
      msg = JSON.parse(line) as Record<string, any>;
    } catch {
      return;
    }
    if (typeof msg.request_id === 'number') {
      const p = this.pending.get(msg.request_id);
      if (p) {
        this.pending.delete(msg.request_id);
        clearTimeout(p.timer);
        if (msg.error && msg.error !== 'success') p.reject(new Error(`mpv: ${msg.error}`));
        else p.resolve(msg.data);
      }
      return;
    }
    const event = msg.event as string | undefined;
    if (event === 'property-change') {
      const id = Number(msg.id);
      const data = msg.data;
      switch (id) {
        case OBSERVE.timePos:
          if (typeof data === 'number') this.emit({ position: data });
          break;
        case OBSERVE.duration:
          if (typeof data === 'number') this.emit({ duration: data });
          break;
        case OBSERVE.pause:
          this.emit({
            paused: Boolean(data),
            playing: this.fileLoaded && !data && !this.state.buffering,
          });
          break;
        case OBSERVE.pausedForCache:
          this.emit({
            buffering: Boolean(data),
            playing: this.fileLoaded && !data && !this.state.paused,
          });
          break;
        case OBSERVE.volume:
          if (typeof data === 'number') this.emit({ volume: Math.round(data) });
          break;
        case OBSERVE.mute:
          this.emit({ muted: Boolean(data) });
          break;
        case OBSERVE.fullscreen:
          this.emit({ fullscreen: Boolean(data) });
          break;
        case OBSERVE.speed:
          if (typeof data === 'number') this.emit({ speed: data });
          break;
        case OBSERVE.width:
          if (typeof data === 'number') this.emit({ width: Math.round(data) });
          break;
        case OBSERVE.height:
          if (typeof data === 'number') this.emit({ height: Math.round(data) });
          break;
        case OBSERVE.containerFps:
          this.containerFps = typeof data === 'number' ? data : 0;
          this.emit({ fps: this.effectiveFps() });
          break;
        case OBSERVE.videoParams:
          this.videoParams = data && typeof data === 'object' ? (data as Record<string, any>) : null;
          this.emit(this.deriveVideoMeta());
          break;
        case OBSERVE.trackList:
          this.rawTracks = Array.isArray(data) ? (data as Array<Record<string, any>>) : [];
          this.emit(this.deriveTrackMeta());
          break;
        case OBSERVE.hwdecCurrent:
          this.emit({ hwdec: String(data ?? 'no') });
          break;
        case OBSERVE.videoBitrate:
          this.emit({ videoBitrate: typeof data === 'number' ? data : 0 });
          break;
        case OBSERVE.audioBitrate:
          this.emit({ audioBitrate: typeof data === 'number' ? data : 0 });
          break;
        case OBSERVE.cacheSpeed:
          this.emit({ networkSpeed: typeof data === 'number' ? data : 0 });
          break;
        case OBSERVE.cacheDuration:
          this.emit({ cacheDuration: typeof data === 'number' ? data : 0 });
          break;
        case OBSERVE.cacheState:
          if (data && typeof data === 'object' && Array.isArray(data.ranges)) {
            let maxEnd = 0;
            for (const r of data.ranges) {
              if (r && typeof r.end === 'number' && r.end > maxEnd) maxEnd = r.end;
            }
            this.emit({ bufferedEnd: maxEnd });
          }
          break;
        case OBSERVE.ontop:
          this.emit({ ontop: Boolean(data) });
          break;
        case OBSERVE.loopFile:
          this.emit({ loopFile: data !== 'no' && data !== false && data !== 0 && data != null });
          break;
        case OBSERVE.aspect:
          this.emit({ aspectOverride: data == null ? 'no' : String(data) });
          break;
        case OBSERVE.subDelay:
          if (typeof data === 'number') this.emit({ subDelay: Math.round(data * 100) / 100 });
          break;
        case OBSERVE.audioParams:
          if (data && typeof data === 'object') {
            this.audioChannels = Number(data['channel-count'] || data.channel_count || 0) || 0;
            this.audioDemuxChannels = String(data.format || '');
          }
          this.emit(this.deriveTrackMeta());
          break;
        case OBSERVE.yanzuRequest:
          this.handleYanzuRequest(data);
          break;
        case OBSERVE.eofReached:
          if (data === true && !this.eofNotified && this.state.active) {
            this.eofNotified = true;
            this.emit({ playing: false, buffering: false, endedAt: Date.now() });
          }
          break;
        default:
          break;
      }
      return;
    }
    if (event === 'file-loaded') {
      this.fileLoaded = true;
      if (this.pendingSeek != null) {
        this.command(['seek', this.pendingSeek, 'absolute']);
        this.pendingSeek = null;
      }
      this.emit({ playing: true, buffering: false, paused: false, error: undefined });
      return;
    }
    if (event === 'end-file') {
      this.fileLoaded = false;
      const reason = String(msg.reason ?? '');
      if (reason === 'error') {
        const detail = msg.file_error ? String(msg.file_error) : this.stderrTail.slice(-240).trim();
        this.emit({ playing: false, buffering: false, error: `播放失败：视频地址无法打开或格式不受支持${detail ? `（${detail}）` : ''}` });
      } else if (reason === 'eof' && !this.eofNotified) {
        this.eofNotified = true;
        this.emit({ playing: false, buffering: false, endedAt: Date.now() });
      } else {
        this.emit({ playing: false, buffering: false });
      }
      return;
    }
    if (event === 'start-file') {
      this.emit({ buffering: true, error: undefined });
    }
  }

  // ------------------------------------------------------------ controls

  togglePause(): void {
    this.command(['cycle', 'pause']);
  }

  setPaused(paused: boolean): void {
    this.command(['set_property', 'pause', paused]);
  }

  seek(seconds: number, relative = false): void {
    const value = relative ? seconds : Math.max(0, seconds);
    this.command(['seek', value, relative ? 'relative' : 'absolute']);
  }

  setVolume(volume: number): void {
    const v = Math.max(0, Math.min(100, Math.round(volume)));
    this.command(['set_property', 'volume', v]);
    this.emit({ volume: v });
  }

  toggleMute(): void {
    this.command(['cycle', 'mute']);
  }

  setMuted(muted: boolean): void {
    this.command(['set_property', 'mute', muted]);
  }

  setFullscreen(fullscreen: boolean): void {
    this.command(['set_property', 'fullscreen', fullscreen]);
  }

  toggleFullscreen(): void {
    this.command(['cycle', 'fullscreen']);
  }

  setSpeed(speed: number): void {
    const s = Math.max(0.25, Math.min(4, speed));
    this.command(['set_property', 'speed', s]);
    this.emit({ speed: s });
  }

  setTrack(kind: 'audio' | 'sub' | 'video', id: number | null): void {
    const prop = kind === 'audio' ? 'aid' : kind === 'sub' ? 'sid' : 'vid';
    if (id == null) {
      if (kind === 'sub') this.command(['set_property', prop, 'no']);
      return;
    }
    this.command(['set_property', prop, id]);
  }

  setSubDelay(seconds: number): void {
    const v = Math.round(Math.max(-30, Math.min(30, seconds)) * 100) / 100;
    this.command(['set_property', 'sub-delay', v]);
    this.emit({ subDelay: v });
  }

  setAspect(aspect: string): void {
    const value = !aspect || aspect === 'no' || aspect === 'auto' ? 'no' : aspect;
    this.command(['set_property', 'video-aspect-override', value]);
    this.emit({ aspectOverride: value });
  }

  setOntop(ontop: boolean): void {
    this.command(['set_property', 'ontop', ontop]);
    this.emit({ ontop });
  }

  setLoopFile(loop: boolean): void {
    this.command(['set_property', 'loop-file', loop ? 'inf' : 'no']);
    this.emit({ loopFile: loop });
  }

  addSubtitle(url: string): void {
    if (url && /^https?:\/\//i.test(url)) this.command(['sub-add', url, 'select']);
  }

  async screenshot(): Promise<string> {
    const dir = path.join(app.getPath('userData'), 'screenshots');
    mkdirSync(dir, { recursive: true });
    const base = (this.state.vodName || this.state.title || 'yanzubox')
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .trim()
      .slice(0, 48) || 'yanzubox';
    const stamp = new Date()
      .toISOString()
      .replace(/[-:T]/g, '')
      .slice(0, 14);
    const full = path.join(dir, `${base}-${stamp}.png`);
    await this.send(['screenshot-to-file', full, 'subtitles']);
    return full;
  }

  private effectiveFps(): number {
    const selectedVideo = this.rawTracks.find((t) => t.type === 'video' && t.selected);
    return this.containerFps || Number(selectedVideo?.['demux-fps']) || 0;
  }

  private deriveVideoMeta(): Partial<PlayerState> {
    const vp = this.videoParams || {};
    const w = Math.round(Number(vp.w || vp.width || this.state.width) || 0);
    const h = Math.round(Number(vp.h || vp.height || this.state.height) || 0);
    let hdrType = formatHdrLabel(String(vp.gamma || ''), String(vp.primaries || ''));
    const title = this.rawTracks
      .filter((t) => t.type === 'video')
      .map((t) => String(t.title || ''))
      .join(' ')
      .toLowerCase();
    if (title.includes('dovi') || title.includes('dolby vision')) hdrType = 'Dolby Vision';
    return {
      width: w || undefined,
      height: h || undefined,
      fps: this.effectiveFps() || undefined,
      hdrType,
    };
  }

  private deriveTrackMeta(): Partial<PlayerState> {
    const tracks = normalizeTracks(this.rawTracks);
    const vt = this.rawTracks.find((t) => t.type === 'video' && t.selected) ||
      this.rawTracks.find((t) => t.type === 'video' && !t.albumart && !t.image);
    const at = this.rawTracks.find((t) => t.type === 'audio' && t.selected);
    const videoCodec = formatVideoCodec(vt?.codec || '');
    const audioCodec = at
      ? formatAudioCodecLabel(
          at.codec,
          Number(at['audio-channels']) || this.audioChannels,
          at['demux-channels'] || this.audioDemuxChannels,
          `${at['codec-desc'] || ''} ${at.title || ''}`,
        )
      : '';
    const vMeta = this.deriveVideoMeta();
    return {
      ...vMeta,
      videoCodec,
      audioCodec,
      tracks,
      fps: this.effectiveFps() || vMeta.fps,
    };
  }

  private handleYanzuRequest(data: unknown): void {
    if (typeof data !== 'string' || !data || data === this.lastActionRaw) return;
    this.lastActionRaw = data;
    this.command(['set_property', 'user-data/yanzu/request', '']);
    try {
      const parsed = JSON.parse(data) as { action?: string; seconds?: number };
      if (parsed.action) {
        const payload = { seconds: Number(parsed.seconds) || undefined };
        for (const l of this.actionListeners) {
          try {
            l(String(parsed.action), payload);
          } catch {
            // ignore listener errors
          }
        }
      }
    } catch {
      // 非 JSON 内容忽略
    }
  }

  stop(): void {
    if (!this.proc) {
      this.emit({ ...emptyState(), volume: this.state.volume });
      return;
    }
    this.command(['quit']);
    const proc = this.proc;
    setTimeout(() => {
      try {
        if (proc.exitCode === null) proc.kill();
      } catch {
        // already gone
      }
    }, 800).unref();
    this.cleanupSocket();
    this.proc = null;
    this.connectPromise = null;
    this.fileLoaded = false;
    this.embeddedHwnd = null;
    this.embedRect = null;
    this.emit({ ...emptyState(), volume: this.state.volume });
  }

  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
    this.actionListeners.clear();
    this.embeddedHwnd = null;
    this.embedRect = null;
    if (this.proc) {
      try {
        this.command(['quit']);
      } catch {
        // ignore
      }
      const proc = this.proc;
      setTimeout(() => {
        try {
          if (proc.exitCode === null) proc.kill();
        } catch {
          // ignore
        }
      }, 300).unref();
    }
    this.cleanupSocket();
    this.proc = null;
  }
}
