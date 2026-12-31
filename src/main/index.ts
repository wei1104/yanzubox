import { app, BrowserWindow, dialog, ipcMain, Menu, screen, session, shell } from 'electron';
import { spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import type {
  AppInfo,
  ConfigSummary,
  FavoriteItem,
  LiveChannel,
  PlayRequest,
  PlayerMode,
  PlayerState,
  SearchProgressEvent,
  Settings,
  EmbedRect,
  PanAuthStatusItem,
  ManualPanCookiePatch,
} from '../shared/types';
import { javaPath, mpvPath, resourcesDir } from './paths';
import { logger } from './logger';
import { fetchText } from './http';
import { normalizeConfig } from './config';
import {
  buildMergedSummary,
  parseSourceUrlInput,
  parseTvboxJson,
  decodeImageMaskedConfig,
  toSummaryForRaw,
  type SourceRuntimeEntry,
} from './subscriptions';
import { Store } from './store';
import { SourceRuntime } from './runtime';
import { loadLive } from './live';
import { MpvPlayer } from './player';
import { fetchDoubanSubjects } from './douban';
import { CdnAccelerator, type DnsMode } from './cdn-accelerator';
import { AdSkipper } from './ad-skipper';
import { UpdateManager } from './updater';
import { buildCustomPlayerArgs, resolveBufferConfig } from '../shared/player-format';
import type { DoubanSubjectsQuery } from '../shared/douban';
import { disposeJarHosts, setPanCookies } from './jar-host';
import { LocalProxyBridge } from './proxy-bridge';
import {
  cancelQrSession,
  isPanQrProvider,
  PAN_PROVIDER_LIST,
  pollQrSession,
  startQrSession,
  type PanCredentialBlob,
  type PanQrProvider,
} from './netdisk-login';
import { removePanRecord, savePanRecord, readPanRecords, seedSavedPanFiles, writeTvBoxFiles } from './pan-credential-store';
import { tmpdir } from 'node:os';
import { runSelfTest } from './selftest';
import { BILI_UA } from './bili';

/**
 * 豆瓣/B 站的图片 CDN 会校验 Referer（豆瓣裸请求返回 418）。
 * 渲染进程的 <img> 不能自定义请求头，这里在主进程统一为图片请求补齐 Referer 与桌面 UA。
 */
function installImageHeaders(): void {
  const filter = {
    urls: ['*://*.doubanio.com/*', '*://*.douban.com/*', '*://*.hdslb.com/*', '*://*.biliimg.com/*'],
  };
  session.defaultSession.webRequest.onBeforeSendHeaders(filter, (details, callback) => {
    const headers = details.requestHeaders;
    let host = '';
    try {
      host = new URL(details.url).hostname.toLowerCase();
    } catch {
      // 非法 URL 原样放行。
    }
    if (host.endsWith('doubanio.com') || host.endsWith('douban.com')) {
      headers.Referer = 'https://movie.douban.com/';
    } else {
      headers.Referer = 'https://www.bilibili.com/';
    }
    headers['User-Agent'] = BILI_UA;
    callback({ requestHeaders: headers });
  });
}

let mainWindow: BrowserWindow | null = null;
/** 内嵌播放专用的透明渲染宿主窗口（mpv --wid 挂在它下面，避免被主窗口 GPU 合成层盖住） */
let videoHostWindow: BrowserWindow | null = null;
/** 渲染层页面内视频区域（CSS/DIP 像素，相对主窗口内容区左上角） */
let embedCssRect: EmbedRect | null = null;
let embedBoundsTimer: NodeJS.Timeout | null = null;
let store: Store;
let runtime: SourceRuntime;
let player: MpvPlayer;
let proxyBridge: LocalProxyBridge | null = null;
const accelerator = new CdnAccelerator();
const adSkipper = new AdSkipper();
const updater = new UpdateManager();
let currentHistoryId = '';
let lastProgressWrite = 0;
let playSessionSeq = 0;
let configLoadPromise: Promise<ConfigSummary> | null = null;
/** 各订阅源当前已加载的数据（含未启用源的缓存，开关源本身不需要联网）。 */
const sourceEntries = new Map<string, SourceRuntimeEntry>();
let searchGeneration = 0;

function syncPanCookiesToHost(settings: Settings): void {
  setPanCookies({
    quark: settings.quarkCookie || '',
    uc: settings.ucCookie || '',
    baidu: settings.baiduCookie || '',
    pan115: settings.pan115Cookie || '',
  });
}

/** Electron BrowserWindow 原生窗口句柄（Windows 下为 HWND，传给 mpv --wid 内嵌渲染）。 */
function nativeWindowHandle(win: BrowserWindow | null): number | undefined {
  if (!win || win.isDestroyed()) return undefined;
  try {
    const buf = win.getNativeWindowHandle();
    if (!buf || buf.length < 4) return undefined;
    return buf.length >= 8 ? Number(buf.readBigUInt64LE(0)) : buf.readUInt32LE(0);
  } catch {
    return undefined;
  }
}

/** 内嵌视频卡片与主窗口四周留白、圆角（CSS/DIP 像素），让播放器融入主界面背景 */
const EMBED_MARGIN_X = 14;
const EMBED_TOP_GAP = 10;
const EMBED_BOTTOM_RESERVE = 124;
const EMBED_RADIUS = 16;

/** 内嵌播放时根据主窗口大小估算初始视频卡片区域（CSS/DIP 像素，相对内容区左上角）。 */
function initialEmbedRect(win: BrowserWindow): EmbedRect {
  const [cw, ch] = win.getContentSize();
  const top = 68 + EMBED_TOP_GAP;
  const x = EMBED_MARGIN_X;
  return {
    x,
    y: top,
    width: Math.max(320, cw - x * 2),
    height: Math.max(180, ch - top - EMBED_BOTTOM_RESERVE),
  };
}

/** 用多行矩形近似圆角矩形，配合 BrowserWindow.setShape 裁出视频卡片的圆角。 */
function roundedShapeRects(width: number, height: number, radius: number): Array<{ x: number; y: number; width: number; height: number }> {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const r = Math.max(0, Math.min(Math.floor(Math.min(w, h) / 2), Math.round(radius)));
  if (r <= 0) return [{ x: 0, y: 0, width: w, height: h }];
  const rects: Array<{ x: number; y: number; width: number; height: number }> = [];
  for (let y = 0; y < r; y++) {
    const dy = r - y - 0.5;
    const dx = Math.round(r - Math.sqrt(Math.max(0, r * r - dy * dy)));
    rects.push({ x: dx, y, width: Math.max(1, w - dx * 2), height: 1 });
  }
  rects.push({ x: 0, y: r, width: w, height: Math.max(1, h - r * 2) });
  for (let y = 0; y < r; y++) {
    const dy = y + 0.5;
    const dx = Math.round(r - Math.sqrt(Math.max(0, r * r - dy * dy)));
    rects.push({ x: dx, y: h - r + y, width: Math.max(1, w - dx * 2), height: 1 });
  }
  return rects;
}

function applyHostShape(host: BrowserWindow, width: number, height: number): void {
  try {
    host.setShape(roundedShapeRects(width, height, EMBED_RADIUS));
  } catch {
    // 某些环境 setShape 不可用时退回普通矩形窗口
  }
}

let activityTimer: NodeJS.Timeout | null = null;
let lastCursorPoint = { x: 0, y: 0 };
let lastFullscreenState = false;

/** 同步主窗口全屏状态给渲染层（无边框窗口的 enter-full-screen 事件在部分 Windows 环境不可靠，改由几何事件兜底检测）。 */
function syncFullscreenState(): void {
  const cur = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFullScreen());
  if (cur === lastFullscreenState) return;
  lastFullscreenState = cur;
  sendToRenderer('win:fullscreen', cur);
}

