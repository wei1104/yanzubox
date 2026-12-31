import type { ConfigSummary, LiveEntry, ParseEntry, RawConfig, Site, SiteSupport } from '../shared/types';

/**
 * 部分影视配置里的 `*Guard` 站点由 Android ARM 加固包实现（assets/wexguard_v8.so）。
 * Windows 的 JVM 无法加载 ARM .so，因此把有等价标准实现的类映射到随包的标准爬虫类；
 * 其余 Guard 站点明确标记为“不支持”，而不是在运行时抛出难以理解的 JNI 错误。
 */
export const GUARD_EQUIVALENTS: Record<string, string> = {
  csp_NewDouBanGuard: 'csp_Douban',
  csp_BiliGuard: 'csp_Bili',
  // 以下映射全部经过「SpiderRunner 详情/播放解析 + 本机 mpv 实播 ≥6 秒」验证：
  csp_WexAiGuLuGuard: 'csp_Gulu', // 咕噜秒播 → Gulu（影视分类/搜索/m3u8 实测可播）
  csp_WexAiDuBoKuGuard: 'csp_Duboku', // 独播秒播 → Duboku（首页/搜索/m3u8 带 Referer 实测可播）
  csp_WexAiIkanBotGuard: 'csp_Ikanbot', // 爱看采集 → Ikanbot（多线路 m3u8 实测可播）
  csp_DuanJuAiXingYaGuard: 'csp_ShortXingya', // 短剧星芽 → ShortXingya（MP4 直链实测可播）
  csp_ManJuAiHeMaGuard: 'csp_ShortHema', // 河马短剧/漫短 → ShortHema（MP4 直链实测可播）
  csp_MusicAiKuWoGuard: 'csp_Kuwo', // 酷我音乐 → Kuwo（MP3 音乐实测可播）
  csp_MusicAiQingTingGuard: 'csp_QingtingFM', // 蜻蜓电台 → QingtingFM（FM 直播流实测可播）
  csp_BookYunTingGuard: 'csp_TingJinxia', // 小云听书 → TingJinxia（听书替代，MP3 实测可播）
  csp_AnimeVivyTVGuard: 'csp_AnimeGiri', // 微微动漫 → AnimeGiri（动漫替代，m3u8 实测可播）
  // 以下 16 个 4K/网盘源已本地脱壳恢复出真实类（非按名猜测，运行纯 JVM wex4k-spider.jar），
  // 网盘原画经夸克/UC/百度等 Cookie 解析 + 包内 Java 多线程分块代理出流。
  csp_AiNewHuaJuanGuard: 'csp_AiNewHuaJuan', // 花卷 4K（夸克/百度原画）
  csp_AiNewWoggGuard: 'csp_AiNewWogg', // 玩偶 4K（夸克/百度原画）
  csp_AiNewGuanYingGuard: 'csp_AiNewGuanYing', // 观影 4K
  csp_AiQwMkvGuard: 'csp_AiQwMkv', // 七味 MKV
  csp_AiNewPianKuGuard: 'csp_AiNewPianKu', // 盘库 4K
  csp_AiNewHuBanGuard: 'csp_AiNewHuBan', // 虎斑 4K
  csp_AiNewMuOuGuard: 'csp_AiNewMuOu', // 木偶 4K（UC 原画）
  csp_AiNewDuoDuoGuard: 'csp_AiNewDuoDuo', // 多多 4K（夸克/百度/迅雷原画）
  csp_AiNewKuaiYingGuard: 'csp_AiNewKuaiYing', // 快影 4K
  csp_AiNewLaBiGuard: 'csp_AiNewLaBi', // 蜡笔 4K
  csp_AiNewJuTouGuard: 'csp_AiNewJuTou', // 剧透 4K（夸克/百度原画）
  csp_AiNewLibvioGuard: 'csp_AiNewLibvio', // 立播 4K
  csp_AiNewZhiNan4KGuard: 'csp_AiNewZhiNan4K', // 原盘 4K（夸克原画）
  csp_AiNewWoNiu4KGuard: 'csp_AiNewWoNiu4K', // 蜗牛 4K
  csp_AiPan1MeGuard: 'csp_AiPan1Me', // 盘迷 4K
  csp_AiNewYiDong4KGuard: 'csp_AiNewYiDong4K', // 逸动 4K（移动云盘原画）
  // 其它配置源里的同站/同源 Guard 等价映射（实测搜索可用）：
  // 饭太硬源：玩偶哥哥 4K、立播、热播、文采、粤迷、厂长
  csp_WoGGGuard: 'csp_AiNewWogg',
  csp_LibvioGuard: 'csp_AiNewLibvio',
  csp_AppTTGuard: 'csp_WexAiReBo',
  csp_JpysGuard: 'csp_WexAiWenCai',
  csp_MaiDuiDuiGuard: 'csp_WexAiYueYue',
  csp_NewCzGuard: 'csp_WexAiJuXiaFan',
  // 王二小源中同批已脱壳类对应的 Guard 名称
  csp_WexAiReBoGuard: 'csp_WexAiReBo',
  csp_WexAiWenCaiGuard: 'csp_WexAiWenCai',
  csp_WexAiYueYueGuard: 'csp_WexAiYueYue',
  csp_WexAiJuXiaFanGuard: 'csp_WexAiJuXiaFan',
  // 内置 wex4k-spider.jar 里已有等价实现、逐个实测能返回数据/搜索结果的 Guard 映射
  // （动漫、短剧、漫剧、听书、音乐、直播、盘搜综合等，王二小源与饭太硬源通用）
  csp_WexAiHanXiaoQuanGuard: 'csp_WexAiHanXiaoQuan', // 王二小 韩剧秒播（首页可返回片单）
  csp_WexAiPingGuoGuard: 'csp_WexAiPingGuo', // 王二小 苹果秒播（搜索实测可出结果）
  csp_WexAiJuZhiGuard: 'csp_WexAiJuZhi', // 王二小 橘汁秒播（搜索实测可出结果）
  csp_NmyswvGuard: 'csp_WexAiPingGuo', // 饭太硬 糯米秒播 → 苹果（搜索实测可出结果）
  csp_LiveAiHuYaGuard: 'csp_LiveAiHuYa', // 王二小 虎牙直播（搜索实测可出结果）
  csp_LiveAiDouYuGuard: 'csp_LiveAiDouYu', // 王二小 斗鱼直播（搜索实测可出结果）
  csp_ManJuAiHongGuoGuard: 'csp_ManJuAiHongGuo', // 王二小 漫短小红（搜索实测可出结果）
  csp_ManJuAiHuoLongGuard: 'csp_ManJuAiHuoLong', // 王二小 漫剧小龙
  csp_ManJuAiQiMaoGuard: 'csp_ManJuAiQiMao', // 王二小 漫剧小猫
  csp_ManJuAiXiFanGuard: 'csp_ManJuAiXiFan', // 王二小 漫短小喜
  csp_DuanJuAiQiMiaoGuard: 'csp_DuanJuAiQiMiao', // 王二小 短剧小猫
  csp_DuanJuAiWeiGuanGuard: 'csp_DuanJuAiWeiGuan', // 王二小 短剧小薇
  csp_AnimeAiGongHeGuoGuard: 'csp_AnimeAiGongHeGuo', // 王二小 共和动漫
  csp_AnimeAiMoDuGuard: 'csp_AnimeAiMoDu', // 王二小 魔都动漫
  csp_BookHongGuoGuard: 'csp_BookHongGuo', // 王二小 小红听书
  csp_BookHeMaGuard: 'csp_BookHeMa', // 王二小 小马听书
  csp_MusicAiKuWoaGuard: 'csp_MusicAiKuWoa', // 王二小 小酷音乐
  // 盘搜综合：饭太硬的盘搜/易搜（S_zps）、盘她、盘他、优汐与王二小的盘搜综合都走统一的盘搜类
  csp_SoAiHaiYinGuard: 'csp_SoAiHaiYin',
  csp_S_zpsGuard: 'csp_SoAiHaiYin',
  csp_YpanSoGuard: 'csp_SoAiHaiYin',
  csp_BpanSoGuard: 'csp_SoAiHaiYin',
  csp_UuSsGuard: 'csp_SoAiHaiYin',
  // 注：以下 Guard 类实测没有可用的标准等价实现，不在此处强行映射——
  // - csp_WexAppV7Guard：标准 AppV7 能返回分类，但首页/分类/搜索全部为空列表（缺少 Guard 的签名/接口数据）；
  // - csp_WexAiJianPianGuard / csp_WexAiGuaZiGuard / csp_WoggGuard 等：标准类缺少 Guard 内置的站点列表或 ext，
  //   init 会直接返回（NPE / 空数据）；
  // - csp_BiliYsGuard：BiliYS 的 aid 非标准 B 站稿件号（playurl 返回 -404），且本地代理 do=biliys 无法换直链；
  // - csp_WexAiIkanBotGuard 之外的盘搜/网盘/Emby/AList 类：依赖个人 Cookie 或未配置服务器地址 ext。
};

