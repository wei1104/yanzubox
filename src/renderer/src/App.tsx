import { useCallback, useEffect, useRef, useState } from 'react';
import { Minus, Play, QrCode, Search as SearchIcon, Settings, X } from 'lucide-react';
import type {
  AppInfo,
  ConfigSummary,
  PlayQueueContext,
  PlayRequest,
  PlayerState,
  SearchResult,
  VideoItem,
} from '@shared/types';
import { neighborEpisode } from '@shared/player-format';
import { api, cleanError } from './api';
import HomePage from './components/HomePage';
import LivePage from './components/LivePage';
import SearchPage from './components/SearchPage';
import DetailModal, { buildRequestFor, type DetailTarget } from './components/DetailModal';
import PlayerBar from './components/PlayerBar';
import LibraryPage from './components/LibraryPage';
import SettingsPage from './components/SettingsPage';

type Tab = 'home' | 'live' | 'search' | 'favorites' | 'history' | 'settings';

export interface ToastMessage {
  id: number;
  text: string;
  kind: 'info' | 'error';
}

const TAB_TITLES: Record<Tab, string> = {
  home: '影视',
  live: '直播',
  search: '搜索',
  favorites: '我的收藏',
  history: '播放历史',
  settings: '设置与源',
};

function hasNeighbor(queue: PlayQueueContext | null, delta: number): boolean {
  if (!queue) return false;
  return Boolean(neighborEpisode(queue.detail.routes, queue.routeIndex, queue.episodeIndex, delta));
}