/**
 * 内嵌播放时视频画面由 mpv 子窗口覆盖，鼠标在视频区移动时渲染层收不到事件；
 * 这里轻量轮询系统光标位置，光标在主窗口内移动就通知渲染层唤醒底部控制栏。
 */
function startVideoActivityWatch(): void {
  if (activityTimer) return;
  try {
    lastCursorPoint = screen.getCursorScreenPoint();
  } catch {
    lastCursorPoint = { x: 0, y: 0 };
  }
  activityTimer = setInterval(() => {
    if (!mainWindow || mainWindow.isDestroyed() || !videoHostWindow || videoHostWindow.isDestroyed()) return;
    let p: Electron.Point;
    try {
      p = screen.getCursorScreenPoint();
    } catch {
      return;
    }
    if (Math.abs(p.x - lastCursorPoint.x) < 2 && Math.abs(p.y - lastCursorPoint.y) < 2) return;
    lastCursorPoint = p;
    const b = mainWindow.getBounds();
    if (p.x < b.x || p.x > b.x + b.width || p.y < b.y || p.y > b.y + b.height) return;
    sendToRenderer('player:activity', { x: p.x, y: p.y });
  }, 120);
}

function stopVideoActivityWatch(): void {
  if (activityTimer) {
    clearInterval(activityTimer);
    activityTimer = null;
  }
}

function disposeVideoHost(): void {
  stopVideoActivityWatch();
  if (embedBoundsTimer) {
    clearTimeout(embedBoundsTimer);
    embedBoundsTimer = null;
  }
  if (videoHostWindow && !videoHostWindow.isDestroyed()) {
    try {
      videoHostWindow.destroy();
    } catch {
      // ignore
    }
  }
  videoHostWindow = null;
  embedCssRect = null;
}

/** 内嵌视频宿主窗口在屏幕上的位置（DIP）：主窗口内容区原点 + 页面内视频区域。 */
function computeEmbedHostBounds(): { x: number; y: number; width: number; height: number } | null {
  if (!mainWindow || mainWindow.isDestroyed()) return null;
  if (mainWindow.isMinimized()) return null;
  const rect = embedCssRect ?? initialEmbedRect(mainWindow);
  const content = mainWindow.getContentBounds();
  return {
    x: Math.round(content.x + rect.x),
    y: Math.round(content.y + rect.y),
    width: Math.max(160, Math.round(rect.width)),
    height: Math.max(90, Math.round(rect.height)),
  };
}

/** mpv --wid 的 --geometry 使用物理像素，这里把宿主窗口的 DIP 尺寸按显示器缩放换算后同步给 mpv。 */
function syncPlayerEmbedSize(): void {
  if (!player || !videoHostWindow || videoHostWindow.isDestroyed()) return;
  const bounds = videoHostWindow.getBounds();
  const sf = screen.getDisplayMatching(bounds).scaleFactor || 1;
  player.setEmbedRect({
    x: 0,
    y: 0,
    width: Math.max(160, Math.round(bounds.width * sf)),
    height: Math.max(90, Math.round(bounds.height * sf)),
  });
}

function layoutVideoHost(): void {
  if (!videoHostWindow || videoHostWindow.isDestroyed()) return;
  const bounds = computeEmbedHostBounds();
  if (!bounds) return;
  try {
    videoHostWindow.setBounds(bounds, false);
    applyHostShape(videoHostWindow, bounds.width, bounds.height);
  } catch {
    // 窗口正在缩放/最小化时偶尔失败，下一次事件会纠正
  }
  syncPlayerEmbedSize();
}

function scheduleVideoHostLayout(): void {
  if (!videoHostWindow || videoHostWindow.isDestroyed()) return;
  if (embedBoundsTimer) clearTimeout(embedBoundsTimer);
  embedBoundsTimer = setTimeout(() => {
    embedBoundsTimer = null;
    layoutVideoHost();
  }, 16);
}

function ensureVideoHost(): BrowserWindow | null {
  if (!mainWindow || mainWindow.isDestroyed()) return null;
  if (videoHostWindow && !videoHostWindow.isDestroyed()) {
    if (!videoHostWindow.isVisible()) videoHostWindow.showInactive();
    return videoHostWindow;
  }
  const bounds = computeEmbedHostBounds();
  if (!bounds) return null;
  // 透明无边框子窗口专门给 mpv 当宿主：内部不加载任何页面，因此 GPU 合成开启时 Chromium 也不会盖住视频；
  // 主窗口的导航栏与底部播放条位于宿主窗口上下方，始终可见可点。
  const host = new BrowserWindow({
    parent: mainWindow,
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    frame: false,
    show: false,
    focusable: false,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    transparent: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: false,
    },
  });
  host.on('closed', () => {
    if (videoHostWindow === host) videoHostWindow = null;
    stopVideoActivityWatch();
  });
  videoHostWindow = host;
  applyHostShape(host, bounds.width, bounds.height);
  host.showInactive();
  startVideoActivityWatch();
  return host;
}

function embedInitForPlay(): { embedHwnd?: number; embedRect?: EmbedRect } {
  if ((store.getSettings().playerMode ?? 'window') !== 'embed') return {};
  if (!mainWindow || mainWindow.isDestroyed()) return {};
  const host = ensureVideoHost();
  if (!host) return {};
  const hwnd = nativeWindowHandle(host);
  if (!hwnd) return {};
  layoutVideoHost();
  const bounds = host.getBounds();
  const sf = screen.getDisplayMatching(bounds).scaleFactor || 1;
  return {
    embedHwnd: hwnd,
    embedRect: {
      x: 0,
      y: 0,
      width: Math.max(160, Math.round(bounds.width * sf)),
      height: Math.max(90, Math.round(bounds.height * sf)),
    },
  };
}

function resolvePlaybackMode(): PlayerMode {
  const mode = store.getSettings().playerMode;
  return mode === 'embed' || mode === 'custom' ? mode : 'window';
}

/** 启动用户自选的外部播放器（不经过 mpv、不接管播放进度）。 */
function launchCustomPlayer(url: string, title: string, episode: string): void {
  const settings = store.getSettings();
  const exe = String(settings.customPlayerPath || '').trim();
  if (!exe) {
    throw new Error('尚未选择自定义外部播放器，请先到「设置与源 → 播放方式与播放器」选择播放器 exe 文件');
  }
  if (!existsSync(exe)) {
    throw new Error(`找不到自定义外部播放器：${exe}，请到设置中重新选择`);
  }
  const args = buildCustomPlayerArgs(settings.customPlayerArgs, { url, title, episode });
  logger.info('player', `启动自定义播放器：${exe} ${args.join(' ')}`);
  try {
    const proc = spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: false });
    proc.on('error', (e) => logger.warn('player', `自定义播放器启动失败：${e.message}`));
    proc.unref();
  } catch (e) {
    throw new Error(`启动自定义播放器失败：${(e as Error).message}`);
  }
}