/** 标准爬虫在当前配置下实测“能跑但拿不到数据”的 Guard 类，给出明确原因。 */
export const GUARD_EMPTY: Record<string, string> = {
  csp_WexAppV7Guard:
    '标准 AppV7 爬虫在当前配置下首页/分类/搜索均返回空列表（依赖 Guard 的签名与接口），Windows 版暂不可用',
  csp_BiliYsGuard:
    '标准 BiliYS 的播放代理（do=biliys）无法通过 B 站公开 playurl 接口换取直链（返回 -404），Windows 版暂不可用',
  csp_PanConfigGuard: '网盘配置中心是 ARM 加固入口（无标准等价实现）；请在下方「网盘 Cookie」中直接填写夸克/UC/百度 Cookie',
  csp_MyPanGuard: '我的网盘是 ARM 加固入口（无标准等价实现）；请在下方「网盘 Cookie」中配置网盘 Cookie',
};

/** 随包标准爬虫包中已经实测可用的类（不带 csp_ 前缀）。 */
export const STD_CLASSES = new Set([
  'Douban',
  'Bili',
  'Gulu',
  'Duboku',
  'Ikanbot',
  'ShortXingya',
  'ShortHema',
  'Kuwo',
  'QingtingFM',
  'TingJinxia',
  'AnimeGiri',
]);

