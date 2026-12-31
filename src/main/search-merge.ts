import type { SearchGroup, Site, VideoItem } from '../shared/types';

export interface SiteSearchOutcome {
  site: Pick<Site, 'key' | 'name'>;
  items: VideoItem[];
}

/** 清洗标题用于跨站同名归并：去掉 【标签】、[标签]、年份括号与常见标点空白。 */
export function normalizeTitleKey(name: string): string {
  return String(name ?? '')
    .replace(/【[^】]*】/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[（(]\s*(?:19|20)\d{2}\s*[^）)]*[）)]/g, ' ')
    .toLowerCase()
    .replace(/[\s\-_:：·.,，。!！?？'"“”‘’()（）[\]【】<>《》~～|丨]/g, '');
}

/**
 * 把多个站点的搜索条目按标题归并为聚合卡片。
 * 同一个来源在同一卡片下只保留一条代表结果（避免 B 站投稿刷屏且让「来源数」真实反映站点数）。
 */
export function buildSearchGroups(
  outcomes: Iterable<SiteSearchOutcome>,
  keyword = '',
  maxGroups = 300,
): SearchGroup[] {
  const groups = new Map<string, SearchGroup>();
  for (const { site, items } of outcomes) {
    for (const item of items) {
      if (!item || !item.vod_name) continue;
      const titleKey = normalizeTitleKey(item.vod_name) || String(item.vod_id);
      let g = groups.get(titleKey);
      if (!g) {
        g = {
          key: titleKey,
          title: item.vod_name,
          year: item.vod_year,
          pic: item.vod_pic,
          remarks: item.vod_remarks,
          typeName: item.type_name,
          sources: [],
        };
        groups.set(titleKey, g);
      }
      if (!g.pic && item.vod_pic) g.pic = item.vod_pic;
      if (!g.year && item.vod_year) g.year = item.vod_year;
      if (!g.remarks && item.vod_remarks) g.remarks = item.vod_remarks;
      if (!g.typeName && item.type_name) g.typeName = item.type_name;
      // 优先保留带封面的条目作为展示元数据；同一站点只挂一条来源。
      if (!g.sources.some((s) => s.siteKey === site.key)) {
        g.sources.push({ siteKey: site.key, siteName: site.name, item });
      }
    }
  }

  const exactTarget = normalizeTitleKey(keyword);
  const score = (g: SearchGroup): number =>
    g.sources.length * 10 + (exactTarget && g.key === exactTarget ? 6 : 0);

  const sorted = [...groups.values()].sort(
    (a, b) => score(b) - score(a) || a.title.length - b.title.length || a.title.localeCompare(b.title),
  );
  return maxGroups > 0 ? sorted.slice(0, maxGroups) : sorted;
}

export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label}超时（${Math.round(timeoutMs / 1000)}秒无响应）`)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}
