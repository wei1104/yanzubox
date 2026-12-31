import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  Clapperboard,
  ChevronRight,
  Film,
  Flame,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Shuffle,
  Sparkles,
  Tv,
  X,
} from 'lucide-react';
import type {
  HistoryItem,
  PlayQueueContext,
  PlayRequest,
  ConfigSummary,
  SearchGroup,
  VideoItem,
} from '@shared/types';
import {
  DOUBAN_CATEGORIES,
  findDoubanSourceMatches,
  getDoubanCategory,
  mergeMixedSubjects,
  type DoubanCategoryKey,
  type DoubanSourceMatch,
  type DoubanSubject,
} from '@shared/douban';
import { api, cleanError, formatTime } from '../api';
import Poster from './Poster';

interface HomePageProps {
  config: ConfigSummary | null;
  loading: boolean;
  onOpenDetail: (
    siteKey: string,
    item: VideoItem,
    sources?: Array<{ siteKey: string; siteName: string; item: VideoItem }>,
  ) => void;
  onPlay: (req: PlayRequest, queue?: PlayQueueContext) => Promise<boolean>;
  onSearchInPage: (keyword: string) => void;
  onRefreshConfig: () => void;
  onOpenSettings?: () => void;
  showToast: (text: string, kind?: 'info' | 'error') => void;
}

type SearchPhase = 'searching' | 'related' | 'empty' | 'error';

interface SourceSearchSession {
  reqId: number;
  subject: DoubanSubject;
  completed: number;
  total: number;
  groupsCount: number;
  phase: SearchPhase;
  related: DoubanSourceMatch[];
  errorMsg?: string;
}

const PAGE_SIZE = 20;
/** 推荐页综合精选每批从每个子片源拉取的条数 */
const MIX_PER_SOURCE = 6;

function categoryIcon(key: DoubanCategoryKey) {
  if (key === 'movie') return Film;
  if (key === 'tv') return Tv;
  if (key === 'variety') return Clapperboard;
  if (key === 'anime') return Flame;
  return Sparkles;
}
/** 找到完全同名结果后，额外等待片刻让更多影视源结果并入「切换来源」。 */
const EXACT_SETTLE_GRACE_MS = 3000;
const SEARCH_HARD_CAP_MS = 12000;

function formatEpisodesInfo(raw: string, catLabel: string): string {
  const s = raw.trim();
  if (!s) return catLabel;
  if (/^\d+$/.test(s)) return `共 ${s} 集`;
  return s;
}

