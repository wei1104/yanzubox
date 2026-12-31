import { app } from 'electron';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type {
  FavoriteItem,
  HistoryItem,
  IntroOutroItem,
  LiveListResult,
  RawConfig,
  Settings,
  SourceSubscription,
} from '../shared/types';
import { makeSubscription, normalizeSubUrl } from './subscriptions';
import { logger } from './logger';

function dataDir(): string {
  const dir = path.join(app.getPath('userData'), 'data');
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function readJsonFile<T>(file: string, fallback: T): T {
  try {
    if (!existsSync(file)) return fallback;
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch (e) {
    logger.warn('store', `读取 ${path.basename(file)} 失败：${(e as Error).message}`);
    return fallback;
  }
}

export function writeJsonFile(file: string, value: unknown): void {
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  renameSync(tmp, file);
}

/** 清洗剧名：去掉「第X集」与年份/语言括号，让同一部剧不同集共享片头片尾设置。 */
export function normalizePlayTitle(vodName?: string): string {
  return String(vodName || '')
    .replace(/第\s*[0-9零一二三四五六七八九十百]+\s*[集期话]/g, '')
    .replace(/[\s（(【\[]?[^）)】\]]*[）)】\]]/g, (m) => (/19|20\d{2}|国语|粤语|中字/.test(m) ? '' : m))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
}

const DEFAULT_SETTINGS: Settings = {
  volume: 80,
  adSkipEnabled: true,
  subAdFilter: true,
  checkUpdateOnStart: true,
  skippedUpdateVersion: '',
  bufferPreset: 'balanced',
  bufferWaitSecs: 2,
  cdnAccelEnabled: true,
  dnsMode: 'best',
  playerMode: 'window',
  customPlayerPath: '',
  customPlayerArgs: '{url}',
};

interface SourcesFileData {
  version: 1;
  subscriptions: SourceSubscription[];
  /** 被站点开关关闭的站点 uid（`${subId}::${localKey}`）。默认空数组 = 全部站点开启。 */
  disabledSites: string[];
  /** 历史兼容字段：旧版“单选站点”模式下记录的唯一站点，现已不再使用（保留读取以兼容旧数据文件）。 */
  activeSiteUid?: string;
  migratedLegacy: boolean;
}

export class Store {
  private sourcesMigrated = false;

  private settingsFile(): string {
    return path.join(dataDir(), 'settings.json');
  }

  private sourcesFile(): string {
    return path.join(dataDir(), 'sources.json');
  }

