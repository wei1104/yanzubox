import type { SearchGroup, VideoItem } from './types';

/** 清洗标题用于跨源同名比对：与聚合搜索的归并规则保持一致（去括号标签/年份/标点）。 */
export function normalizeMatchKey(name: string): string {
  return String(name ?? '')
    .replace(/【[^】]*】/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[（(]\s*(?:19|20)\d{2}\s*[^）)]*[）)]/g, ' ')
    .toLowerCase()
    .replace(/[\s\-_:：·.,，。!！?？'"“”‘’()（）[\]【】<>《》~～|丨]/g, '');
}

export type DoubanCategoryKey = 'recommend' | 'movie' | 'tv' | 'variety' | 'anime';
export type DoubanSubjectType = 'movie' | 'tv';
export type DoubanSort = 'recommend' | 'time' | 'rank';

export interface DoubanMixSource {
  type: DoubanSubjectType;
  tag: string;
  sort?: DoubanSort;
}

export interface DoubanTagOption {
  label: string;
  type: DoubanSubjectType;
  tag: string;
  sort?: DoubanSort;
  /** 存在时并发拉取多个豆瓣片源并交错混排（用于「推荐」综合精选） */
  mix?: DoubanMixSource[];
}

export interface DoubanCategoryOption {
  key: DoubanCategoryKey;
  label: string;
  desc: string;
  tags: DoubanTagOption[];
}

export interface DoubanSubject {
  id: string;
  title: string;
  /** 豆瓣评分字符串（如 "8.4"），无评分时为空串 */
  rate: string;
  cover: string;
  url: string;
  /** 剧集/番剧集数说明（如 "全24集" 或 "12"），电影通常为空 */
  episodesInfo: string;
  isNew: boolean;
  playable: boolean;
}

export interface DoubanSubjectsQuery {
  type: DoubanSubjectType;
  tag: string;
  sort?: DoubanSort;
  pageStart?: number;
  pageLimit?: number;
}

export interface DoubanSourceCandidate {
  siteKey: string;
  siteName: string;
  item: VideoItem;
}

export interface DoubanSourceMatch {
  group: SearchGroup;
  title: string;
  sources: DoubanSourceCandidate[];
}

/**
 * 豆瓣首页片单分类配置。
 * 标签均经过真实接口实测：type=movie 的题材标签需带「片」后缀；
 * 动漫标签（tag=动漫/日本动画/国产动画/国漫 等）在 Douban 接口下会同时覆盖剧场版与番剧集。
 */
export const DOUBAN_CATEGORIES: DoubanCategoryOption[] = [
  {
    key: 'recommend',
    label: '推荐',
    desc: '豆瓣实时精选 · 热门电影、剧集、综艺与动漫一站速览',
    tags: [
      {
        label: '综合精选',
        type: 'movie',
        tag: '热门',
        mix: [
          { type: 'movie', tag: '热门' },
          { type: 'tv', tag: '热门' },
          { type: 'tv', tag: '综艺' },
          { type: 'movie', tag: '动漫' },
        ],
      },
      { label: '豆瓣高分', type: 'movie', tag: '豆瓣高分' },
      { label: '高分剧集', type: 'tv', tag: '热门', sort: 'rank' },
      { label: '口碑综艺', type: 'tv', tag: '综艺', sort: 'rank' },
      { label: '冷门佳片', type: 'movie', tag: '冷门佳片' },
    ],
  },
  {
    key: 'movie',
    label: '热门电影',
    desc: '热门院线、豆瓣高分与全球佳片',
    tags: [
      { label: '热门', type: 'movie', tag: '热门' },
      { label: '豆瓣高分', type: 'movie', tag: '豆瓣高分' },
      { label: '最新', type: 'movie', tag: '热门', sort: 'time' },
      { label: '华语', type: 'movie', tag: '华语' },
      { label: '欧美', type: 'movie', tag: '欧美' },
      { label: '韩国', type: 'movie', tag: '韩国' },
      { label: '日本', type: 'movie', tag: '日本' },
      { label: '喜剧', type: 'movie', tag: '喜剧片' },
      { label: '动作', type: 'movie', tag: '动作片' },
      { label: '科幻', type: 'movie', tag: '科幻片' },
      { label: '爱情', type: 'movie', tag: '爱情片' },
      { label: '悬疑', type: 'movie', tag: '悬疑片' },
      { label: '奇幻', type: 'movie', tag: '奇幻片' },
      { label: '剧情', type: 'movie', tag: '剧情片' },
      { label: '犯罪', type: 'movie', tag: '犯罪片' },
      { label: '恐怖', type: 'movie', tag: '恐怖片' },
    ],
  },
  {
    key: 'tv',
    label: '热播剧集',
    desc: '国产剧、美剧、日韩剧热播榜',
    tags: [
      { label: '热门', type: 'tv', tag: '热门' },
      { label: '高分', type: 'tv', tag: '热门', sort: 'rank' },
      { label: '最新', type: 'tv', tag: '热门', sort: 'time' },
      { label: '国产剧', type: 'tv', tag: '国产剧' },
      { label: '美剧', type: 'tv', tag: '美剧' },
      { label: '韩剧', type: 'tv', tag: '韩剧' },
      { label: '日剧', type: 'tv', tag: '日剧' },
      { label: '英剧', type: 'tv', tag: '英剧' },
      { label: '港剧', type: 'tv', tag: '港剧' },
    ],
  },
  {
    key: 'variety',
    label: '热播综艺',
    desc: '热门综艺与真人秀 · 按口碑或最新热度挑选',
    tags: [
      { label: '热门', type: 'tv', tag: '综艺' },
      { label: '高分', type: 'tv', tag: '综艺', sort: 'rank' },
      { label: '最新', type: 'tv', tag: '综艺', sort: 'time' },
    ],
  },
  {
    key: 'anime',
    label: '热播动漫',
    desc: '新番连载、国漫与日漫剧场版',
    tags: [
      { label: '热门', type: 'movie', tag: '动漫' },
      { label: '高分', type: 'movie', tag: '动漫', sort: 'rank' },
      { label: '最新', type: 'movie', tag: '动漫', sort: 'time' },
      { label: '日本动画', type: 'movie', tag: '日本动画' },
      { label: '国产动画', type: 'movie', tag: '国产动画' },
      { label: '欧美动画', type: 'movie', tag: '欧美动画' },
      { label: '日漫', type: 'movie', tag: '日漫' },
      { label: '国漫', type: 'movie', tag: '国漫' },
      { label: '剧场版', type: 'movie', tag: '剧场版' },
      { label: '动画电影', type: 'movie', tag: '动画' },
    ],
  },
];

/** 将多个子片源的结果按顺序轮转交错混排并去重（推荐页综合精选用）。 */
export function mergeMixedSubjects(batches: DoubanSubject[][]): DoubanSubject[] {
  const out: DoubanSubject[] = [];
  const seen = new Set<string>();
  const maxLen = batches.reduce((m, b) => Math.max(m, b?.length ?? 0), 0);
  for (let i = 0; i < maxLen; i++) {
    for (const batch of batches) {
      const item = batch?.[i];
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(item);
    }
  }
  return out;
}

export function getDoubanCategory(key: string): DoubanCategoryOption {
  return DOUBAN_CATEGORIES.find((c) => c.key === key) ?? DOUBAN_CATEGORIES[0];
}

export function buildDoubanSubjectsUrl(query: DoubanSubjectsQuery): string {
  const type: DoubanSubjectType = query.type === 'tv' ? 'tv' : 'movie';
  const tag = String(query.tag ?? '').trim() || '热门';
  const sort: DoubanSort =
    query.sort === 'time' || query.sort === 'rank' ? query.sort : 'recommend';
  const pageStart = Math.max(0, Math.min(200, Math.floor(Number(query.pageStart) || 0)));
  const pageLimit = Math.max(1, Math.min(50, Math.floor(Number(query.pageLimit) || 20)));
  const params = new URLSearchParams({
    type,
    tag,
    sort,
    page_limit: String(pageLimit),
    page_start: String(pageStart),
  });
  return `https://movie.douban.com/j/search_subjects?${params.toString()}`;
}

/** 把小尺寸 s_ratio_poster 封面升级为 m_ratio_poster，网格大图更清晰。 */
export function upgradeDoubanCover(cover: string): string {
  return String(cover ?? '').trim().replace('/s_ratio_poster/', '/m_ratio_poster/');
}

/** 将豆瓣 search_subjects 返回的 JSON 对象清洗为标准片单列表（非对象时返回空数组）。 */
export function normalizeDoubanSubjects(payload: unknown): DoubanSubject[] {
  if (!payload || typeof payload !== 'object') return [];
  const rawList = (payload as { subjects?: unknown }).subjects;
  if (!Array.isArray(rawList)) return [];
  const seen = new Set<string>();
  const out: DoubanSubject[] = [];
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue;
    const rec = raw as Record<string, unknown>;
    const id = String(rec.id ?? '').trim();
    const title = String(rec.title ?? '').trim();
    if (!id || !title || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      title,
      rate: String(rec.rate ?? '').trim(),
      cover: upgradeDoubanCover(String(rec.cover ?? '')),
      url: String(rec.url ?? `https://movie.douban.com/subject/${id}/`).trim(),
      episodesInfo: String(rec.episodes_info ?? '').trim(),
      isNew: Boolean(rec.is_new),
      playable: Boolean(rec.playable),
    });
  }
  return out;
}

