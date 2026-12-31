import { XMLParser } from 'fast-xml-parser';
import type { Category, Episode, FilterGroup, PlayRoute, VideoDetail, VideoItem } from '../shared/types';
import { fetchText, unescapeHtml, uniqueBy } from './http';

/**
 * CMS（MacCMS v10 JSON / XML）适配层。
 * TVBox 配置里 type=0/1/4 且 api 是 http(s) 地址的站点走这里，不经过 JVM 爬虫。
 */

export interface CmsListResult {
  classes: Category[];
  list: VideoItem[];
  page: number;
  pageCount: number;
  total: number;
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  parseTagValue: false,
  trimValues: true,
  isArray: (name) => ['video', 'ty', 'dd', 'class'].includes(name),
});

function txt(value: unknown): string {
  if (value == null) return '';
  if (Array.isArray(value)) return txt(value[0]);
  if (typeof value === 'object') {
    const o = value as Record<string, unknown>;
    return txt(o['#text'] ?? o['__cdata'] ?? '');
  }
  return String(value).trim();
}

function int(value: unknown, fallback = 0): number {
  const n = parseInt(txt(value), 10);
  return Number.isFinite(n) ? n : fallback;
}

function firstStr(...values: unknown[]): string {
  for (const v of values) {
    const s = txt(v);
    if (s) return s;
  }
  return '';
}

/**
 * TVBox 的图片地址常带 `@Referer=...@User-Agent=...` 形式的请求头约定（例如豆瓣爬虫），
 * 直接当 <img src> 会返回 418/403。这里只保留干净的图片 URL，请求头由主进程的图片请求拦截补齐。
 */
export function cleanPicUrl(raw: string): string {
  const s = raw.trim();
  if (!s) return '';
  const cut = s.search(/@(?:Referer|User-Agent|Cookie|Origin|Range)=/i);
  return (cut > 0 ? s.slice(0, cut) : s).trim();
}

export function normalizeVideo(raw: Record<string, unknown>, source?: { key: string; name: string }): VideoItem | null {
  const id = firstStr(raw.vod_id, raw.id, raw.vid, raw.ids);
  const name = unescapeHtml(firstStr(raw.vod_name, raw.name, raw.title, raw.video_name));
  if (!id || !name) return null;
  const item: VideoItem = {
    vod_id: id,
    vod_name: name,
    vod_pic: cleanPicUrl(firstStr(raw.vod_pic, raw.pic, raw.cover, raw.img, raw.poster)) || undefined,
    vod_remarks: unescapeHtml(firstStr(raw.vod_remarks, raw.note, raw.remarks, raw.state, raw.episode)) || undefined,
    vod_year: firstStr(raw.vod_year, raw.year) || undefined,
    vod_actor: firstStr(raw.vod_actor, raw.actor) || undefined,
    vod_director: firstStr(raw.vod_director, raw.director) || undefined,
    vod_area: firstStr(raw.vod_area, raw.area) || undefined,
    vod_lang: firstStr(raw.vod_lang, raw.lang) || undefined,
    vod_content: unescapeHtml(firstStr(raw.vod_content, raw.des, raw.description, raw.content)) || undefined,
    type_name: firstStr(raw.type_name, raw.type, raw.typeName) || undefined,
    vod_time: firstStr(raw.vod_time, raw.time, raw.last) || undefined,
  };
  if (source) {
    item.sourceKey = source.key;
    item.sourceName = source.name;
  }
  return item;
}

/** 解析 TVBox 的 `线路$$$线路` + `剧集#剧集` 播放串。 */
export function parsePlayRoutes(from: unknown, url: unknown, note?: unknown): PlayRoute[] {
  const flags = String(from ?? '').split('$$$');
  const groups = String(url ?? '').split('$$$');
  const notes = String(note ?? '').split('$$$');
  const routes: PlayRoute[] = [];
  groups.forEach((group, gi) => {
    const episodes: Episode[] = [];
    for (const rawSeg of group.split('#')) {
      const seg = rawSeg.trim();
      if (!seg) continue;
      const idx = seg.indexOf('$');
      let name: string;
      let link: string;
      if (idx > 0) {
        name = seg.slice(0, idx).trim();
        link = seg.slice(idx + 1).trim();
      } else {
        name = `第${episodes.length + 1}集`;
        link = seg;
      }
      if (!link) continue;
      episodes.push({ name: name || `第${episodes.length + 1}集`, url: link });
    }
    if (!episodes.length) return;
    const route: PlayRoute = {
      name: (flags[gi] || `线路${gi + 1}`).trim() || `线路${gi + 1}`,
      episodes,
    };
    const n = (notes[gi] || '').trim();
    if (n) route.note = n;
    routes.push(route);
  });
  return routes;
}

