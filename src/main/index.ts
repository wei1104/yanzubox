import { app, BrowserWindow, ipcMain, Menu, screen, session, shell } from 'electron';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import type {
  AppInfo,
  ConfigSummary,
  FavoriteItem,
  LiveChannel,
  PlayRequest,
  PlayerState,
  SearchProgressEvent,
  Settings,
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
import { resolveBufferConfig } from '../shared/player-format';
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
let store: Store;
let runtime: SourceRuntime;
let player: MpvPlayer;
let proxyBridge: LocalProxyBridge | null = null;
const accelerator = new CdnAccelerator();
const adSkipper = new AdSkipper();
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
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  const emitWinMaxState = (): void => {
    sendToRenderer('win:maximized', Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized()));
  };
  mainWindow.on('maximize', emitWinMaxState);
  mainWindow.on('unmaximize', emitWinMaxState);
  mainWindow.on('restore', emitWinMaxState);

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

/** 同步用当前磁盘/内存状态重算合并配置，绝不触发网络请求。 */
function rebuildConfig(): ConfigSummary {
  const subs = store.listSubscriptions();
  for (const sub of subs) ensureSourceCacheLoaded(sub.id);
  const summary = buildMergedSummary(subs, sourceEntries, store.getDisabledSites());
  runtime.setConfig({ summary, raw: { spider: summary.spider, sites: [], lives: summary.lives, parses: summary.parses } });
  return summary;
}

