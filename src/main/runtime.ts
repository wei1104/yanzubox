import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { DEFAULT_UA, fetchText } from './http';
import {
  getCustomInteractivePool,
  getCustomPool,
  getCustomProxyPool,
  getStdInteractivePool,
  getStdPool,
  getStdProxyPool,
  getWex4kInteractivePool,
  getWex4kPool,
  type JarHostPool,
} from './jar-host';
import type { LocalProxyBridge, ProxyBridgeResult } from './proxy-bridge';
import { stringifyExt } from './config';
import * as cms from './cms';
import * as bili from './bili';
import { extractParseUrl, isLocalProxyUrl, looseQuery, parseHeader, pickPlayUrl } from './playurl';
import { logger } from './logger';
import { buildSearchGroups, withTimeout } from './search-merge';
import type {
  CategoryResult,
  ConfigSummary,
  FilterGroup,
  HomeResult,
  PlayRequest,
  RawConfig,
  ResolvedPlay,
  SearchResult,
  Site,
  VideoDetail,
  VideoItem,
} from '../shared/types';

export interface ConfigState {
  summary: ConfigSummary;
  raw: RawConfig;
}

interface CacheEntry<T> {
  at: number;
  data: T;
}

const HOME_TTL = 10 * 60_000;
const DETAIL_TTL = 5 * 60_000;

function cmsClassLabel(site: Site): string {
  return (site.support.resolvedApi ?? '').replace(/^csp_/, '') || '爬虫';
}

const BILI_UA = bili.BILI_UA;

/**
 * TVBox 的 B 站爬虫返回的是 `http://127.0.0.1:-1/proxy?do=bili&aid=..&cid=..&qn=..`，
 * 这个本地代理只在安卓 App 内存在。PC 侧直接用 B 站 playurl 接口换取可播放的渐进 MP4 地址。
 */
async function resolveBiliProxy(url: string): Promise<{ url: string; headers: Record<string, string> } | null> {
  const q = looseQuery(url);
  if (q.do !== 'bili' || !q.aid || !q.cid) return null;
  const headers = { 'User-Agent': BILI_UA, Referer: 'https://www.bilibili.com/' };
  const candidates = [q.qn || '32', '32', '16'].filter((v, i, a) => a.indexOf(v) === i);
  for (const qn of candidates) {
    const api =
      `https://api.bilibili.com/x/player/playurl?avid=${encodeURIComponent(q.aid)}&cid=${encodeURIComponent(q.cid)}` +
      `&qn=${encodeURIComponent(qn)}&fnval=1&platform=html5&high_quality=1`;
    try {
      const res = await fetchText(api, { headers, timeoutMs: 15000 });
      const data = JSON.parse(res.text) as { code?: number; data?: { durl?: Array<{ url?: string; backup_url?: string[] }> } };
      const first = data.data?.durl?.[0];
      const playUrl = first?.url || first?.backup_url?.[0] || '';
      if (data.code === 0 && playUrl) return { url: playUrl, headers };
    } catch (e) {
      logger.warn('bili-proxy', `qn=${qn} 解析失败：${(e as Error).message}`);
    }
  }
  return null;
}

export class SourceRuntime {
  private state: ConfigState | null = null;
  private homeCache = new Map<string, CacheEntry<HomeResult>>();
  private detailCache = new Map<string, CacheEntry<VideoDetail>>();
  private categoryCache = new Map<string, CacheEntry<CategoryResult>>();
  private apiTails = new Map<string, Promise<void>>();
  private apiLastAt = new Map<string, number>();
  private proxyBridge: LocalProxyBridge | null = null;

  setProxyBridge(bridge: LocalProxyBridge): void {
    this.proxyBridge = bridge;
  }

  invalidateCaches(): void {
    this.homeCache.clear();
    this.detailCache.clear();
    this.categoryCache.clear();
  }

  setConfig(state: ConfigState): void {
    this.state = state;
    this.homeCache.clear();
    this.detailCache.clear();
    this.categoryCache.clear();
  }

  get summary(): ConfigSummary {
    if (!this.state) throw new Error('尚未加载影视源配置');
    return this.state.summary;
  }

  getConfig(): ConfigState | null {
    return this.state;
  }