/** 本地脱壳恢复的 4K 类（不带 csp_ 前缀），从内置 wex4k-spider.jar 池运行。 */
export const WEX4K_CLASSES = new Set([
  'AiNewHuaJuan',
  'AiNewWogg',
  'AiNewGuanYing',
  'AiQwMkv',
  'AiNewPianKu',
  'AiNewHuBan',
  'AiNewMuOu',
  'AiNewDuoDuo',
  'AiNewKuaiYing',
  'AiNewLaBi',
  'AiNewJuTou',
  'AiNewLibvio',
  'AiNewZhiNan4K',
  'AiNewWoNiu4K',
  'AiPan1Me',
  'AiNewYiDong4K',
  'WexAiReBo',
  'WexAiWenCai',
  'WexAiYueYue',
  'WexAiJuXiaFan',
  'WexAiHanXiaoQuan',
  'WexAiPingGuo',
  'WexAiJuZhi',
  'LiveAiHuYa',
  'LiveAiDouYu',
  'ManJuAiHongGuo',
  'ManJuAiHuoLong',
  'ManJuAiQiMao',
  'ManJuAiXiFan',
  'DuanJuAiQiMiao',
  'DuanJuAiWeiGuan',
  'AnimeAiGongHeGuo',
  'AnimeAiMoDu',
  'BookHongGuo',
  'BookHeMa',
  'MusicAiKuWoa',
  'SoAiHaiYin',
]);

/**
 * 只实现了列表（homeContent/categoryContent）的标准爬虫类：
 * 反编译 std-spider-converted.jar 的 Douban 类确认它没有 detailContent / searchContent /
 * playerContent，home 返回的 vod_id 是 `msearch:<id>`，详情接口恒为空对象。
 */
export const BROWSE_ONLY_CLASSES = new Set(['Douban']);

/** 首页推荐与搜索可用、但 categoryContent 实测恒为空的类。 */
export const HOME_ONLY_CLASSES = new Set(['Duboku']);

function extraClassFlags(cls: string): { browseOnly?: boolean; categoryUnsupported?: boolean } {
  return {
    ...(BROWSE_ONLY_CLASSES.has(cls) ? { browseOnly: true } : {}),
    ...(HOME_ONLY_CLASSES.has(cls) ? { categoryUnsupported: true } : {}),
  };
}

export function isGuardApi(api: string): boolean {
  return /^csp_[A-Za-z0-9_]+Guard$/i.test(String(api ?? '').trim());
}