export function normalizeFilters(input: unknown): Record<string, FilterGroup[]> {
  const out: Record<string, FilterGroup[]> = {};
  if (!input || typeof input !== 'object') return out;
  for (const [tid, groupsRaw] of Object.entries(input as Record<string, unknown>)) {
    if (!Array.isArray(groupsRaw)) continue;
    const groups: FilterGroup[] = [];
    groupsRaw.forEach((g, gi) => {
      if (!g || typeof g !== 'object') return;
      const o = g as Record<string, unknown>;
      const name = txt(o.name) || txt(o.key) || `筛选项${gi + 1}`;
      const key = txt(o.key) || name;
      const valueRaw = Array.isArray(o.value) ? o.value : [];
      const value = valueRaw
        .map((v) => {
          if (v && typeof v === 'object') {
            const vo = v as Record<string, unknown>;
            return { n: txt(vo.n ?? vo.name ?? vo.v), v: txt(vo.v ?? vo.value) };
          }
          return { n: String(v), v: String(v) };
        })
        .filter((v) => v.n !== '' || v.v !== '');
      if (value.length) groups.push({ key, name, value });
    });
    if (groups.length) out[String(tid)] = groups;
  }
  return out;
}

export function normalizeCategories(input: unknown): Category[] {
  if (!Array.isArray(input)) return [];
  const cats: Category[] = [];
  for (const c of input) {
    if (!c || typeof c !== 'object') continue;
    const o = c as Record<string, unknown>;
    const id = firstStr(o.type_id, o.typeId, o.id);
    const name = firstStr(o.type_name, o.typeName, o.name);
    if (!id || !name) continue;
    cats.push({ type_id: id, type_name: name });
  }
  return uniqueBy(cats, (c) => c.type_id);
}

// ---------------------------------------------------------------- XML

export function parseCmsXml(text: string): CmsListResult {
  const cleaned = text.replace(/^\uFEFF/, '').trim();
  if (!cleaned.startsWith('<')) throw new Error('CMS 返回的不是 XML');
  let doc: Record<string, any>;
  try {
    doc = xmlParser.parse(cleaned) as Record<string, any>;
  } catch (e) {
    throw new Error(`CMS XML 解析失败：${(e as Error).message}`);
  }
  const rss = doc.rss ?? doc;
  const listNode = rss.list ?? {};
  const videos: unknown[] = Array.isArray(listNode.video) ? listNode.video : listNode.video ? [listNode.video] : [];
  // isArray 里包含 class，所以单个 <class> 也会被解析成数组；多 <class> 节点时逐个合并。
  const classNodes: Array<Record<string, unknown>> = Array.isArray(rss.class)
    ? (rss.class as Array<Record<string, unknown>>)
    : rss.class
      ? [rss.class as Record<string, unknown>]
      : [];
  const categories: unknown[] = classNodes.flatMap((c) => (Array.isArray(c?.ty) ? c.ty : c?.ty ? [c.ty] : []));

  const list: VideoItem[] = [];
  for (const v of videos) {
    if (!v || typeof v !== 'object') continue;
    const o = v as Record<string, unknown>;
    const dl = o.dl as Record<string, unknown> | undefined;
    const dds = Array.isArray(dl?.dd) ? (dl!.dd as Array<Record<string, unknown>>) : dl?.dd ? [dl.dd as Record<string, unknown>] : [];
    const from = dds.map((d) => txt(d['@_flag'])).filter(Boolean).join('$$$');
    const urls = dds.map((d) => txt(d)).filter(Boolean).join('$$$');
    const item = normalizeVideo(
      {
        ...o,
        vod_id: firstStr(o.id, o.vod_id),
        vod_name: firstStr(o.name, o.vod_name),
        vod_pic: firstStr(o.pic, o.vod_pic),
        vod_remarks: firstStr(o.note, o.vod_remarks),
        vod_content: firstStr(o.des, o.vod_content),
        vod_play_from: from,
        vod_play_url: urls,
      },
      undefined,
    );
    if (item) {
      (item as VideoItem & { _from?: string; _url?: string })._from = from;
      (item as VideoItem & { _from?: string; _url?: string })._url = urls;
      list.push(item);
    }
  }

  const classes: Category[] = [];
  for (const c of categories) {
    if (c && typeof c === 'object') {
      const o = c as Record<string, unknown>;
      const id = firstStr(o['@_id'], o.id);
      const name = firstStr(o, o.name);
      if (id && name) classes.push({ type_id: id, type_name: name });
    }
  }

  return {
    classes: uniqueBy(classes, (c) => c.type_id),
    list,
    page: int(listNode['@_page'], 1) || 1,
    pageCount: int(listNode['@_pagecount'], 1) || 1,
    total: int(listNode['@_recordcount'], list.length),
  };
}

// ---------------------------------------------------------------- JSON

