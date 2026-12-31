export type SiteKind = 'spider' | 'cms' | 'js' | 'guard' | 'unknown';

export interface SiteSupport {
  supported: boolean;
  kind: SiteKind;
  reason?: string;
  resolvedApi?: string;
  mappedFrom?: string;
  jar?: 'std' | 'custom' | 'wex4k';
  /** 自定义 JAR 下载地址（站点级 site.jar 或配置级根 spider），支持 `;md5;...` 后缀。 */
  jarUrl?: string;
  /** 仅能浏览片单：爬虫没有 detailContent / searchContent / playerContent（如标准 Douban）。 */
  browseOnly?: boolean;
  /** 分类接口恒空（但首页推荐 + 搜索 + 详情播放可用，如标准 Duboku），首页不展示分类标签避免空白页。 */
  categoryUnsupported?: boolean;
}

export interface Site {
  key: string;
  name: string;
  type: number;
  api: string;
  ext?: unknown;
  jar?: string;
  searchable?: number;
  quickSearch?: number;
  filterable?: number;
  indexs?: number;
  hide?: number;
  timeout?: number;
  playerType?: number;
  style?: unknown;
  playerUrl?: string;
  support: SiteSupport;
  /** 跨订阅稳定标识（`${sourceId}::${localKey}`），用于持久化站点启停状态。 */
  uid?: string;
  /** 当前站点所属的订阅源 ID / 展示名（未启用多源时为空）。 */
  sourceId?: string;
  sourceName?: string;
  /** 综合用户开关与所属订阅源开关后的启用状态；undefined 视为启用。 */
  enabled?: boolean;
}

export interface LiveEntry {
  name: string;
  type: number;
  url?: string;
  ua?: string;
  epg?: string;
  logo?: string;
  playerType?: number;
  group?: string;
  channels?: Array<{ name: string; urls: string[] | string }>;
}

export interface ParseEntry {
  name: string;
  type: number;
  url: string;
  ext?: unknown;
}

export interface RawConfig {
  spider?: string;
  wallpaper?: string;
  logo?: string;
  notice?: string;
  sites?: Array<Record<string, unknown>>;
  lives?: LiveEntry[];
  parses?: ParseEntry[];
  flags?: unknown[];
  ads?: string[];
  headers?: Array<{ host: string; header: Record<string, string> }>;
  doh?: unknown[];
  rules?: unknown[];
  hosts?: unknown;
  ijk?: unknown[];
  [key: string]: unknown;
}

export interface SourceSubscription {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  addedAt: number;
}

export interface SourceSummaryInfo {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  fetchedAt?: number;
  /** 当前展示的数据是否来自本地缓存。 */
  cached?: boolean;
  error?: string;
  stats: { total: number; supported: number; enabled: number };
  notice?: string;
}

export interface ConfigSummary {
  url: string;
  fetchedAt: number;
  spider?: string;
  wallpaper?: string;
  notice?: string;
  sites: Site[];
  lives: LiveEntry[];
  parses: ParseEntry[];
  ads: string[];
  headers: Array<{ host: string; header: Record<string, string> }>;
  stats: {
    total: number;
    supported: number;
    guardSkipped: number;
    mapped: number;
    enabled?: number;
  };
  /** 多订阅源汇总信息（按添加顺序排列）。 */
  sources?: SourceSummaryInfo[];
  error?: string;
}

export interface SearchProgressEvent {
  requestId: number;
  result: SearchResult;
  done: boolean;
  completedSites: number;
  totalSites: number;
}

export interface FilterOption {
  n: string;
  v: string;
}

export interface FilterGroup {
  key: string;
  name: string;
  value: FilterOption[];
}

export interface Category {
  type_id: string;
  type_name: string;
}

export interface VideoItem {
  vod_id: string;
  vod_name: string;
  vod_pic?: string;
  vod_remarks?: string;
  vod_year?: string;
  vod_actor?: string;
  vod_director?: string;
  vod_area?: string;
  vod_lang?: string;
  vod_content?: string;
  type_name?: string;
  vod_time?: string;
  sourceKey?: string;
  sourceName?: string;
}

export interface Episode {
  name: string;
  url: string;
}

export interface PlayRoute {
  name: string;
  episodes: Episode[];
  note?: string;
}

export interface VideoDetail extends VideoItem {
  routes: PlayRoute[];
}

export interface HomeResult {
  categories: Category[];
  filters: Record<string, FilterGroup[]>;
  list: VideoItem[];
}

export interface CategoryResult {
  page: number;
  pageCount: number;
  total: number;
  list: VideoItem[];
}

export interface SearchGroup {
  key: string;
  title: string;
  year?: string;
  pic?: string;
  remarks?: string;
  typeName?: string;
  sources: Array<{
    siteKey: string;
    siteName: string;
    item: VideoItem;
  }>;
}