function overlapRatio(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.includes(b) || b.includes(a)) {
    const shorter = Math.min(a.length, b.length);
    const longer = Math.max(a.length, b.length);
    return 0.65 + 0.3 * (shorter / longer);
  }
  // 简单二元组 Dice 系数，处理译名小差异
  const grams = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const g = a.slice(i, i + 2);
    grams.set(g, (grams.get(g) ?? 0) + 1);
  }
  let hit = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const g = b.slice(i, i + 2);
    const count = grams.get(g) ?? 0;
    if (count > 0) {
      hit++;
      grams.set(g, count - 1);
    }
  }
  const total = Math.max(1, a.length - 1) + Math.max(1, b.length - 1);
  return (2 * hit) / total;
}

/**
 * 从跨源聚合搜索结果中筛选可用于豆瓣影片的来源：
 * - exact：清洗标题与豆瓣片名完全一致的分组（一个标题可能聚合多个来源，这里再把各组同名来源合并）。
 * - related：片名相近的分组（用于完全同名缺失时让用户挑选，避免静默播错片）。
 */
export function findDoubanSourceMatches(
  groups: SearchGroup[],
  targetTitle: string,
  allowedSiteKeys?: ReadonlySet<string>,
): { exact: DoubanSourceMatch[]; related: DoubanSourceMatch[] } {
  const targetKey = normalizeMatchKey(targetTitle);
  const exactSources: DoubanSourceCandidate[] = [];
  const seenSource = new Set<string>();
  const related: Array<DoubanSourceMatch & { score: number }> = [];

  for (const group of groups) {
    if (!group || !Array.isArray(group.sources)) continue;
    const sources = group.sources.filter(
      (s) => s && (!allowedSiteKeys || allowedSiteKeys.has(s.siteKey)),
    );
    if (!sources.length) continue;
    const groupKey = normalizeMatchKey(group.title || group.key);
    if (groupKey && groupKey === targetKey) {
      for (const s of sources) {
        // 每个站点只保留一个同名来源 tab，避免同站多条目造成重复切换按钮
        if (seenSource.has(s.siteKey)) continue;
        seenSource.add(s.siteKey);
        exactSources.push(s);
      }
    } else if (targetKey && groupKey) {
      const sim = overlapRatio(targetKey, groupKey);
      if (sim >= 0.62) {
        related.push({
          group,
          title: group.title,
          sources,
          score: sim * 100 + Math.min(30, sources.length * 3),
        });
      }
    }
  }

  related.sort((a, b) => b.score - a.score || a.title.length - b.title.length);
  const exact: DoubanSourceMatch[] = exactSources.length
    ? [
        {
          group: {
            key: targetKey || targetTitle,
            title: targetTitle,
            sources: exactSources,
          },
          title: targetTitle,
          sources: exactSources,
        },
      ]
    : [];

  return {
    exact,
    related: related.slice(0, 12).map(({ group, title, sources }) => ({ group, title, sources })),
  };
}