function createWindow(): void {
  // 初始尺寸跟随当前屏幕工作区，避免小屏笔记本上窗口比屏幕还高；最小可缩到 760×520 方便半屏/多窗口使用
  const workArea = screen.getPrimaryDisplay().workAreaSize;
  const iconCandidates = [path.join(resourcesDir(), 'icon.png'), path.join(app.getAppPath(), 'build', 'icon.png')];
  const appIcon = iconCandidates.find((p) => existsSync(p));
  mainWindow = new BrowserWindow({
    width: Math.max(760, Math.min(1400, workArea.width - 32)),
    height: Math.max(520, Math.min(880, workArea.height - 32)),
    minWidth: 760,
    minHeight: 520,
    frame: false, // 无边框窗口：去除白色系统标题栏，与内部深色主题一体化
    thickFrame: true, // 保留 Windows 边缘拉伸缩放与 Aero Snap 边框逻辑
    backgroundColor: '#141414',
    title: 'yanzubox',
    ...(appIcon ? { icon: appIcon } : {}),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });
  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  // 外部链接（影视源页面里的 target=_blank 等）一律交给系统浏览器，避免主窗口被导航走。
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const current = mainWindow?.webContents.getURL() ?? '';
    let sameOrigin = false;
    try {
      sameOrigin = Boolean(current) && new URL(url).origin === new URL(current).origin;
    } catch {
      sameOrigin = false;
    }
    if (sameOrigin) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
  });
  mainWindow.on('closed', () => {
    disposeVideoHost();
    mainWindow = null;
  });
  const emitWinMaxState = (): void => {
    sendToRenderer('win:maximized', Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized()));
  };
  mainWindow.on('maximize', emitWinMaxState);
  mainWindow.on('unmaximize', emitWinMaxState);
  mainWindow.on('restore', emitWinMaxState);
  lastFullscreenState = false;
  const trackVideoHost = (): void => {
    syncFullscreenState();
    scheduleVideoHostLayout();
  };
  mainWindow.on('move', trackVideoHost);
  mainWindow.on('resize', trackVideoHost);
  mainWindow.on('maximize', trackVideoHost);
  mainWindow.on('unmaximize', trackVideoHost);
  mainWindow.on('restore', trackVideoHost);
  mainWindow.on('enter-full-screen', trackVideoHost);
  mainWindow.on('leave-full-screen', trackVideoHost);
  mainWindow.on('minimize', () => {
    if (videoHostWindow && !videoHostWindow.isDestroyed()) videoHostWindow.hide();
  });
  mainWindow.on('restore', () => {
    if (videoHostWindow && !videoHostWindow.isDestroyed() && mainWindow && !mainWindow.isMinimized()) {
      scheduleVideoHostLayout();
      videoHostWindow.showInactive();
    }
  });

  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  if (devUrl) void mainWindow.loadURL(devUrl);
  else void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
}

function sendToRenderer(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

function panRecordDir(): string {
  return path.join(tmpdir(), 'tvbox-ext', 'TVBox');
}

function buildPanAuthList(): PanAuthStatusItem[] {
  const settings = store.getSettings();
  const records = readPanRecords();
  const dir = panRecordDir();
  return PAN_PROVIDER_LIST.map((meta) => {
    const rec = records.find((r) => r.provider === meta.id);
    let configured = Boolean(rec && rec.files && Object.keys(rec.files).length > 0);
    if (configured && rec && Object.keys(rec.files).length > 0) {
      configured = Object.keys(rec.files).some((f) => existsSync(path.join(dir, f)));
    }
    if (meta.id === 'quark') configured = configured || Boolean(settings.quarkCookie);
    if (meta.id === 'uc') configured = configured || Boolean(settings.ucCookie);
    if (meta.id === 'baidu') configured = configured || Boolean(settings.baiduCookie);
    if (meta.id === '115') configured = configured || Boolean(settings.pan115Cookie);
    if (meta.id === 'mcloud') configured = configured || Boolean(settings.mcloudToken);
    return {
      provider: meta.id,
      label: meta.label,
      configured,
      accountName: rec?.accountName,
      preview: rec?.preview,
      savedAt: rec?.savedAt,
    };
  });
}

function applyCredentialToRuntime(cred: PanCredentialBlob): void {
  if (cred.settingsKey && typeof cred.cookieString === 'string') {
    store.updateSettings({ [cred.settingsKey]: cred.cookieString });
  }
  syncPanCookiesToHost(store.getSettings());
  writeTvBoxFiles(cred.files || {});
  disposeJarHosts();
  runtime.invalidateCaches();
}

function settingsKeyForProvider(p: PanQrProvider): 'quarkCookie' | 'ucCookie' | 'baiduCookie' | 'pan115Cookie' | 'mcloudToken' | null {
  switch (p) {
    case 'quark':
      return 'quarkCookie';
    case 'uc':
      return 'ucCookie';
    case 'baidu':
      return 'baiduCookie';
    case '115':
      return 'pan115Cookie';
    case 'mcloud':
      return 'mcloudToken';
    default:
      return null;
  }
}

const CONFIG_FRESH_MS = 10 * 60_000;

/** 从磁盘缓存恢复某个订阅的 summary（不联网）。 */
function ensureSourceCacheLoaded(subId: string): SourceRuntimeEntry | undefined {
  const existing = sourceEntries.get(subId);
  if (existing?.summary) return existing;
  const sub = store.listSubscriptions().find((s) => s.id === subId);
  const cached = store.getSourceCache(subId);
  if (!sub || !cached) return existing;
  const summary = toSummaryForRaw(cached.raw, sub.url, cached.fetchedAt);
  const entry: SourceRuntimeEntry = { summary, cached: true, ...(existing?.error ? { error: existing.error } : {}) };
  sourceEntries.set(subId, entry);
  return entry;
}

/**
 * 同步用当前磁盘/内存状态重算合并配置，绝不触发网络请求。
 * 订阅源层面同一时间只启用一个源（由 store 保证）；源内站点默认全部开启，可按站点开关单独停用。
 */
function rebuildConfig(): ConfigSummary {
  const subs = store.listSubscriptions();
  for (const sub of subs) ensureSourceCacheLoaded(sub.id);
  const summary = buildMergedSummary(subs, sourceEntries, store.getDisabledSites());
  runtime.setConfig({ summary, raw: { spider: summary.spider, sites: [], lives: summary.lives, parses: summary.parses } });
  return summary;
}

const SOURCE_FETCH_TIMEOUT_MS = 45000;

function isTransientFetchError(e: unknown): boolean {
  const err = e as Error & { cause?: { code?: string } };
  const text = `${err?.name ?? ''} ${err?.message ?? ''} ${err?.cause?.code ?? ''}`;
  return /abort|timeout|timed out|fetch failed|ECONN|ETIMEDOUT|EAI_AGAIN|socket|UND_ERR/i.test(text);
}

async function fetchOneSource(sub: { id: string; url: string; name: string }): Promise<void> {
  try {
    // 部分影视源服务器响应很慢或偶发抖动（实测 10s~90s 才返回），超时放宽并重试一次网络类失败。
    let res: Awaited<ReturnType<typeof fetchText>> | null = null;
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        res = await fetchText(sub.url, { timeoutMs: SOURCE_FETCH_TIMEOUT_MS });
        break;
      } catch (e) {
        lastErr = e;
        if (attempt === 0 && isTransientFetchError(e)) {
          logger.warn('sources', `订阅「${sub.name}」请求失败，稍后重试：${(e as Error).message}`);
          await new Promise((r) => setTimeout(r, 1000));
          continue;
        }
        throw e;
      }
    }
    if (!res) throw lastErr ?? new Error('订阅请求失败');
    // 兼容 TVBox「图片伪装配置」：JPEG/PNG/BMP 图片字节 + 8 位标记 + ** + Base64(JSON)
    const masked = decodeImageMaskedConfig(res.raw);
    if (masked) logger.info('sources', `订阅「${sub.name}」为图片伪装配置，已自动解码`);
    const raw = parseTvboxJson(masked ?? res.text);
    const fetchedAt = Date.now();
    const summary = normalizeConfig(raw, sub.url, fetchedAt, res.finalUrl || sub.url);
    store.setSourceCache(sub.id, sub.url, raw, fetchedAt);
    sourceEntries.set(sub.id, { summary, cached: false });
    logger.info(
      'sources',
      `订阅「${sub.name}」加载成功：站点 ${summary.stats.total}，可用 ${summary.stats.supported}`,
    );
  } catch (e) {
    const message = (e as Error).message || String(e);
    logger.warn('sources', `订阅「${sub.name}」在线加载失败：${message}`);
    const existing = ensureSourceCacheLoaded(sub.id);
    if (existing?.summary) {
      sourceEntries.set(sub.id, { summary: existing.summary, cached: true, error: `在线更新失败，暂用缓存：${message}` });
    } else {
      sourceEntries.set(sub.id, { summary: null, cached: false, error: message });
    }
  }
}