export interface SearchResult {
  groups: SearchGroup[];
  errors: Array<{ siteKey: string; siteName: string; message: string }>;
  elapsedMs: number;
}

export interface PlayRequest {
  siteKey: string;
  flag: string;
  episodeUrl: string;
  meta: PlayMeta;
  startAt?: number;
}

export interface PlayMeta {
  vodId: string;
  vodName: string;
  vodPic?: string;
  remarks?: string;
  routeName?: string;
  routeIndex?: number;
  episodeName: string;
  episodeIndex?: number;
}

export interface ResolvedPlay {
  url: string;
  headers: Record<string, string>;
  parse: number;
  parseName?: string;
  subtitle?: string;
  danmaku?: string;
  startAt?: number;
  raw?: unknown;
  /** 已交给自定义外部播放器启动，主窗口不显示内置播放条 */
  external?: boolean;
}

export type PlayerMode = 'embed' | 'window' | 'custom';

/** 内嵌播放时页面内视频区域的 CSS/DIP 矩形（相对主窗口内容区左上角）；mpv 子窗口再按显示器缩放换算为物理像素 */
export interface EmbedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PlayerTrack {
  /** mpv 轨道 id（注意不同类型的 id 可能相同，需配合 type 使用） */
  id: number;
  type: 'video' | 'audio' | 'sub';
  label: string;
  title?: string;
  lang?: string;
  codec?: string;
  selected: boolean;
  external?: boolean;
}

export interface PlayerState {
  active: boolean;
  playing: boolean;
  paused: boolean;
  buffering: boolean;
  position: number;
  duration: number;
  volume: number;
  muted: boolean;
  fullscreen: boolean;
  speed: number;
  title: string;
  episodeName: string;
  vodName?: string;
  vodPic?: string;
  siteKey?: string;
  vodId?: string;
  error?: string;
  width?: number;
  height?: number;
  fps?: number;
  videoCodec?: string;
  audioCodec?: string;
  hwdec?: string;
  hdrType?: string;
  videoBitrate?: number;
  audioBitrate?: number;
  networkSpeed?: number;
  cacheDuration?: number;
  bufferedEnd?: number;
  ontop?: boolean;
  loopFile?: boolean;
  aspectOverride?: string;
  tracks?: PlayerTrack[];
  subDelay?: number;
  /** 最近一次播放到达片尾的时间戳（用于主窗口自动连播下一集） */
  endedAt?: number;
  /** 最近一次自动跳过广告的信息（可撤销） */
  adSkip?: { from: number; to: number; reason: string; ts: number };
  /** 当前剧集已设置的片头结束 / 片尾开始秒数（由主进程同步，供自动跳片尾与界面显示） */
  introOutro?: IntroOutroValues;
  /** 后台 OCR 片头广告扫描是否进行中 */
  adScanning?: boolean;
  /** 当前生效的卡顿恢复缓冲秒数 */
  bufferWait?: number;
  /** 当前视频是否经过本地 CDN/DNS 加速代理 */
  cdnProxied?: boolean;
  /** 当前画面是否内嵌在软件主窗口中播放 */
  embedded?: boolean;
}

/** mpv 独立窗口内发起的跨窗口请求（上一集 / 下一集等） */
export interface PlayerActionEvent {
  action: string;
  at: number;
}

/** 播放队列上下文：让主窗口播放条和 mpv 窗口的上下集切换共享剧集与线路信息 */
export interface PlayQueueContext {
  detail: VideoDetail;
  siteKey: string;
  routeIndex: number;
  episodeIndex: number;
}

export interface HistoryItem {
  id: string;
  siteKey: string;
  siteName: string;
  vodId: string;
  vodName: string;
  vodPic?: string;
  remarks?: string;
  routeName?: string;
  routeIndex?: number;
  episodeName: string;
  episodeIndex?: number;
  position: number;
  duration: number;
  updatedAt: number;
}

export interface FavoriteItem {
  id: string;
  siteKey: string;
  siteName: string;
  vodId: string;
  vodName: string;
  vodPic?: string;
  remarks?: string;
  typeName?: string;
  addedAt: number;
}

export interface LiveChannel {
  id: string;
  name: string;
  group: string;
  logo?: string;
  urls: string[];
  ua?: string;
  sourceIndex: number;
  sourceName: string;
}

export interface LiveListResult {
  liveIndex: number;
  name: string;
  url?: string;
  channels: LiveChannel[];
  groups: string[];
  error?: string;
  fetchedAt?: number;
  epg?: string;
}

export type PanQrProvider = 'quark' | 'uc' | 'baidu' | 'tianyi' | '115' | 'mcloud' | 'xunlei' | '123';

export interface PanQrStartResult {
  sessionId: string;
  provider: PanQrProvider;
  qrDataUrl: string;
  tip: string;
  expiresInSec: number;
}