export function cspClass(api: string): string {
  return String(api ?? '').trim().replace(/^csp_/, '');
}

export function stringifyExt(ext: unknown): string {
  if (ext == null) return '';
  if (typeof ext === 'string') return ext;
  try {
    return JSON.stringify(ext);
  } catch {
    return String(ext);
  }
}

function str(value: unknown, fallback = ''): string {
  return value == null ? fallback : String(value);
}

function num(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * TVBox 配置中的 `./lib/a.json`、`/spider.jar` 等相对地址必须相对于「该条订阅自身的 URL」解析。
 * 保留 `;md5;...` 校验后缀。非相对地址（http/https、JSON 串、token）原样返回。
 */
export function resolveRelativeUrl(value: string, baseUrl: string): string {
  const s = String(value ?? '').trim();
  if (!s || !/^https?:\/\//i.test(baseUrl)) return value;
  if (!s.startsWith('./') && !s.startsWith('../') && !s.startsWith('/') && !s.startsWith('//')) return value;
  const semi = s.indexOf(';');
  const pure = semi >= 0 ? s.slice(0, semi) : s;
  const suffix = semi >= 0 ? s.slice(semi) : '';
  try {
    return new URL(pure, baseUrl).href + suffix;
  } catch {
    return value;
  }
}

/** 字符串形式的 ext 若是相对文件路径则解析成绝对 URL；JSON/普通字符串不动。 */
function resolveExt(ext: unknown, baseUrl: string): unknown {
  if (typeof ext !== 'string') return ext;
  return resolveRelativeUrl(ext, baseUrl);
}

export function resolveSiteSupport(
  site: Pick<Site, 'type' | 'api' | 'jar'>,
  rootSpiderJar?: string,
): SiteSupport {
  const api = str(site.api).trim();
  const type = num(site.type, -1);
  if (!api) return { supported: false, kind: 'unknown', reason: '站点缺少 api 字段' };

  if (isGuardApi(api)) {
    const target = GUARD_EQUIVALENTS[api];
    if (target && WEX4K_CLASSES.has(cspClass(target))) {
      return {
        supported: true,
        kind: 'spider',
        resolvedApi: target,
        mappedFrom: api,
        jar: 'wex4k',
      };
    }
    if (target && STD_CLASSES.has(cspClass(target))) {
      const cls = cspClass(target);
      return {
        supported: true,
        kind: 'spider',
        resolvedApi: target,
        mappedFrom: api,
        jar: 'std',
        ...extraClassFlags(cls),
      };
    }
    return {
      supported: false,
      kind: 'guard',
      reason: GUARD_EMPTY[api] ?? `ARM 加固爬虫 ${api}，Windows 版暂无可用的等价标准实现`,
    };
  }

  if (/^csp_/i.test(api)) {
    const cls = cspClass(api);
    if (WEX4K_CLASSES.has(cls)) {
      return {
        supported: true,
        kind: 'spider',
        resolvedApi: `csp_${cls}`,
        jar: 'wex4k',
      };
    }
    const customJar = str(site.jar).trim() || str(rootSpiderJar ?? '').trim();
    if (customJar && /^https?:\/\//i.test(customJar)) {
      return {
        supported: true,
        kind: 'spider',
        resolvedApi: api,
        jar: 'custom',
        jarUrl: customJar,
      };
    }
    if (STD_CLASSES.has(cls)) {
      return {
        supported: true,
        kind: 'spider',
        resolvedApi: `csp_${cls}`,
        jar: 'std',
        ...extraClassFlags(cls),
      };
    }
    return {
      supported: false,
      kind: 'spider',
      reason: `当前内置标准爬虫包不包含 ${cls} 类，且站点未提供自定义 jar 地址`,
    };
  }

  if (/^https?:\/\//i.test(api) || /^\.?\//.test(api)) {
    if (/\.(js|mjs)(\?|$)/i.test(api) || /^js:/i.test(api)) {
      return { supported: false, kind: 'js', reason: 'JS 爬虫规则需要对应的脚本引擎，当前版本尚未启用' };
    }
    if (type === 0 || type === 1 || type === 4) {
      return { supported: true, kind: 'cms' };
    }
    return { supported: false, kind: 'unknown', reason: '未知的站点类型' };
  }

  return { supported: false, kind: 'unknown', reason: `无法识别的 api：${api.slice(0, 40)}` };
}

export function normalizeConfig(raw: RawConfig, url: string, fetchedAt: number, baseUrl?: string): ConfigSummary {
  const relBase = baseUrl || url;
  const rootSpiderJar =
    typeof raw.spider === 'string' ? resolveRelativeUrl(raw.spider.trim(), relBase) : '';
  const rawSites = Array.isArray(raw.sites) ? raw.sites : [];
  const usedKeys = new Map<string, number>();
  const sites: Site[] = rawSites.map((r, index) => {
    const baseKey = str(r.key, `site-${index + 1}`).trim() || `site-${index + 1}`;
    const count = (usedKeys.get(baseKey) ?? 0) + 1;
    usedKeys.set(baseKey, count);
    const key = count === 1 ? baseKey : `${baseKey}#${count}`;
    const type = num(r.type, 0);
    const rawApi = str(r.api).trim();
    const api = /^https?:\/\//i.test(rawApi) ? rawApi : resolveRelativeUrl(rawApi, relBase);
    const jar = r.jar == null ? undefined : resolveRelativeUrl(str(r.jar), relBase);
    const site: Site = {
      key,
      name: str(r.name, baseKey).trim() || baseKey,
      type,
      api,
      ext: resolveExt(r.ext, relBase),
      jar,
      // TVBox 未显式声明 searchable=0 的 CMS 接口默认可搜索；爬虫类未声明时保持保守默认 0。
      searchable: r.searchable == null ? (type === 0 || type === 1 || type === 4 ? 1 : 0) : num(r.searchable, 0),
      quickSearch: num(r.quickSearch, 0),
      filterable: num(r.filterable, 0),
      indexs: num(r.indexs, 0),
      hide: num(r.hide, 0),
      timeout: r.timeout == null ? undefined : num(r.timeout, 20),
      playerType: r.playerType == null ? undefined : num(r.playerType, 0),
      style: r.style,
      playerUrl: r.playerUrl == null ? undefined : str(r.playerUrl),
      support: { supported: false, kind: 'unknown' },
    };
    site.support = resolveSiteSupport(site, rootSpiderJar);
    return site;
  });

  const lives: LiveEntry[] = (Array.isArray(raw.lives) ? raw.lives : []).map((entry) => {
    const e = entry as unknown as Record<string, unknown>;
    return {
      name: str(e.name, '直播').trim() || '直播',
      type: num(e.type, 0),
      url: e.url == null ? undefined : resolveRelativeUrl(str(e.url), relBase),
      ua: e.ua == null ? undefined : str(e.ua),
      epg: e.epg == null ? undefined : resolveRelativeUrl(str(e.epg), relBase),
      logo: e.logo == null ? undefined : str(e.logo),
      playerType: e.playerType == null ? undefined : num(e.playerType, 0),
      group: e.group == null ? undefined : str(e.group),
      channels: Array.isArray(e.channels) ? (e.channels as LiveEntry['channels']) : undefined,
    };
  });

  const parses: ParseEntry[] = (Array.isArray(raw.parses) ? raw.parses : []).map((p) => {
    const e = p as unknown as Record<string, unknown>;
    return { name: str(e.name, '解析'), type: num(e.type, 0), url: resolveRelativeUrl(str(e.url), relBase), ext: e.ext };
  });

  const headers = (Array.isArray(raw.headers) ? raw.headers : [])
    .map((h) => ({ host: str(h?.host), header: (h?.header ?? {}) as Record<string, string> }))
    .filter((h) => h.host);

  const supported = sites.filter((s) => s.support.supported).length;
  const mapped = sites.filter((s) => s.support.mappedFrom).length;
  const guardSkipped = sites.filter((s) => s.support.kind === 'guard' && !s.support.supported).length;

  return {
    url,
    fetchedAt,
    spider: rootSpiderJar || undefined,
    wallpaper: raw.wallpaper == null ? undefined : String(raw.wallpaper),
    notice: raw.notice == null ? undefined : String(raw.notice),
    sites,
    lives,
    parses,
    ads: (Array.isArray(raw.ads) ? raw.ads : []).map(String).filter(Boolean),
    headers,
    stats: { total: sites.length, supported, guardSkipped, mapped },
  };
}