export default function HomePage({
  config,
  loading,
  onOpenDetail,
  onPlay,
  onSearchInPage,
  onRefreshConfig,
  onOpenSettings,
  showToast,
}: HomePageProps): React.JSX.Element {
  const [activeCatKey, setActiveCatKey] = useState<DoubanCategoryKey>('recommend');
  const [tagIndexByCat, setTagIndexByCat] = useState<Record<string, number>>({});
  const [subjects, setSubjects] = useState<DoubanSubject[]>([]);
  const [batch, setBatch] = useState(0);
  const [nextOffset, setNextOffset] = useState(PAGE_SIZE);
  const [loadingList, setLoadingList] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [error, setError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);

  const [historyItems, setHistoryItems] = useState<HistoryItem[]>([]);
  const [resumingId, setResumingId] = useState('');
  const [showHistory, setShowHistory] = useState(true);

  const [searchSession, setSearchSession] = useState<SourceSearchSession | null>(null);

  const listSeq = useRef(0);
  const sessionRef = useRef<SourceSearchSession | null>(null);
  const latestGroupsRef = useRef<SearchGroup[]>([]);
  const settleTimerRef = useRef<number | null>(null);
  const hardTimerRef = useRef<number | null>(null);
  sessionRef.current = searchSession;

  const activeCat = getDoubanCategory(activeCatKey);
  const activeTagIdx = Math.min(activeCat.tags.length - 1, tagIndexByCat[activeCatKey] ?? 0);
  const activeTag = activeCat.tags[activeTagIdx] ?? activeCat.tags[0];
  const mixSources = activeTag.mix ?? null;
  const stepSize = mixSources?.length ? MIX_PER_SOURCE : PAGE_SIZE;

  const activeSource = useMemo(
    () => (config?.sources ?? []).find((s) => s.enabled) ?? null,
    [config?.sources],
  );
  const playableSearchSites = useMemo(
    () =>
      (config?.sites ?? []).filter(
        (s) =>
          s.enabled !== false &&
          s.support.supported &&
          !s.support.browseOnly &&
          (s.support.resolvedApi === 'csp_Bili' || s.searchable === 1 || s.quickSearch === 1),
      ),
    [config?.sites],
  );

  const loadHistory = useCallback(() => {
    api
      .historyList()
      .then((list) => setHistoryItems(list.slice(0, 10)))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  const clearSearchTimers = useCallback(() => {
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
    if (hardTimerRef.current !== null) {
      window.clearTimeout(hardTimerRef.current);
      hardTimerRef.current = null;
    }
  }, []);

  // 卸载时清理所有搜索定时器
  useEffect(() => {
    return () => clearSearchTimers();
  }, [clearSearchTimers]);

  // 拉取豆瓣片单（分类/标签/批次切换时替换，加载更多时按 nextOffset 追加）
  const loadSubjects = useCallback(
    async (append: boolean, pageStart: number) => {
      const ticket = ++listSeq.current;
      const tag = activeTag;
      const mix = tag.mix;
      const limit = mix?.length ? MIX_PER_SOURCE : PAGE_SIZE;
      if (append) setLoadingMore(true);
      else setLoadingList(true);
      setError('');
      try {
        let list: DoubanSubject[];
        let hasNext = false;
        if (mix && mix.length) {
          const batches = await Promise.all(
            mix.map((m) =>
              api.doubanSubjects({
                type: m.type,
                tag: m.tag,
                sort: m.sort ?? 'recommend',
                pageStart,
                pageLimit: limit,
              }),
            ),
          );
          if (ticket !== listSeq.current) return;
          list = mergeMixedSubjects(batches);
          hasNext = batches.some((b) => b.length >= limit) && list.length > 0;
        } else {
          const raw = await api.doubanSubjects({
            type: tag.type,
            tag: tag.tag,
            sort: tag.sort ?? 'recommend',
            pageStart,
            pageLimit: limit,
          });
          if (ticket !== listSeq.current) return;
          list = raw;
          hasNext = raw.length >= limit;
        }
        setSubjects((prev) => {
          if (!append) return list;
          const seen = new Set(prev.map((s) => s.id));
          return [...prev, ...list.filter((s) => !seen.has(s.id))];
        });
        const batchStep = mix?.length ? MIX_PER_SOURCE : PAGE_SIZE;
        if (!append) setBatch(Math.floor(pageStart / batchStep));
        setNextOffset(pageStart + batchStep);
        setHasMore(hasNext);
      } catch (e) {
        if (ticket !== listSeq.current) return;
        setError(cleanError(e));
        if (!append) setSubjects([]);
      } finally {
        if (ticket === listSeq.current) {
          setLoadingList(false);
          setLoadingMore(false);
        }
      }
    },
    [activeTag],
  );

  useEffect(() => {
    void loadSubjects(false, 0);
    return () => {
      listSeq.current++;
    };
    // 仅在分类/标签或手动刷新时重置回第 1 批
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCatKey, activeTagIdx, reloadToken, loadSubjects]);

  const switchCategory = (key: DoubanCategoryKey): void => {
    if (key === activeCatKey) return;
    setActiveCatKey(key);
  };

  const selectTag = (idx: number): void => {
    if (idx === activeTagIdx) return;
    setTagIndexByCat((prev) => ({ ...prev, [activeCatKey]: idx }));
  };

  const shuffleBatch = (): void => {
    if (loadingList || loadingMore) return;
    void loadSubjects(false, (batch + 1) * stepSize);
  };

  const settleSearch = useCallback(
    (reqId: number, groups: SearchGroup[]) => {
      const session = sessionRef.current;
      if (!session || session.reqId !== reqId || session.phase !== 'searching') return;
      clearSearchTimers();

      const allowedSet = new Set(playableSearchSites.map((s) => s.key));
      const matches = findDoubanSourceMatches(groups, session.subject.title, allowedSet);

      if (matches.exact.length > 0) {
        const best = matches.exact[0];
        const first = best.sources[0];
        sessionRef.current = null;
        setSearchSession(null);
        onOpenDetail(first.siteKey, first.item, best.sources);
        showToast(`已通过「${first.siteName || '当前订阅源'}」找到《${session.subject.title}》`);
        return;
      }

      const next: SourceSearchSession = {
        ...session,
        phase: matches.related.length > 0 ? 'related' : 'empty',
        related: matches.related,
      };
      sessionRef.current = next;
      setSearchSession(next);
    },
    [clearSearchTimers, onOpenDetail, playableSearchSites, showToast],
  );
  const settleRef = useRef(settleSearch);
  settleRef.current = settleSearch;

  // 订阅当前源站点的搜索进度推送
  useEffect(() => {
    if (!searchSession || searchSession.phase !== 'searching') return;
    const reqId = searchSession.reqId;
    const off = api.onSearchProgress((ev) => {
      if (ev.requestId !== reqId) return;
      latestGroupsRef.current = ev.result.groups;
      const cur = sessionRef.current;
      if (!cur || cur.reqId !== reqId || cur.phase !== 'searching') return;
      setSearchSession({
        ...cur,
        completed: ev.completedSites,
        total: ev.totalSites,
        groupsCount: ev.result.groups.length,
      });

      // 一旦出现完全同名命中，启动 3s 宽限收集更多来源后自动打开详情
      if (settleTimerRef.current === null) {
        const allowedSet = new Set(playableSearchSites.map((s) => s.key));
        const m = findDoubanSourceMatches(ev.result.groups, cur.subject.title, allowedSet);
        if (m.exact.length > 0) {
          settleTimerRef.current = window.setTimeout(() => {
            settleRef.current(reqId, latestGroupsRef.current);
          }, EXACT_SETTLE_GRACE_MS);
        }
      }
    });
    return off;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchSession?.reqId, searchSession?.phase]);

  const openViaSources = (subject: DoubanSubject): void => {
    clearSearchTimers();
    if (!playableSearchSites.length) {
      setSearchSession({
        reqId: Date.now(),
        subject,
        completed: 0,
        total: 0,
        groupsCount: 0,
        phase: 'error',
        related: [],
        errorMsg: activeSource
          ? `当前订阅源「${activeSource.name}」下没有已开启且支持搜索的站点。请在「设置与源 → 影视站点」开启站点（或点「全部开启」），或切换其它订阅源后再试。`
          : hasAnySubscriptions(config)
            ? '当前未启用任何订阅源。请在「设置与源」开启一个订阅源后再试。'
            : '你还没有添加影视源。豆瓣片单可正常浏览，但要播影片需要先添加一个影视源。',
      });
      return;
    }

    const reqId = Date.now();
    latestGroupsRef.current = [];
    const initial: SourceSearchSession = {
      reqId,
      subject,
      completed: 0,
      total: playableSearchSites.length,
      groupsCount: 0,
      phase: 'searching',
      related: [],
    };
    sessionRef.current = initial;
    setSearchSession(initial);

    hardTimerRef.current = window.setTimeout(() => {
      settleRef.current(reqId, latestGroupsRef.current);
    }, SEARCH_HARD_CAP_MS);

    void api
      .search(subject.title, undefined, reqId)
      .then((result) => {
        latestGroupsRef.current = result.groups;
        settleRef.current(reqId, result.groups);
      })
      .catch((e) => {
        const cur = sessionRef.current;
        if (!cur || cur.reqId !== reqId || cur.phase !== 'searching') return;
        clearSearchTimers();
        const next: SourceSearchSession = { ...cur, phase: 'error', errorMsg: cleanError(e) };
        sessionRef.current = next;
        setSearchSession(next);
      });
  };

  const cancelSearch = (): void => {
    clearSearchTimers();
    sessionRef.current = null;
    setSearchSession(null);
  };

  useEffect(() => {
    if (!searchSession) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') cancelSearch();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [searchSession]);

  const resumeHistory = async (h: HistoryItem): Promise<void> => {
    setResumingId(h.id);
    try {
      const d = await api.detail(h.siteKey, h.vodId);
      if (!d.routes.length) throw new Error('该影片当前没有可播放的线路');
      const ri = Math.max(0, Math.min(d.routes.length - 1, Number(h.routeIndex) || 0));
      const eps = d.routes[ri]?.episodes ?? [];
      if (!eps.length) throw new Error('该线路没有剧集');
      const ei = Math.max(0, Math.min(eps.length - 1, Number(h.episodeIndex) || 0));
      const ep = eps[ei];
      await onPlay(
        {
          siteKey: h.siteKey,
          flag: d.routes[ri].name,
          episodeUrl: ep.url,
          startAt: h.position > 5 ? h.position : undefined,
          meta: {
            vodId: String(h.vodId),
            vodName: h.vodName,
            vodPic: h.vodPic,
            remarks: h.remarks,
            routeName: d.routes[ri].name,
            routeIndex: ri,
            episodeName: ep.name,
            episodeIndex: ei,
          },
        },
        { detail: d, siteKey: h.siteKey, routeIndex: ri, episodeIndex: ei },
      );
    } catch (e) {
      showToast(`续播失败：${cleanError(e)}`, 'error');
    } finally {
      setResumingId('');
    }
  };

  const hasSubs = Boolean(config?.sources?.length);
  const progressPct =
    searchSession && searchSession.total > 0
      ? Math.min(100, Math.round((searchSession.completed / searchSession.total) * 100))
      : 0;

  return (
    <div className="db-home">
      {/* 顶部豆瓣式分类头 */}
      <div className="db-head">
        <div className="db-head-top">
          <div className="db-title-block">
            <h1 className="db-title">选影视</h1>
            <p className="db-subtitle">豆瓣实时片单 · 点影片自动通过已开启影视源搜索播放</p>
          </div>
          <div className="db-source-status">
            {activeSource ? (
              <span
                className={`db-source-pill ${playableSearchSites.length > 0 ? 'ok' : 'warn'}`}
                title={`当前订阅源：${activeSource.name}，已开启 ${playableSearchSites.length} 个支持搜索的站点`}
              >
                <span className={`pb-dot ${playableSearchSites.length > 0 ? 'on' : ''}`} /> 当前源：{activeSource.name}
                {playableSearchSites.length > 0 ? ` · ${playableSearchSites.length} 个站点可搜` : ' · 无可搜站点'}
              </span>
            ) : (
              <span className="db-source-pill warn">
                {hasAnySubscriptions(config) ? '未启用订阅源' : '暂无可用搜索源'}
              </span>
            )}
            <button
              type="button"
              className="nf-ghost-btn"
              onClick={() => {
                setReloadToken((n) => n + 1);
                loadHistory();
              }}
              disabled={loadingList}
              title="刷新当前豆瓣片单"
            >
              <RefreshCw size={14} className={loadingList ? 'spin' : ''} /> 刷新
            </button>
          </div>
        </div>

        <div className="db-cat-row" role="tablist" aria-label="豆瓣影视分类">
          {DOUBAN_CATEGORIES.map((cat) => {
            const Icon = categoryIcon(cat.key);
            return (
              <button
                key={cat.key}
                type="button"
                role="tab"
                aria-selected={activeCatKey === cat.key}
                className={`db-cat-tab ${activeCatKey === cat.key ? 'active' : ''}`}
                onClick={() => switchCategory(cat.key)}
              >
                <Icon size={17} />
                <span>{cat.label}</span>
              </button>
            );
          })}
          <span className="db-cat-desc">{activeCat.desc}</span>
        </div>

        <div className="db-tag-bar">
          <div className="db-tags">
            {activeCat.tags.map((t, i) => (
              <button
                key={t.label}
                type="button"
                className={`db-tag-chip ${i === activeTagIdx ? 'active' : ''}`}
                onClick={() => selectTag(i)}
              >
                {t.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="db-shuffle-btn"
            onClick={shuffleBatch}
            disabled={loadingList || loadingMore}
            title="换一批豆瓣推荐影片"
          >
            <Shuffle size={14} /> 换一换
          </button>
        </div>

        {!hasSubs && (
          <div className="db-notice-bar">
            <AlertTriangle size={15} />
            <span>你还未添加影视源。当前可直接浏览豆瓣片单，点击影片时会提示你去添加源。</span>
            {onOpenSettings && (
              <button type="button" className="btn btn-primary btn-sm" onClick={onOpenSettings}>
                去添加影视源
              </button>
            )}
          </div>
        )}
      </div>

      {historyItems.length > 0 && (
        <section className="db-history-section">
          <div className="db-section-head">
            <h2 className="db-section-title">继续观看</h2>
            <button type="button" className="db-text-btn" onClick={() => setShowHistory((v) => !v)}>
              {showHistory ? '收起' : '展开'}
            </button>
          </div>
          {showHistory && (
            <div className="nf-rail-wrap">
              <div className="nf-rail-track db-history-track">
                {historyItems.map((h) => {
                  const pct =
                    h.duration > 0 ? Math.min(100, Math.max(0, Math.round((h.position / h.duration) * 100))) : 0;
                  const busy = resumingId === h.id;
                  return (
                    <button
                      type="button"
                      className="nf-continue-card"
                      key={h.id}
                      disabled={Boolean(resumingId)}
                      onClick={() => void resumeHistory(h)}
                      title={`点击继续播放：${h.vodName} · ${h.episodeName}`}
                    >
                      <div className="nf-continue-thumb">
                        <Poster pic={h.vodPic} name={h.vodName} />
                        <span className="nf-continue-play">
                          {busy ? <Loader2 size={22} className="spin" /> : <Play size={22} fill="currentColor" />}
                        </span>
                        <div className="nf-continue-bar">
                          <div className="nf-continue-fill" style={{ width: `${Math.max(pct, 4)}%` }} />
                        </div>
                      </div>
                      <div className="nf-continue-name">{h.vodName}</div>
                      <div className="nf-continue-sub">
                        {h.episodeName}
                        {h.duration > 0 ? ` · 剩 ${formatTime(Math.max(0, h.duration - h.position))}` : ''}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      )}

      {/* 豆瓣片单网格 */}
      <div className={`db-grid-wrap ${loadingList && subjects.length > 0 ? 'is-refreshing' : ''}`}>
        {loadingList && subjects.length > 0 && (
          <div className="db-inline-loading">
            <Loader2 size={16} className="spin" /> 正在更新片单…
          </div>
        )}

        {error && !loadingList && (
          <div className="error-box" style={{ marginBottom: 16 }}>
            <AlertTriangle size={18} />
            <div className="error-box-text">{error}</div>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => void loadSubjects(false, batch * stepSize)}
            >
              重试
            </button>
          </div>
        )}

        {loadingList && subjects.length === 0 ? (
          <div className="db-poster-grid">
            {Array.from({ length: 18 }, (_, i) => (
              <div className="db-card-skeleton" key={i}>
                <div className="db-skeleton-poster" />
                <div className="skeleton-line" />
              </div>
            ))}
          </div>
        ) : subjects.length === 0 && !error ? (
          <div className="empty-state small">
            <Film size={34} />
            <div className="empty-title">这个标签暂时没有豆瓣推荐影片</div>
            <div className="empty-desc">换个标签或点击「换一换」试试。</div>
          </div>
        ) : (
          <div className="db-poster-grid">
            {subjects.map((s) => (
              <button
                type="button"
                className="db-card"
                key={s.id}
                title={`${s.title}${s.rate ? ` · 豆瓣 ${s.rate} 分` : ''}（点击通过影视源搜索）`}
                onClick={() => openViaSources(s)}
              >
                <div className="db-card-poster">
                  <Poster pic={s.cover} name={s.title} />
                  {s.rate && (
                    <span className="db-rate-badge">
                      <Flame size={10} className="db-rate-flame" /> {s.rate}
                    </span>
                  )}
                  {s.isNew && <span className="db-new-badge">新</span>}
                  <div className="db-card-hover">
                    <span className="db-card-hover-btn">
                      <Search size={15} /> 搜索当前源
                    </span>
                    <span className="db-card-hover-sub">自动匹配同名影片</span>
                  </div>
                </div>
                <div className="db-card-body">
                  <div className="db-card-title">{s.title}</div>
                  <div className="db-card-meta">
                    {s.episodesInfo
                      ? formatEpisodesInfo(s.episodesInfo, activeCat.label)
                      : mixSources
                        ? '豆瓣精选'
                        : activeCat.label}
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {!loadingList && subjects.length > 0 && (
        <div className="db-pager">
          <button
            type="button"
            className="btn btn-ghost"
            disabled={batch === 0 || loadingMore}
            onClick={() => void loadSubjects(false, Math.max(0, batch - 1) * stepSize)}
            title="上一批推荐"
          >
            <ChevronLeft size={16} /> 上一批
          </button>
          <span className="db-pager-info">第 {batch + 1} 批 · 已展示 {subjects.length} 部</span>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={loadingMore || !hasMore}
            onClick={() => void loadSubjects(true, nextOffset)}
          >
            {loadingMore ? <Loader2 size={15} className="spin" /> : null} 加载更多
          </button>
        </div>
      )}

      {/* 点击豆瓣卡片后的当前源搜索进度 / 结果选择弹窗 */}
      {searchSession && (
        <div
          className="modal-backdrop db-search-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) cancelSearch();
          }}
        >
          <div className="db-source-modal" role="dialog" aria-modal="true" aria-label="影视源搜索">
            <button type="button" className="modal-close" onClick={cancelSearch} title="关闭（Esc）">
              <X size={19} />
            </button>

            <div className="db-sm-head">
              <div className="db-sm-poster">
                <Poster pic={searchSession.subject.cover} name={searchSession.subject.title} />
              </div>
              <div className="db-sm-head-info">
                <div className="db-sm-kicker">影视源搜索</div>
                <h3 className="db-sm-title">《{searchSession.subject.title}》</h3>
                <div className="db-sm-meta">
                  {searchSession.subject.rate && <span>豆瓣 {searchSession.subject.rate} 分</span>}
                  <span>当前源：{activeSource?.name || '未启用'} · {playableSearchSites.length} 个站点</span>
                </div>
              </div>
            </div>

            {searchSession.phase === 'searching' && (
              <div className="db-sm-body">
                <div className="db-sm-status">
                  <Loader2 size={18} className="spin" />
                  <span>正在通过「{activeSource?.name || '当前订阅源'}」搜索播放资源…</span>
                </div>
                <div className="db-progress-track">
                  <div className="db-progress-fill" style={{ width: `${progressPct}%` }} />
                </div>
                <div className="db-progress-meta">
                  <span>
                    {searchSession.total > 0
                      ? searchSession.completed >= searchSession.total
                        ? '搜索完成'
                        : `正在查询 ${searchSession.total} 个站点…`
                      : '正在连接影视站点…'}
                  </span>
                  <span>实时命中 {searchSession.groupsCount} 部影片</span>
                </div>
                <p className="db-sm-tip">搜到完全同名影片后会自动打开详情；也可点下方直接查看全部结果。</p>
                <div className="empty-actions" style={{ justifyContent: 'flex-end' }}>
                  <button type="button" className="btn btn-ghost" onClick={cancelSearch}>
                    取消
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      const kw = searchSession.subject.title;
                      cancelSearch();
                      onSearchInPage(kw);
                    }}
                  >
                    去搜索页看实时结果
                  </button>
                </div>
              </div>
            )}

            {searchSession.phase === 'related' && (
              <div className="db-sm-body">
                <div className="db-sm-subtitle-warn">
                  未找到与《{searchSession.subject.title}》完全同名的条目，为你找到以下相近影片，确认后可打开：
                </div>
                <div className="db-related-list">
                  {searchSession.related.map((m) => {
                    const first = m.sources[0];
                    const thumb = m.group.pic || first.item.vod_pic;
                    return (
                      <button
                        type="button"
                        key={m.group.key}
                        className="db-related-item"
                        onClick={() => {
                          sessionRef.current = null;
                          setSearchSession(null);
                          onOpenDetail(first.siteKey, first.item, m.sources);
                        }}
                      >
                        <div className="db-related-thumb">
                          <Poster pic={thumb} name={m.title} />
                        </div>
                        <div className="db-related-info">
                          <div className="db-related-title">{m.title}</div>
                          <div className="db-related-meta">
                            {[m.group.year, m.group.typeName, m.group.remarks].filter(Boolean).join(' · ') || '点选打开详情'}
                          </div>
                        </div>
                        <span className="db-related-count">{first.siteName || '打开'}</span>
                        <ChevronRight size={16} className="db-related-arrow" />
                      </button>
                    );
                  })}
                </div>
                <div className="empty-actions" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
                  <button type="button" className="btn btn-ghost" onClick={cancelSearch}>
                    返回片单
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      const kw = searchSession.subject.title;
                      cancelSearch();
                      onSearchInPage(kw);
                    }}
                  >
                    在搜索页查看全部
                  </button>
                </div>
              </div>
            )}

            {(searchSession.phase === 'empty' || searchSession.phase === 'error') && (
              <div className="db-sm-body">
                <div className="empty-state small" style={{ padding: '12px 0 4px' }}>
                  <AlertTriangle size={32} />
                  <div className="empty-title">
                    {searchSession.phase === 'empty'
                      ? `当前订阅源暂未收录《${searchSession.subject.title}》`
                      : '无法完成搜索'}
                  </div>
                  <div className="empty-desc">
                    {searchSession.errorMsg || '可以稍后再试、换用顶部搜索，或在「设置与源」切换其它订阅源。'}
                  </div>
                </div>
                <div className="empty-actions" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
                  {onOpenSettings && (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => {
                        setSearchSession(null);
                        onOpenSettings();
                      }}
                    >
                      管理影视源
                    </button>
                  )}
                  <button type="button" className="btn btn-primary" onClick={cancelSearch}>
                    知道了
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function hasAnySubscriptions(config: ConfigSummary | null): boolean {
  return Boolean(config?.sources && config.sources.length > 0);
}