async function fetchOneSource(sub: { id: string; url: string; name: string }): Promise<void> {
  try {
    const res = await fetchText(sub.url, { timeoutMs: 25000 });
    const raw = parseTvboxJson(res.text);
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
  await runMapPool(toFetch, 4, (sub) => fetchOneSource(sub));
  return rebuildConfig();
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

  ipcMain.handle('sites:setEnabled', (_e, args: { siteUid: string; enabled: boolean }) => {
    store.setSiteEnabled(String(args?.siteUid || ''), Boolean(args?.enabled));
    return rebuildConfig();
  });

  ipcMain.handle(
    'sites:setAllEnabled',
    (_e, args?: { sourceId?: string; siteUids?: string[]; enabled?: boolean }) => {
      const enabled = Boolean(args?.enabled);
      const uids =
        Array.isArray(args?.siteUids) && args.siteUids.length
          ? args.siteUids.map(String).filter(Boolean)
          : rebuildConfig()
              .sites.filter((s) => (!args?.sourceId || s.sourceId === args.sourceId) && s.uid)
              .map((s) => s.uid as string);
      store.setSitesEnabled(uids, enabled);
      return rebuildConfig();
    },
  );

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
      if (typeof patch.adManualSkipSecs === 'number' && Number.isFinite(patch.adManualSkipSecs)) {
        clean.adManualSkipSecs = Math.max(0, Math.min(180, patch.adManualSkipSecs));
      }
      if (typeof patch.bufferWaitSecs === 'number' && Number.isFinite(patch.bufferWaitSecs)) {
        clean.bufferWaitSecs = Math.max(0.5, Math.min(20, patch.bufferWaitSecs));
      }
      if (typeof patch.bufferPreset === 'string' && ['fast', 'balanced', 'stable', 'deep', 'custom'].includes(patch.bufferPreset)) {
        clean.bufferPreset = patch.bufferPreset;
      }
      if (typeof patch.dnsMode === 'string' && ['best', 'aliyun', 'tencent', 'system'].includes(patch.dnsMode)) {
        clean.dnsMode = patch.dnsMode;
      }
    }
    const next = store.updateSettings(clean);
    const cookiesChanged =
      before.quarkCookie !== next.quarkCookie || before.ucCookie !== next.ucCookie || before.baiduCookie !== next.baiduCookie;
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
    // 片头广告跳过：手动标记/记忆偏移与全局片头偏移优先，不覆盖用户主动拖动的进度
    let preSkipped = false;
    if (!(req.startAt && req.startAt > 0)) {
      const remembered = adSkipper.getRememberedSkip(req.siteKey, req.meta.vodName);
      const manualSec = Number(settings.adManualSkipSecs) || 0;
      const skipTo = remembered?.seconds ?? manualSec;
      if (skipTo > 0 && startAt < skipTo) {
        logger.info('ad-skip', `使用${remembered ? '已记忆' : '全局设置'}片头跳过 ${skipTo}s（${req.meta.vodName} · ${req.meta.episodeName}）`);
        startAt = skipTo;
        preSkipped = true;
      }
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
    currentHistoryId = id;
    lastProgressWrite = 0;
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
    });
    if (resolved.subtitle) player.addSubtitle(resolved.subtitle);

    // 后台离线 OCR 片头广告识别（不阻塞开播、不弹窗；用户正片开始后自动跳过并记忆到该源/本剧）
    const isSelftest = Boolean(process.env.YANZU_SELFTEST) || process.argv.includes('--selftest');
    if (
      settings.adSkipEnabled !== false &&
      !isSelftest &&
      !process.env.YANZU_DISABLE_AD_SCAN &&
      !resolved.url.includes('/chunk') &&
      !preSkipped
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
          const kindText = found.kind === 'gambling' ? '博彩' : found.kind === 'selling' ? '卖货' : '片头推广';
          logger.info('ad-skip', `OCR 识别片头广告 0~${found.seconds}s（命中：${found.keywords.join('、')}）`);
          adSkipper.rememberSkip(req.siteKey, req.meta.vodName, {
            seconds: found.seconds,
            reason: `智能识别${kindText}片头广告（${found.keywords.slice(0, 3).join('/')}）`,
            hits: found.keywords,
            source: 'ocr',
          });
          const st = player.getState();
          // 当前仍停在广告区间内才自动跳；若用户已手动快进越过广告段则不打扰
          if (st.active && st.position < found.seconds) {
            player.applyAdSkip(found.seconds, `已智能跳过${kindText}片头 ${Math.round(found.seconds)}s`);
          }
        }
      })().catch((e) => {
        logger.warn('ad-skip', `片头扫描异常：${(e as Error).message}`);
        if (thisSession === playSessionSeq) player.setAdScanning(false);
      });
    }

    return { ...resolved, startAt };
  });

  ipcMain.handle('player:state', () => player.getState());

  ipcMain.handle('player:screenshot', async () => player.screenshot());

  ipcMain.handle('adskip:memory', () => adSkipper.listMemory());
  ipcMain.handle('adskip:clearMemory', (_e, args?: { key?: string }) => {
    adSkipper.clearMemory(args?.key);
    return adSkipper.listMemory();
  });
  ipcMain.handle('adskip:rememberCurrent', () => {
    const st = player.getState();
    if (!st.active || !st.siteKey) throw new Error('当前没有正在播放的影片');
    const pos = Math.max(0, st.position);
    if (pos < 2) throw new Error('请先快进到正片开始的位置，再点击标记');
    adSkipper.rememberSkip(st.siteKey, st.vodName, {
      seconds: Math.round(pos),
      reason: '手动标记正片起点（片头广告结束）',
      source: 'manual',
    });
    logger.info('ad-skip', `手动记忆片头偏移 ${Math.round(pos)}s：${st.siteKey} · ${st.vodName}`);
    return { seconds: Math.round(pos), memory: adSkipper.listMemory() };
  });
  ipcMain.handle('adskip:undo', () => {
    player.undoAdSkip();
    return player.getState();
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
      case 'skipIntroRelative': {
        const delta = Number(cmd.value) || 0;
        if (delta > 0) player.seek(player.getState().position + delta, false);
        break;
      }
      case 'stop':
        player.stop();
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
    await player.play({
      url: liveUrl,
      cdnProxied: liveUrl !== url,
      headers: ua ? { 'User-Agent': ua } : undefined,
      siteKey: `live:${sourceIndex}`,
      meta: {
        vodId: `live:${sourceIndex}:${channel.name}`,
        vodName: `${channel.group} · ${channel.name}`,
        episodeName: `线路 ${urlIndex + 1}/${channel.urls.length}`,
        episodeIndex: urlIndex,
      },
      volume: settings.volume,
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

    player.onAction((action) => {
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
