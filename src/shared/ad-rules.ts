/**
 * 智能去广告共享规则：OCR 片头画面广告关键词、字幕 JS 正则过滤、片头广告结束点判定。
 * 纯函数、不依赖 Node 环境，供主进程与单元测试共同使用。
 */

/** 博彩/赌博推广强特征词（误伤正片台词概率极低）。 */
export const GAMBLING_AD_KEYWORDS = [
  '澳门新葡京',
  '新葡京',
  '葡京娱乐',
  '葡京赌场',
  '威尼斯人娱乐',
  '威尼斯人赌场',
  '永利皇宫',
  '美高梅娱乐',
  '金沙娱乐',
  '金沙国际',
  '银河娱乐',
  '百家乐',
  '博彩',
  '娱乐城',
  '线上娱乐',
  '真人视讯',
  'AG真人',
  '真人百家乐',
  '老虎机',
  '炸金花',
  '推筒子',
  '六合彩',
  '时时彩',
  '分分彩',
  '幸运飞艇',
  '北京赛车',
  '极速赛车',
  '注册送',
  '首充送',
  '首存送',
  '开户送',
  '开云体育',
  '开云娱乐',
  '亚博体育',
  '亚博娱乐',
  '乐鱼体育',
  '华体会',
  '欧宝体育',
  '爱游戏',
  '星空体育',
  '九游会',
  '尊龙凯时',
  'BOB体育',
  '雷火电竞',
  'IM体育',
  '沙巴体育',
  '皇冠体育',
  '皇冠娱乐',
  '必威体育',
  '伟德体育',
  '捕鱼赢钱',
  '棋牌娱乐城',
];

/** 国内常见卖货/微信私域引流推广词。 */
export const SELLING_AD_KEYWORDS = [
  '加微信',
  '添加微信',
  '加V信',
  '加v信',
  '微信号',
  'VX:',
  'vx:',
  'VX：',
  'vx：',
  '扫码关注',
  '扫码添加',
  '扫码进群',
  '关注公众号',
  '微信公众号',
  '公众号：',
  '公众号:',
  '淘宝搜',
  '天猫搜',
  '拼多多搜',
  '京东搜',
  '抖音搜',
  '快手搜',
  '点击左下角',
  '点击下方链接',
  '小黄车下单',
  '直播间下单',
  '限时抢购',
  '秒杀价',
  '厂家直销',
  '源头工厂',
  '原产地直发',
  '明星同款',
  '领券下单',
  '兼职日结',
  '刷单兼职',
  '手机兼职',
  '在家赚钱',
  '日赚千元',
  '月入过万',
  '0元购',
];

function escapeJsRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 生成传给 mpv `sub-filter-jsre` 的正则数组（JS 正则，跨平台；匹配到该模式即整条字幕丢弃，不要加贪婪 .* 跨行）。
 */
export function buildSubtitleAdJsre(): string[] {
  const gambling = GAMBLING_AD_KEYWORDS.map(escapeJsRegex).join('|');
  const selling = SELLING_AD_KEYWORDS.map(escapeJsRegex).join('|');
  // 分两条而不是一条巨型正则，uosc 属性列表查看与调试更清晰
  return [gambling, selling];
}

export interface AdHitSummary {
  gambling: string[];
  selling: string[];
  /** 去掉所有空白与标点间隔后的紧凑文本（OCR 输出常带字间空格） */
  compactText: string;
}

export function findAdHits(rawText: string): AdHitSummary {
  const text = String(rawText ?? '');
  const compact = text.replace(/\s+/g, '').replace(/[|丨·•，,。.]/g, '');
  const gambling = GAMBLING_AD_KEYWORDS.filter((k) => compact.toLowerCase().includes(k.toLowerCase()));
  const selling = SELLING_AD_KEYWORDS.filter((k) => compact.toLowerCase().includes(k.toLowerCase()));
  return { gambling, selling, compactText: compact };
}

export interface IntroSample {
  /** 帧对应的视频时间点（秒） */
  t: number;
  gambling: string[];
  selling: string[];
}

export interface IntroAdVerdict {
  seconds: number;
  kind: 'gambling' | 'selling' | 'mixed';
  keywords: string[];
}

/**
 * 根据按时间升序的片头 OCR 采样序列判定片头广告区间 [0, seconds)。
 * 保护规则：
 * 1. 必须有 >=2 次强博彩命中，或 >=3 次卖货命中，避免把正片一句台词误判成广告；
 * 2. 首次命中必须在片头前 24 秒内出现；
 * 3. 最后一个广告帧之后必须紧跟至少 2 个干净帧，确认真正进入正片；
 * 4. 结束点落在最后一个广告帧与第一个稳定正片帧之间，上限 90 秒。
 */
export function analyzeIntroSamples(samples: IntroSample[]): IntroAdVerdict | null {
  if (!Array.isArray(samples) || samples.length < 3) return null;
  const sorted = [...samples].sort((a, b) => a.t - b.t);
  const flags = sorted.map((s) => ({
    strong: s.gambling.length > 0,
    soft: s.gambling.length > 0 || s.selling.length > 0,
  }));
  const strongHits = flags.filter((f) => f.strong).length;
  const softHits = flags.filter((f) => f.soft).length;
  if (strongHits < 2 && softHits < 3) return null;

  // 要求强词模式下首个强命中不晚于 24s（或 4 个采样间隔内），软词模式同样约束
  const isStrongMode = strongHits >= 2;
  const firstHitIdx = flags.findIndex((f) => (isStrongMode ? f.strong : f.soft));
  if (firstHitIdx < 0) return null;
  const firstHitT = sorted[firstHitIdx].t;
  if (firstHitT > 24) return null;

  // 允许片头前 8 秒有台标/出品方 logo 再进广告，但不能中间隔了很久正片才又出现广告词
  const lastHitIdx = flags.reduce((acc, f, idx) => ((isStrongMode ? f.strong : f.soft) ? idx : acc), -1);
  if (lastHitIdx <= firstHitIdx) return null;

  // 最后一个广告帧之后找连续 2 个干净帧
  let cleanIdx = -1;
  for (let i = lastHitIdx + 1; i < flags.length - 1; i++) {
    const cleanHere = !flags[i].soft;
    const cleanNext = !flags[i + 1].soft;
    if (cleanHere && cleanNext) {
      cleanIdx = i;
      break;
    }
  }
  if (cleanIdx < 0) return null;

  const nextCleanT = sorted[cleanIdx].t;
  // 直接落在确认干净的采样帧时间点，保证不残留广告尾帧（最多比真实结束多跳 1 个采样间隔）
  const seconds = Math.min(90, Math.max(4, Math.round(nextCleanT)));
  const allKw = new Set<string>();
  for (let i = firstHitIdx; i <= lastHitIdx; i++) {
    sorted[i].gambling.forEach((k) => allKw.add(k));
    sorted[i].selling.forEach((k) => allKw.add(k));
  }
  const kind: 'gambling' | 'selling' | 'mixed' =
    strongHits > 0 && flags.some((f, idx) => idx <= lastHitIdx && sorted[idx].selling.length > 0)
      ? 'mixed'
      : strongHits > 0
        ? 'gambling'
        : 'selling';
  return { seconds, kind, keywords: Array.from(allKw).slice(0, 5) };
}
