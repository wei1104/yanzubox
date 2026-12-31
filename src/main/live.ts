import type { LiveChannel, LiveEntry, LiveListResult } from '../shared/types';
import { fetchText } from './http';

/**
 * 直播源解析：M3U（#EXTM3U）与 TVBox 常见的 TXT 频道表。
 * 解析逻辑是纯函数，方便单测；网络抓取与缓存由 loadLive 负责。
 */

export interface ParsedLive {
  channels: LiveChannel[];
  groups: string[];
}

function isStreamUrl(value: string): boolean {
  const s = value.trim();
  return /^(https?|rtmp|rtsp|rtp|udp|igmpproxy|rtp2httpd|mitv):\/\//i.test(s);
}

function parseAttrs(line: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z0-9_-]+)\s*=\s*"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) attrs[m[1].toLowerCase()] = m[2];
  return attrs;
}

function titleAfterAttrComma(line: string): string {
  // #EXTINF 的属性值可能带逗号，标题是引号之外最后一个逗号之后的内容。
  let inQuote = false;
  let lastComma = -1;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inQuote = !inQuote;
    else if (ch === ',' && !inQuote) lastComma = i;
  }
  return lastComma >= 0 ? line.slice(lastComma + 1).trim() : '';
}

interface Draft {
  name: string;
  group: string;
  url: string;
  logo?: string;
  ua?: string;
}

export function parseM3u(text: string): Draft[] {
  const drafts: Draft[] = [];
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  let pending: Omit<Draft, 'url'> | null = null;
  let nextGroup = '';
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTM3U')) continue;
    if (line.startsWith('#EXTINF')) {
      const attrs = parseAttrs(line);
      const title = titleAfterAttrComma(line);
      const name = (title || attrs['tvg-name'] || attrs['tvg-id'] || '').trim();
      const group = (attrs['group-title'] || nextGroup || '未分组').trim() || '未分组';
      nextGroup = '';
      pending = {
        name: name || '未命名频道',
        group,
        logo: attrs['tvg-logo'] || undefined,
        ua: attrs['http-user-agent'] || undefined,
      };
      continue;
    }
    if (line.startsWith('#EXTGRP:')) {
      nextGroup = line.slice('#EXTGRP:'.length).trim() || nextGroup;
      if (pending) pending.group = nextGroup;
      continue;
    }
    if (line.startsWith('#')) continue;
    if (pending && isStreamUrl(line)) {
      drafts.push({ ...pending, url: line.split('|')[0].trim() });
    }
    pending = null;
  }
  return drafts;
}

export function parseTxt(text: string): Draft[] {
  const drafts: Draft[] = [];
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  let group = '未分组';
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const comma = line.indexOf(',');
    if (comma <= 0) continue;
    const left = line.slice(0, comma).trim();
    const right = line.slice(comma + 1).trim();
    if (/^#?genre#?$/i.test(right)) {
      group = left || group;
      continue;
    }
    const name = left;
    const urls = right
      .split('#')
      .map((s) => s.trim())
      .filter(isStreamUrl);
    for (const url of urls) drafts.push({ name: name || '未命名频道', group, url });
  }
  return drafts;
}

/** 一些 JSON 直播源：`[{group, channels:[{name, urls:[...]}]}]` 或 `{groups:[...]}`。 */
export function parseJsonLive(data: unknown): Draft[] {
  const drafts: Draft[] = [];
  const roots = Array.isArray(data) ? data : (data as Record<string, unknown>)?.groups ?? (data as Record<string, unknown>)?.list;
  if (!Array.isArray(roots)) return drafts;
  for (const g of roots) {
    if (!g || typeof g !== 'object') continue;
    const go = g as Record<string, unknown>;
    const group = String(go.group ?? go.name ?? go.title ?? '未分组').trim() || '未分组';
    const chans = Array.isArray(go.channels) ? go.channels : [];
    for (const c of chans) {
      if (!c || typeof c !== 'object') continue;
      const co = c as Record<string, unknown>;
      const name = String(co.name ?? co.title ?? '').trim();
      const urlsRaw = co.urls ?? co.url ?? co.lives ?? [];
      const urls = (Array.isArray(urlsRaw) ? urlsRaw : [urlsRaw])
        .map((u) => (typeof u === 'string' ? u : String((u as Record<string, unknown>)?.url ?? '')))
        .map((u) => u.trim())
        .filter((u) => isStreamUrl(u));
      for (const url of urls) drafts.push({ name: name || '未命名频道', group, url });
    }
  }
  return drafts;
}