export default function App(): React.JSX.Element {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [config, setConfig] = useState<ConfigSummary | null>(null);
  const [configLoading, setConfigLoading] = useState(true);
  const [tab, setTab] = useState<Tab>('home');
  const [player, setPlayer] = useState<PlayerState | null>(null);
  const [queue, setQueue] = useState<PlayQueueContext | null>(null);
  const [autoNext, setAutoNext] = useState(true);
  const [detail, setDetail] = useState<DetailTarget | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [scrolled, setScrolled] = useState(false);
  const [winMaximized, setWinMaximized] = useState(false);
  const toastTimer = useRef<number | null>(null);

  const [searchInput, setSearchInput] = useState('');
  const [searchKeyword, setSearchKeyword] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResult, setSearchResult] = useState<SearchResult | null>(null);
  const [searchError, setSearchError] = useState('');
  const [searchProgress, setSearchProgress] = useState<{ completed: number; total: number } | null>(null);
  const searchSeq = useRef(0);

  const showToast = useCallback((text: string, kind: 'info' | 'error' = 'info') => {
    setToast({ id: Date.now(), text, kind });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), kind === 'error' ? 5200 : 3200);
  }, []);

  const applyConfig = useCallback((cfg: ConfigSummary) => {
    setConfig(cfg);
  }, []);

  const reloadConfig = useCallback(
    async (force: boolean): Promise<void> => {
      setConfigLoading(true);
      try {
        const cfg = await api.getConfig(force);
        applyConfig(cfg);
        if (cfg.error) showToast(cfg.error, 'error');
        else if (force) showToast(`影视源已刷新：${cfg.stats.total} 个站点，其中 ${cfg.stats.supported} 个可用`);
      } catch (e) {
        showToast(`加载影视源失败：${cleanError(e)}`, 'error');
      } finally {
        setConfigLoading(false);
      }
    },
    [applyConfig, showToast],
  );

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const [appInfo, cfg, ps] = await Promise.all([api.appInfo(), api.getConfig(false), api.playerState()]);
        if (!alive) return;
        setInfo(appInfo);
        applyConfig(cfg);
        setPlayer(ps);
        if (cfg.error) showToast(cfg.error, 'error');
      } catch (e) {
        if (alive) showToast(`初始化失败：${cleanError(e)}`, 'error');
      } finally {
        if (alive) setConfigLoading(false);
      }
    })();
    const off = api.onPlayerState((state) => setPlayer(state));
    const offSearch = api.onSearchProgress((ev) => {
      if (ev.requestId !== searchSeq.current) return;
      setSearchResult(ev.result);
      setSearchProgress({ completed: ev.completedSites, total: ev.totalSites });
      if (ev.done) setSearching(false);
    });
    return () => {
      alive = false;
      off();
      offSearch();
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
    };
  }, [applyConfig, showToast]);

  const runSearch = useCallback(
    async (raw: string): Promise<void> => {
      const keyword = raw.trim();
      setSearchInput(keyword);
      setSearchKeyword(keyword);
      setTab('search');
      if (!keyword) return;
      const seq = ++searchSeq.current;
      setSearching(true);
      setSearchError('');
      setSearchResult(null);
      setSearchProgress(null);
      try {
        const result = await api.search(keyword, undefined, seq);
        if (seq === searchSeq.current) {
          setSearchResult(result);
          setSearchProgress(null);
          setSearching(false);
        }
      } catch (e) {
        if (seq === searchSeq.current) {
          setSearchError(cleanError(e));
          setSearching(false);
          setSearchProgress(null);
        }
      }
    },
    [],
  );

  const openDetail = useCallback((siteKeyValue: string, item: VideoItem, sources?: DetailTarget['sources']) => {
    setDetail({ siteKey: siteKeyValue, vodId: item.vod_id, name: item.vod_name, sources });
  }, []);

  const queueRef = useRef<PlayQueueContext | null>(null);
  const playerRef = useRef<PlayerState | null>(null);
  const autoNextRef = useRef(autoNext);
  const lastManualSwitchRef = useRef(0);
  const lastEndedHandledRef = useRef(0);
  queueRef.current = queue;
  playerRef.current = player;
  autoNextRef.current = autoNext;

  const handlePlay = useCallback(
    async (req: PlayRequest, nextQueue?: PlayQueueContext): Promise<boolean> => {
      try {
        const resolved = await api.play(req);
        if (nextQueue) {
          setQueue(nextQueue);
          queueRef.current = nextQueue;
        } else {
          const cur = queueRef.current;
          if (!cur || cur.siteKey !== req.siteKey || String(cur.detail.vod_id) !== String(req.meta.vodId)) {
            setQueue(null);
            queueRef.current = null;
          }
        }
        const parseNote = resolved.parseName ? `（解析线路：${resolved.parseName}）` : '';
        const resumeNote = resolved.startAt && resolved.startAt > 20 ? `，从 ${Math.round(resolved.startAt)} 秒继续` : '';
        showToast(`已在独立播放窗口打开：${req.meta.vodName} · ${req.meta.episodeName}${parseNote}${resumeNote}`);
        return true;
      } catch (e) {
        showToast(`播放失败：${cleanError(e)}`, 'error');
        return false;
      }
    },
    [showToast],
  );

  const switchQueueEpisode = useCallback(
    async (routeIndex: number, episodeIndex: number, manual = true): Promise<void> => {
      const q = queueRef.current;
      if (!q) return;
      const req = buildRequestFor(q.detail, q.siteKey, routeIndex, episodeIndex, 0);
      if (!req) return;
      if (manual) lastManualSwitchRef.current = Date.now();
      const next: PlayQueueContext = { ...q, routeIndex, episodeIndex };
      // 先更新队列索引，避免播放期间收到旧的 endedAt 触发重复连播
      queueRef.current = next;
      await handlePlay(req, next);
    },
    [handlePlay],
  );

  const stepEpisode = useCallback(
    (delta: number, manual = true): void => {
      const q = queueRef.current;
      if (!q) {
        if (manual) showToast('当前播放未关联剧集列表，可在详情页播放以启用上下集切换');
        return;
      }
      const target = neighborEpisode(q.detail.routes, q.routeIndex, q.episodeIndex, delta);
      if (!target) {
        if (manual) showToast(delta < 0 ? '已经是第一集了' : '已经是最后一集了');
        return;
      }
      void switchQueueEpisode(target.routeIndex, target.episodeIndex, manual);
    },
    [showToast, switchQueueEpisode],
  );

  const stepEpisodeRef = useRef(stepEpisode);
  stepEpisodeRef.current = stepEpisode;

  // 直播播放时清理剧集队列，避免误把直播当剧集自动连播
  useEffect(() => {
    if (player?.siteKey?.startsWith('live:') || player?.vodId?.startsWith('live:')) {
      if (queueRef.current) {
        setQueue(null);
        queueRef.current = null;
      }
    }
  }, [player?.siteKey, player?.vodId]);

  // 到达片尾自动连播下一集
  useEffect(() => {
    const endedAt = player?.endedAt;
    if (!endedAt || endedAt === lastEndedHandledRef.current) return;
    lastEndedHandledRef.current = endedAt;
    if (!autoNextRef.current || !queueRef.current || player.loopFile) return;
    if (Date.now() - lastManualSwitchRef.current < 3000) return;
    const timer = window.setTimeout(() => {
      if (!autoNextRef.current) return;
      const q = queueRef.current;
      if (!q) return;
      const next = neighborEpisode(q.detail.routes, q.routeIndex, q.episodeIndex, 1);
      if (next) void switchQueueEpisode(next.routeIndex, next.episodeIndex, false);
    }, 900);
    return () => window.clearTimeout(timer);
  }, [player?.endedAt, player?.loopFile, switchQueueEpisode]);

  // 接收 mpv 独立窗口菜单 / 快捷键 / 底栏发出的上一集、下一集请求
  useEffect(() => {
    return api.onPlayerAction((ev) => {
      if (ev.action === 'prev-episode') stepEpisodeRef.current(-1, true);
      else if (ev.action === 'next-episode') stepEpisodeRef.current(1, true);
    });
  }, []);

  const queueHasPrev = hasNeighbor(queue, -1);
  const queueHasNext = hasNeighbor(queue, 1);

  const onConfigChanged = useCallback(
    (cfg: ConfigSummary) => {
      applyConfig(cfg);
    },
    [applyConfig],
  );

  useEffect(() => {
    api.windowIsMaximized().then(setWinMaximized).catch(() => undefined);
    return api.onWindowMaximized((m) => setWinMaximized(m));
  }, []);

  return (
    <div className="app nf-app">
      <header className={`nf-nav ${scrolled || tab !== 'home' ? 'solid' : ''}`}>
        <div className="nf-nav-left">
          <button type="button" className="nf-logo" onClick={() => setTab('home')} title="yanzubox 首页">
            <Play size={15} fill="currentColor" />
            <span className="nf-logo-text">yanzu<b>box</b></span>
          </button>
          <nav className="nf-links">
            <button type="button" className={tab === 'home' ? 'active' : ''} onClick={() => setTab('home')}>首页</button>
            <button type="button" className={tab === 'live' ? 'active' : ''} onClick={() => setTab('live')}>直播</button>
            <button type="button" className={tab === 'favorites' ? 'active' : ''} onClick={() => setTab('favorites')}>收藏</button>
            <button type="button" className={tab === 'history' ? 'active' : ''} onClick={() => setTab('history')}>记录</button>
          </nav>
        </div>

        <div className="nf-nav-right">
          {player?.active && (
            <div className={`playing-pill ${player.error ? 'error' : ''}`} title={player.error ?? player.title}>
              <span className="equalizer"><i /><i /><i /></span>
              <span className="playing-text">{player.error ? '播放异常' : player.paused ? '已暂停' : '正在播放'}</span>
            </div>
          )}
          <form
            className={`nf-search ${tab === 'search' ? 'active' : ''}`}
            onSubmit={(e) => {
              e.preventDefault();
              void runSearch(searchInput);
            }}
          >
            <SearchIcon size={16} />
            <input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="搜索影视…"
              spellCheck={false}
            />
            {searchInput && (
              <button type="button" className="nf-search-clear" onClick={() => setSearchInput('')} title="清空">
                <X size={14} />
              </button>
            )}
          </form>
          <button
            type="button"
            className="nf-pan-btn"
            title="网盘扫码登录"
            onClick={() => setTab('settings')}
          >
            <QrCode size={16} /> <span>网盘</span>
          </button>
          <button
            type="button"
            className={`nf-icon-nav ${tab === 'settings' ? 'active' : ''}`}
            title="设置与源"
            onClick={() => setTab('settings')}
          >
            <Settings size={19} />
          </button>
          <div className="nf-win-controls" onDoubleClick={(e) => e.stopPropagation()}>
            <button type="button" className="win-ctrl" title="最小化" onClick={() => void api.windowMinimize()}>
              <Minus size={15} />
            </button>
            <button
              type="button"
              className="win-ctrl"
              title={winMaximized ? '还原窗口' : '最大化'}
              onClick={() => void api.windowToggleMaximize()}
            >
              {winMaximized ? (
                <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                  <rect x="3.5" y="1.5" width="7" height="7" fill="none" stroke="currentColor" strokeWidth="1.3" />
                  <path d="M1.5 3.5 V10.5 H8.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
                </svg>
              ) : (
                <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                  <rect x="2" y="2" width="8" height="8" fill="none" stroke="currentColor" strokeWidth="1.3" />
                </svg>
              )}
            </button>
            <button type="button" className="win-ctrl win-close" title="关闭" onClick={() => void api.windowClose()}>
              <X size={17} />
            </button>
          </div>
        </div>
      </header>

      <main className="main nf-main">
        <section
          className="content content-sub"
          onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 32)}
        >
          {tab !== 'home' && tab !== 'search' && (
            <div className="nf-page-heading">{TAB_TITLES[tab]}</div>
          )}
          {tab === 'home' && (
            <HomePage
              config={config}
              loading={configLoading}
              onOpenDetail={openDetail}
              onPlay={handlePlay}
              onSearchInPage={(kw) => void runSearch(kw)}
              onRefreshConfig={() => void reloadConfig(true)}
              onOpenSettings={() => setTab('settings')}
              showToast={showToast}
            />
          )}
          {tab === 'live' && (
            <LivePage config={config} player={player} showToast={showToast} loading={configLoading} onReloadConfig={() => void reloadConfig(false)} />
          )}
          {tab === 'search' && (
            <SearchPage
              input={searchInput}
              onInputChange={setSearchInput}
              keyword={searchKeyword}
              searching={searching}
              result={searchResult}
              error={searchError}
              progress={searchProgress}
              onSearch={(kw) => void runSearch(kw)}
              onOpenDetail={openDetail}
              onOpenSettings={() => setTab('settings')}
            />
          )}
          {tab === 'favorites' && <LibraryPage mode="favorites" onOpenDetail={openDetail} showToast={showToast} />}
          {tab === 'history' && <LibraryPage mode="history" onOpenDetail={openDetail} showToast={showToast} />}
          {tab === 'settings' && (
            <SettingsPage
              info={info}
              config={config}
              loading={configLoading}
              onConfigChanged={onConfigChanged}
              onReloadConfig={reloadConfig}
              showToast={showToast}
            />
          )}
        </section>

        {player?.active && (
          <PlayerBar
            player={player}
            queue={queue}
            autoNext={autoNext}
            onAutoNextChange={setAutoNext}
            onSelectEpisode={(ri, ei) => void switchQueueEpisode(ri, ei, true)}
            onStepEpisode={(delta) => stepEpisode(delta, true)}
            hasPrev={queueHasPrev}
            hasNext={queueHasNext}
            showToast={showToast}
          />
        )}
      </main>

      {detail && (
        <DetailModal
          target={detail}
          onClose={() => setDetail(null)}
          onPlay={handlePlay}
          onSearchKeyword={(kw) => void runSearch(kw)}
          showToast={showToast}
        />
      )}

      {toast && (
        <div key={toast.id} className={`toast ${toast.kind}`} role="status">
          {toast.text}
        </div>
      )}
    </div>
  );
}
