import { createHash } from 'node:crypto';
import { domainToUnicode } from 'node:url';
import { normalizeConfig } from './config';
import type {
  ConfigSummary,
  LiveEntry,
  ParseEntry,
  RawConfig,
  Site,
  SourceSubscription,
  SourceSummaryInfo,
} from '../shared/types';

/**
 * 纯函数多订阅源管理逻辑（不依赖 electron，方便单元测试）。
 * 网络请求、磁盘缓存与 IPC 分别在 index.ts / store.ts 中完成。
 */

export interface SourceRuntimeEntry {
  summary: ConfigSummary | null;
  error?: string;
  /** true 表示当前 summary 来自磁盘缓存而非本次在线拉取。 */
  cached?: boolean;
}

export interface BuildMergedOptions {
  /** 由调用方提供时间戳，便于测试确定性。 */
  now?: number;
}

export function normalizeSubUrl(input: string): string {
  let s = String(input ?? '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

export function validateSubUrl(input: string): string {
  const clean = normalizeSubUrl(input);
  if (!clean) throw new Error('影视源地址不能为空');
  let u: URL;
  try {
    u = new URL(clean);
  } catch {
    throw new Error(`不是合法的网址：${clean.slice(0, 80)}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error('影视源地址只支持 http:// 或 https://');
  }
  if (!u.hostname) throw new Error('影视源地址缺少域名');
  return clean;
}

export function subscriptionIdForUrl(url: string): string {
  return createHash('sha1').update(normalizeSubUrl(url)).digest('hex').slice(0, 12);
}

export function defaultSourceName(url: string): string {
  try {
    const u = new URL(url);
    const host = domainToUnicode(u.hostname) || u.hostname;
    return host.replace(/^www\./i, '');
  } catch {
    return '影视源';
  }
}

/**
 * 从单行/多行/带说明文字的输入里提取去重后的 http(s) URL（保持出现顺序）。
 * 混杂粘贴时只忽略非 URL 片段，只要提取到至少一个合法地址就不让整批失败。
 */
export function parseSourceUrlInput(input: string | string[]): string[] {
  const text = Array.isArray(input) ? input.join('\n') : String(input ?? '');
  const matches = text.match(/https?:\/\/[^\s"'<>，,；;]+/gi) ?? [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const rawMatch of matches) {
    const trimmed = normalizeSubUrl(rawMatch).replace(/[。；;）)】\],，]+$/, '');
    try {
      const valid = validateSubUrl(trimmed);
      if (!seen.has(valid)) {
        seen.add(valid);
        out.push(valid);
      }
    } catch {
      // 跳过明显无效的片段
    }
  }
  if (!out.length) throw new Error('未识别到有效的 http:// 或 https:// 影视源地址');
  return out;
}

/**
 * 解析 TVBox 订阅 JSON。除了标准 JSON，还兼容 GitHub 上常见的 `//`、`/* *\/` 注释和尾逗号。
 */
export function parseTvboxJson(text: string): RawConfig {
  const cleaned = String(text ?? '').replace(/^\uFEFF/, '').trim();
  if (!cleaned) throw new Error('订阅返回内容为空');

  const tryParse = (s: string): RawConfig | null => {
    try {
      const v = JSON.parse(s) as unknown;
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as RawConfig) : null;
    } catch {
      return null;
    }
  };

  let raw = tryParse(cleaned);
  if (!raw) {
    // 状态机剥离字符串字面量之外的注释，避免误删 https:// 中的 //
    let out = '';
    let i = 0;
    let inStr = false;
    let escaped = false;
    while (i < cleaned.length) {
      const ch = cleaned[i];
      const next = cleaned[i + 1];
      if (inStr) {
        out += ch;
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inStr = false;
        i++;
        continue;
      }
      if (ch === '"') {
        inStr = true;
        out += ch;
        i++;
        continue;
      }
      if (ch === '/' && next === '/') {
        while (i < cleaned.length && cleaned[i] !== '\n') i++;
        continue;
      }
      if (ch === '/' && next === '*') {
        i += 2;
        while (i < cleaned.length && !(cleaned[i] === '*' && cleaned[i + 1] === '/')) i++;
        i += 2;
        continue;
      }
      out += ch;
      i++;
    }
    const noTrailing = out.replace(/,\s*([}\]])/g, '$1');
    raw = tryParse(noTrailing);
  }

  if (!raw) throw new Error('订阅内容不是合法 JSON（前 80 字：' + cleaned.slice(0, 80).replace(/\s+/g, ' ') + '）');
  if (!Array.isArray(raw.sites) && !Array.isArray(raw.lives)) {
    throw new Error('订阅 JSON 中既没有 sites 也没有 lives 字段，不是有效的 TVBox 配置');
  }
  return raw;
}

export function toSummaryForRaw(raw: RawConfig, url: string, fetchedAt: number): ConfigSummary {
  return normalizeConfig(raw, url, fetchedAt);
}

/**
 * 合并多个订阅源为统一的 ConfigSummary。
 *
 * 关键性质：
 * 1. 同时读取启用和未启用订阅的已加载数据来分配 site.key，因此「开关某个源」不会改变任何站点 key，
 *    播放历史、收藏和正在浏览的页面不会因开关顺序变化而错位。
 * 2. 只有 `sub.enabled` 为 true 的订阅才会贡献可启用站点、直播源和解析接口；关闭源也不会触发网络请求。
 * 3. `site.uid = ${sub.id}::${localKey}` 作为启停开关的持久化身份，不受跨源同名 key 加后缀影响。
 */
export function buildMergedSummary(
  subs: SourceSubscription[],
  entries: ReadonlyMap<string, SourceRuntimeEntry>,
  disabledSiteUids: Iterable<string>,
  opts: BuildMergedOptions = {},
): ConfigSummary {
  const disabled = new Set(disabledSiteUids);
  const loaded: Array<{ sub: SourceSubscription; summary: ConfigSummary | null; entry?: SourceRuntimeEntry }> = subs.map(
    (sub) => {
      const entry = entries.get(sub.id);
      return { sub, summary: entry?.summary ?? null, entry };
    },
  );

  // 统计每个 localKey 出现次数：唯一时沿用原 key（兼容历史/收藏），重名时第一个保留原名，其余加来源后缀。
  const occurrences = new Map<string, number>();
  for (const item of loaded) {
    for (const s of item.summary?.sites ?? []) occurrences.set(s.key, (occurrences.get(s.key) ?? 0) + 1);
  }
  const assignedBase = new Set<string>();
  const globalKeys = new Set<string>();

  const allSites: Site[] = [];
  const lives: LiveEntry[] = [];
  const parses: ParseEntry[] = [];
  const headers: ConfigSummary['headers'] = [];
  const ads: string[] = [];
  const sourcesInfo: SourceSummaryInfo[] = [];

  for (const { sub, summary, entry } of loaded) {
    const localSites = summary?.sites ?? [];
    let subEnabledCount = 0;
    for (const s of localSites) {
      let key = s.key;
      if ((occurrences.get(s.key) ?? 0) > 1) {
        if (assignedBase.has(s.key)) {
          key = `${s.key}@${sub.id.slice(0, 6)}`;
          let n = 2;
          while (globalKeys.has(key)) key = `${s.key}@${sub.id.slice(0, 6)}-${n++}`;
        } else {
          assignedBase.add(s.key);
        }
      }
      globalKeys.add(key);
      const uid = `${sub.id}::${s.key}`;
      const enabled = Boolean(sub.enabled && !disabled.has(uid));
      if (enabled) subEnabledCount++;
      allSites.push({
        ...s,
        key,
        uid,
        sourceId: sub.id,
        sourceName: sub.name,
        enabled,
      });
    }

    sourcesInfo.push({
      id: sub.id,
      name: sub.name,
      url: sub.url,
      enabled: sub.enabled,
      fetchedAt: summary?.fetchedAt,
      cached: entry?.cached,
      error: entry?.error || summary?.error,
      stats: {
        total: localSites.length,
        supported: localSites.filter((s) => s.support.supported).length,
        enabled: subEnabledCount,
      },
      notice: summary?.notice,
    });

    if (!sub.enabled || !summary) continue;

    const liveSeen = new Set(lives.map((l) => l.url || l.name));
    for (const l of summary.lives) {
      const k = l.url || l.name;
      if (liveSeen.has(k)) continue;
      liveSeen.add(k);
      lives.push(l);
    }
    const parseSeen = new Set(parses.map((p) => `${p.name}|${p.url}`));
    for (const p of summary.parses) {
      const k = `${p.name}|${p.url}`;
      if (parseSeen.has(k)) continue;
      parseSeen.add(k);
      parses.push(p);
    }
    const hostSeen = new Set(headers.map((h) => h.host));
    for (const h of summary.headers) {
      if (hostSeen.has(h.host)) continue;
      hostSeen.add(h.host);
      headers.push(h);
    }
    for (const a of summary.ads) if (!ads.includes(a)) ads.push(a);
  }

  const enabledSubs = loaded.filter((x) => x.sub.enabled);
  const enabledSites = allSites.filter((s) => s.enabled);
  const supportedEnabled = enabledSites.filter((s) => s.support.supported);
  const firstWithWallpaper = enabledSubs.find((x) => x.summary?.wallpaper)?.summary?.wallpaper;
  const notices = enabledSubs
    .map((x) => ({ name: x.sub.name, notice: x.summary?.notice }))
    .filter((x): x is { name: string; notice: string } => Boolean(x.notice && x.notice.trim()))
    .slice(0, 3)
    .map((x) => (enabledSubs.filter((y) => y.summary?.notice?.trim()).length > 1 ? `【${x.name}】${x.notice}` : x.notice));
  const fetchedAts = enabledSubs.map((x) => x.summary?.fetchedAt ?? 0).filter((n) => n > 0);

  return {
    url: enabledSubs[0]?.sub.url ?? subs[0]?.url ?? '',
    fetchedAt: fetchedAts.length ? Math.max(...fetchedAts) : opts.now ?? Date.now(),
    spider: enabledSubs.find((x) => x.summary?.spider)?.summary?.spider,
    wallpaper: firstWithWallpaper,
    notice: notices.length ? notices.join('\n') : undefined,
    sites: allSites,
    lives,
    parses,
    ads,
    headers,
    sources: sourcesInfo,
    stats: {
      total: allSites.length,
      enabled: enabledSites.length,
      supported: supportedEnabled.length,
      mapped: supportedEnabled.filter((s) => s.support.mappedFrom).length,
      guardSkipped: enabledSites.filter((s) => s.support.kind === 'guard' && !s.support.supported).length,
    },
  };
}

/** 解析路径：默认源名或域名展示用。 */
export function makeSubscription(rawUrl: string, name?: string, now = Date.now()): SourceSubscription {
  const url = validateSubUrl(rawUrl);
  return {
    id: subscriptionIdForUrl(url),
    name: String(name ?? '').trim().slice(0, 40) || defaultSourceName(url),
    url,
    enabled: true,
    addedAt: now,
  };
}