  private sourceCacheDir(): string {
    const dir = path.join(dataDir(), 'source-cache');
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  private sourceCacheFile(id: string): string {
    const safe = /^[A-Za-z0-9_-]{1,40}$/.test(id) ? id : 'invalid';
    return path.join(this.sourceCacheDir(), `${safe}.json`);
  }

  private historyFile(): string {
    return path.join(dataDir(), 'history.json');
  }

  private favoritesFile(): string {
    return path.join(dataDir(), 'favorites.json');
  }

  configCacheFile(): string {
    return path.join(dataDir(), 'config-cache.json');
  }

  liveCacheFile(index: number): string {
    return path.join(dataDir(), 'live-cache', `live-${index}.json`);
  }

  getLiveCache(index: number): LiveListResult | null {
    return readJsonFile<LiveListResult | null>(this.liveCacheFile(index), null);
  }

  setLiveCache(index: number, value: LiveListResult): void {
    writeJsonFile(this.liveCacheFile(index), value);
  }

  getSettings(): Settings {
    const raw = readJsonFile<Partial<Settings>>(this.settingsFile(), {});
    // configUrl 为旧版单订阅遗留字段，不再暴露给运行时。
    const { configUrl: _legacyConfigUrl, ...rest } = raw;
    return { ...DEFAULT_SETTINGS, ...rest };
  }

  updateSettings(patch: Partial<Settings>): Settings {
    const { configUrl: _ignore, ...cleanPatch } = patch || {};
    const next = { ...this.getSettings(), ...cleanPatch };
    writeJsonFile(this.settingsFile(), next);
    return next;
  }

  // ------------------------------------------------------------ 多订阅源与站点启停

  /**
   * 旧版迁移：丢弃单订阅 settings.configUrl 与旧的整包 config-cache.json。
   * 软件不再内置任何默认订阅地址（此前的测试源也不会被自动继承）。
   */
  private readSourcesData(): SourcesFileData {
    if (!this.sourcesMigrated) {
      this.sourcesMigrated = true;
      const settingsRaw = readJsonFile<Partial<Settings>>(this.settingsFile(), {});
      const hasLegacySettingsUrl = typeof settingsRaw.configUrl === 'string' && settingsRaw.configUrl.trim() !== '';
      const legacyCacheFile = this.configCacheFile();
      const hasLegacyCache = existsSync(legacyCacheFile);
      if (!existsSync(this.sourcesFile())) {
        writeJsonFile(this.sourcesFile(), {
          version: 1,
          subscriptions: [],
          disabledSites: [],
          migratedLegacy: true,
        } satisfies SourcesFileData);
      }
      if (hasLegacySettingsUrl) {
        const { configUrl: _removed, ...rest } = settingsRaw;
        writeJsonFile(this.settingsFile(), { ...DEFAULT_SETTINGS, ...rest });
      }
      if (hasLegacyCache) rmSync(legacyCacheFile, { force: true });
      if (hasLegacySettingsUrl || hasLegacyCache) {
        logger.info('sources', '已完成多源迁移：清理旧版单订阅字段与缓存（不继承测试默认源）');
      }
    }

    const fallback: SourcesFileData = { version: 1, subscriptions: [], disabledSites: [], migratedLegacy: true };
    const data = readJsonFile<SourcesFileData>(this.sourcesFile(), fallback);
    const subs = Array.isArray(data?.subscriptions) ? data.subscriptions : [];
    const cleanSubs: SourceSubscription[] = [];
    const seenIds = new Set<string>();
    for (const s of subs) {
      if (!s || typeof s.url !== 'string' || !s.url.trim() || typeof s.id !== 'string') continue;
      if (seenIds.has(s.id)) continue;
      seenIds.add(s.id);
      cleanSubs.push({
        id: s.id,
        url: normalizeSubUrl(s.url),
        name: String(s.name || '').trim() || s.url,
        enabled: s.enabled !== false,
        addedAt: Number(s.addedAt) || 0,
      });
    }
    const disabledSites = Array.isArray(data?.disabledSites)
      ? data.disabledSites.filter((x): x is string => typeof x === 'string')
      : [];
    // 同一时间只启用一个订阅源：兼容旧数据里同时开启多个源的情况，仅保留第一个开启的源
    const enabledSubs = cleanSubs.filter((s) => s.enabled);
    if (enabledSubs.length > 1) {
      const keep = enabledSubs[0];
      for (const s of cleanSubs) s.enabled = s === keep;
      writeJsonFile(this.sourcesFile(), { version: 1, subscriptions: cleanSubs, disabledSites, migratedLegacy: true });
    }
    return { version: 1, subscriptions: cleanSubs, disabledSites, migratedLegacy: true };
  }

  private writeSourcesData(next: SourcesFileData): void {
    writeJsonFile(this.sourcesFile(), next);
  }

  listSubscriptions(): SourceSubscription[] {
    return this.readSourcesData().subscriptions;
  }

  getDisabledSites(): string[] {
    return this.readSourcesData().disabledSites;
  }

  addSubscriptions(urls: string[], name?: string): {
    added: SourceSubscription[];
    skipped: string[];
    subscriptions: SourceSubscription[];
  } {
    const data = this.readSourcesData();
    const existingUrls = new Set(data.subscriptions.map((s) => s.url));
    const existingIds = new Set(data.subscriptions.map((s) => s.id));
    const added: SourceSubscription[] = [];
    const skipped: string[] = [];
    const now = Date.now();

    urls.forEach((u, idx) => {
      try {
        const sub = makeSubscription(u, urls.length === 1 ? name : undefined, now + idx);
        if (existingUrls.has(sub.url) || existingIds.has(sub.id)) {
          skipped.push(sub.url);
          return;
        }
        existingUrls.add(sub.url);
        existingIds.add(sub.id);
        data.subscriptions.push(sub);
        added.push(sub);
      } catch (e) {
        skipped.push(`${u}（${(e as Error).message}）`);
      }
    });

    if (added.length) {
      // 和 TVBox 一样同一时间只启用一个订阅源：新添加的源自动启用并关闭其它源
      const newestId = added[added.length - 1].id;
      for (const s of data.subscriptions) s.enabled = s.id === newestId;
      this.writeSourcesData(data);
    }
    return { added, skipped, subscriptions: data.subscriptions };
  }

  updateSubscription(id: string, patch: { name?: string; enabled?: boolean }): SourceSubscription[] {
    const data = this.readSourcesData();
    const target = data.subscriptions.find((s) => s.id === id);
    if (!target) throw new Error('找不到指定的订阅源，可能已被删除');
    if (typeof patch.name === 'string' && patch.name.trim()) target.name = patch.name.trim().slice(0, 40);
    if (typeof patch.enabled === 'boolean') {
      // 同一时间只启用一个订阅源：开启某个源时自动关闭其它源
      if (patch.enabled) {
        for (const other of data.subscriptions) other.enabled = other.id === id;
      } else {
        target.enabled = false;
      }
    }
    this.writeSourcesData(data);
    return data.subscriptions;
  }

  removeSubscription(id: string): SourceSubscription[] {
    const data = this.readSourcesData();
    data.subscriptions = data.subscriptions.filter((s) => s.id !== id);
    data.disabledSites = data.disabledSites.filter((uid) => !uid.startsWith(`${id}::`));
    delete data.activeSiteUid;
    this.writeSourcesData(data);
    rmSync(this.sourceCacheFile(id), { force: true });
    return data.subscriptions;
  }

  setSiteEnabled(uid: string, enabled: boolean): string[] {
    return this.setSitesEnabled([uid], enabled);
  }

  setSitesEnabled(uids: string[], enabled: boolean): string[] {
    const data = this.readSourcesData();
    const set = new Set(data.disabledSites);
    for (const uid of uids) {
      if (!uid) continue;
      if (enabled) set.delete(uid);
      else set.add(uid);
    }
    data.disabledSites = [...set];
    this.writeSourcesData(data);
    return data.disabledSites;
  }

  getSourceCache(id: string): { url: string; fetchedAt: number; raw: RawConfig } | null {
    const cached = readJsonFile<{ url: string; fetchedAt: number; raw: RawConfig } | null>(
      this.sourceCacheFile(id),
      null,
    );
    if (!cached || !cached.raw || typeof cached.raw !== 'object') return null;
    return cached;
  }

  setSourceCache(id: string, url: string, raw: RawConfig, fetchedAt: number): void {
    writeJsonFile(this.sourceCacheFile(id), { url, fetchedAt, raw });
  }

  private readHistory(): HistoryItem[] {
    return readJsonFile<HistoryItem[]>(this.historyFile(), []);
  }

  listHistory(): HistoryItem[] {
    return this.readHistory().sort((a, b) => b.updatedAt - a.updatedAt);
  }

  getHistory(siteKey: string, vodId: string): HistoryItem | undefined {
    return this.readHistory().find((h) => h.siteKey === siteKey && h.vodId === String(vodId));
  }

  upsertHistory(item: HistoryItem): HistoryItem[] {
    const all = this.readHistory();
    const index = all.findIndex((h) => h.id === item.id);
    if (index >= 0) all[index] = { ...all[index], ...item };
    else all.push(item);
    all.sort((a, b) => b.updatedAt - a.updatedAt);
    writeJsonFile(this.historyFile(), all.slice(0, 300));
    return this.listHistory();
  }

  updateProgress(id: string, position: number, duration: number): void {
    if (!Number.isFinite(position)) return;
    const all = this.readHistory();
    const hit = all.find((h) => h.id === id);
    if (!hit) return;
    hit.position = Math.max(0, Math.round(position));
    if (Number.isFinite(duration) && duration > 0) hit.duration = Math.round(duration);
    hit.updatedAt = Date.now();
    writeJsonFile(this.historyFile(), all);
  }

  removeHistory(id: string): HistoryItem[] {
    const all = this.readHistory().filter((h) => h.id !== id);
    writeJsonFile(this.historyFile(), all);
    return this.listHistory();
  }

  clearHistory(): void {
    writeJsonFile(this.historyFile(), []);
  }

  private readFavorites(): FavoriteItem[] {
    return readJsonFile<FavoriteItem[]>(this.favoritesFile(), []);
  }

  listFavorites(): FavoriteItem[] {
    return this.readFavorites().sort((a, b) => b.addedAt - a.addedAt);
  }

  isFavorite(id: string): boolean {
    return this.readFavorites().some((f) => f.id === id);
  }

  toggleFavorite(item: FavoriteItem): { favorited: boolean; items: FavoriteItem[] } {
    const all = this.readFavorites();
    const index = all.findIndex((f) => f.id === item.id);
    let favorited: boolean;
    if (index >= 0) {
      all.splice(index, 1);
      favorited = false;
    } else {
      all.unshift(item);
      favorited = true;
    }
    writeJsonFile(this.favoritesFile(), all);
    return { favorited, items: this.listFavorites() };
  }

  removeFavorite(id: string): FavoriteItem[] {
    const all = this.readFavorites().filter((f) => f.id !== id);
    writeJsonFile(this.favoritesFile(), all);
    return this.listFavorites();
  }

  private introOutroFile(): string {
    return path.join(dataDir(), 'intro-outro.json');
  }

  private readIntroOutro(): Record<string, IntroOutroItem> {
    const raw = readJsonFile<Record<string, IntroOutroItem>>(this.introOutroFile(), {});
    return raw && typeof raw === 'object' ? raw : {};
  }

  getIntroOutro(vodName?: string): IntroOutroItem | null {
    const key = normalizePlayTitle(vodName);
    if (!key) return null;
    const item = this.readIntroOutro()[key];
    return item ?? null;
  }

  /** 按剧名记录/更新片头结束点与片尾开始点；传 null 表示清除对应项，两项都清空则删除该剧记录 */
  setIntroOutro(
    vodName: string | undefined,
    patch: { introEnd?: number | null; outroStart?: number | null },
  ): IntroOutroItem {
    const label = String(vodName || '').trim().slice(0, 60);
    const key = normalizePlayTitle(vodName) || label || 'unknown';
    const map = this.readIntroOutro();
    const prev = map[key];
    const next: IntroOutroItem = {
      key,
      label: label || prev?.label || key,
      introEnd: prev?.introEnd,
      outroStart: prev?.outroStart,
      updatedAt: Date.now(),
    };
    if (patch.introEnd !== undefined) {
      next.introEnd = patch.introEnd == null || patch.introEnd <= 0 ? undefined : Math.min(3 * 3600, Math.round(patch.introEnd));
    }
    if (patch.outroStart !== undefined) {
      next.outroStart = patch.outroStart == null || patch.outroStart <= 0 ? undefined : Math.min(6 * 3600, Math.round(patch.outroStart));
    }
    if (!next.introEnd && !next.outroStart) {
      delete map[key];
    } else {
      map[key] = next;
    }
    writeJsonFile(this.introOutroFile(), map);
    return next;
  }

  listIntroOutro(): IntroOutroItem[] {
    return Object.values(this.readIntroOutro()).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  clearIntroOutro(key?: string): IntroOutroItem[] {
    if (!key) {
      writeJsonFile(this.introOutroFile(), {});
      return [];
    }
    const map = this.readIntroOutro();
    delete map[key];
    writeJsonFile(this.introOutroFile(), map);
    return this.listIntroOutro();
  }
}
