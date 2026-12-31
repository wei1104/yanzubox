import type { VideoItem } from '../shared/types';

/**
 * B 站搜索/分类的直连接口实现。
 *
 * 随包标准 Bili 爬虫内部用的是带随机 w_rid/qv_id 的 wbi/search/type 请求，
 * 实测很容易触发 B 站风控（返回 v_voucher、data.result 为空，爬虫随即 NPE），
 * 全部 7 个 B 站站点都会间歇性失败。这里直接请求同一个公开搜索接口（不带伪造签名、
 * 使用桌面 UA 与 Referer），实测稳定返回 20 条/页；落地字段与爬虫一致：
 * vod_id 用 aid（纯数字），这样后续 detailContent/playerContent 仍走爬虫，无需改动。
 */

export const BILI_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

export interface BiliSearchParams {
  keyword: string;
  page?: number;
  order?: string;
  duration?: string;
}

export interface BiliSearchResult {
  page: number;
  pages: number;
  numResults: number;
  items: VideoItem[];
}

export function buildBiliSearchUrl(p: BiliSearchParams): string {
  const qs = new URLSearchParams();
  qs.set('search_type', 'video');
  qs.set('keyword', p.keyword);
  qs.set('page', String(Math.max(1, Math.floor(p.page ?? 1))));
  qs.set('order', p.order && p.order.trim() ? p.order.trim() : 'totalrank');
  qs.set('duration', p.duration != null && String(p.duration).trim() !== '' ? String(p.duration).trim() : '0');
  return `https://api.bilibili.com/x/web-interface/wbi/search/type?${qs.toString()}`;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ldquo: '“',
  rdquo: '”',
  hellip: '…',
  mdash: '—',
  ndash: '–',
};

export function stripHighlight(html: string): string {
  return String(html ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, code: string) => {
      if (code.startsWith('#x') || code.startsWith('#X')) {
        const n = Number.parseInt(code.slice(2), 16);
        return Number.isFinite(n) ? String.fromCodePoint(n) : m;
      }
      if (code.startsWith('#')) {
        const n = Number.parseInt(code.slice(1), 10);
        return Number.isFinite(n) ? String.fromCodePoint(n) : m;
      }
      return NAMED_ENTITIES[code.toLowerCase()] ?? m;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeBiliPic(pic: unknown): string | undefined {
  const s = String(pic ?? '').trim();
  if (!s) return undefined;
  if (s.startsWith('//')) return `https:${s}`;
  if (/^https?:\/\//i.test(s)) return s;
  return undefined;
}

/** 解析 B 站搜索接口返回的 JSON 文本；风控响应（无 result）返回 null。 */
export function parseBiliSearch(text: string, siteKey?: string, siteName?: string): BiliSearchResult | null {
  let data: any;
  try {
    data = JSON.parse(String(text ?? ''));
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || Number(data.code) !== 0) return null;
  const d = data.data;
  if (!d || typeof d !== 'object' || !Array.isArray(d.result)) return null;
  const items: VideoItem[] = [];
  const seen = new Set<string>();
  for (const raw of d.result as Array<Record<string, unknown>>) {
    if (!raw || raw.type !== 'video') continue;
    const aidRaw = raw.aid ?? raw.id;
    const aidNum = Number(aidRaw);
    const aid = aidRaw != null && String(aidRaw).trim() !== '' && Number.isFinite(aidNum) && aidNum > 0 ? String(aidRaw).trim() : '';
    const name = stripHighlight(String(raw.title ?? ''));
    if (!aid || !name) continue;
    if (seen.has(aid)) continue;
    seen.add(aid);
    const item: VideoItem = {
      vod_id: aid,
      vod_name: name,
      vod_pic: normalizeBiliPic(raw.pic),
      vod_remarks: raw.duration ? String(raw.duration) : undefined,
      vod_actor: raw.author ? String(raw.author) : undefined,
      vod_content: raw.description ? String(raw.description) : undefined,
      type_name: raw.typename ? String(raw.typename) : undefined,
    };
    if (siteKey && siteName) {
      item.sourceKey = siteKey;
      item.sourceName = siteName;
    }
    items.push(item);
  }
  return {
    page: Number(d.page) || 1,
    pages: Number(d.numPages) || 0,
    numResults: Number(d.numResults) || 0,
    items,
  };
}

export async function biliSearch(
  p: BiliSearchParams,
  opts: { timeoutMs?: number; siteKey?: string; siteName?: string } = {},
): Promise<BiliSearchResult> {
  const url = buildBiliSearchUrl(p);
  const res = await fetch(url, {
    headers: {
      'User-Agent': BILI_UA,
      Referer: 'https://search.bilibili.com/',
      Accept: 'application/json, text/plain, */*',
    },
    signal: AbortSignal.timeout(opts.timeoutMs ?? 12000),
  });
  if (!res.ok) throw new Error(`B 站搜索接口 HTTP ${res.status}`);
  const parsed = parseBiliSearch(await res.text(), opts.siteKey, opts.siteName);
  if (!parsed) throw new Error('B 站搜索接口触发了风控（未返回结果列表）');
  return parsed;
}