export function parseLiveText(text: string): ParsedLive {
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  let drafts: Draft[];
  if (/^#EXTM3U/i.test(trimmed)) drafts = parseM3u(trimmed);
  else if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      drafts = parseJsonLive(JSON.parse(trimmed));
    } catch {
      drafts = parseTxt(trimmed);
    }
  } else drafts = parseTxt(trimmed);

  // 同名同分组聚合为频道，URL 按出现顺序去重，最多保留 12 条线路。
  const map = new Map<string, LiveChannel>();
  const groups: string[] = [];
  const groupSeen = new Set<string>();
  for (const d of drafts) {
    const key = `${d.group}\u0001${d.name}`;
    let ch = map.get(key);
    if (!ch) {
      ch = {
        id: `ch${map.size}`,
        name: d.name,
        group: d.group,
        logo: d.logo,
        urls: [],
        sourceIndex: 0,
        sourceName: '',
      };
      map.set(key, ch);
    }
    if (!ch.logo && d.logo) ch.logo = d.logo;
    if (!ch.ua && d.ua) ch.ua = d.ua;
    if (!ch.urls.includes(d.url) && ch.urls.length < 12) ch.urls.push(d.url);
    if (!groupSeen.has(d.group)) {
      groupSeen.add(d.group);
      groups.push(d.group);
    }
  }
  return { channels: [...map.values()], groups };
}

export interface LiveCacheLike {
  get: (index: number) => LiveListResult | null;
  set: (index: number, value: LiveListResult) => void;
}

export async function loadLive(
  entries: LiveEntry[],
  index: number,
  fetchOptions: { timeoutMs?: number } = {},
  cache?: LiveCacheLike,
  force = false,
): Promise<LiveListResult> {
  const entry = entries[index];
  if (!entry) return { liveIndex: index, name: '直播', channels: [], groups: [], error: '直播源不存在' };
  if (!entry.url) {
    return { liveIndex: index, name: entry.name, channels: [], groups: [], error: '该直播源没有提供 url' };
  }
  const cached = cache?.get(index);
  // 缓存 30 分钟内的直播列表直接复用，避免每次切页都拉取大列表；force 时强制刷新。
  if (!force && cached && cached.fetchedAt && Date.now() - cached.fetchedAt < 30 * 60_000 && !cached.error && cached.url === entry.url) {
    return cached;
  }

  try {
    const headers: Record<string, string> = {};
    if (entry.ua) headers['User-Agent'] = entry.ua;
    const res = await fetchText(entry.url, {
      headers,
      timeoutMs: fetchOptions.timeoutMs ?? 25000,
      userAgent: entry.ua || undefined,
    });
    const parsed = parseLiveText(res.text);
    const result: LiveListResult = {
      liveIndex: index,
      name: entry.name,
      url: entry.url,
      channels: parsed.channels.map((c) => ({ ...c, sourceIndex: index, sourceName: entry.name })),
      groups: parsed.groups,
      fetchedAt: Date.now(),
      epg: entry.epg,
    };
    cache?.set(index, result);
    if (!result.channels.length) result.error = '直播源内容为空或格式无法识别';
    return result;
  } catch (e) {
    const message = (e as Error).message;
    if (cached) return { ...cached, error: `刷新失败，使用缓存：${message}` };
    return { liveIndex: index, name: entry.name, channels: [], groups: [], error: message, fetchedAt: Date.now() };
  }
}