export interface PanQrPollResult {
  status: 'waiting' | 'scanned' | 'confirmed' | 'expired' | 'error';
  message: string;
  provider?: PanQrProvider;
  accountName?: string;
  cookiePreview?: string;
}

export interface PanAuthStatusItem {
  provider: PanQrProvider;
  label: string;
  configured: boolean;
  accountName?: string;
  preview?: string;
  savedAt?: number;
}

export interface ManualPanCookiePatch {
  quarkCookie?: string;
  ucCookie?: string;
  baiduCookie?: string;
  pan115Cookie?: string;
}

export interface Settings {
  /** 旧版单订阅字段，仅用于一次性迁移到 sources.json，不再写入默认值。 */
  configUrl?: string;
  volume: number;
  /** 夸克网盘 Cookie（写入爬虫读取的 TVBox/quark_cookie.txt）。 */
  quarkCookie?: string;
  /** UC 网盘 Cookie（TVBox/uc_cookie.txt）。 */
  ucCookie?: string;
  /** 百度网盘 Cookie（TVBox/baidu.txt）。 */
  baiduCookie?: string;
  /** 115 网盘 Cookie（UID/CID/SEID 串）。 */
  pan115Cookie?: string;
  /** 移动云盘 Base64 凭据（pc:account:token 编码）。 */
  mcloudToken?: string;
  /** 智能去广告：后台离线 OCR 识别剧集画面里的博彩/卖货广告并自动跳过 */
  adSkipEnabled?: boolean;
  /** 字幕广告过滤（隐藏含博彩/卖货词的字幕行） */
  subAdFilter?: boolean;
  /** 启动时自动检查 GitHub 更新（默认开启） */
  checkUpdateOnStart?: boolean;
  /** 用户选择「暂不更新」时忽略的版本号 */
  skippedUpdateVersion?: string;
  /** 缓冲档位：fast / balanced / stable / deep / custom */
  bufferPreset?: BufferPresetSetting;
  /** 自定义卡顿恢复缓冲秒数（bufferPreset 为 custom 时生效） */
  bufferWaitSecs?: number;
  /** 本地 CDN 加速代理开关 */
  cdnAccelEnabled?: boolean;
  /** DNS 模式：best(优选最快节点) / aliyun / tencent / system */
  dnsMode?: DnsMode;
  /** 播放方式：embed(主窗口内嵌) / window(独立 mpv 窗口) / custom(自选外部播放器) */
  playerMode?: PlayerMode;
  /** 自选外部播放器可执行文件路径 */
  customPlayerPath?: string;
  /** 自选外部播放器启动参数模板（支持 {url} {title} {episode}） */
  customPlayerArgs?: string;
}

export type BufferPresetSetting = 'fast' | 'balanced' | 'stable' | 'deep' | 'custom';
export type DnsMode = 'best' | 'aliyun' | 'tencent' | 'system';

export interface AdSkipMemoryItem {
  key: string;
  label: string;
  seconds: number;
  source: string;
  updatedAt: number;
  reason: string;
}

/** 片头片尾跳过记忆（在 mpv 播放器中点击「片头」「片尾」按当前播放时间记录） */
export interface IntroOutroItem {
  key: string;
  label: string;
  /** 片头结束时间（秒）：每集起播自动跳到该时间 */
  introEnd?: number;
  /** 片尾开始时间（秒）：播放到该时间自动切下一集 */
  outroStart?: number;
  updatedAt: number;
}

export interface IntroOutroValues {
  introEnd?: number;
  outroStart?: number;
}

export type UpdateState =
  | 'idle'
  | 'checking'
  | 'available'
  | 'up-to-date'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'error';

export interface UpdateStatus {
  state: UpdateState;
  currentVersion: string;
  latestVersion?: string;
  releaseName?: string;
  notes?: string;
  htmlUrl?: string;
  assetName?: string;
  assetSize?: number;
  downloadedBytes?: number;
  progress?: number;
  /** 已发布的安装包能否直接下载覆盖安装（需要 setup.exe 资产） */
  canInstall?: boolean;
  /** 自动检查时命中用户选择「暂不更新」的版本，不自动弹出提示 */
  suppressed?: boolean;
  message?: string;
  error?: string;
  at: number;
}

export interface AcceleratorStats {
  enabled: boolean;
  running: boolean;
  port: number;
  dnsMode: DnsMode;
  proxyRequests: number;
  segmentRequests: number;
  prefetchHits: number;
  prefetchedSegments: number;
  cacheBytes: number;
  lastBestNode: { host: string; ip: string; rttMs: number } | null;
}

export interface AppInfo {
  version: string;
  platform: string;
  userData: string;
  mpvPath: string;
  javaPath: string;
  javaSource: 'bundled' | 'system' | 'missing';
  resourcesDir: string;
}

export interface LogEntry {
  time: number;
  level: 'info' | 'warn' | 'error';
  scope: string;
  message: string;
}