  site(siteKey: string): Site {
    const site = this.summary.sites.find((s) => s.key === siteKey);
    if (!site) throw new Error(`站点不存在：${siteKey}`);
    return site;
  }

  private requireSupported(site: Site): void {
    if (site.enabled === false) {
      throw new Error(`站点「${site.name}」已停用（所属订阅源已关闭或在站点列表中被禁用）`);
    }
    if (!site.support.supported) {
      throw new Error(site.support.reason || `站点「${site.name}」当前版本不支持`);
    }
  }

  /** 按 host 匹配配置里的 headers 规则，并叠加站点级 ext 头。 */
  private headersFor(site: Site, url?: string): Record<string, string> {
    const out: Record<string, string> = {};
    const cfg = this.state?.summary;
    if (cfg && url) {
      for (const rule of cfg.headers) {
        if (rule.host && url.includes(rule.host)) Object.assign(out, rule.header);
      }
    }
    if (site.ext && typeof site.ext === 'object' && !Array.isArray(site.ext)) {
      const ext = site.ext as Record<string, unknown>;
      for (const k of ['header', 'headers']) {
        const h = ext[k];
        if (h && typeof h === 'object' && !Array.isArray(h)) {
          for (const [hk, hv] of Object.entries(h as Record<string, unknown>)) {
            if (hv != null) out[hk] = String(hv);
          }
        }
      }
    }
    return out;
  }

  private async poolFor(site: Site, interactive = false): Promise<JarHostPool> {
    if (site.support.jar === 'wex4k') return interactive ? getWex4kInteractivePool() : getWex4kPool();
    const jarUrl = site.support.jarUrl || site.jar || '';
    if (site.support.jar === 'custom' && jarUrl) {
      const sourceJar = await this.downloadJar(jarUrl);
      return interactive ? getCustomInteractivePool(sourceJar) : getCustomPool(sourceJar);
    }
    return interactive ? getStdInteractivePool() : getStdPool();
  }

  private async proxyPoolFor(site: Site): Promise<JarHostPool> {
    if (site.support.jar === 'wex4k') return getWex4kPool();
    const jarUrl = site.support.jarUrl || site.jar || '';
    if (site.support.jar === 'custom' && jarUrl) {
      return getCustomProxyPool(await this.downloadJar(jarUrl));
    }
    return getStdProxyPool();
  }

  /** TVBox 爬虫包常写成 `https://.../spider.jar;md5;xxxx`，取分号前的真实地址并可选校验 md5。 */
  private parseJarUrl(rawUrl: string): { fetchUrl: string; md5: string } {
    const parts = String(rawUrl).split(';');
    const fetchUrl = (parts[0] || '').trim();
    let md5 = '';
    for (const p of parts.slice(1)) {
      const m = /^md5[:=]([0-9a-f]{32})$/i.exec(p.trim()) || /^([0-9a-f]{32})$/i.exec(p.trim());
      if (m) md5 = m[1].toLowerCase();
    }
    return { fetchUrl, md5 };
  }

  private isGuardJar(buf: Buffer): boolean {
    return (
      buf.includes('assets/wexguard_v7.so') ||
      buf.includes('assets/wexguard_v8.so') ||
      buf.includes('wexshinidie.guard')
    );
  }