export function parseCmsJson(data: unknown): CmsListResult {
  if (!data || typeof data !== 'object') throw new Error('CMS 返回的 JSON 结构无法识别');
  const root = data as Record<string, unknown>;
  const rawClasses = Array.isArray(root.class) ? root.class : [];
  const classes: Category[] = [];
  for (const c of rawClasses) {
    if (!c || typeof c !== 'object') continue;
    const o = c as Record<string, unknown>;
    const id = firstStr(o.type_id, o.typeId, o.id);
    const name = firstStr(o.type_name, o.typeName, o.name);
    if (id && name) classes.push({ type_id: id, type_name: name });
  }
  const rawList = Array.isArray(root.list) ? root.list : [];
  const list: VideoItem[] = [];
  for (const v of rawList) {
    if (!v || typeof v !== 'object') continue;
    const o = v as Record<string, unknown>;
    const item = normalizeVideo(o);
    if (item) {
      const ext = item as VideoItem & { _from?: string; _url?: string };
      ext._from = firstStr(o.vod_play_from, o.play_from);
      ext._url = firstStr(o.vod_play_url, o.play_url);
      list.push(item);
    }
  }
  const page = int(root.page, 1) || 1;
  const pageCount = int(root.pagecount, 1) || 1;
  return {
    classes: uniqueBy(classes, (c) => c.type_id),
    list,
    page,
    pageCount,
    total: int(root.total, list.length),
  };
}

// ---------------------------------------------------------------- HTTP

function cmsUrl(api: string, params: Record<string, string>): string {
  const base = api.trim();
  const query = Object.entries(params)
    .filter(([, v]) => v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
  if (!query) return base;
  return base + (base.includes('?') ? '&' : '?') + query;
}

interface CmsOpts {
  headers?: Record<string, string>;
  timeoutMs?: number;
}

function looksXml(text: string): boolean {
  return text.trimStart().startsWith('<');
}

export function cleanXmlPlayFields(item: VideoItem): VideoDetail {
  const raw = item as VideoItem & { _from?: string; _url?: string };
  return { ...item, routes: parsePlayRoutes(raw._from ?? '', raw._url ?? '') };
}

export async function cmsHome(api: string, opts: CmsOpts = {}): Promise<CmsListResult> {
  const url = cmsUrl(api, { ac: 'videolist', pg: '1' });
  const res = await fetchText(url, { timeoutMs: opts.timeoutMs ?? 15000, headers: opts.headers });
  if (looksXml(res.text)) return parseCmsXml(res.text);
  let data: unknown;
  try {
    data = JSON.parse(res.text.trim());
  } catch {
    throw new Error(`CMS 首页响应无法解析（${res.text.slice(0, 60).replace(/\s+/g, ' ')}）`);
  }
  return parseCmsJson(data);
}

export async function cmsCategory(
  api: string,
  tid: string,
  page: number,
  filters: Record<string, string> = {},
  opts: CmsOpts = {},
): Promise<CmsListResult> {
  const params: Record<string, string> = { ac: 'videolist', t: tid, pg: String(page) };
  for (const [k, v] of Object.entries(filters)) {
    if (k && v !== '' && v != null) params[k] = String(v);
  }
  const res = await fetchText(cmsUrl(api, params), { timeoutMs: opts.timeoutMs ?? 15000, headers: opts.headers });
  if (looksXml(res.text)) return parseCmsXml(res.text);
  try {
    return parseCmsJson(JSON.parse(res.text.trim()));
  } catch (e) {
    throw new Error(`CMS 分类响应无法解析：${(e as Error).message}`);
  }
}

export async function cmsDetail(api: string, id: string, opts: CmsOpts = {}): Promise<VideoDetail> {
  // MacCMS v10 的 detail 接口；老版本 CMS 用 videolist&ids=，失败再退回。
  let lastError: Error | null = null;
  for (const ac of ['detail', 'videolist']) {
    try {
      const res = await fetchText(cmsUrl(api, { ac, ids: id }), {
        timeoutMs: opts.timeoutMs ?? 15000,
        headers: opts.headers,
      });
      const parsed = looksXml(res.text) ? parseCmsXml(res.text) : parseCmsJson(JSON.parse(res.text.trim()));
      const item = parsed.list[0];
      if (item) return cleanXmlPlayFields(item);
    } catch (e) {
      lastError = e as Error;
    }
  }
  throw lastError ?? new Error('CMS 详情为空');
}

export async function cmsSearch(api: string, keyword: string, opts: CmsOpts = {}): Promise<VideoItem[]> {
  const res = await fetchText(cmsUrl(api, { ac: 'videolist', wd: keyword, pg: '1' }), {
    timeoutMs: opts.timeoutMs ?? 15000,
    headers: opts.headers,
  });
  const parsed = looksXml(res.text) ? parseCmsXml(res.text) : parseCmsJson(JSON.parse(res.text.trim()));
  return parsed.list;
}