async function runMapPool<T>(items: T[], concurrency: number, fn: (item: T) => Promise<void>): Promise<void> {
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (cursor < items.length) {
      const item = items[cursor++];
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
}

/** 启动后的后台静默刷新任务（不阻塞界面展示本地缓存，完成后通过 config:updated 通知界面）。 */
let backgroundSourceRefresh: Promise<ConfigSummary> | null = null;

async function loadConfig(force: boolean): Promise<ConfigSummary> {
  const subs = store.listSubscriptions();
  // 先把所有本地缓存铺进内存（包括未开启的源，方便在列表里展示站点数/可用数）。
  for (const sub of subs) ensureSourceCacheLoaded(sub.id);

  const toFetch = subs.filter((sub) => {
    if (!sub.enabled) return false; // 关闭的源不发起网络请求
    const entry = sourceEntries.get(sub.id);
    if (!force && entry?.summary && Date.now() - entry.summary.fetchedAt < CONFIG_FRESH_MS) return false;
    return true;
  });

  if (!force) {
    // 非强制读取：立即用本地缓存返回，过期源的在线刷新放到后台，界面不再干等网络。
    const cachedSummary = rebuildConfig();
    if (toFetch.length && !backgroundSourceRefresh) {
      const job = runMapPool(toFetch, 4, (sub) => fetchOneSource(sub))
        .then(() => {
          const updated = rebuildConfig();
          sendToRenderer('config:updated', updated);
          return updated;
        })
        .catch((e) => {
          logger.warn('sources', `后台刷新订阅源失败：${(e as Error).message}`);
          return rebuildConfig();
        })
        .finally(() => {
          if (backgroundSourceRefresh === job) backgroundSourceRefresh = null;
        });
      backgroundSourceRefresh = job;
    }
    return cachedSummary;
  }

  // 用户主动点击「刷新」：等待在线拉取并返回最新配置
  if (backgroundSourceRefresh) await backgroundSourceRefresh.catch(() => undefined);
  await runMapPool(toFetch, 4, (sub) => fetchOneSource(sub));
  const summary = rebuildConfig();
  sendToRenderer('config:updated', summary);
  return summary;
}

function ensureConfig(force = false): Promise<ConfigSummary> {
  if (!force && configLoadPromise) return configLoadPromise;
  if (!force && runtime.getConfig()) return Promise.resolve(runtime.getConfig()!.summary);
  const prev = configLoadPromise ?? Promise.resolve(null);
  const next = prev.catch(() => undefined).then(() => loadConfig(force));
  const tracked = next.finally(() => {
    if (configLoadPromise === tracked) configLoadPromise = null;
  });
  configLoadPromise = tracked;
  return tracked;
}

function appInfo(): AppInfo {
  const java = javaPath();
  return {
    version: app.getVersion(),
    platform: `${process.platform} ${process.arch}`,
    userData: app.getPath('userData'),
    mpvPath: mpvPath(),
    javaPath: java.path,
    javaSource: java.source,
    resourcesDir: resourcesDir(),
  };
}

function registerIpc(): void {
  ipcMain.handle('win:minimize', () => {
    mainWindow?.minimize();
  });
  ipcMain.handle('win:toggleMaximize', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
    return mainWindow.isMaximized();
  });
  ipcMain.handle('win:close', () => {
    mainWindow?.close();
  });
  ipcMain.handle('win:isMaximized', () => Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized()));
  // 内嵌播放的全屏：主窗口进入真全屏（覆盖任务栏），与只占工作区的最大化区分开
  ipcMain.handle('win:toggleFullscreen', (_e, force?: boolean) => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    const next = typeof force === 'boolean' ? force : !mainWindow.isFullScreen();
    if (next !== mainWindow.isFullScreen()) {
      mainWindow.setFullScreen(next);
      // 全屏切换在 Windows 上是异步完成的，切换后多次主动回读状态回传渲染层
      for (const delay of [0, 180, 450, 900]) setTimeout(syncFullscreenState, delay);
    }
    return next;
  });
  ipcMain.handle('win:isFullscreen', () => Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFullScreen()));

  ipcMain.handle('app:info', () => appInfo());

  ipcMain.handle('app:openPath', async (_e, which: 'data' | 'logs' | 'resources') => {
    const target =
      which === 'data' ? app.getPath('userData') : which === 'logs' ? path.dirname(logger.filePath()) : resourcesDir();
    if (existsSync(target)) await shell.openPath(target);
  });

  ipcMain.handle('config:get', (_e, force?: boolean) => ensureConfig(Boolean(force)));

  ipcMain.handle('sources:add', async (_e, args: { urls: string | string[]; name?: string }) => {
    const urls = parseSourceUrlInput(args?.urls ?? []);
    if (!urls.length) throw new Error('请至少输入一个以 http:// 或 https:// 开头的影视源地址');
    const name = typeof args?.name === 'string' ? args.name.trim().slice(0, 40) : undefined;
    const res = store.addSubscriptions(urls, name);
    if (res.added.length) await runMapPool(res.added, 4, (sub) => fetchOneSource(sub));
    return { summary: rebuildConfig(), addedCount: res.added.length, skipped: res.skipped };
  });

  ipcMain.handle('sources:update', async (_e, args: { id: string; name?: string; enabled?: boolean }) => {
    const id = String(args?.id ?? '');
    const before = store.listSubscriptions().find((s) => s.id === id);
    if (!before) throw new Error('找不到指定的订阅源');
    store.updateSubscription(id, { name: args?.name, enabled: args?.enabled });
    if (args?.enabled === true && !before.enabled) {
      const sub = store.listSubscriptions().find((s) => s.id === id)!;
      const entry = ensureSourceCacheLoaded(id);
      // 开启时优先立即用缓存点亮，若无缓存或缓存过期则在线拉取一次
      if (!entry?.summary || Date.now() - entry.summary.fetchedAt >= CONFIG_FRESH_MS) {
        await fetchOneSource(sub);
      } else {
        entry.cached = true;
      }
    }
    return rebuildConfig();
  });

  ipcMain.handle('sources:remove', (_e, id: string) => {
    store.removeSubscription(String(id || ''));
    sourceEntries.delete(String(id || ''));
    return rebuildConfig();
  });

  ipcMain.handle('sources:refresh', async (_e, args?: { id?: string }) => {
    if (args?.id) {
      const sub = store.listSubscriptions().find((s) => s.id === args.id);
      if (!sub) throw new Error('找不到指定的订阅源');
      await fetchOneSource(sub);
      return rebuildConfig();
    }
    return ensureConfig(true);
  });

  ipcMain.handle('sites:setEnabled', async (_e, args: { siteUid: string; enabled: boolean }) => {
    const uid = String(args?.siteUid || '').trim();
    const wanted = Boolean(args?.enabled);
    if (uid) {
      // 站点所属订阅源未开启时，光改站点开关不会生效。开启站点的同时自动切换到其所属源（同一时间只启用一个源）。
      if (wanted) {
        const sep = uid.indexOf('::');
        const ownerId = sep > 0 ? uid.slice(0, sep) : '';
        const owner = store.listSubscriptions().find((s) => s.id === ownerId);
        if (owner && !owner.enabled) {
          store.updateSubscription(owner.id, { enabled: true });
          const entry = ensureSourceCacheLoaded(owner.id);
          if (!entry?.summary || Date.now() - entry.summary.fetchedAt >= CONFIG_FRESH_MS) {
            const fresh = store.listSubscriptions().find((s) => s.id === owner.id);
            if (fresh) await fetchOneSource(fresh);
          }
          logger.info('sources', `开启站点时自动切换订阅源为「${owner.name}」`);
        }
      }
      store.setSiteEnabled(uid, wanted);
    }
    return rebuildConfig();
  });

  // 站点批量开启 / 关闭：默认作用于当前启用订阅源下的全部可用站点（也可显式传 siteUids）
  ipcMain.handle('sites:setAllEnabled', (_e, args?: { enabled?: boolean; sourceId?: string; siteUids?: string[] }) => {
    const wanted = Boolean(args?.enabled);
    const cfg = rebuildConfig();
    const enabledSourceIds = new Set((cfg.sources ?? []).filter((x) => x.enabled).map((x) => x.id));
    const uids =
      Array.isArray(args?.siteUids) && args.siteUids.length
        ? args.siteUids.map(String).filter(Boolean)
        : cfg.sites
            .filter(
              (s) =>
                Boolean(s.uid && s.support.supported) &&
                (args?.sourceId ? s.sourceId === args.sourceId : Boolean(s.sourceId && enabledSourceIds.has(s.sourceId))),
            )
            .map((s) => s.uid as string);
    store.setSitesEnabled(uids, wanted);
    return rebuildConfig();
  });

  ipcMain.handle('settings:get', () => store.getSettings());
  ipcMain.handle('settings:update', (_e, patch: Partial<Settings>) => {
    const before = store.getSettings();
    const clean: Partial<Settings> = {};
    if (patch && typeof patch === 'object') {
      for (const k of ['quarkCookie', 'ucCookie', 'baiduCookie', 'pan115Cookie', 'mcloudToken'] as const) {
        if (typeof patch[k] === 'string') clean[k] = patch[k]!;
      }
      if (typeof patch.volume === 'number' && Number.isFinite(patch.volume)) clean.volume = Math.max(0, Math.min(130, patch.volume));
      if (typeof patch.adSkipEnabled === 'boolean') clean.adSkipEnabled = patch.adSkipEnabled;
      if (typeof patch.subAdFilter === 'boolean') clean.subAdFilter = patch.subAdFilter;
      if (typeof patch.cdnAccelEnabled === 'boolean') clean.cdnAccelEnabled = patch.cdnAccelEnabled;
      if (typeof patch.checkUpdateOnStart === 'boolean') clean.checkUpdateOnStart = patch.checkUpdateOnStart;
      if (typeof patch.skippedUpdateVersion === 'string') clean.skippedUpdateVersion = patch.skippedUpdateVersion.trim().slice(0, 40);
      if (typeof patch.bufferWaitSecs === 'number' && Number.isFinite(patch.bufferWaitSecs)) {
        clean.bufferWaitSecs = Math.max(0.5, Math.min(20, patch.bufferWaitSecs));
      }
      if (typeof patch.bufferPreset === 'string' && ['fast', 'balanced', 'stable', 'deep', 'custom'].includes(patch.bufferPreset)) {
        clean.bufferPreset = patch.bufferPreset;
      }
      if (typeof patch.dnsMode === 'string' && ['best', 'aliyun', 'tencent', 'system'].includes(patch.dnsMode)) {
        clean.dnsMode = patch.dnsMode;
      }
      if (typeof patch.playerMode === 'string' && ['embed', 'window', 'custom'].includes(patch.playerMode)) {
        clean.playerMode = patch.playerMode as PlayerMode;
      }
      if (typeof patch.customPlayerPath === 'string') {
        clean.customPlayerPath = patch.customPlayerPath.trim().slice(0, 600);
      }
      if (typeof patch.customPlayerArgs === 'string') {
        clean.customPlayerArgs = patch.customPlayerArgs.slice(0, 600);
      }
    }
    const next = store.updateSettings(clean);
    const cookiesChanged =
      before.quarkCookie !== next.quarkCookie ||
      before.ucCookie !== next.ucCookie ||
      before.baiduCookie !== next.baiduCookie ||
      before.pan115Cookie !== next.pan115Cookie ||
      before.mcloudToken !== next.mcloudToken;
    syncPanCookiesToHost(next);
    if (cookiesChanged) runtime.invalidateCaches();
    // 播放器热生效（无需重启 mpv）
    if (typeof patch.subAdFilter === 'boolean') player?.setSubAdFilter(next.subAdFilter !== false);
    if (
      typeof patch.bufferPreset === 'string' ||
      typeof patch.bufferWaitSecs === 'number'
    ) {
      player?.setBufferConfig(resolveBufferConfig(next.bufferPreset, next.bufferWaitSecs));
    }
    if (typeof patch.cdnAccelEnabled === 'boolean' || typeof patch.dnsMode === 'string') {
      accelerator.configure({ enabled: next.cdnAccelEnabled !== false, dnsMode: next.dnsMode ?? 'best' });
    }
    if (patch.adSkipEnabled === false) {
      adSkipper.cancelCurrentScan();
      player?.setAdScanning(false);
    }
    if (typeof patch.pan115Cookie === 'string') {
      const val = patch.pan115Cookie.trim();
      if (val) {
        writeTvBoxFiles({ '115.txt': val, '115_cookie.txt': val });
        savePanRecord({ provider: '115', label: '115网盘', savedAt: Date.now(), files: { '115.txt': val, '115_cookie.txt': val } });
      } else {
        removePanRecord('115');
      }
    }
    return next;
  });

  ipcMain.handle('panQr:start', (_e, provider: PanQrProvider) => {
    if (!isPanQrProvider(provider)) throw new Error('不支持的网盘扫码类型');
    return startQrSession(provider);
  });
  ipcMain.handle('panQr:poll', async (_e, sessionId: string) => {
    const res = await pollQrSession(String(sessionId || ''));
    const { _credential, ...safe } = res;
    if (_credential && res.status === 'confirmed' && res.provider) {
      applyCredentialToRuntime(_credential);
      savePanRecord({
        provider: res.provider,
        label: _credential.label,
        savedAt: Date.now(),
        accountName: res.accountName,
        preview: _credential.preview ?? res.cookiePreview,
        files: _credential.files || {},
      });
      // 落盘后立即结束会话，避免重复消费凭据
      cancelQrSession(String(sessionId || ''));
      logger.info('pan-login', `${_credential.label}扫码登录成功，凭据已保存并生效`);
    }
    return safe;
  });
  ipcMain.handle('panQr:cancel', (_e, sessionId: string) => {
    cancelQrSession(String(sessionId || ''));
  });
  ipcMain.handle('panAuth:list', () => buildPanAuthList());
  ipcMain.handle('panAuth:clear', (_e, provider: PanQrProvider) => {
    if (!isPanQrProvider(provider)) throw new Error('未知的网盘类型');
    removePanRecord(provider);
    const sk = settingsKeyForProvider(provider);
    if (sk) store.updateSettings({ [sk]: '' });
    // seedPanCookies 对空串跳过写入，必须同步删掉旧 Cookie 文件才能真正退出
    const legacyFiles: Record<string, string[]> = {
      quark: ['quark_cookie.txt'],
      uc: ['uc_cookie.txt'],
      baidu: ['baidu.txt'],
    };
    for (const f of legacyFiles[provider] ?? []) rmSync(path.join(panRecordDir(), f), { force: true });
    syncPanCookiesToHost(store.getSettings());
    seedSavedPanFiles(store.getSettings().pan115Cookie);
    disposeJarHosts();
    runtime.invalidateCaches();
    return buildPanAuthList();
  });
  ipcMain.handle('panAuth:saveManual', (_e, patch: ManualPanCookiePatch) => {
    const clean: Partial<Settings> = {};
    for (const k of ['quarkCookie', 'ucCookie', 'baiduCookie', 'pan115Cookie'] as const) {
      if (patch && typeof patch[k] === 'string') clean[k] = patch[k]!.trim();
    }
    store.updateSettings(clean);
    const legacyNames: Record<string, string> = { quarkCookie: 'quark_cookie.txt', ucCookie: 'uc_cookie.txt', baiduCookie: 'baidu.txt' };
    for (const [k, fname] of Object.entries(legacyNames)) {
      if (k in clean && !clean[k as keyof Settings]) rmSync(path.join(panRecordDir(), fname), { force: true });
    }
    if (typeof patch?.pan115Cookie === 'string') {
      const val = patch.pan115Cookie.trim();
      if (val) {
        writeTvBoxFiles({ '115.txt': val, '115_cookie.txt': val });
        savePanRecord({ provider: '115', label: '115网盘', savedAt: Date.now(), files: { '115.txt': val, '115_cookie.txt': val } });
      } else {
        removePanRecord('115');
      }
    }
    syncPanCookiesToHost(store.getSettings());
    disposeJarHosts();
    runtime.invalidateCaches();
    return buildPanAuthList();
  });

  ipcMain.handle('site:home', (_e, siteKey: string) => runtime.home(siteKey));
  ipcMain.handle('douban:subjects', (_e, args?: Partial<DoubanSubjectsQuery>) => fetchDoubanSubjects(args));

  ipcMain.handle(
    'site:category',
    (_e, args: { siteKey: string; tid: string; page?: number; filters?: Record<string, string> }) =>
      runtime.category(args.siteKey, args.tid, args.page ?? 1, args.filters ?? {}),
  );

  ipcMain.handle('site:detail', (_e, args: { siteKey: string; vodId: string }) => runtime.detail(args.siteKey, args.vodId));

  ipcMain.handle(
    'search:query',
    async (_e, args: { keyword: string; siteKeys?: string[]; requestId?: number }) => {
      const requestId = Math.max(0, Math.floor(Number(args?.requestId) || 0));
      const gen = ++searchGeneration;
      let lastCompleted = 0;
      let lastTotal = 0;
      const finalResult = await runtime.search(args?.keyword, args?.siteKeys, {
        onProgress: (partial, completedSites, totalSites) => {
          lastCompleted = completedSites;
          lastTotal = totalSites;
          if (!requestId || gen !== searchGeneration) return;
          const event: SearchProgressEvent = { requestId, result: partial, done: false, completedSites, totalSites };
          sendToRenderer('search:progress', event);
        },
      });
      if (requestId && gen === searchGeneration) {
        const doneEvent: SearchProgressEvent = {
          requestId,
          result: finalResult,
          done: true,
          completedSites: lastCompleted,
          totalSites: lastTotal,
        };
        sendToRenderer('search:progress', doneEvent);
      }
      return finalResult;
    },
  );

  ipcMain.handle('play:start', async (_e, req: PlayRequest) => {
    const resolved = await runtime.resolvePlay(req);
    const settings = store.getSettings();
    const mode = resolvePlaybackMode();
    const thisSession = ++playSessionSeq;
    adSkipper.cancelCurrentScan();

    // 本地 CDN/DNS 加速：点播开启时走加速代理（网盘本地 /chunk 与回环流自动跳过）
    const accelEnabled = settings.cdnAccelEnabled !== false;
    accelerator.configure({ enabled: accelEnabled, dnsMode: settings.dnsMode ?? 'best' });
    const playUrl = accelEnabled
      ? await accelerator.wrapUrl(resolved.url, resolved.headers, false)
      : resolved.url;

    const id = `${req.siteKey}:${req.meta.vodId}`;
    const prev = store.getHistory(req.siteKey, req.meta.vodId);
    let startAt = req.startAt ?? 0;
    if (!startAt && prev && prev.episodeName === req.meta.episodeName && prev.position > 20) {
      const remain = prev.duration > 0 ? prev.duration - prev.position : Infinity;
      if (remain > 20) startAt = prev.position;
    }
    // 片头跳过：与去广告拆开，按 mpv 播放器里点击「片头」记录的时间（按剧名跨集共享）
    const introOutroItem = store.getIntroOutro(req.meta.vodName);
    const introEnd = Math.max(0, Number(introOutroItem?.introEnd) || 0);
    const outroStart = Math.max(0, Number(introOutroItem?.outroStart) || 0);
    let introSkipped = false;
    if (introEnd > 0 && startAt < introEnd) {
      logger.info('intro-outro', `按已设置的片头跳过 ${introEnd}s（${req.meta.vodName} · ${req.meta.episodeName}）`);
      startAt = introEnd;
      introSkipped = true;
    }
    let siteName = req.meta.routeName ?? '';
    try {
      siteName = runtime.site(req.siteKey).name;
    } catch {
      // siteName is only for display.
    }
    store.upsertHistory({
      id,
      siteKey: req.siteKey,
      siteName,
      vodId: req.meta.vodId,
      vodName: req.meta.vodName,
      vodPic: req.meta.vodPic,
      remarks: req.meta.remarks,
      routeName: req.meta.routeName,
      routeIndex: req.meta.routeIndex,
      episodeName: req.meta.episodeName,
      episodeIndex: req.meta.episodeIndex,
      position: startAt,
      duration: 0,
      updatedAt: Date.now(),
    });
    if (mode === 'custom') {
      // 自选外部播放器：主程序只负责解析出可播放地址并交给外部程序，不接管播放进度
      if (player.getState().active) player.stop();
      disposeVideoHost();
      currentHistoryId = '';
      lastProgressWrite = 0;
      launchCustomPlayer(playUrl, req.meta.vodName || '', req.meta.episodeName || '');
      logger.info('player', `已交给自定义播放器：${req.meta.vodName} · ${req.meta.episodeName}`);
      return { ...resolved, startAt, external: true };
    }

    currentHistoryId = id;
    lastProgressWrite = 0;
    if (mode !== 'embed') disposeVideoHost();
    const embedOpts = mode === 'embed' ? embedInitForPlay() : {};
    if (mode === 'embed' && !embedOpts.embedHwnd) logger.warn('player', '内嵌播放宿主窗口句柄不可用，回退为独立窗口播放');
    await player.play({
      url: playUrl,
      headers: resolved.headers,
      meta: req.meta,
      siteKey: req.siteKey,
      startAt,
      volume: settings.volume,
      bufferConfig: resolveBufferConfig(settings.bufferPreset, settings.bufferWaitSecs),
      subAdFilter: settings.subAdFilter !== false,
      cdnProxied: playUrl !== resolved.url,
      introOutro: {
        introEnd: introEnd > 0 ? introEnd : undefined,
        outroStart: outroStart > 0 ? outroStart : undefined,
      },
      ...embedOpts,
    });
    if (resolved.subtitle) player.addSubtitle(resolved.subtitle);

    // 后台离线 OCR 识别剧集画面里的博彩/卖货广告并自动跳过（仅去广告，不处理片头片尾）
    const isSelftest = Boolean(process.env.YANZU_SELFTEST) || process.argv.includes('--selftest');
    if (
      settings.adSkipEnabled !== false &&
      !isSelftest &&
      !process.env.YANZU_DISABLE_AD_SCAN &&
      !resolved.url.includes('/chunk') &&
      !introSkipped
    ) {
      player.setAdScanning(true);
      void (async () => {
        await new Promise((r) => setTimeout(r, 1800)); // 等正片起播稳定后再起后台抽帧
        if (thisSession !== playSessionSeq) return;
        const found = await adSkipper.scanIntro({
          url: playUrl,
          headers: resolved.headers,
          siteKey: req.siteKey,
          vodName: req.meta.vodName,
          isCancelled: () => thisSession !== playSessionSeq || store.getSettings().adSkipEnabled === false,
        });
        if (thisSession !== playSessionSeq) return;
        player.setAdScanning(false);
        if (found) {
          const kindText = found.kind === 'gambling' ? '博彩' : found.kind === 'selling' ? '卖货' : '推广';
          logger.info('ad-skip', `OCR 识别剧集广告 0~${found.seconds}s（命中：${found.keywords.join('、')}）`);
          const st = player.getState();
          // 当前仍停在广告区间内才自动跳；若用户已手动快进越过广告段则不打扰
          if (st.active && st.position < found.seconds) {
            player.applyAdSkip(found.seconds, `已智能跳过${kindText}广告 ${Math.round(found.seconds)}s`);
          }
        }
      })().catch((e) => {
        logger.warn('ad-skip', `剧集广告扫描异常：${(e as Error).message}`);
        if (thisSession === playSessionSeq) player.setAdScanning(false);
      });
    }

    return { ...resolved, startAt };
  });

  ipcMain.handle('player:state', () => player.getState());

  ipcMain.handle('player:setEmbedRect', (_e, rect: EmbedRect) => {
    if (!rect || typeof rect !== 'object') return;
    const x = Number(rect.x),
      y = Number(rect.y),
      width = Number(rect.width),
      height = Number(rect.height);
    if (![x, y, width, height].every(Number.isFinite)) return;
    embedCssRect = { x, y, width, height };
    layoutVideoHost();
  });

  ipcMain.handle('dialog:pickPlayer', async () => {
    if (!mainWindow) return '';
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择外部播放器程序',
      properties: ['openFile'],
      filters: [
        { name: '可执行文件 (*.exe)', extensions: ['exe'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    return res.canceled ? '' : res.filePaths[0] || '';
  });

  ipcMain.handle('player:screenshot', async () => player.screenshot());

  ipcMain.handle('adskip:undo', () => {
    player.undoAdSkip();
    return player.getState();
  });
  ipcMain.handle('introoutro:list', () => store.listIntroOutro());
  ipcMain.handle('introoutro:clear', (_e, args?: { key?: string }) => store.clearIntroOutro(args?.key));
  ipcMain.handle('update:status', () => updater.getStatus());
  ipcMain.handle('update:check', async (_e, args?: { manual?: boolean }) => {
    const s = store.getSettings();
    return updater.check({ manual: Boolean(args?.manual), skippedVersion: s.skippedUpdateVersion || '' });
  });
  ipcMain.handle('update:install', () => updater.startInstall());
  ipcMain.handle('update:dismiss', (_e, args?: { version?: string }) => {
    const version = String(args?.version || '').trim();
    return store.updateSettings({ skippedUpdateVersion: version });
  });
  ipcMain.handle('update:openRelease', (_e, url: string) => updater.openReleasePage(url));
  ipcMain.handle('introoutro:set', (_e, args: { vodName?: string; introEnd?: number | null; outroStart?: number | null }) => {
    const st = player.getState();
    const vodName = args?.vodName || st.vodName || '';
    if (!vodName) throw new Error('当前没有正在播放的影片');
    const updated = store.setIntroOutro(vodName, {
      introEnd: args.introEnd,
      outroStart: args.outroStart,
    });
    if (st.active) {
      player.setIntroOutro({ introEnd: updated.introEnd, outroStart: updated.outroStart });
    }
    return updated;
  });
  ipcMain.handle('accel:stats', async () => accelerator.getStats());

  ipcMain.handle('player:command', (_e, cmd: { type: string; value?: number | boolean | string | null }) => {
    switch (cmd.type) {
      case 'togglePause':
        player.togglePause();
        break;
      case 'setPaused':
        player.setPaused(Boolean(cmd.value));
        break;
      case 'seek':
        player.seek(Number(cmd.value) || 0, false);
        break;
      case 'seekRelative':
        player.seek(Number(cmd.value) || 0, true);
        break;
      case 'volume': {
        const v = Math.max(0, Math.min(100, Math.round(Number(cmd.value) || 0)));
        player.setVolume(v);
        store.updateSettings({ volume: v });
        break;
      }
      case 'mute':
        player.toggleMute();
        break;
      case 'fullscreen':
        if (typeof cmd.value === 'boolean') player.setFullscreen(cmd.value);
        else player.toggleFullscreen();
        break;
      case 'speed':
        player.setSpeed(Number(cmd.value) || 1);
        break;
      case 'audioTrack':
        player.setTrack('audio', cmd.value == null ? null : Number(cmd.value));
        break;
      case 'subTrack':
        player.setTrack('sub', cmd.value == null || cmd.value === 'off' ? null : Number(cmd.value));
        break;
      case 'subDelay':
        player.setSubDelay(Number(cmd.value) || 0);
        break;
      case 'subDelayOffset':
        player.setSubDelay((player.getState().subDelay || 0) + (Number(cmd.value) || 0));
        break;
      case 'aspect':
        player.setAspect(String(cmd.value ?? 'no'));
        break;
      case 'ontop':
        player.setOntop(Boolean(cmd.value));
        break;
      case 'loopFile':
        player.setLoopFile(Boolean(cmd.value));
        break;
      case 'undoAdSkip':
        player.undoAdSkip();
        break;
      case 'stop':
        player.stop();
        disposeVideoHost();
        currentHistoryId = '';
        break;
      default:
        throw new Error(`未知的播放器指令：${cmd.type}`);
    }
    return player.getState();
  });

  ipcMain.handle('live:list', async (_e, args: { index: number; refresh?: boolean }) => {
    const summary = await ensureConfig(false);
    const cache = {
      get: (i: number) => store.getLiveCache(i),
      set: (i: number, v: Parameters<Store['setLiveCache']>[1]) => store.setLiveCache(i, v),
    };
    return loadLive(summary.lives, args.index, { timeoutMs: 25000 }, cache, Boolean(args.refresh));
  });

  ipcMain.handle('live:play', async (_e, args: { channel: LiveChannel; sourceIndex: number; urlIndex?: number }) => {
    const { channel, sourceIndex } = args;
    const urlIndex = Math.max(0, Math.min(channel.urls.length - 1, args.urlIndex ?? 0));
    const url = channel.urls[urlIndex];
    if (!url) throw new Error('该频道没有可用的直播线路');
    const ua = channel.ua && channel.ua.trim() ? channel.ua.trim() : undefined;
    const settings = store.getSettings();
    const s2 = store.getSettings();
    accelerator.configure({ enabled: s2.cdnAccelEnabled !== false, dnsMode: s2.dnsMode ?? 'best' });
    const liveUrl = s2.cdnAccelEnabled !== false ? await accelerator.wrapUrl(url, ua ? { 'User-Agent': ua } : undefined, true) : url;
    const liveTitle = `${channel.group} · ${channel.name}`;
    const liveEpisode = `线路 ${urlIndex + 1}/${channel.urls.length}`;
    const mode = resolvePlaybackMode();
    if (mode === 'custom') {
      if (player.getState().active) player.stop();
      disposeVideoHost();
      currentHistoryId = '';
      launchCustomPlayer(liveUrl, liveTitle, liveEpisode);
      logger.info('live', `直播 ${channel.name} 已交给自定义播放器（线路 ${urlIndex + 1}/${channel.urls.length}）`);
      return;
    }
    if (mode !== 'embed') disposeVideoHost();
    const embedOpts = mode === 'embed' ? embedInitForPlay() : {};
    await player.play({
      url: liveUrl,
      cdnProxied: liveUrl !== url,
      headers: ua ? { 'User-Agent': ua } : undefined,
      siteKey: `live:${sourceIndex}`,
      meta: {
        vodId: `live:${sourceIndex}:${channel.name}`,
        vodName: liveTitle,
        episodeName: liveEpisode,
        episodeIndex: urlIndex,
      },
      volume: settings.volume,
      ...embedOpts,
    });
    logger.info('live', `播放直播 ${channel.name}（线路 ${urlIndex + 1}/${channel.urls.length}）`);
  });

  ipcMain.handle('history:list', () => store.listHistory());
  ipcMain.handle('history:remove', (_e, id: string) => store.removeHistory(id));
  ipcMain.handle('history:clear', () => {
    store.clearHistory();
    return [];
  });

  ipcMain.handle('favorites:list', () => store.listFavorites());
  ipcMain.handle('favorites:toggle', (_e, item: FavoriteItem) => store.toggleFavorite(item));
  ipcMain.handle('favorites:is', (_e, id: string) => store.isFavorite(id));

  ipcMain.handle('logs:get', () => logger.recent());
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  if (process.env.YANZU_USER_DATA) {
    app.setPath('userData', process.env.YANZU_USER_DATA);
  }

  app.whenReady().then(() => {
    app.setAppUserModelId('com.yanzubox.app');
    Menu.setApplicationMenu(null);
    store = new Store();
    runtime = new SourceRuntime();
    player = new MpvPlayer();
    syncPanCookiesToHost(store.getSettings());
    accelerator.configure({ enabled: store.getSettings().cdnAccelEnabled !== false, dnsMode: store.getSettings().dnsMode ?? 'best' });
    proxyBridge = new LocalProxyBridge((siteKey, params, range) => runtime.spiderProxy(siteKey, params, range));
    runtime.setProxyBridge(proxyBridge);
    void proxyBridge.start().catch((e) => logger.error('proxy', `本地代理桥启动失败：${(e as Error).message}`));

    player.onAction((action, payload) => {
      // mpv 播放器里点击「片头」「片尾」：按当前播放时间记录到该剧（跨集共享）
      if (action === 'set-intro' || action === 'set-outro' || action === 'clear-intro-outro') {
        try {
          const st = player.getState();
          if (!st.vodName) return;
          if (action === 'clear-intro-outro') {
            store.setIntroOutro(st.vodName, { introEnd: null, outroStart: null });
            player.setIntroOutro({});
            logger.info('intro-outro', `已清除片头片尾设置：${st.vodName}`);
            return;
          }
          const sec = Math.max(0, Math.round(Number(payload?.seconds) || 0));
          if (sec < 1) return;
          const updated = store.setIntroOutro(st.vodName, action === 'set-intro' ? { introEnd: sec } : { outroStart: sec });
          player.setIntroOutro({ introEnd: updated.introEnd, outroStart: updated.outroStart });
          logger.info(
            'intro-outro',
            action === 'set-intro' ? `设置片头结束点 ${sec}s：${st.vodName}` : `设置片尾开始点 ${sec}s：${st.vodName}`,
          );
        } catch (e) {
          logger.warn('intro-outro', `保存片头片尾设置失败：${(e as Error).message}`);
        }
        return;
      }
      sendToRenderer('player:action', { action, at: Date.now() });
    });
    player.onState((state: PlayerState) => {
      sendToRenderer('player:state', state);
      if (currentHistoryId && state.active && Number.isFinite(state.position) && state.position >= 0) {
        const now = Date.now();
        if (now - lastProgressWrite > 3000 && (state.position > 0 || state.playing)) {
          lastProgressWrite = now;
          try {
            store.updateProgress(currentHistoryId, state.position, state.duration);
          } catch (e) {
            logger.warn('history', `写入进度失败：${(e as Error).message}`);
          }
        }
      }
    });

    registerIpc();

    updater.setEmitter((status) => sendToRenderer('update:status', status));

    // 自检模式：不创建窗口，用真实配置 / 爬虫宿主 /（可选）mpv 跑一遍核心链路后退出。
    const selftest = process.argv.includes('--selftest') || process.env.YANZU_SELFTEST === '1';
    if (selftest) {
      const outPath =
        process.env.YANZU_SELFTEST_OUT || path.join(app.getPath('userData'), 'selftest-result.json');
      logger.info('selftest', `自检开始，结果将写入 ${outPath}`);
      void (async () => {
        // 自检可通过环境变量注入临时测试源（不写入代码，也不影响正常默认配置）。
        if (process.env.YANZU_SELFTEST_URL) {
          store.addSubscriptions([process.env.YANZU_SELFTEST_URL]);
        }
        await ensureConfig(true);
        await runSelfTest({ runtime, store, player }, outPath, process.env.YANZU_SELFTEST_MPV === '1');
      })()
        .catch((e) => logger.error('selftest', `自检异常：${(e as Error).stack || e}`))
        .finally(() => {
          app.quit();
        });
      return;
    }

    installImageHeaders();
    createWindow();
    // 启动后立即预热配置（不阻塞窗口显示）；失败时 UI 会显示可重试的错误。
    void ensureConfig(false).catch((e) => logger.error('config', (e as Error).message));
    // 启动后台自动检查 GitHub 更新（默认开启；用户可在设置中关闭，或选「暂不更新」跳过该版本）
    const updateSettings0 = store.getSettings();
    if (
      updateSettings0.checkUpdateOnStart !== false &&
      !process.env.YANZU_DISABLE_UPDATE_CHECK &&
      !process.env.YANZU_UPDATE_API_URL
    ) {
      setTimeout(() => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        void updater.check({ manual: false, skippedVersion: updateSettings0.skippedUpdateVersion || '' });
      }, 2500);
    } else if (process.env.YANZU_UPDATE_API_URL && updateSettings0.checkUpdateOnStart !== false) {
      // 测试环境（自定义更新接口地址）也允许触发自动检查，方便验证启动自动弹窗
      setTimeout(() => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        void updater.check({ manual: false, skippedVersion: updateSettings0.skippedUpdateVersion || '' });
      }, 1500);
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('before-quit', () => {
    try {
      adSkipper.dispose();
      accelerator.dispose();
    } catch {
      // ignore
    }
    try {
      proxyBridge?.dispose();
    } catch {
      // ignore
    }
    try {
      player?.dispose();
    } catch {
      // ignore
    }
    try {
      disposeJarHosts();
    } catch {
      // ignore
    }
  });
}

process.on('uncaughtException', (err) => {
  logger.error('main', `未捕获异常：${err.stack || err.message}`);
});
process.on('unhandledRejection', (reason) => {
  logger.error('main', `未处理的 Promise 拒绝：${reason instanceof Error ? reason.stack : String(reason)}`);
});
