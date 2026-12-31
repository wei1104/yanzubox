import { contextBridge, ipcRenderer } from 'electron';
import type {
  AcceleratorStats,
  AppInfo,
  CategoryResult,
  ConfigSummary,
  FavoriteItem,
  HistoryItem,
  HomeResult,
  IntroOutroItem,
  LiveChannel,
  LiveListResult,
  LogEntry,
  PlayRequest,
  PanQrPollResult,
  PanQrProvider,
  PanQrStartResult,
  PanAuthStatusItem,
  ManualPanCookiePatch,
  PlayerActionEvent,
  PlayerState,
  ResolvedPlay,
  SearchProgressEvent,
  SearchResult,
  Settings,
  UpdateStatus,
  VideoDetail,
} from '../shared/types';
import type { DoubanSubject, DoubanSubjectsQuery } from '../shared/douban';

const api = {
  appInfo: (): Promise<AppInfo> => ipcRenderer.invoke('app:info'),
  windowMinimize: (): Promise<void> => ipcRenderer.invoke('win:minimize'),
  windowToggleMaximize: (): Promise<boolean> => ipcRenderer.invoke('win:toggleMaximize'),
  windowClose: (): Promise<void> => ipcRenderer.invoke('win:close'),
  windowIsMaximized: (): Promise<boolean> => ipcRenderer.invoke('win:isMaximized'),
  onWindowMaximized: (callback: (maximized: boolean) => void): (() => void) => {
    const listener = (_event: unknown, maximized: boolean): void => callback(maximized);
    ipcRenderer.on('win:maximized', listener);
    return () => ipcRenderer.removeListener('win:maximized', listener);
  },
  windowToggleFullscreen: (force?: boolean): Promise<boolean> =>
    ipcRenderer.invoke('win:toggleFullscreen', typeof force === 'boolean' ? force : undefined),
  windowIsFullscreen: (): Promise<boolean> => ipcRenderer.invoke('win:isFullscreen'),
  onWindowFullscreen: (callback: (fullscreen: boolean) => void): (() => void) => {
    const listener = (_event: unknown, fullscreen: boolean): void => callback(fullscreen);
    ipcRenderer.on('win:fullscreen', listener);
    return () => ipcRenderer.removeListener('win:fullscreen', listener);
  },
  onPlayerActivity: (callback: (ev: { x: number; y: number }) => void): (() => void) => {
    const listener = (_event: unknown, ev: { x: number; y: number }): void => callback(ev);
    ipcRenderer.on('player:activity', listener);
    return () => ipcRenderer.removeListener('player:activity', listener);
  },
  openPath: (which: 'data' | 'logs' | 'resources'): Promise<void> => ipcRenderer.invoke('app:openPath', which),

  getConfig: (force = false): Promise<ConfigSummary> => ipcRenderer.invoke('config:get', force),
  onConfigUpdated: (callback: (cfg: ConfigSummary) => void): (() => void) => {
    const listener = (_event: unknown, cfg: ConfigSummary): void => callback(cfg);
    ipcRenderer.on('config:updated', listener);
    return () => ipcRenderer.removeListener('config:updated', listener);
  },
  addSources: (args: {
    urls: string | string[];
    name?: string;
  }): Promise<{ summary: ConfigSummary; addedCount: number; skipped: string[] }> =>
    ipcRenderer.invoke('sources:add', args),
  updateSource: (args: { id: string; name?: string; enabled?: boolean }): Promise<ConfigSummary> =>
    ipcRenderer.invoke('sources:update', args),
  removeSource: (id: string): Promise<ConfigSummary> => ipcRenderer.invoke('sources:remove', id),
  refreshSources: (args?: { id?: string }): Promise<ConfigSummary> =>
    ipcRenderer.invoke('sources:refresh', args),
  setSiteEnabled: (siteUid: string, enabled: boolean): Promise<ConfigSummary> =>
    ipcRenderer.invoke('sites:setEnabled', { siteUid, enabled }),
  setAllSitesEnabled: (args: {
    enabled: boolean;
    sourceId?: string;
    siteUids?: string[];
  }): Promise<ConfigSummary> => ipcRenderer.invoke('sites:setAllEnabled', args),
  getSettings: (): Promise<Settings> => ipcRenderer.invoke('settings:get'),
  updateSettings: (patch: Partial<Settings>): Promise<Settings> => ipcRenderer.invoke('settings:update', patch),
  adSkipUndo: (): Promise<PlayerState> => ipcRenderer.invoke('adskip:undo'),
  introOutroList: (): Promise<IntroOutroItem[]> => ipcRenderer.invoke('introoutro:list'),
  introOutroSet: (args: {
    vodName?: string;
    introEnd?: number | null;
    outroStart?: number | null;
  }): Promise<IntroOutroItem> => ipcRenderer.invoke('introoutro:set', args),
  introOutroClear: (key?: string): Promise<IntroOutroItem[]> =>
    ipcRenderer.invoke('introoutro:clear', key ? { key } : {}),
  checkUpdate: (manual = true): Promise<UpdateStatus> => ipcRenderer.invoke('update:check', { manual }),
  getUpdateStatus: (): Promise<UpdateStatus> => ipcRenderer.invoke('update:status'),
  downloadAndInstallUpdate: (): Promise<UpdateStatus> => ipcRenderer.invoke('update:install'),
  dismissUpdate: (version: string): Promise<Settings> => ipcRenderer.invoke('update:dismiss', { version }),
  openUpdateRelease: (url: string): Promise<void> => ipcRenderer.invoke('update:openRelease', url),
  onUpdateStatus: (callback: (status: UpdateStatus) => void): (() => void) => {
    const listener = (_event: unknown, status: UpdateStatus): void => callback(status);
    ipcRenderer.on('update:status', listener);
    return () => ipcRenderer.removeListener('update:status', listener);
  },
  accelStats: (): Promise<AcceleratorStats> => ipcRenderer.invoke('accel:stats'),
  startPanQr: (provider: PanQrProvider): Promise<PanQrStartResult> => ipcRenderer.invoke('panQr:start', provider),
  pollPanQr: (sessionId: string): Promise<PanQrPollResult> => ipcRenderer.invoke('panQr:poll', sessionId),
  cancelPanQr: (sessionId: string): Promise<void> => ipcRenderer.invoke('panQr:cancel', sessionId),
  listPanAuth: (): Promise<PanAuthStatusItem[]> => ipcRenderer.invoke('panAuth:list'),
  clearPanAuth: (provider: PanQrProvider): Promise<PanAuthStatusItem[]> => ipcRenderer.invoke('panAuth:clear', provider),
  saveManualPanCookies: (patch: ManualPanCookiePatch): Promise<PanAuthStatusItem[]> => ipcRenderer.invoke('panAuth:saveManual', patch),

  home: (siteKey: string): Promise<HomeResult> => ipcRenderer.invoke('site:home', siteKey),
  doubanSubjects: (args: DoubanSubjectsQuery): Promise<DoubanSubject[]> =>
    ipcRenderer.invoke('douban:subjects', args),
  category: (args: {
    siteKey: string;
    tid: string;
    page?: number;
    filters?: Record<string, string>;
  }): Promise<CategoryResult> => ipcRenderer.invoke('site:category', args),
  detail: (siteKey: string, vodId: string): Promise<VideoDetail> => ipcRenderer.invoke('site:detail', { siteKey, vodId }),
  search: (keyword: string, siteKeys?: string[], requestId?: number): Promise<SearchResult> =>
    ipcRenderer.invoke('search:query', { keyword, siteKeys, requestId }),
  onSearchProgress: (callback: (event: SearchProgressEvent) => void): (() => void) => {
    const listener = (_e: unknown, event: SearchProgressEvent): void => callback(event);
    ipcRenderer.on('search:progress', listener);
    return () => ipcRenderer.removeListener('search:progress', listener);
  },

  play: (req: PlayRequest): Promise<ResolvedPlay> => ipcRenderer.invoke('play:start', req),
  playerState: (): Promise<PlayerState> => ipcRenderer.invoke('player:state'),
  playerCommand: (cmd: { type: string; value?: number | boolean | string | null }): Promise<PlayerState> =>
    ipcRenderer.invoke('player:command', cmd),
  playerScreenshot: (): Promise<string> => ipcRenderer.invoke('player:screenshot'),
  setEmbedRect: (rect: { x: number; y: number; width: number; height: number }): Promise<void> =>
    ipcRenderer.invoke('player:setEmbedRect', rect),
  pickCustomPlayer: (): Promise<string> => ipcRenderer.invoke('dialog:pickPlayer'),
  onPlayerState: (callback: (state: PlayerState) => void): (() => void) => {
    const listener = (_event: unknown, state: PlayerState): void => callback(state);
    ipcRenderer.on('player:state', listener);
    return () => ipcRenderer.removeListener('player:state', listener);
  },
  onPlayerAction: (callback: (event: PlayerActionEvent) => void): (() => void) => {
    const listener = (_event: unknown, payload: PlayerActionEvent): void => callback(payload);
    ipcRenderer.on('player:action', listener);
    return () => ipcRenderer.removeListener('player:action', listener);
  },

  liveList: (index: number, refresh = false): Promise<LiveListResult> =>
    ipcRenderer.invoke('live:list', { index, refresh }),
  livePlay: (args: { channel: LiveChannel; sourceIndex: number; urlIndex?: number }): Promise<void> =>
    ipcRenderer.invoke('live:play', args),

  historyList: (): Promise<HistoryItem[]> => ipcRenderer.invoke('history:list'),
  historyRemove: (id: string): Promise<HistoryItem[]> => ipcRenderer.invoke('history:remove', id),
  historyClear: (): Promise<HistoryItem[]> => ipcRenderer.invoke('history:clear'),
  favoritesList: (): Promise<FavoriteItem[]> => ipcRenderer.invoke('favorites:list'),
  favoritesToggle: (item: FavoriteItem): Promise<{ favorited: boolean; items: FavoriteItem[] }> =>
    ipcRenderer.invoke('favorites:toggle', item),
  favoritesIs: (id: string): Promise<boolean> => ipcRenderer.invoke('favorites:is', id),

  logs: (): Promise<LogEntry[]> => ipcRenderer.invoke('logs:get'),
};

contextBridge.exposeInMainWorld('yanzubox', api);

export type YanzuboxApi = typeof api;
