import { fetchText } from './http';
import {
  buildDoubanSubjectsUrl,
  normalizeDoubanSubjects,
  type DoubanSubjectsQuery,
  type DoubanSubject,
} from '../shared/douban';
import { logger } from './logger';

const DOUBAN_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 120;
/** 豆瓣 search_subjects 对高频/并发敏感，串行队列保持请求间隔 >= 320ms。 */
const MIN_REQUEST_GAP_MS = 320;

const cache = new Map<string, { at: number; items: DoubanSubject[] }>();
const inflight = new Map<string, Promise<DoubanSubject[]>>();
let queueTail: Promise<void> = Promise.resolve();
let lastRequestAt = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeQuery(raw: Partial<DoubanSubjectsQuery> | undefined): Required<DoubanSubjectsQuery> {
  const tag = String(raw?.tag ?? '热门').trim().slice(0, 30) || '热门';
  const type = raw?.type === 'tv' ? 'tv' : 'movie';
  const sort = raw?.sort === 'time' || raw?.sort === 'rank' ? raw.sort : 'recommend';
  const pageStart = Math.max(0, Math.min(200, Math.floor(Number(raw?.pageStart) || 0)));
  const pageLimit = Math.max(1, Math.min(50, Math.floor(Number(raw?.pageLimit) || 20)));
  return { type, tag, sort, pageStart, pageLimit };
}

async function requestOnce(url: string): Promise<DoubanSubject[]> {
  const now = Date.now();
  const wait = MIN_REQUEST_GAP_MS - (now - lastRequestAt);
  if (wait > 0) await sleep(wait);

  try {
    const res = await fetchText(url, {
      timeoutMs: 12000,
      userAgent: DOUBAN_UA,
      headers: {
        Accept: 'application/json, text/plain, */*',
        Referer: 'https://movie.douban.com/explore',
        'Accept-Language': 'zh-CN,zh;q=0.9',
      },
    });
    let parsed: unknown;
    try {
      parsed = JSON.parse(res.text.trim());
    } catch {
      throw new Error('豆瓣返回了非 JSON 内容（可能触发访问频率限制）');
    }
    const items = normalizeDoubanSubjects(parsed);
    if (!items.length) {
      const hasSubjectsField = Boolean(parsed && typeof parsed === 'object' && 'subjects' in (parsed as object));
      if (!hasSubjectsField) throw new Error('豆瓣响应格式异常');
    }
    return items;
  } finally {
    lastRequestAt = Date.now();
  }
}

async function loadFromDouban(key: string, url: string): Promise<DoubanSubject[]> {
  try {
    return await requestOnce(url);
  } catch (firstErr) {
    // 首次失败（网络抖动或风控空页）退避 1.2s 后再重试一次
    logger.warn('douban', `首次请求未成功，准备重试：${(firstErr as Error).message}`);
    await sleep(1200);
    return await requestOnce(url);
  }
}

export function fetchDoubanSubjects(rawQuery?: Partial<DoubanSubjectsQuery>): Promise<DoubanSubject[]> {
  const q = normalizeQuery(rawQuery);
  const cacheKey = `${q.type}|${q.tag}|${q.sort}|${q.pageStart}|${q.pageLimit}`;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return Promise.resolve(hit.items);
  }

  const existing = inflight.get(cacheKey);
  if (existing) return existing;

  const task = new Promise<DoubanSubject[]>((resolve, reject) => {
    queueTail = queueTail
      .catch(() => undefined)
      .then(async () => {
        try {
          const url = buildDoubanSubjectsUrl(q);
          const items = await loadFromDouban(cacheKey, url);
          if (cache.size >= MAX_CACHE_ENTRIES) {
            const oldest = cache.keys().next().value;
            if (oldest !== undefined) cache.delete(oldest);
          }
          cache.set(cacheKey, { at: Date.now(), items });
          resolve(items);
        } catch (e) {
          const msg = (e as Error).message || String(e);
          logger.warn('douban', `豆瓣片单加载失败（${cacheKey}）：${msg}`);
          reject(new Error(msg.includes('豆瓣') ? msg : `豆瓣片单加载失败：${msg}`));
        }
      });
  });

  inflight.set(cacheKey, task);
  void task.finally(() => inflight.delete(cacheKey));
  return task;
}
