import { useCallback, useEffect, useRef, useState } from 'react';
import { Minus, Play, Search as SearchIcon, Settings, X } from 'lucide-react';
import type {
  AppInfo,
  ConfigSummary,
  PlayQueueContext,
  PlayRequest,
  PlayerState,
  SearchResult,
  UpdateStatus,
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
import UpdateDialog from './components/UpdateDialog';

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
  const [winFullscreen, setWinFullscreen] = useState(false);
  const toastTimer = useRef<number | null>(null);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null);
  const [updateOpen, setUpdateOpen] = useState(false);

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
    const offConfig = api.onConfigUpdated(applyConfig);
    const offSearch = api.onSearchProgress((ev) => {
      if (ev.requestId !== searchSeq.current) return;
      setSearchResult(ev.result);
      setSearchProgress({ completed: ev.completedSites, total: ev.totalSites });
      if (ev.done) setSearching(false);
    });
    return () => {
      alive = false;
      off();
      offConfig();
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
      const prevQueue = queueRef.current;
      // 提前绑定剧集队列：mpv 窗口可能先于 play IPC 返回就弹出，用户立即点上一集/下一集时要能识别到队列。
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
      try {
        const resolved = await api.play(req);
        const parseNote = resolved.parseName ? `（解析线路：${resolved.parseName}）` : '';
        const resumeNote = resolved.startAt && resolved.startAt > 20 ? `，从 ${Math.round(resolved.startAt)} 秒继续` : '';
        if (resolved.external) {
          showToast(`已用自定义播放器打开：${req.meta.vodName} · ${req.meta.episodeName}${resumeNote}`);
        } else {
          showToast(`已开始播放：${req.meta.vodName} · ${req.meta.episodeName}${parseNote}${resumeNote}`);
        }
        return true;
      } catch (e) {
        // 起播失败时恢复原来的队列，避免破坏仍在播放的旧剧集关联
        if (nextQueue) {
          setQueue(prevQueue);
          queueRef.current = prevQueue;
        }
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

  // 片尾跳过：播放进度真正越过 mpv 播放器里设置的片尾开始点时自动切下一集（每集只触发一次）。
  // - 刚在当前集点击「片尾」设置/修改片尾时间时，本集内不再触发，避免一设置就立刻切集；
  // - 只在进度从片尾点之前跨越到之后时触发，拖动到片尾之后不会误触发。
  const outroTriggeredRef = useRef('');
  const outroTrackRef = useRef<{ key: string; prevPos: number }>({ key: '', prevPos: 0 });
  const outroGuardRef = useRef<{ epKey: string; outroStart: number; blocked: boolean }>({
    epKey: '',
    outroStart: 0,
    blocked: false,
  });
  useEffect(() => {
    if (!player?.active) return;
    const outroStart = Number(player.introOutro?.outroStart || 0);
    if (outroStart < 10) {
      outroGuardRef.current = { epKey: '', outroStart: 0, blocked: false };
      return;
    }
    if (player.duration > 0 && outroStart >= player.duration - 1) return;
    const pos = Number(player.position) || 0;
    const baseEp = `${player.siteKey || ''}|${player.vodId || ''}|${player.episodeName || ''}`;
    const guard = outroGuardRef.current;
    if (guard.epKey !== baseEp) {
      outroGuardRef.current = { epKey: baseEp, outroStart, blocked: false };
    } else if (guard.outroStart !== outroStart) {
      // 本集播放过程中修改了片尾点：本集不再自动跳，下一集再生效
      outroGuardRef.current = { epKey: baseEp, outroStart, blocked: true };
      outroTrackRef.current = { key: `${baseEp}|${outroStart}`, prevPos: pos };
      return;
    }
    if (outroGuardRef.current.blocked) return;
    const epKey = `${baseEp}|${outroStart}`;
    const track = outroTrackRef.current;
    if (track.key !== epKey) {
      outroTrackRef.current = { key: epKey, prevPos: pos };
      return;
    }
    const prev = track.prevPos;
    track.prevPos = pos;
    if (!(prev < outroStart && pos >= outroStart - 0.25)) return;
    if (outroTriggeredRef.current === epKey) return;
    if (!autoNextRef.current || !queueRef.current || player.loopFile) return;
    const q = queueRef.current;
    const next = neighborEpisode(q.detail.routes, q.routeIndex, q.episodeIndex, 1);
    if (next) {
      outroTriggeredRef.current = epKey;
      showToast(`到达片尾（${Math.round(outroStart)}s），自动播放下一集`);
      void switchQueueEpisode(next.routeIndex, next.episodeIndex, false);
    }
  }, [
    player?.active,
    player?.position,
    player?.duration,
    player?.introOutro,
    player?.siteKey,
    player?.vodId,
    player?.episodeName,
    player?.loopFile,
    switchQueueEpisode,
    showToast,
  ]);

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
    const offMax = api.onWindowMaximized((m) => setWinMaximized(m));
    api.windowIsFullscreen().then(setWinFullscreen).catch(() => undefined);
    const offFull = api.onWindowFullscreen((f) => setWinFullscreen(f));
    return () => {
      offMax();
      offFull();
    };
  }, []);

  // 检查更新：下载中/下载完成/安装中/失败时保持弹窗展示进度；新版本可用时自动弹出更新提示
  useEffect(() => {
    api.getUpdateStatus().then((s) => { if (s) setUpdateStatus(s); }).catch(() => undefined);
    return api.onUpdateStatus((s) => {
      setUpdateStatus(s);
      if (s.state === 'available' && !s.suppressed) setUpdateOpen(true);
      else if (s.state === 'downloading' || s.state === 'downloaded' || s.state === 'installing') setUpdateOpen(true);
      else if (s.state === 'error' && /^更新失败|^下载|^启动安装/.test(s.message || '')) setUpdateOpen(true);
    });
  }, []);

  const handleUpdateInstall = useCallback(() => {
    api
      .downloadAndInstallUpdate()
      .then((s) => {
        setUpdateStatus(s);
        setUpdateOpen(true);
      })
      .catch((e) => showToast(`启动更新失败：${cleanError(e)}`, 'error'));
  }, [showToast]);

  const handleUpdateDismiss = useCallback(() => {
    const version = updateStatus?.latestVersion || '';
    api
      .dismissUpdate(version)
      .then(() => {
        setUpdateOpen(false);
        showToast(version ? `已暂不更新 v${version}，可在「设置与源 → 检查更新」里重新检查` : '已暂不更新');
      })
      .catch(() => setUpdateOpen(false));
  }, [updateStatus?.latestVersion, showToast]);

  const handleUpdateRetry = useCallback(() => {
    void api
      .checkUpdate(true)
      .then((s) => {
        setUpdateStatus(s);
        if (s.state === 'available') setUpdateOpen(true);
        else if (s.state === 'up-to-date') {
          setUpdateOpen(false);
          showToast(`当前已是最新版本 v${s.currentVersion}`);
        } else if (s.state === 'error') {
          showToast(`检查更新失败：${s.error || '网络错误'}`, 'error');
        }
      })
      .catch((e) => showToast(`检查更新失败：${cleanError(e)}`, 'error'));
  }, [showToast]);

  // 内嵌播放：把主窗口内视频区域（CSS/DIP 像素，相对内容区左上角）同步给主进程，
  // 由主进程定位专用的透明 mpv 宿主子窗口
  useEffect(() => {
    if (!player?.active || !player?.embedded) return;
    let raf = 0;
    const send = (): void => {
      const nav = document.querySelector('.nf-nav')?.getBoundingClientRect();
      const bar = document.querySelector('.player-bar')?.getBoundingClientRect();
      // 内嵌全屏：隐藏导航栏，视频顶到窗口顶部并铺满宽度；底部仍为控制栏预留条位，避免控制栏显隐时画面反复缩放
      const marginX = winFullscreen ? 0 : 14;
      const top = winFullscreen ? 0 : (nav ? nav.bottom : 68) + 10;
      const barGap = winFullscreen ? 8 : 12;
      const bottom = bar && bar.height > 0 ? bar.top - barGap : window.innerHeight - 124;
      const height = Math.max(180, bottom - top);
      void api
        .setEmbedRect({
          x: marginX,
          y: Math.round(top),
          width: Math.max(320, Math.round(window.innerWidth - marginX * 2)),
          height: Math.round(height),
        })
        .catch(() => undefined);
    };
    const schedule = (): void => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(send);
    };
    send();
    window.addEventListener('resize', schedule);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(schedule);
      ro.observe(document.documentElement);
      const bar = document.querySelector('.player-bar');
      if (bar) ro.observe(bar);
    }
    return () => {
      window.removeEventListener('resize', schedule);
      ro?.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [player?.active, player?.embedded, winFullscreen]);

  const embeddedActive = Boolean(player?.active && player?.embedded);

  // 内嵌播放结束（停止/切换其它模式）时自动退出全屏，避免主界面被困在全屏里
  useEffect(() => {
    if (!embeddedActive && winFullscreen) void api.windowToggleFullscreen(false).catch(() => undefined);
  }, [embeddedActive, winFullscreen]);

  // 全屏时按 Esc 退出全屏
  useEffect(() => {
    if (!winFullscreen) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.defaultPrevented) void api.windowToggleFullscreen(false).catch(() => undefined);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [winFullscreen]);

  return (
    <div
      className={`app nf-app${embeddedActive ? ' embed-live' : ''}${embeddedActive && winFullscreen ? ' embed-fullscreen' : ''}`}
    >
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
          {tab === 'favorites' && (
            <LibraryPage mode="favorites" onOpenDetail={openDetail} onPlay={handlePlay} showToast={showToast} />
          )}
          {tab === 'history' && (
            <LibraryPage mode="history" onOpenDetail={openDetail} onPlay={handlePlay} showToast={showToast} />
          )}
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

        {embeddedActive && <div className="embed-frame" aria-hidden="true" />}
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
            fullscreen={winFullscreen}
            onToggleFullscreen={() => void api.windowToggleFullscreen().catch(() => undefined)}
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

      {updateOpen && updateStatus && (
        <UpdateDialog
          status={updateStatus}
          onDismiss={handleUpdateDismiss}
          onInstall={handleUpdateInstall}
          onClose={() => setUpdateOpen(false)}
          onOpenRelease={() => {
            if (updateStatus.htmlUrl) void api.openUpdateRelease(updateStatus.htmlUrl);
          }}
          onRetryCheck={handleUpdateRetry}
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