  private async downloadJar(rawUrl: string): Promise<string> {
    const { fetchUrl, md5 } = this.parseJarUrl(rawUrl);
    if (!/^https?:\/\//i.test(fetchUrl)) throw new Error(`非法爬虫包地址：${rawUrl.slice(0, 60)}`);
    const dir = path.join(app.getPath('userData'), 'data', 'jar-cache');
    mkdirSync(dir, { recursive: true });
    const key = createHash('sha1').update(rawUrl).digest('hex').slice(0, 16);
    const file = path.join(dir, `src-${key}-${md5 || 'nomd5'}.jar`);

    const verify = (buf: Buffer): void => {
      if (buf.length < 1000) throw new Error('下载的爬虫包不完整');
      if (md5) {
        const actual = createHash('md5').update(buf).digest('hex');
        if (actual !== md5) throw new Error(`爬虫包 MD5 校验失败（期望 ${md5.slice(0, 8)}…，实际 ${actual.slice(0, 8)}…）`);
      }
      if (this.isGuardJar(buf)) {
        throw new Error('该爬虫包是 wexguard ARM 加固包（含 wexguard_v*.so），Windows JVM 无法加载；请改用未加壳标准爬虫包');
      }
    };

    if (existsSync(file)) {
      const cached = readFileSync(file);
      try {
        verify(cached);
        return file;
      } catch {
        rmSync(file, { force: true });
      }
    }

    logger.info('jar', `下载自定义爬虫包 ${fetchUrl}`);
    const res = await fetch(fetchUrl, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`下载爬虫包失败：HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    verify(buf);
    const tmp = `${file}.part-${process.pid}`;
    writeFileSync(tmp, buf);
    renameSync(tmp, file);
    return file;
  }

  /** 本地 HTTP 代理桥回调：把 /proxy?do=xxx 请求交给对应爬虫的 proxy(HashMap) 方法。 */
  async spiderProxy(siteKey: string, params: Record<string, string>, range?: string): Promise<ProxyBridgeResult> {
    const site = this.site(siteKey);
    this.requireSupported(site);
    const api = site.support.resolvedApi;
    if (!api) throw new Error('站点缺少爬虫类');
    const pool = await this.proxyPoolFor(site);
    const mergedParams = { ...params };
    if (range && !mergedParams.range) mergedParams.range = range;
    const raw = await pool.call(api, 'proxy', [mergedParams], stringifyExt(site.ext), 30_000);
    const parsed = JSON.parse(String(raw || '{}')) as { code?: number; headers?: Record<string, string>; b64?: string };
    return {
      status: Number(parsed.code) || 200,
      headers: parsed.headers && typeof parsed.headers === 'object' ? parsed.headers : {},
      body: Buffer.from(String(parsed.b64 || ''), 'base64'),
    };
  }

  private async callSpider(
    site: Site,
    method: string,
    args: unknown[],
    timeoutMs: number,
    interactive = false,
  ): Promise<Record<string, any>> {
    const api = site.support.resolvedApi;
    if (!api) throw new Error('站点缺少可用的爬虫类');

    // 同一爬虫类串行调度 + 最小请求间隔：防止首页多轨道并发瞬间打爆上游频率风控（如 Gulu 私有加密接口）
    const minIntervalMs = api === 'csp_Gulu' ? 1200 : api.startsWith('csp_Bili') ? 40 : 250;
    const runTask = async (): Promise<string> => {
      const wait = minIntervalMs - (Date.now() - (this.apiLastAt.get(api) ?? 0));
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      const pool = await this.poolFor(site, interactive);
      try {
        return await pool.call(api, method, args, stringifyExt(site.ext), timeoutMs);
      } finally {
        this.apiLastAt.set(api, Date.now());
      }
    };
    const prevTail = this.apiTails.get(api) ?? Promise.resolve();
    const runPromise = prevTail.then(runTask, runTask);
    this.apiTails.set(api, runPromise.then(() => undefined, () => undefined));

    const started = Date.now();
    const raw = await runPromise;
    logger.info('spider', `${site.key}.${method} ${Date.now() - started}ms`);
    const text = String(raw ?? '').trim();
    if (!text) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`${api}.${method} 返回的不是 JSON：${text.slice(0, 80).replace(/\s+/g, ' ')}`);
    }
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, any>) : {};
  }

  private normalizeList(list: unknown, site: Site): VideoItem[] {
    if (!Array.isArray(list)) return [];
    const seen = new Set<string>();
    const out: VideoItem[] = [];
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue;
      const item = cms.normalizeVideo(raw as Record<string, unknown>, { key: site.key, name: site.name });
      if (!item) continue;
      const dedupe = `${item.vod_id}\u0001${item.vod_name}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      out.push(item);
    }
    return out;
  }

  // ------------------------------------------------------------ home

  async home(siteKey: string): Promise<HomeResult> {
    const cached = this.homeCache.get(siteKey);
    if (cached && Date.now() - cached.at < HOME_TTL) return cached.data;
    const site = this.site(siteKey);
    this.requireSupported(site);
    let result: HomeResult;
    if (site.support.kind === 'cms') {
      const r = await cms.cmsHome(site.api, { headers: this.headersFor(site, site.api), timeoutMs: 15000 });
      result = {
        categories: r.classes,
        filters: {},
        list: this.normalizeList(r.list, site),
      };
    } else {
      const data = await this.callSpider(site, 'homeContent', [true], site.timeout ? site.timeout * 1000 : 25000);
      let categories = cms.normalizeCategories(data.class);
      // 豆瓣的「猜你喜欢」分类接口固定返回空列表（内容已在首页 list 里返回），隐藏这个空分类避免误导。
      if (site.support.resolvedApi === 'csp_Douban') {
        categories = categories.filter((c) => c.type_id !== 'guess_you_like');
      }
      result = {
        categories,
        filters: cms.normalizeFilters(data.filters),
        list: this.normalizeList(data.list, site),
      };
    }
    this.homeCache.set(siteKey, { at: Date.now(), data: result });
    return result;
  }

  async category(siteKey: string, tid: string, page = 1, filters: Record<string, string> = {}): Promise<CategoryResult> {
    const site = this.site(siteKey);
    this.requireSupported(site);
    if (site.support.kind === 'cms') {
      const r = await cms.cmsCategory(site.api, tid, page, filters, { headers: this.headersFor(site, site.api) });
      return {
        page: r.page || page,
        pageCount: Math.min(999, r.pageCount || 1),
        total: r.total,
        list: this.normalizeList(r.list, site),
      };
    }
    const cleanFilters: Record<string, string> = {};
    for (const [k, v] of Object.entries(filters ?? {})) if (v != null) cleanFilters[k] = String(v);
    // TVBox 客户端会把每个筛选项的当前值（默认第一个选项）一起传给爬虫；
    // 标准 Bili 爬虫在 extend 缺少筛选键时会直接 NPE，这里按首页的 filters 定义补齐默认值。
    const merged: Record<string, string> = {};
    try {
      const home = this.homeCache.get(siteKey)?.data ?? (await this.home(siteKey));
      for (const group of home.filters[tid] ?? []) {
        const first = group.value[0];
        merged[group.key] = first ? String(first.v ?? '') : '';
      }
    } catch {
      // 首页取筛选定义失败时不阻塞分类调用，后续爬虫报错会更具体。
    }
    Object.assign(merged, cleanFilters);

    const catCacheKey = `${siteKey}|${tid}|${page}|${JSON.stringify(merged)}`;
    const catHit = this.categoryCache.get(catCacheKey);
    if (catHit && Date.now() - catHit.at < 3 * 60_000) return catHit.data;

    const isBili = site.support.resolvedApi === 'csp_Bili';
    const biliDirect = async (): Promise<CategoryResult> => {
      const keyword = merged.tid && merged.tid !== tid ? `${tid} ${merged.tid}`.trim() : tid;
      const r = await bili.biliSearch(
        { keyword, page, order: merged.order, duration: merged.duration },
        { siteKey: site.key, siteName: site.name },
      );
      return {
        page: r.page || page,
        pageCount: Math.max(1, Math.min(999, r.pages || 1)),
        total: r.numResults > 100000 ? 0 : r.numResults,
        list: r.items,
      };
    };

    // 标准 Bili 爬虫的搜索接口带随机 w_rid，容易被 B 站风控（data.result 为空 → NPE），
    // 这里对 B 站失败/空结果时自动走同接口的直连实现，保证分类页可用。
    // 普通爬虫分类也允许重试一次：上游偶发慢响应触发超时后宿主已重启，第二次走新连接成功率更高。
    let data: Record<string, any> | null = null;
    let spiderError: Error | null = null;
    const attempts = isBili ? 2 : 1;
    for (let i = 0; i < attempts; i++) {
      try {
        data = await this.callSpider(site, 'categoryContent', [tid, String(page), true, merged], site.timeout ? site.timeout * 1000 : 25000);
        if (Array.isArray(data.list) && data.list.length > 0) break;
        spiderError = new Error('分类接口返回空列表');
      } catch (e) {
        spiderError = e as Error;
        data = null;
      }
      if (i + 1 < attempts) await new Promise((r) => setTimeout(r, 400));
    }
    if (isBili && (!data || !Array.isArray(data.list) || data.list.length === 0)) {
      try {
        const direct = await biliDirect();
        if (direct.list.length > 0) {
          logger.info('bili', `${site.key}/${tid} 分类直连回退成功：${direct.list.length} 条，第 ${direct.page}/${direct.pageCount} 页`);
          return direct;
        }
      } catch (e) {
        logger.warn('bili', `${site.key}/${tid} 分类直连回退失败：${(e as Error).message}`);
      }
      if (!data) throw spiderError ?? new Error('分类请求失败');
    }
    if (!data) throw spiderError ?? new Error('分类请求失败');
    const list = this.normalizeList(data.list, site);
    const rawPageCount = data.pagecount ?? data.pageCount;
    let pageCount = rawPageCount != null && Number(rawPageCount) > 0 ? Number(rawPageCount) : list.length > 0 ? page + 1 : page;
    // 豆瓣等爬虫用 Integer.MAX_VALUE 表示“还有下一页”，限制上限避免出现天文数字页码。
    if (pageCount > 999) pageCount = 999;
    const totalRaw = Number(data.total ?? 0) || 0;
    const result: CategoryResult = {
      page: Number(data.page ?? page) || page,
      pageCount: Math.max(1, pageCount),
      total: totalRaw > 100000 ? 0 : totalRaw,
      list,
    };
    if (list.length > 0) this.categoryCache.set(catCacheKey, { at: Date.now(), data: result });
    return result;
  }

  // ------------------------------------------------------------ detail

  async detail(siteKey: string, vodId: string): Promise<VideoDetail> {
    const id = String(vodId);
    const cacheKey = `${siteKey}\u0001${id}`;
    const cached = this.detailCache.get(cacheKey);
    if (cached && Date.now() - cached.at < DETAIL_TTL) return cached.data;
    const site = this.site(siteKey);
    this.requireSupported(site);
    if (site.support.browseOnly) {
      throw new Error(
        `「${site.name}」仅提供片单浏览：标准 ${cmsClassLabel(site)} 爬虫没有详情与播放入口。请用顶部搜索，在 B 站站点中查找同名视频。`,
      );
    }
    let detail: VideoDetail;
    if (site.support.kind === 'cms') {
      const d = await cms.cmsDetail(site.api, id, { headers: this.headersFor(site, site.api) });
      detail = { ...d, sourceKey: site.key, sourceName: site.name };
    } else {
      // 部分站点（如 Gulu）并发拉取后偶发返回空 list：重试一次；并兼容未包 list 的裸详情对象返回
      let raw: Record<string, unknown> | null = null;
      let lastErr: Error | null = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const data = await this.callSpider(site, 'detailContent', [[id]], 25000, true);
          const fromList = Array.isArray(data.list) ? data.list[0] : null;
          const candidate = fromList ?? (data.vod_id || data.vod_play_url || data.vod_play_from ? data : null);
          if (candidate && typeof candidate === 'object') {
            raw = candidate as Record<string, unknown>;
            break;
          }
          lastErr = new Error('详情接口没有返回内容');
        } catch (e) {
          lastErr = e as Error;
        }
        if (attempt === 0) await new Promise((r) => setTimeout(r, 600));
      }
      if (!raw) throw lastErr ?? new Error('详情接口没有返回内容');
      const o = raw;
      const base = cms.normalizeVideo({ ...o, vod_id: o.vod_id || id }, { key: site.key, name: site.name });
      if (!base) throw new Error('详情数据缺少标题');
      const routes = cms.parsePlayRoutes(o.vod_play_from ?? o.play_from ?? '', o.vod_play_url ?? o.play_url ?? '', o.vod_play_note ?? o.play_note);
      detail = { ...base, routes };
    }
    this.detailCache.set(cacheKey, { at: Date.now(), data: detail });
    return detail;
  }

  // ------------------------------------------------------------ search

  private async searchSite(site: Site, keyword: string): Promise<VideoItem[]> {
    if (site.support.kind === 'cms') {
      const items = await cms.cmsSearch(site.api, keyword, { headers: this.headersFor(site, site.api), timeoutMs: 15000 });
      return this.normalizeList(items, site).slice(0, 30);
    }
    if (site.support.resolvedApi === 'csp_Bili') {
      try {
        const r = await bili.biliSearch({ keyword, page: 1 }, { siteKey: site.key, siteName: site.name });
        return r.items.slice(0, 30);
      } catch (e) {
        logger.warn('bili', `${site.key} 直连搜索失败，回退爬虫：${(e as Error).message}`);
      }
    }
    const data = await this.callSpider(site, 'searchContent', [keyword, false], 22000);
    return this.normalizeList(data.list, site).slice(0, 30);
  }

  /** 搜索期间提前拉起交互专用 JVM，用户点进详情时无需再等新进程冷启动。 */
  private warmInteractivePools(sites: Site[]): void {
    try {
      if (sites.some((s) => s.support.kind !== 'cms' && s.support.jar === 'wex4k')) {
        getWex4kInteractivePool().warmup();
      }
      if (sites.some((s) => s.support.kind !== 'cms' && s.support.jar !== 'wex4k' && s.support.jar !== 'custom')) {
        getStdInteractivePool().warmup();
      }
    } catch (e) {
      logger.warn('pool', `预热交互爬虫宿主失败：${(e as Error).message}`);
    }
  }

  async search(
    keyword: string,
    siteKeys?: string[],
    hooks?: { onProgress?: (partial: SearchResult, completedSites: number, totalSites: number) => void },
  ): Promise<SearchResult> {
    const kw = String(keyword ?? '').trim();
    const started = Date.now();
    if (!kw) return { groups: [], errors: [], elapsedMs: 0 };
    const explicit = Array.isArray(siteKeys) && siteKeys.length > 0;
    const sites = this.summary.sites.filter(
      (s) =>
        s.enabled !== false &&
        s.support.supported &&
        !s.support.browseOnly &&
        (explicit
          ? siteKeys!.includes(s.key)
          : s.support.resolvedApi === 'csp_Bili' || s.searchable === 1 || s.quickSearch === 1),
    );
    const outcomes: Array<{ site: Site; items: VideoItem[] }> = [];
    const errors: SearchResult['errors'] = [];
    if (!sites.length) {
      const msg =
        this.summary.sources && this.summary.sources.length > 0
          ? '当前未选择影视站点，或所选站点不支持搜索。请在「设置与源」中切换到一个支持搜索的站点'
          : '尚未添加可用的影视源，请先在「设置与源」添加订阅地址';
      return { groups: [], errors: [{ siteKey: '', siteName: '', message: msg }], elapsedMs: Date.now() - started };
    }

    // 进度快照节流，避免几十个站点陆续返回时频繁全量重排与 IPC 推送。
    let lastEmitAt = 0;
    let pendingEmit: ReturnType<typeof setTimeout> | null = null;
    let completed = 0;
    const emitProgress = (force: boolean): void => {
      if (!hooks?.onProgress) return;
      const flush = (): void => {
        pendingEmit = null;
        lastEmitAt = Date.now();
        hooks.onProgress?.(
          { groups: buildSearchGroups(outcomes, kw), errors: [...errors], elapsedMs: Date.now() - started },
          completed,
          sites.length,
        );
      };
      if (force) {
        if (pendingEmit) clearTimeout(pendingEmit);
        flush();
        return;
      }
      const wait = Math.max(0, 120 - (Date.now() - lastEmitAt));
      if (pendingEmit) {
        if (wait === 0) {
          clearTimeout(pendingEmit);
          flush();
        }
        return;
      }
      if (wait === 0) flush();
      else pendingEmit = setTimeout(flush, wait);
    };

    this.warmInteractivePools(sites);

    // TVBox 风格单选站点：summary 中最多只有一个 enabled 站点；同爬虫类仍有限速队列，池层也有宿主繁忙超时。
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < sites.length) {
        const site = sites[cursor++];
        const perSiteTimeout = site.support.jar === 'wex4k' ? 24000 : site.support.kind === 'cms' ? 16000 : 20000;
        try {
          const items = await withTimeout(this.searchSite(site, kw), perSiteTimeout, `${site.name} 搜索`);
          outcomes.push({ site, items });
        } catch (e) {
          const message = (e as Error).message || String(e);
          errors.push({ siteKey: site.key, siteName: site.name, message });
          logger.warn('search', `${site.key} 搜索失败：${message}`);
        } finally {
          completed++;
          emitProgress(false);
        }
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(8, sites.length) }, () => worker()));
    } finally {
      if (pendingEmit) clearTimeout(pendingEmit);
    }

    const groups = buildSearchGroups(outcomes, kw);
    emitProgress(true);
    return { groups, errors, elapsedMs: Date.now() - started };
  }

  // ------------------------------------------------------------ play

  private async tryParses(videoUrl: string, baseHeaders: Record<string, string>): Promise<ResolvedPlay | null> {
    const parses = this.summary.parses.filter((p) => /^https?:\/\//i.test(p.url || '')).slice(0, 6);
    if (!parses.length) return null;
    // 并行竞速请求解析接口：谁先返回有效直链就用谁（避免串行 9s×N 长时间卡住）
    const tasks = parses.map(async (p) => {
      const target = p.url + encodeURIComponent(videoUrl);
      try {
        const res = await fetchText(target, { timeoutMs: 8500, headers: { 'User-Agent': DEFAULT_UA } });
        const out = extractParseUrl(res.text);
        if (!out) throw new Error('未提取到直链');
        return { url: out.url, headers: { ...baseHeaders, ...(out.headers ?? {}) }, parse: 1, parseName: p.name } as ResolvedPlay;
      } catch (e) {
        logger.warn('parse', `${p.name} 解析失败：${(e as Error).message}`);
        throw e;
      }
    });
    try {
      const winner = await Promise.any(tasks);
      logger.info('parse', `${winner.parseName} 解析成功`);
      return winner;
    } catch {
      return null;
    }
  }

  async resolvePlay(req: PlayRequest): Promise<ResolvedPlay> {
    const site = this.site(req.siteKey);
    this.requireSupported(site);
    let url = '';
    let headers: Record<string, string> = {};
    let parse = 0;
    let spiderMsg = '';
    let danmaku: string | undefined;
    let subtitle: string | undefined;

    if (site.support.kind === 'cms') {
      url = req.episodeUrl;
    } else {
      const timeout = site.support.jar === 'wex4k' ? 45000 : 25000;
      const data = await this.callSpider(site, 'playerContent', [req.flag, req.episodeUrl, []], timeout, true);
      parse = Number(data.parse ?? 0) || 0;
      spiderMsg = data.msg ? String(data.msg) : '';
      url = pickPlayUrl(data.url) || pickPlayUrl(data.playUrl);
      headers = parseHeader(data.header);
      danmaku = data.danmaku ? String(data.danmaku) : undefined;
      subtitle = typeof data.subtitle === 'string' ? data.subtitle : undefined;
    }

    if (url && isLocalProxyUrl(url)) {
      const q = looseQuery(url);
      if (q.do === 'bili') {
        const solved = await resolveBiliProxy(url);
        if (solved) {
          url = solved.url;
          headers = { ...headers, ...solved.headers };
          parse = 0;
        } else {
          throw new Error('B 站视频地址解析失败（接口未返回可播放流）');
        }
      } else {
        // 其余本地代理（网盘等 do=quark/pan/...）：改写到 PC 本地代理桥，由爬虫 proxy() 方法流式分发
        if (!this.proxyBridge) throw new Error(`该站点使用本地代理（do=${q.do || '?'}），本地代理桥未就绪`);
        const bridged = this.proxyBridge.rewrite(site.key, url);
        logger.info('proxy', `本地代理桥接管 do=${q.do || '?'} site=${site.key}`);
        return { url: bridged, headers, parse: 0, danmaku, subtitle };
      }
    }

    const needsParse = parse === 1 || (url !== '' && !/^https?:\/\//i.test(url) && !/^[a-z]+:\/\//i.test(url));
    if (url && needsParse) {
      const parsed = await this.tryParses(url, headers);
      if (parsed) return { ...parsed, danmaku, subtitle };
    }
    if (!url) {
      if (spiderMsg) throw new Error(spiderMsg);
      if (parse === 2) throw new Error('该站点需要内置网页播放器（playerType=2），当前版本暂不支持');
      throw new Error('爬虫没有返回可播放地址');
    }
    return { url, headers, parse, danmaku, subtitle };
  }
}
